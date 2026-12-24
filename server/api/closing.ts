// The end of the day: what the records say came in and went out, against the cash in the drawer and the bank or wallet statement.
// Each payment and expense is counted in exactly one closing. One that is written down late, or voided later, falls in the next.
import { formatDate, money, PAYMENT_METHODS, STAGES, todayInAddis } from '../../shared/domain.ts';
import { all, insert, log, now, one, run, type Db, type Row } from '../db.ts';
import { amount, bad, day as readDay, text, type Route } from '../http.ts';
import { notify } from '../notify.ts';

const TABLES = [['payments', 'paid_on', 1], ['expenses', 'spent_on', -1]] as const;
/** Fresh records add to the day; records voided after they were counted come off again. */
const FRESH = (date: string) => `closing_id IS NULL AND voided_at IS NULL AND ${date} <= ?`;
const UNDONE = 'closing_id IS NOT NULL AND voided_at IS NOT NULL AND void_closing_id IS NULL';
const latest = (db: Db, before?: string) => one(db, `SELECT * FROM closings ${before ? 'WHERE day < ?' : ''} ORDER BY day DESC LIMIT 1`, ...(before ? [before] : []));

/** The oldest day before today with money that nobody has checked. */
export function unclosedDay(db: Db, today: string): string | null {
  const first = one(db, `SELECT MIN(day) AS day FROM (${TABLES.map(([table, date]) => `SELECT MIN(${date}) AS day FROM ${table} WHERE closing_id IS NULL AND voided_at IS NULL AND ${date} < ?`).join(' UNION ALL ')})`, today, today)!.day as string | null;
  if (!first) return null;
  const last = latest(db)?.day as string | undefined;
  // A late record of a closed day belongs to the first day after it.
  return last && first <= last ? (last < today ? one(db, "SELECT date(?, '+1 day') AS day", last)!.day : null) : first;
}

/** Cash carried to the bank after a closing comes in on the next bank statement. It is not new income. */
const BANK = 'Bank transfer';
const carried = (closing: Row | undefined) => (closing ? ((JSON.parse(closing.lines) as Row[]).find((line) => line.method === 'Cash')?.banked ?? 0) as number : 0);
function expected(db: Db, day: string, opening: number, moved: number) {
  return PAYMENT_METHODS.map((method) => {
    const sums = TABLES.map(([table, date]) => one(db, `SELECT COALESCE((SELECT SUM(amount) FROM ${table} WHERE method = ? AND ${FRESH(date)}), 0) - COALESCE((SELECT SUM(amount) FROM ${table} WHERE method = ? AND ${UNDONE}), 0) AS n`, method, day, method)!.n as number);
    const start = method === 'Cash' ? opening : 0;
    const deposit = method === BANK ? moved : 0;
    return { method, opening: start, in: sums[0], out: sums[1], moved: deposit, expected: start + sums[0] - sums[1] + deposit };
  }).filter((line) => line.method === 'Cash' || line.in || line.out || line.moved);
}
const left = (closing: Row | undefined) => { const cash = closing && (JSON.parse(closing.lines) as Row[]).find((line) => line.method === 'Cash'); return cash ? (cash.counted as number) - (cash.banked as number) : null; };
const release = (db: Db, id: number) => { for (const [table] of TABLES) { run(db, `UPDATE ${table} SET void_closing_id = NULL WHERE void_closing_id = ?`, id); run(db, `UPDATE ${table} SET closing_id = NULL WHERE closing_id = ?`, id); } };

