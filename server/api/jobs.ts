import { can, depositNeeded, DESIGN_BY, money, STAGE_LABEL, STAGES, type DesignBy, type ExpectedMaterial, type Stage } from '../../shared/domain.ts';
import { all, getSettings, insert, log, nextNumber, now, one, run, update, type Db, type Row } from '../db.ts';
import { bad, choice, day, found, HttpError, like, num, rowId, text, type Route, type User } from '../http.ts';
import { notify } from '../notify.ts';
import { customerFor } from './customers.ts';
import { loadItems, offList, priceFields, readItems, refuseStale, resolveExpectedMaterials, saveItems } from './proformas.ts';
import { loadMaterial, move as stockMove } from './stock.ts';

const MONEY_KEYS = ['subtotal', 'discount', 'vat_rate', 'vat', 'total', 'paid', 'balance', 'unit_price', 'line_total', 'unit_cost', 'deposit_needed'];
/** Workshop staff see the work, never the prices. */
export function hideMoney<T extends Row>(row: T, user: User): T {
  if (can(user.role, 'money.view')) return row;
  return Object.fromEntries(Object.entries(row).filter(([key]) => !MONEY_KEYS.includes(key))) as T;
}
export const JOB_LIST = `SELECT j.id, j.number, j.title, j.stage, j.urgent, j.due_date, j.assigned_to, u.name AS assignee, j.customer_id, c.name AS customer_name,
    j.design_by, j.deposit_override_by, j.total, m.paid, m.balance, j.stage_since, j.created_at, j.delivered_at, j.cancelled_at
  FROM jobs j JOIN customers c ON c.id = j.customer_id JOIN job_money m ON m.job_id = j.id LEFT JOIN users u ON u.id = j.assigned_to`;

