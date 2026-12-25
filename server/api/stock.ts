import { usesMaterial, can, countWindow, EXPENSE_CATEGORIES, MATERIAL_CATEGORIES, money, PAYMENT_METHODS, quantity, todayInAddis, UNITS, type MoveType } from '../../shared/domain.ts';
import { search } from '../../shared/search.ts';
import { all, getSettings, insert, log, now, one, update, type Db, type Row } from '../db.ts';
import { amount, bad, choice, found, HttpError, num, rowId, text, type Route, type User } from '../http.ts';
import { notify } from '../notify.ts';
import { uncounted } from './counts.ts';
import { NOT_YET, ASK_EXTRA, loadJob, parseExpected } from './jobs.ts';

export const round = (value: number) => Math.round(value * 1000) / 1000;
const hideCost = <T extends Row>(row: T, user: User): T => {
  if (!can(user.role, 'costs')) for (const key of ['unit_cost', 'last_price', 'price', 'priced_at']) delete row[key];
  return row;
};
export const loadMaterial = (db: Db, id: number) => found(one(db, 'SELECT * FROM materials WHERE id = ?', id), 'This material');
const load = loadMaterial;
/** What the stock keeper is counting right now. The system's number is kept from them until the count is sent, so nobody can copy it. */
export function countingNow(db: Db, user: User): Set<number> {
  if (user.role !== 'stock') return new Set();
  // On the day of the count it is hidden from the first hour, also before the count is opened.
  const settings = getSettings(db);
  const { day, today } = countWindow(settings);
  if (settings.count_every !== 'off' && today && uncounted(db, day)) return new Set(all(db, 'SELECT id FROM materials').map((row) => row.id as number));
  return new Set(all(db, "SELECT l.material_id FROM stock_count_lines l JOIN stock_counts c ON c.id = l.count_id WHERE c.status = 'open'").map((row) => row.material_id as number));
}
export const NOT_ENOUGH = 'There is not enough {name} in stock';
/** Materials with their supplier's name, what is on order, and the last price paid. */
const LIST = `SELECT m.*, s.name AS supplier, COALESCE(o.qty, 0) AS on_order,
  (SELECT i.unit_price FROM purchase_items i JOIN purchases p ON p.id = i.purchase_id WHERE i.material_id = m.id AND i.unit_price > 0 AND p.cancelled_at IS NULL AND p.approval = 'ok' ORDER BY i.id DESC LIMIT 1) AS last_price
  FROM materials m LEFT JOIN suppliers s ON s.id = m.supplier_id LEFT JOIN on_order o ON o.material_id = m.id`;

/** The only place that changes a stock quantity, so the movement history always explains the balance. */
export function move(db: Db, user: User, material: Row, type: MoveType, change: number, extra: { unit_cost?: number; job_id?: number | null; purchase_id?: number; note?: string } = {}) {
  const balance = round(material.quantity + change);
  if (balance < 0 && countingNow(db, user).has(material.id)) bad(NOT_ENOUGH, { name: material.name });
  if (balance < 0) bad('Only {left} {unit} of {name} is in stock', { left: quantity(material.quantity), unit: material.unit, name: material.name });
  const cost = extra.unit_cost ?? material.unit_cost;
  // Received stock changes the average cost, and sending it back undoes that; everything else leaves at the current average.
  const average = type === 'in' && balance > 0 ? Math.max(0, Math.round((material.quantity * material.unit_cost + change * cost) / balance)) : material.unit_cost;
  update(db, 'materials', material.id, { quantity: balance, unit_cost: average });
  if (change < 0 && balance <= material.reorder_level && material.quantity > material.reorder_level) notify(db, user, 'stock_low', { title: material.name, link: `/stock/${material.id}`, detail: one(db, "SELECT 1 FROM stock_counts WHERE status = 'open'") ? '' : `${quantity(balance)} ${material.unit}` });
  return insert(db, 'stock_moves', {
    material_id: material.id, type, qty: round(change), balance, unit_cost: cost, job_id: extra.job_id ?? null, purchase_id: extra.purchase_id ?? null, note: extra.note ?? '', user_id: user.id, created_at: now(),
  });
}

