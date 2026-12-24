// Counting the stock. The keeper writes what is on the shelf and what is damaged, without seeing what the system says.
// The manager and finance see the differences. Only the manager or the admin accepts them, and that changes the stock.
import { can, countWindow, MATERIAL_CATEGORIES, quantity } from '../../shared/domain.ts';
import { all, getSettings, insert, log, nextNumber, now, one, run, update, type Db, type Row } from '../db.ts';
import { bad, found, HttpError, num, text, type Route, type User } from '../http.ts';
import { notify } from '../notify.ts';
import { loadMaterial, move, round } from './stock.ts';

const load = (db: Db, id: number) => found(one(db, 'SELECT * FROM stock_counts WHERE id = ?', id), 'This count');
const loadLines = (db: Db, id: number) => all(db, `SELECT l.*, m.name, m.unit, m.category, m.location, m.unit_cost FROM stock_count_lines l JOIN materials m ON m.id = l.material_id WHERE l.count_id = ? ORDER BY m.category, m.name COLLATE NOCASE`, id);
const titled = (count: Row) => (count.category ? `${count.number}, ${count.category}` : count.number);

/** What the system had when this line was written down, so material used in the meantime is not missing. */
function stockAgo(db: Db, materialId: number, ago: number): number {
  const since = new Date(Date.now() - ago).toISOString();
  const later = ago ? (one(db, 'SELECT COALESCE(SUM(qty), 0) AS n FROM stock_moves WHERE material_id = ? AND created_at > ?', materialId, since)!.n as number) : 0;
  return round(loadMaterial(db, materialId).quantity - later);
}

/** Nobody has sent a count of the whole stock since this day, and there was something to count then. */
export const uncounted = (db: Db, since: string) => Boolean(one(db, "SELECT 1 FROM materials WHERE active = 1 AND date(created_at, '+3 hours') <= ?", since)) && !one(db, "SELECT 1 FROM stock_counts WHERE category = '' AND status IN ('submitted', 'approved') AND date(submitted_at, '+3 hours') >= ?", since);
/** The count was not sent in its hours. The manager sees that. */
export function countLate(db: Db): string | null {
  const settings = getSettings(db);
  const { day, late } = countWindow(settings);
  return settings.count_every !== 'off' && late && uncounted(db, day) ? day : null;
}
/** Whether this person still has to count everything this week or month. */
export function countDue(db: Db, user: User): boolean {
  const settings = getSettings(db);
  const { count_every, count_by } = settings;
  if (count_every === 'off' || !can(user.role, 'stock.count') || !(count_by ? count_by === user.id : user.role === 'stock')) return false;
  return uncounted(db, countWindow(settings).day);
}