export const loadJob = (db: Db, id: number) => found(one(db, 'SELECT * FROM jobs WHERE id = ?', id), 'This job');
const parseExpected = (raw: unknown): ExpectedMaterial[] => {
  try { const parsed = JSON.parse(String(raw ?? '[]')); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
};
const watch = (db: Db, jobId: number, userId: number | null | undefined) => {
  if (userId) run(db, 'INSERT OR IGNORE INTO job_watchers (job_id, user_id) VALUES (?, ?)', jobId, userId);
};
const watchersOf = (db: Db, jobId: number) => all(db, 'SELECT user_id FROM job_watchers WHERE job_id = ?', jobId).map((r) => r.user_id as number);

function checkDepositGate(db: Db, user: User, job: Row, body: Row, verb: 'design' | 'move') {
  if (job.design_by !== 'gp' || job.deposit_override_by) return;
  const pct = getSettings(db).deposit_percent;
  if (pct <= 0) return;
  const moneyRow = one(db, 'SELECT paid, total FROM job_money m JOIN jobs j ON j.id = m.job_id WHERE m.job_id = ?', job.id)!;
  const needed = depositNeeded(moneyRow.total, pct);
  if (moneyRow.paid >= needed) return;
  if (body.deposit_override && can(user.role, 'prices.set')) {
    const reason = text(body, 'deposit_reason', 'Reason', { required: true, max: 300 });
    update(db, 'jobs', job.id, { deposit_override_by: user.id, deposit_override_reason: reason, updated_at: now() });
    insert(db, 'job_events', { job_id: job.id, note: `Started without ${pct}% deposit: ${reason}`, user_id: user.id, created_at: now() });
    log(db, user.id, `Allowed job ${job.number} without ${pct}% deposit: ${reason}`, `/jobs/${job.id}`);
    notify(db, user, 'job_deposit_override', { title: job.title, link: `/jobs/${job.id}`, detail: reason, to: [...watchersOf(db, job.id), job.created_by] });
    return;
  }
  const msg = can(user.role, 'money.view')
    ? `Collect the ${pct}% advance payment (${money(needed)} birr) before starting design`
    : `Waiting for the ${pct}% advance payment before design can move ahead. Ask sales or the admin.`;
  throw new HttpError(409, msg, { code: verb === 'design' ? 'deposit' : 'deposit', vars: { pct, needed: money(needed) } });
}

function readDetails(db: Db, body: Row) {
  const assigned_to = body.assigned_to == null ? null : rowId(body, 'assigned_to', 'staff member');
  if (assigned_to && !one(db, 'SELECT 1 FROM users WHERE id = ?', assigned_to)) bad('Choose a valid {label}', { label: 'staff member' });
  const rawDesign = String(body.design_by ?? 'none');
  const design_by: DesignBy = (DESIGN_BY as readonly string[]).includes(rawDesign) ? (rawDesign as DesignBy) : 'none';
  return {
    title: text(body, 'title', 'Job title', { required: true, max: 200 }), due_date: day(body, 'due_date', 'Due date'), urgent: body.urgent ? 1 : 0, assigned_to,
    instructions: text(body, 'instructions', 'Instructions', { max: 4000 }), artwork: text(body, 'artwork', 'Artwork location', { max: 500 }),
    design_by, artwork_received: body.artwork_received ? 1 : 0,
  };
}

/** A walk-in customer is standing at the counter, so other prices do not stop a job. The people who set prices are told. */
function reportPrices(db: Db, user: User, id: number, title: string, number: string, special: boolean) {
  if (special && !can(user.role, 'prices.set')) notify(db, user, 'job_price', { title, link: `/jobs/${id}`, detail: number, ask: 'prices.set', only: true });
}
function announceAssigned(db: Db, user: User, id: number, title: string, number: string, assigned_to: number | null) {
  if (assigned_to) notify(db, user, 'job_assigned', { title, link: `/jobs/${id}`, detail: number, to: [assigned_to], only: true });
}

export function jobRoutes(route: Route) {
  route('get', '/jobs', 'jobs.view', ({ db, user, query }) => {
    const shows: Record<string, string> = {
      open: "j.cancelled_at IS NULL AND j.stage <> 'delivered'", delivered: "j.cancelled_at IS NULL AND j.stage = 'delivered'", cancelled: 'j.cancelled_at IS NOT NULL',
    };
    const where = `WHERE ${shows[query.show] ?? shows.open} AND (j.number LIKE ? ESCAPE '\\' OR j.title LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')
      ${query.mine ? 'AND j.assigned_to = ?' : ''}`;
    const args = [like(query.q), like(query.q), like(query.q), ...(query.mine ? [user.id] : [])];
    const order = query.show === 'delivered' ? 'j.delivered_at DESC' : query.show === 'cancelled' ? 'j.cancelled_at DESC' : 'j.urgent DESC, j.due_date, j.id';
    const pct = getSettings(db).deposit_percent;
    return {
      rows: all(db, `${JOB_LIST} ${where} ORDER BY ${order} LIMIT 400`, ...args).map((row) => hideMoney({ ...row, deposit_needed: depositNeeded(row.total, pct), deposit_met: row.paid >= depositNeeded(row.total, pct) || Boolean(row.deposit_override_by) || pct <= 0 }, user)),
      count: one(db, `SELECT COUNT(*) AS n FROM jobs j JOIN customers c ON c.id = j.customer_id ${where}`, ...args)!.n,
    };
  });

  route('get', '/jobs/:id', 'jobs.view', ({ db, user, id }) => {
    const job = found(one(db, `SELECT j.*, c.name AS customer_name, c.contact_person, c.phone AS customer_phone, u.name AS assignee, m.paid, m.balance, p.number AS proforma_number, o.name AS deposit_override_name
      FROM jobs j JOIN customers c ON c.id = j.customer_id JOIN job_money m ON m.job_id = j.id LEFT JOIN users u ON u.id = j.assigned_to
      LEFT JOIN proformas p ON p.id = j.proforma_id LEFT JOIN users o ON o.id = j.deposit_override_by WHERE j.id = ?`, id), 'This job');
    if (!can(user.role, 'customers.view')) { delete job.customer_phone; delete job.contact_person; }
    const pct = getSettings(db).deposit_percent;
    const needed = depositNeeded(job.total, pct);
    job.deposit_needed = needed;
    job.deposit_percent = pct;
    job.deposit_met = job.paid >= needed || Boolean(job.deposit_override_by) || pct <= 0;
    const materials = all(db, `SELECT s.material_id, a.name, a.unit, -SUM(s.qty) AS used, -SUM(CASE WHEN s.type = 'waste' THEN s.qty ELSE 0 END) AS wasted, ROUND(-SUM(s.qty * s.unit_cost)) AS cost
      FROM stock_moves s JOIN materials a ON a.id = s.material_id WHERE s.job_id = ? GROUP BY s.material_id ORDER BY a.name`, id);
    if (!can(user.role, 'costs')) for (const row of materials) delete row.cost;
    const watching = Boolean(one(db, 'SELECT 1 FROM job_watchers WHERE job_id = ? AND user_id = ?', id, user.id));
    const watchers = all(db, 'SELECT u.id, u.name FROM job_watchers w JOIN users u ON u.id = w.user_id WHERE w.job_id = ? ORDER BY u.name', id);
    return {
      job: hideMoney(job, user),
      items: loadItems(db, 'job_id', id).map((row) => hideMoney(row, user)),
      events: all(db, 'SELECT e.*, u.name AS user_name FROM job_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.job_id = ? ORDER BY e.id DESC', id),
      payments: can(user.role, 'money.view') ? all(db, 'SELECT p.*, u.name AS user_name FROM payments p LEFT JOIN users u ON u.id = p.user_id WHERE p.job_id = ? ORDER BY p.id DESC', id) : [],
      materials,
      expected_materials: parseExpected(job.expected_materials),
      watching,
      watchers,
    };
  });

  route('post', '/jobs', 'jobs.edit', ({ db, user, body }) => {
    const customer_id = customerFor(db, user, body);
    const details = readDetails(db, body);
    const items = readItems(body);
    const prices = priceFields(body, items);
    const design_by: DesignBy = details.design_by !== 'none' ? details.design_by : items.some((i) => i.design_by === 'gp') ? 'gp' : items.some((i) => i.design_by === 'client') ? 'client' : 'none';
    const expected = resolveExpectedMaterials(db, items);
    const number = nextNumber(db, 'JO');
    const at = now();
    const id = insert(db, 'jobs', { ...details, design_by, expected_materials: JSON.stringify(expected), ...prices, number, customer_id, created_by: user.id, created_at: at, updated_at: at, stage_since: at });
    saveItems(db, 'job_id', id, items);
    watch(db, id, user.id);
    watch(db, id, details.assigned_to);
    insert(db, 'job_events', { job_id: id, to_stage: 'design', user_id: user.id, created_at: at });
    log(db, user.id, `Opened job ${number} for ${money(prices.total)} birr`, `/jobs/${id}`);
    notify(db, user, 'job_new', { title: details.title, link: `/jobs/${id}`, detail: number, skip: [details.assigned_to ?? 0] });
    announceAssigned(db, user, id, details.title, number, details.assigned_to);
    reportPrices(db, user, id, details.title, number, offList(db, items).length > 0 || prices.discount > 0);
    return { id, number };
  });

  route('put', '/jobs/:id', 'jobs.edit', ({ db, user, body, id }) => {
    const job = loadJob(db, id);
    if (job.cancelled_at) bad('This job is cancelled. Restore it first.');
    refuseStale(job, body);
    const details = readDetails(db, body);
    const items = readItems(body);
    const prices = priceFields(body, items);
    const paid = one(db, 'SELECT paid FROM job_money WHERE job_id = ?', id)!.paid;
    if (prices.total < paid) bad('The customer has already paid {paid} birr, so the total cannot be lower than that', { paid: money(paid) });
    const design_by: DesignBy = details.design_by !== 'none' ? details.design_by : items.some((i) => i.design_by === 'gp') ? 'gp' : items.some((i) => i.design_by === 'client') ? 'client' : 'none';
    const currentExpected = parseExpected(job.expected_materials);
    const expected = currentExpected.length ? currentExpected : resolveExpectedMaterials(db, items);
    update(db, 'jobs', id, { ...details, design_by, expected_materials: JSON.stringify(expected), ...prices, updated_at: now() });
    saveItems(db, 'job_id', id, items);
    watch(db, id, details.assigned_to);
    if (prices.total !== job.total) {
      insert(db, 'job_events', { job_id: id, note: 'Items or price changed', user_id: user.id, created_at: now() });
      log(db, user.id, `Changed job ${job.number} from ${money(job.total)} to ${money(prices.total)} birr`, `/jobs/${id}`);
      reportPrices(db, user, id, details.title, job.number, offList(db, items).length > 0 || prices.discount > 0);
    } else log(db, user.id, `Edited job ${job.number}`, `/jobs/${id}`);
    const newPerson = details.assigned_to !== job.assigned_to ? details.assigned_to : null;
    notify(db, user, 'job_changed', { title: details.title, link: `/jobs/${id}`, detail: job.number, to: [...watchersOf(db, id), details.assigned_to], skip: [newPerson ?? 0] });
    announceAssigned(db, user, id, details.title, job.number, newPerson);
    return { id };
  });

  route('post', '/jobs/:id/stage', 'jobs.move', ({ db, user, body, id }) => {
    const job = loadJob(db, id);
    const to = choice(body, 'stage', 'stage', STAGES);
    if (job.cancelled_at) bad('This job is cancelled. Restore it first.');
    if (body.from && body.from !== job.stage) throw new HttpError(409, 'This job has already moved to {stage}', { vars: { stage: STAGE_LABEL[job.stage as Stage] } });
    if (to === job.stage) return { id };
    if (job.stage === 'delivered' && !can(user.role, 'jobs.edit')) bad('Only the admin, sales manager or front desk can reopen a delivered job');
    // GP design jobs require 50% advance payment before leaving the Design stage (unless overridden by admin/manager).
    if (job.stage === 'design' && STAGES.indexOf(to) > 0) checkDepositGate(db, user, job, body, 'move');
    const balance = one(db, 'SELECT balance FROM job_money WHERE job_id = ?', id)!.balance;
    if (to === 'delivered' && balance > 0) {
      if (!can(user.role, 'money.view')) bad('This job is not fully paid. Ask the front desk before handing it over.');
      if (!body.allow_unpaid) throw new HttpError(409, 'The customer still owes {balance} birr on this job', { code: 'unpaid', vars: { balance: money(balance) } });
    }
    const at = now();
    update(db, 'jobs', id, { stage: to, stage_since: at, updated_at: at, delivered_at: to === 'delivered' ? at : null });
    insert(db, 'job_events', { job_id: id, from_stage: job.stage, to_stage: to, note: text(body, 'note', 'Note', { max: 1000 }), user_id: user.id, created_at: at });
    log(db, user.id, `Moved job ${job.number} to ${STAGE_LABEL[to]}${to === 'delivered' && balance > 0 ? ` with ${money(balance)} birr unpaid` : ''}`, `/jobs/${id}`);
    watch(db, id, user.id);
    // Notify everyone watching/involved in the job (creator, assignee, commenters, mentions) in real time.
    const recipients = [...new Set([...watchersOf(db, id), ...(to === 'approval' || to === 'ready' ? [job.created_by] : []), job.assigned_to])];
    notify(db, user, 'job_moved', { title: job.title, link: `/jobs/${id}`, vars: { stage: STAGE_LABEL[to] }, detail: job.number, to: recipients });
    return { id };
  });

  route('post', '/jobs/:id/send-design', 'jobs.move', ({ db, user, body, id }) => {
    const job = loadJob(db, id);
    if (job.cancelled_at) bad('This job is cancelled. Restore it first.');
    checkDepositGate(db, user, job, body, 'design');
    const assigned_to = body.assigned_to == null ? job.assigned_to : rowId(body, 'assigned_to', 'staff member');
    const staff = assigned_to ? found(one(db, 'SELECT id, name FROM users WHERE id = ? AND active = 1', assigned_to), 'This staff member') : null;
    update(db, 'jobs', id, { assigned_to: staff?.id ?? null, stage: 'design', updated_at: now() });
    watch(db, id, staff?.id);
    insert(db, 'job_events', { job_id: id, note: staff ? `Sent to design (${staff.name})` : 'Sent to design', user_id: user.id, created_at: now() });
    log(db, user.id, `Sent job ${job.number} to design${staff ? ` (${staff.name})` : ''}`, `/jobs/${id}`);
    notify(db, user, 'job_sent_design', { title: job.title, link: `/jobs/${id}`, detail: job.number, to: [...watchersOf(db, id), staff?.id] });
    return { id };
  });

  route('post', '/jobs/:id/artwork', 'jobs.move', ({ db, user, body, id }) => {
    loadJob(db, id);
    const received = body.received ? 1 : 0;
    update(db, 'jobs', id, { artwork_received: received, updated_at: now() });
    insert(db, 'job_events', { job_id: id, note: received ? 'Client artwork received' : 'Waiting for client artwork', user_id: user.id, created_at: now() });
    return { id, artwork_received: received };
  });

  route('post', '/jobs/:id/watch', 'jobs.view', ({ db, user, body, id }) => {
    loadJob(db, id);
    const following = body.watching === true;
    if (following) watch(db, id, user.id);
    else run(db, 'DELETE FROM job_watchers WHERE job_id = ? AND user_id = ?', id, user.id);
    return { watching: following };
  });

  // One-tap check-off on expected materials for production: logs stock deduction when checked with a linked material.
  route('post', '/jobs/:id/materials/check', 'stock.use', ({ db, user, body, id }) => {
    const job = loadJob(db, id);
    if (job.cancelled_at) bad('This job is cancelled. Restore it first.');
    const index = Number(body.index);
    const expected = parseExpected(job.expected_materials);
    if (!Number.isInteger(index) || index < 0 || index >= expected.length) bad('Material not found');
    const row = expected[index];
    const done = Boolean(body.done);
    if (done && !row.done) {
      const qty = body.qty == null ? row.qty : num(body, 'qty', 'Quantity', 0.001, 1e9);
      row.qty = qty;
      if (row.material_id && body.deduct !== false) {
        const material = loadMaterial(db, row.material_id);
        row.move_id = stockMove(db, user, material, 'use', -qty, { job_id: id, note: `Checked off on ${job.number}` });
      }
      row.done = true;
      insert(db, 'job_events', { job_id: id, note: `Used ${row.qty} ${row.unit} ${row.name}`, user_id: user.id, created_at: now() });
    } else if (!done && row.done && !row.move_id) {
      row.done = false;
    }
    update(db, 'jobs', id, { expected_materials: JSON.stringify(expected), updated_at: now() });
    return { expected_materials: expected };
  });

  route('post', '/jobs/:id/assign', 'jobs.move', ({ db, user, body, id }) => {
    const job = loadJob(db, id);
    const staff = body.assigned_to == null ? null : found(one(db, 'SELECT id, name FROM users WHERE id = ? AND active = 1', rowId(body, 'assigned_to', 'staff member')), 'This staff member');
    if (staff?.id === job.assigned_to) return { id };
    update(db, 'jobs', id, { assigned_to: staff?.id ?? null, updated_at: now() });
    watch(db, id, staff?.id);
    insert(db, 'job_events', { job_id: id, note: staff ? `Assigned to ${staff.name}` : 'No longer assigned', user_id: user.id, created_at: now() });
    announceAssigned(db, user, id, job.title, job.number, staff?.id ?? null);
    return { id };
  });
  route('post', '/jobs/:id/cancel', 'jobs.edit', ({ db, user, body, id }) => {
    const job = loadJob(db, id);
    if (body.cancelled === false) {
      if (!job.cancelled_at) return { id };
      update(db, 'jobs', id, { cancelled_at: null, cancel_reason: '', updated_at: now() });
      insert(db, 'job_events', { job_id: id, note: 'Job restored', user_id: user.id, created_at: now() });
      log(db, user.id, `Restored job ${job.number}`, `/jobs/${id}`);
      notify(db, user, 'job_restored', { title: job.title, link: `/jobs/${id}`, detail: job.number, to: [...watchersOf(db, id), job.assigned_to] });
      return { id };
    }
    if (job.stage === 'delivered') bad('A delivered job cannot be cancelled');
    if (job.cancelled_at) return { id };
    const reason = text(body, 'reason', 'Reason', { required: true, max: 300 });
    update(db, 'jobs', id, { cancelled_at: now(), cancel_reason: reason, updated_at: now() });
    insert(db, 'job_events', { job_id: id, note: `Job cancelled: ${reason}`, user_id: user.id, created_at: now() });
    log(db, user.id, `Cancelled job ${job.number}: ${reason}`, `/jobs/${id}`);
    notify(db, user, 'job_cancelled', { title: job.title, link: `/jobs/${id}`, detail: reason, to: [...watchersOf(db, id), job.assigned_to, job.created_by] });
    return { id };
  });
}