const read = (body: Row) => ({
  name: text(body, 'name', 'Material name', { required: true, max: 160 }), category: choice(body, 'category', 'category', MATERIAL_CATEGORIES), unit: choice(body, 'unit', 'unit', UNITS),
  reorder_level: num(body, 'reorder_level', 'Reorder level', 0, 1e9), location: text(body, 'location', 'Location', { max: 120 }),
});
const readSupplier = (db: Db, body: Row) => {
  if (body.supplier_id == null) return null;
  return found(one(db, 'SELECT id FROM suppliers WHERE id = ?', rowId(body, 'supplier_id', 'supplier')), 'This supplier').id as number;
};
const sameName = (db: Db, name: string, exceptId = 0) => one(db, 'SELECT 1 FROM materials WHERE name = ? COLLATE NOCASE AND id <> ? AND active = 1', name, exceptId);

export function stockRoutes(route: Route) {
  route('get', '/materials', 'stock.view', ({ db, user, query }) => {
    const counting = countingNow(db, user);
    return {
    rows: search(all(db, `${LIST} WHERE m.active = ? AND 1 ${query.show === 'low' ? 'AND m.quantity <= m.reorder_level' : ''}
      ORDER BY m.category, m.name COLLATE NOCASE LIMIT 1000`, query.show === 'archived' ? 0 : 1), String(query.q ?? '').slice(0, 100), (row) => `${row.name} ${row.category} ${row.supplier ?? ''}`).filter((row) => query.show !== 'low' || !counting.has(row.id)).map((row) => hideCost(counting.has(row.id) ? { ...row, quantity: null } : row, user)),
    low: all(db, 'SELECT id FROM materials WHERE active = 1 AND quantity <= reorder_level').filter((row) => !counting.has(row.id)).length,
    value: can(user.role, 'costs') ? Math.round(one(db, 'SELECT COALESCE(SUM(quantity * unit_cost), 0) AS v FROM materials WHERE active = 1')!.v) : null,
    };
  });
  route('get', '/materials/:id', 'stock.view', ({ db, user, id }) => {
    const counting = countingNow(db, user).has(id);
    const material = found(one(db, `${LIST} WHERE m.id = ?`, id), 'This material');
    return {
    material: hideCost(counting ? { ...material, quantity: null } : material, user),
    // The movements add up to the number, so they wait too.
    moves: counting ? [] : all(db, `SELECT s.*, u.name AS user_name, j.number AS job_number, p.number AS purchase_number FROM stock_moves s LEFT JOIN users u ON u.id = s.user_id LEFT JOIN jobs j ON j.id = s.job_id LEFT JOIN purchases p ON p.id = s.purchase_id
      WHERE s.material_id = ? ORDER BY s.id DESC LIMIT 200`, id).map((row) => hideCost(row, user)),
    prices: can(user.role, 'costs') ? all(db, 'SELECT h.*, u.name AS user_name FROM material_prices h LEFT JOIN users u ON u.id = h.user_id WHERE h.material_id = ? ORDER BY h.id DESC LIMIT 100', id) : [],
    };
  });

  // The price used to work out what a job costs. It changes only here; purchases show what was paid beside it.
  route('post', '/materials/prices', 'admin', ({ db, user, body }) => {
    const rows: Row[] = Array.isArray(body.prices) ? body.prices : [];
    if (!rows.length || rows.length > 1000) bad('Change at least one price');
    const note = text(body, 'note', 'Note', { max: 200 });
    const changed = rows.flatMap((row) => {
      const material = load(db, rowId(row, 'id', 'material'));
      const price = amount(row, 'price', 'Price', 1);
      if (price === material.price) return [];
      update(db, 'materials', material.id, { price, priced_at: now() });
      insert(db, 'material_prices', { material_id: material.id, old_price: material.price, price, note, user_id: user.id, created_at: now() });
      log(db, user.id, `Changed the resource price of ${material.name} from ${money(material.price)} to ${money(price)} birr`, `/stock/${material.id}`);
      return [{ ...material, before: material.price, price } as Row];
    });
    // A long list becomes one notification.
    if (changed.length > 3) notify(db, user, 'prices_changed', { link: '/resources', vars: { n: changed.length }, detail: note });
    else for (const row of changed) notify(db, user, 'price_changed', { title: row.name, link: `/stock/${row.id}`, detail: `${money(row.before)} → ${money(row.price)}` });
    return { changed: changed.length };
  });

  route('post', '/materials', 'stock.manage', ({ db, user, body }) => {
    const values = read(body);
    if (sameName(db, values.name)) bad('{name} is already in the stock list', { name: values.name });
    const opening = num(body, 'opening', 'Quantity in stock', 0, 1e9);
    const id = insert(db, 'materials', { ...values, supplier_id: readSupplier(db, body), unit_cost: amount(body, 'unit_cost', 'Cost'), price: amount(body, 'unit_cost', 'Cost'), created_at: now() });
    if (opening) move(db, user, load(db, id), 'in', opening, { note: 'Opening stock' });
    log(db, user.id, `Added material ${values.name}`, `/stock/${id}`);
    notify(db, user, 'stock_new', { title: values.name, link: `/stock/${id}` });
    return { id };
  });
  route('put', '/materials/:id', 'stock.manage', ({ db, user, body, id }) => {
    const before = load(db, id);
    const values = read(body);
    if (sameName(db, values.name, id)) bad('{name} is already in the stock list', { name: values.name });
    if (values.unit !== before.unit && one(db, 'SELECT 1 FROM stock_moves WHERE material_id = ?', id)) bad('The unit cannot change after stock has moved. Add a new material instead.');
    const active = body.active === false ? 0 : 1;
    if (!active && before.quantity > 0) bad('Correct the count to zero before archiving this material');
    if (!active && one(db, 'SELECT 1 FROM on_order WHERE material_id = ? AND qty > 0', id)) bad('This material is on order. Receive it or cancel the purchase first.');
    update(db, 'materials', id, { ...values, supplier_id: readSupplier(db, body), active });
    log(db, user.id, `Edited material ${values.name}`, `/stock/${id}`);
    return { id };
  });

  route('post', '/materials/:id/receive', 'stock.receive', ({ db, user, body, id }) => {
    const material = load(db, id);
    const qty = num(body, 'qty', 'Quantity', 0.001, 1e9);
    const total = body.total_cost == null ? null : amount(body, 'total_cost', 'Total cost');
    move(db, user, material, 'in', qty, { unit_cost: total == null ? undefined : Math.round(total / qty), note: text(body, 'note', 'Note', { max: 300 }) });
    if (body.record_expense && total) {
      if (!can(user.role, 'expenses')) throw new HttpError(403, 'Your account cannot do this');
      insert(db, 'expenses', {
        spent_on: todayInAddis(), category: EXPENSE_CATEGORIES[0], description: `${material.name}, ${quantity(qty)} ${material.unit}`, amount: total,
        method: choice(body, 'method', 'payment method', PAYMENT_METHODS), user_id: user.id, created_at: now(),
      });
    }
    log(db, user.id, `Received ${quantity(qty)} ${material.unit} of ${material.name}${total ? ` for ${money(total)} birr` : ''}`, `/stock/${id}`);
    notify(db, user, 'stock_in', { title: material.name, link: `/stock/${id}`, detail: `${quantity(qty)} ${material.unit}` });
    return { id };
  });

  route('post', '/materials/:id/use', 'stock.use', ({ db, user, body, id }) => {
    const material = load(db, id);
    const type = choice(body, 'type', 'type', ['use', 'waste', 'return'] as const);
    const qty = num(body, 'qty', 'Quantity', 0.001, 1e9);
    const job_id = body.job_id == null ? null : rowId(body, 'job_id', 'job');
    const job = job_id ? loadJob(db, job_id) : null;
    if (job && !usesMaterial(job.stage)) bad(NOT_YET);
    if (type === 'return') {
      if (!job) bad('Choose the job this material came back from');
      const used = -(one(db, "SELECT COALESCE(SUM(qty), 0) AS n FROM stock_moves WHERE material_id = ? AND job_id = ? AND type IN ('use', 'return')", id, job_id)!.n);
      if (qty > round(used)) bad('This job only used {used} {unit}', { used: quantity(used), unit: material.unit });
    }
    // Material outside the plan says what it was for, so the job explains itself later.
    const unplanned = type === 'use' && job && !parseExpected(job.expected_materials).some((row) => row.material_id === id);
    const note = text(body, 'note', type === 'waste' ? 'What happened' : unplanned ? 'What it was for' : 'Note', { max: 300, required: type === 'waste' || Boolean(unplanned) });
    if (job && type !== 'return' && !can(user.role, 'extra.approve')) {
      const planned = parseExpected(job.expected_materials).filter((row) => row.material_id === id).reduce((sum, row) => sum + row.qty, 0);
      const used = -(one(db, 'SELECT COALESCE(SUM(qty), 0) AS n FROM stock_moves WHERE material_id = ? AND job_id = ?', id, job_id)!.n);
      // A job without a plan takes what it needs. Wasted paper on a job is always a reprint.
      if (type === 'waste' || (planned && round(used + qty) > planned)) throw new HttpError(409, ASK_EXTRA, { code: 'extra' });
    }
    const moved = move(db, user, material, type, type === 'return' ? qty : -qty, { job_id, note });
    // Written down here instead of ticked: the planned line is done once all of it was taken.
    if (job && type === 'use') {
      const plan = parseExpected(job.expected_materials);
      const line = plan.find((row) => row.material_id === id && !row.done);
      const used = -(one(db, "SELECT COALESCE(SUM(qty), 0) AS n FROM stock_moves WHERE material_id = ? AND job_id = ? AND type IN ('use', 'return')", id, job_id)!.n);
      if (line && round(used) >= line.qty) {
        Object.assign(line, { done: true, move_id: moved, qty: line.qty || qty });
        update(db, 'jobs', job.id, { expected_materials: JSON.stringify(plan) });
      }
    }
    if (type === 'waste') notify(db, user, 'stock_damaged', { title: material.name, link: `/stock/${id}`, detail: `${quantity(qty)} ${material.unit}: ${note}`, ask: 'stock.manage' });
    const verb = { use: 'Used', waste: 'Wasted', return: 'Returned' }[type];
    log(db, user.id, `${verb} ${quantity(qty)} ${material.unit} of ${material.name}${job ? ` on job ${job.number}` : ''}${type === 'waste' ? `: ${note}` : ''}`, job ? `/jobs/${job.id}` : `/stock/${id}`);
    return { id };
  });

  route('post', '/materials/:id/count', 'stock.manage', ({ db, user, body, id }) => {
    const material = load(db, id);
    const counted = num(body, 'counted', 'Counted quantity', 0, 1e9);
    const change = round(counted - material.quantity);
    if (!change) return { id, change };
    move(db, user, material, 'adjust', change, { note: text(body, 'note', 'Reason', { required: true, max: 300 }) });
    log(db, user.id, `Corrected ${material.name} from ${quantity(material.quantity)} to ${quantity(counted)} ${material.unit}`, `/stock/${id}`);
    notify(db, user, 'stock_count', { title: material.name, link: `/stock/${id}`, detail: `${quantity(material.quantity)} → ${quantity(counted)} ${material.unit}` });
    return { id, change };
  });

  route('post', '/import/materials', 'stock.manage', ({ db, user, body }) => {
    const rows: Row[] = Array.isArray(body.rows) ? body.rows : [];
    if (!rows.length || rows.length > 5000) bad('Import between 1 and 5,000 rows at a time');
    let added = 0;
    const skipped: { row: number; reason: string }[] = [];
    rows.forEach((row, index) => {
      try {
        const clean = { ...row, category: (MATERIAL_CATEGORIES as readonly string[]).includes(row.category) ? row.category : 'Other', unit: (UNITS as readonly string[]).includes(row.unit) ? row.unit : 'pcs' };
        const values = read(clean);
        if (sameName(db, values.name)) { skipped.push({ row: index + 2, reason: 'Already in the stock list' }); return; }
        const opening = num(clean, 'opening', 'Quantity in stock', 0, 1e9);
        const unit_cost = amount(clean, 'unit_cost', 'Cost');
        const supplier = text(clean, 'supplier', 'Supplier', { max: 160 });
        const known = supplier && one(db, 'SELECT id FROM suppliers WHERE name = ? COLLATE NOCASE', supplier);
        const supplier_id = !supplier ? null : known ? known.id : insert(db, 'suppliers', { name: supplier, created_at: now(), created_by: user.id });
        const id = insert(db, 'materials', { ...values, supplier_id, unit_cost, price: unit_cost, created_at: now() });
        if (opening) move(db, user, load(db, id), 'in', opening, { note: 'Opening stock (import)' });
        added++;
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        skipped.push({ row: index + 2, reason: error.message.replace('{label}', error.details.vars?.label ?? '') });
      }
    });
    log(db, user.id, `Imported ${added} materials`, '/stock');
    return { added, skipped };
  });
}