export function closingRoutes(route: Route) {
  route('get', '/closings', 'closing', ({ db, query }) => {
    const today = todayInAddis();
    const last = latest(db);
    const day = query.day ? readDay(query, 'day', 'Date') : (unclosedDay(db, today) ?? today);
    const saved = one(db, 'SELECT k.*, u.name AS user_name FROM closings k LEFT JOIN users u ON u.id = k.user_id WHERE k.day = ?', day);
    const before = latest(db, day);
    const opening = left(before);
    return {
      day, today, first: !before, opening: opening ?? 0,
      closing: saved ? { ...saved, lines: JSON.parse(saved.lines) } : null,
      // Only the newest closing can be done again, because the next one starts from it.
      can_redo: Boolean(saved && saved.id === last?.id), blocked: Boolean(!saved && last && day < last.day) || day > today,
      lines: saved ? [] : expected(db, day, opening ?? 0, carried(before)),
      waiting: all(db, 'SELECT p.id, p.number, p.amount, p.method, c.name AS customer_name FROM payments p JOIN jobs j ON j.id = p.job_id JOIN customers c ON c.id = j.customer_id WHERE p.confirmed_at IS NULL AND p.voided_at IS NULL AND p.paid_on <= ? ORDER BY p.id', day),
      rows: all(db, 'SELECT k.id, k.day, k.lines, k.difference, k.note, u.name AS user_name FROM closings k LEFT JOIN users u ON u.id = k.user_id ORDER BY k.day DESC LIMIT 60').map((row) => ({ ...row, lines: JSON.parse(row.lines) })),
    };
  });

  route('post', '/closings', 'closing', ({ db, user, body }) => {
    const day = readDay(body, 'day', 'Date');
    if (day > todayInAddis()) bad('This day has not come yet');
    const last = latest(db);
    if (last && day <= last.day) bad('This day is already closed');
    if (one(db, 'SELECT 1 FROM payments WHERE confirmed_at IS NULL AND voided_at IS NULL AND paid_on <= ?', day)) bad('Confirm or void the payments of this day first');
    const opening = last ? left(last)! : amount(body, 'opening', 'Cash at the start');
    const answers: Row[] = Array.isArray(body.lines) ? body.lines : [];
    const lines = expected(db, day, opening, carried(last)).map((line) => {
      const answer = answers.find((row) => row.method === line.method) ?? bad('Enter what you counted for {method}', { method: line.method });
      // A wallet or bank can end a day lower than it started; a cash drawer cannot.
      const counted = amount(answer, 'counted', 'Counted', line.method === 'Cash' ? 0 : -1e12);
      const banked = line.method === 'Cash' && answer.banked != null ? amount(answer, 'banked', 'Taken to the bank') : 0;
      if (line.method === 'Cash' && banked > counted) bad('More was taken to the bank than was in the drawer');
      const difference = counted - line.expected;
      return { ...line, counted, banked, difference, reason: text(answer, 'reason', 'Reason for the difference', { max: 300, required: difference !== 0 }) };
    });
    const difference = lines.reduce((sum, line) => sum + line.difference, 0);
    const id = insert(db, 'closings', { day, lines: JSON.stringify(lines), difference, note: text(body, 'note', 'Note', { max: 500 }), user_id: user.id, created_at: now() });
    for (const [table, date] of TABLES) {
      run(db, `UPDATE ${table} SET void_closing_id = ? WHERE ${UNDONE}`, id);
      run(db, `UPDATE ${table} SET closing_id = ? WHERE ${FRESH(date)}`, id, day);
    }
    const off = lines.some((line) => line.difference);
    log(db, user.id, `Closed ${day}${off ? `, difference ${money(difference)} birr` : ', no difference'}`, `/closing?day=${day}`);
    notify(db, user, 'day_closed', { title: formatDate(day), link: '/closing', detail: off ? `${money(difference)} birr` : '' });
    return { id, difference };
  });
  route('post', '/closings/:id/redo', 'closing', ({ db, user, body, id }) => {
    const last = latest(db);
    if (!last || last.id !== id) bad('Only the last closed day can be opened again');
    const reason = text(body, 'reason', 'Reason', { required: true, max: 300 });
    release(db, id);
    run(db, 'DELETE FROM closings WHERE id = ?', id);
    log(db, user.id, `Opened ${last!.day} again to close it once more: ${reason}`, `/closing?day=${last!.day}`);
    return { day: last!.day };
  });

  // ---------------------------------------------------------------- one day on one page
  route('get', '/day', 'reports', ({ db, query }) => {
    const day = query.day ? readDay(query, 'day', 'Date') : todayInAddis();
    const on = (column: string) => `date(${column}, '+3 hours') = ?`;
    const sum = (sql: string, ...args: any[]) => one(db, sql, ...args)!;
    const closing = one(db, 'SELECT k.difference, k.lines, u.name AS user_name FROM closings k LEFT JOIN users u ON u.id = k.user_id WHERE k.day = ?', day);
    return {
      day,
      opportunities: sum(`SELECT COUNT(*) AS n FROM opportunities WHERE ${on('created_at')}`, day).n,
      proformas: sum(`SELECT COALESCE(SUM(${on('sent_at')}), 0) AS sent, COALESCE(SUM(status = 'accepted' AND ${on('decided_at')}), 0) AS accepted, COALESCE(SUM(status = 'declined' AND ${on('decided_at')}), 0) AS declined FROM proformas`, day, day, day),
      opened: all(db, `SELECT j.id, j.number, j.title, j.total, c.name AS customer_name FROM jobs j JOIN customers c ON c.id = j.customer_id WHERE j.cancelled_at IS NULL AND ${on('j.created_at')} ORDER BY j.id`, day),
      delivered: all(db, `SELECT j.id, j.number, j.title, m.balance, c.name AS customer_name FROM jobs j JOIN customers c ON c.id = j.customer_id JOIN job_money m ON m.job_id = j.id WHERE j.cancelled_at IS NULL AND ${on('j.delivered_at')} ORDER BY j.id`, day),
      moved: STAGES.map((stage) => ({ stage, n: sum(`SELECT COUNT(DISTINCT job_id) AS n FROM job_events WHERE to_stage = ? AND from_stage IS NOT NULL AND ${on('created_at')}`, stage, day).n })),
      received: all(db, 'SELECT method AS name, SUM(amount) AS amount, SUM(confirmed_at IS NULL) AS waiting FROM payments WHERE voided_at IS NULL AND paid_on = ? GROUP BY method ORDER BY 2 DESC', day),
      expenses: all(db, 'SELECT id, description, category, method, amount, with_vat, vat, receipt_no, purchase_id FROM expenses WHERE voided_at IS NULL AND spent_on = ? ORDER BY id', day),
      purchases: all(db, `SELECT p.id, p.number, p.subtotal, p.vat, p.total, p.vat_rate, p.invoice_no, x.status, s.name AS supplier_name FROM purchases p JOIN suppliers s ON s.id = p.supplier_id JOIN purchase_state x ON x.purchase_id = p.id WHERE p.cancelled_at IS NULL AND p.ordered_on = ? ORDER BY p.id`, day),
      material: all(db, `SELECT a.id, a.name, a.unit, -SUM(CASE WHEN s.type IN ('use', 'return') THEN s.qty ELSE 0 END) AS used, -SUM(CASE WHEN s.type = 'waste' THEN s.qty ELSE 0 END) AS wasted, ROUND(-SUM(s.qty * s.unit_cost)) AS cost
        FROM stock_moves s JOIN materials a ON a.id = s.material_id WHERE s.type IN ('use', 'waste', 'return') AND ${on('s.created_at')} GROUP BY a.id ORDER BY cost DESC`, day),
      reprints: all(db, `SELECT r.id, r.job_id, r.qty, r.reason, r.kind, r.status, j.number, a.name, a.unit, u.name AS user_name FROM material_requests r JOIN jobs j ON j.id = r.job_id JOIN materials a ON a.id = r.material_id LEFT JOIN users u ON u.id = r.created_by WHERE ${on('r.created_at')} ORDER BY r.id`, day),
      closing: closing ? { ...closing, lines: JSON.parse(closing.lines) } : null,
    };
  });
}