export function countRoutes(route: Route) {
  route('get', '/counts', 'counts.view', ({ db, user }) => ({
    rows: all(db, `SELECT c.*, u.name AS created_by_name, s.name AS submitted_by_name, d.name AS decided_by_name, (SELECT COUNT(*) FROM stock_count_lines WHERE count_id = c.id) AS lines, (SELECT COUNT(*) FROM stock_count_lines WHERE count_id = c.id AND counted IS NOT NULL) AS done
      FROM stock_counts c LEFT JOIN users u ON u.id = c.created_by LEFT JOIN users s ON s.id = c.submitted_by LEFT JOIN users d ON d.id = c.decided_by ORDER BY c.id DESC LIMIT 100`),
    due: countDue(db, user), every: getSettings(db).count_every,
  }));
  route('get', '/counts/:id', 'counts.view', ({ db, user, id }) => {
    const count = found(one(db, 'SELECT c.*, u.name AS created_by_name, s.name AS submitted_by_name, d.name AS decided_by_name FROM stock_counts c LEFT JOIN users u ON u.id = c.created_by LEFT JOIN users s ON s.id = c.submitted_by LEFT JOIN users d ON d.id = c.decided_by WHERE c.id = ?', id), 'This count');
    const manage = can(user.role, 'costs') && count.status !== 'open';
    return { count, lines: loadLines(db, id).map(({ unit_cost, system_qty, ...line }) => (manage && system_qty != null ? { ...line, system_qty, difference: round(line.counted + line.damaged - system_qty), loss: Math.round((system_qty - line.counted) * unit_cost) } : line)) };
  });
  route('post', '/counts', 'stock.count', ({ db, user, body }) => {
    const category = body.category ? String(body.category) : '';
    if (category && !(MATERIAL_CATEGORIES as readonly string[]).includes(category)) bad('Choose a valid {label}', { label: 'category' });
    const open = one(db, "SELECT number FROM stock_counts WHERE status IN ('open', 'submitted') AND (category = '' OR ? = '' OR category = ?)", category, category);
    if (open) bad('Finish count {number} first', { number: open.number });
    const materials = all(db, "SELECT id FROM materials WHERE active = 1 AND (? = '' OR category = ?)", category, category);
    if (!materials.length) bad('There is nothing to count here');
    const number = nextNumber(db, 'SC');
    const id = insert(db, 'stock_counts', { number, category, created_by: user.id, created_at: now(), updated_at: now() });
    for (const material of materials) insert(db, 'stock_count_lines', { count_id: id, material_id: material.id });
    log(db, user.id, `Started stock count ${number}`, `/counts/${id}`);
    return { id, number };
  });

  /** Saves what is filled in. With `submit`, every line has to be there and the count goes to the manager. */
  route('put', '/counts/:id', 'stock.count', ({ db, user, body, id }) => {
    const count = load(db, id);
    if (count.status !== 'open') bad('This count is already closed');
    if (body.updated_at !== count.updated_at) throw new HttpError(409, 'Someone else changed this while you were editing. Reload and make your change again.');
    const answers: Row[] = Array.isArray(body.lines) ? body.lines : [];
    for (const line of loadLines(db, id)) {
      const answer = answers.find((row) => row.id === line.id);
      if (answer) {
        const damaged = answer.damaged == null ? 0 : num(answer, 'damaged', 'Damaged', 0, 1e9);
        const note = text(answer, 'note', 'Note', { max: 300 });
        const counted = answer.counted == null ? null : num(answer, 'counted', 'Counted quantity', 0, 1e9);
        if (body.submit && damaged && !note) bad('Say what happened to the damaged {name}', { name: line.name });
        // Work goes on while somebody counts, so each line is compared with the stock at the moment it was written down.
        const same = counted === line.counted && damaged === line.damaged;
        const system_qty = counted == null ? null : same && line.system_qty != null ? line.system_qty : stockAgo(db, line.material_id, answer.ago == null ? 0 : num(answer, 'ago', 'Counted quantity', 0, 86400_000));
        update(db, 'stock_count_lines', line.id, { counted, damaged, note, system_qty });
        line.counted = counted;
        line.system_qty = system_qty;
      }
      if (body.submit) {
        if (line.counted == null) bad('Count {name} too. Enter 0 if there is none.', { name: line.name });
        if (line.system_qty == null) update(db, 'stock_count_lines', line.id, { system_qty: loadMaterial(db, line.material_id).quantity });
      }
    }
    update(db, 'stock_counts', id, { note: text(body, 'note', 'Note', { max: 500 }), updated_at: now(), ...(body.submit ? { status: 'submitted', submitted_by: user.id, submitted_at: now(), decision_note: '' } : {}) });
    if (body.submit) {
      log(db, user.id, `Finished stock count ${count.number}`, `/counts/${id}`);
      notify(db, user, 'count_done', { title: titled(count), link: `/counts/${id}`, ask: 'counts.accept' });
    }
    return { id };
  });
  route('post', '/counts/:id/decide', 'counts.accept', ({ db, user, body, id }) => {
    const count = load(db, id);
    if (count.status !== 'submitted') bad('This count is not waiting for a check');
    if (count.submitted_by === user.id && user.role !== 'owner') bad('Somebody else checks a count you made');
    if (body.approved !== true) {
      const reason = text(body, 'reason', 'Reason', { required: true, max: 300 });
      update(db, 'stock_counts', id, { status: 'open', decision_note: reason, updated_at: now() });
      // It is counted again, so it is compared with the stock at that time.
      run(db, 'UPDATE stock_count_lines SET system_qty = NULL WHERE count_id = ?', id);
      log(db, user.id, `Sent back stock count ${count.number}: ${reason}`, `/counts/${id}`);
      notify(db, user, 'count_returned', { title: titled(count), link: `/counts/${id}`, detail: reason, to: [count.submitted_by] });
      return { id };
    }
    let changed = 0;
    for (const line of loadLines(db, id)) {
      const adjust = round(line.counted + line.damaged - line.system_qty);
      const about = `Stock count ${count.number}${line.note ? `: ${line.note}` : ''}`;
      if (adjust) move(db, user, loadMaterial(db, line.material_id), 'adjust', adjust, { note: about });
      if (line.damaged) move(db, user, loadMaterial(db, line.material_id), 'waste', -line.damaged, { note: about });
      if (adjust || line.damaged) changed++;
    }
    update(db, 'stock_counts', id, { status: 'approved', decided_by: user.id, decided_at: now(), updated_at: now() });
    log(db, user.id, `Accepted stock count ${count.number}, ${quantity(changed)} materials changed`, `/counts/${id}`);
    notify(db, user, 'count_approved', { title: titled(count), link: `/counts/${id}`, detail: '', to: [count.submitted_by] });
    return { id, changed };
  });
  route('post', '/counts/:id/cancel', 'stock.count', ({ db, user, body, id }) => {
    const count = load(db, id);
    if (count.status !== 'open') bad('This count is already closed');
    const reason = text(body, 'reason', 'Reason', { required: true, max: 300 });
    update(db, 'stock_counts', id, { status: 'cancelled', decision_note: reason, updated_at: now() });
    log(db, user.id, `Cancelled stock count ${count.number}: ${reason}`, `/counts/${id}`);
    return { id };
  });
}
