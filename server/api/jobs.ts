import { formatDate, mayMoveTo, todayInAddis, undecided, usesMaterial, can, depositNeeded, DESIGN_BY, money, quantity, STAGE_LABEL, STAGES, type DesignBy, type ExpectedMaterial, type LineItem, type Settings, type Stage } from '../../shared/domain.ts';
import { all, getSettings, insert, log, nextNumber, now, one, run, update, type Db, type Row } from '../db.ts';
import { bad, choice, day, found, HttpError, like, num, rowId, text, type Route, type User } from '../http.ts';
import { notify } from '../notify.ts';
import { customerFor } from './customers.ts';
import { checkSpecs, loadItems, offList, priceFields, readItems, refuseStale, resolveExpectedMaterials, samePrices, saveItems } from './proformas.ts';
import { countingNow, loadMaterial, move as stockMove, NOT_ENOUGH } from './stock.ts';
import { jobShortages } from './shortages.ts';
import { designsOf, hasDesign, retireDesigns } from './designs.ts';

const MONEY_KEYS = ['subtotal', 'discount', 'vat_rate', 'vat', 'total', 'paid', 'confirmed', 'balance', 'unit_price', 'line_total', 'unit_cost', 'deposit_needed', 'credit_due', 'credit_follow_on', 'credit_by', 'credit_name', 'handover_due'];
/** Workshop staff see the work, never the prices. */
export function hideMoney<T extends Row>(row: T, user: User): T {
  if (can(user.role, 'money.view')) return row;
  return Object.fromEntries(Object.entries(row).filter(([key]) => !MONEY_KEYS.includes(key))) as T;
}
export const JOB_LIST = `SELECT j.id, j.number, j.title, j.stage, j.urgent, j.due_date, j.assigned_to, u.name AS assignee, j.customer_id, c.name AS customer_name,
    j.design_by, j.deposit_override_by, j.approval, j.client_approved_at, j.total, m.paid, m.confirmed, m.balance, j.stage_since, j.created_at, j.delivered_at, j.cancelled_at
  FROM jobs j JOIN customers c ON c.id = j.customer_id JOIN job_money m ON m.job_id = j.id LEFT JOIN users u ON u.id = j.assigned_to`;

export const loadJob = (db: Db, id: number) => found(one(db, 'SELECT * FROM jobs WHERE id = ?', id), 'This job');
export const parseExpected = (raw: unknown): ExpectedMaterial[] => {
  try { const parsed = JSON.parse(String(raw ?? '[]')); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
};
const watch = (db: Db, jobId: number, userId: number | null | undefined) => {
  if (userId) run(db, 'INSERT OR IGNORE INTO job_watchers (job_id, user_id) VALUES (?, ?)', jobId, userId);
};
const watchersOf = (db: Db, jobId: number) => all(db, 'SELECT user_id FROM job_watchers WHERE job_id = ?', jobId).map((r) => r.user_id as number);

/** Whether this job waits for the advance payment, how much it is, and whether it is settled. */
export function depositState(settings: Settings, job: Row) {
  const applies = settings.deposit_percent > 0 && (settings.deposit_for === 'all' || job.design_by === 'gp');
  const needed = depositNeeded(job.total, settings.deposit_percent);
  return { deposit_applies: applies, deposit_percent: settings.deposit_percent, deposit_needed: needed, deposit_met: !applies || job.confirmed >= needed || Boolean(job.deposit_override_by) };
}
function checkDepositGate(db: Db, user: User, job: Row, body: Row) {
  const { paid, confirmed } = one(db, 'SELECT paid, confirmed FROM job_money WHERE job_id = ?', job.id)!;
  const { deposit_met, deposit_needed, deposit_percent: pct } = depositState(getSettings(db), { ...job, confirmed });
  if (deposit_met) return;
  if (body.deposit_override && can(user.role, 'prices.set')) {
    const reason = text(body, 'deposit_reason', 'Reason', { required: true, max: 300 });
    update(db, 'jobs', job.id, { deposit_override_by: user.id, deposit_override_reason: reason, updated_at: now() });
    insert(db, 'job_events', { job_id: job.id, note: `Started without ${pct}% deposit: ${reason}`, user_id: user.id, created_at: now() });
    log(db, user.id, `Allowed job ${job.number} without ${pct}% deposit: ${reason}`, `/jobs/${job.id}`);
    notify(db, user, 'job_deposit_override', { title: job.title, link: `/jobs/${job.id}`, detail: reason, to: [...watchersOf(db, job.id), job.created_by] });
    return;
  }
  if (paid >= deposit_needed) throw new HttpError(409, 'Finance has not confirmed the advance payment yet', { code: 'deposit' });
  if (can(user.role, 'money.view')) throw new HttpError(409, 'Collect the {pct}% advance payment ({needed} birr) before work starts', { code: 'deposit', vars: { pct, needed: money(deposit_needed) } });
  throw new HttpError(409, 'Waiting for the {pct}% advance payment before this job can move ahead. Ask sales or the admin.', { code: 'deposit', vars: { pct } });
}
/** Nothing goes to print before the customer has seen it. Whoever moves the job says that the customer agreed, and it stays on record. */
function checkClientApproval(db: Db, user: User, job: Row, body: Row, at: string): Row {
  if (job.client_approved_at) return {};
  if (body.client_approved !== true) throw new HttpError(409, 'The customer has not approved {title} yet', { code: 'client_approval', vars: { title: job.title } });
  const how = text(body, 'client_note', 'How the customer approved', { required: true, max: 300 });
  insert(db, 'job_events', { job_id: job.id, note: `Customer approved: ${how}`, user_id: user.id, created_at: at });
  return { client_approved_at: at, client_approved_by: user.id };
}
/** A design made here is finished once it can be opened: the file, or a link to it. */
function checkDesign(db: Db, job: Row) {
  if (job.design_by === 'gp' && !hasDesign(db, job.id)) throw new HttpError(409, 'Add the finished design first, as a file or a link', { code: 'design' });
}
const noHandover = { handover_reason: '', handover_by: null, handover_at: null, handover_due: null };
const noCredit = { credit_due: null, credit_follow_on: null, credit_by: null };
/** A day that has not passed. */
function comingDay(body: Row, key: string, label: string): string {
  const value = day(body, key, label);
  if (value < todayInAddis()) bad('{label} has already passed', { label });
  return value;
}
const readFollow = (body: Row, usual: string) => (body.credit_follow_on ? comingDay(body, 'credit_follow_on', 'Follow-up day') : usual);
const refuseUnapproved = (job: Row) => { if (job.approval !== 'ok') bad('The sales manager has not approved the price of this job yet'); };

/** After the work changed: what was already used stays, and only the rest is still expected. */
function mergeExpected(current: ExpectedMaterial[], fresh: ExpectedMaterial[]): ExpectedMaterial[] {
  const used = current.filter((row) => row.done);
  const same = (a: ExpectedMaterial, b: ExpectedMaterial) => (a.material_id ? a.material_id === b.material_id : a.name === b.name);
  return [...used, ...fresh.flatMap((row) => {
    const left = Math.round((row.qty - used.filter((done) => same(done, row)).reduce((sum, done) => sum + done.qty, 0)) * 1000) / 1000;
    if (!row.qty) return used.some((done) => same(done, row)) ? [] : [row];
    return left > 0 ? [{ ...row, qty: left }] : [];
  })];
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

/** A job opened or repriced without a proforma waits for the people who set prices, also for a walk-in customer. */
function askApproval(db: Db, user: User, id: number, title: string, number: string) {
  notify(db, user, 'job_approval', { title, link: `/jobs/${id}`, detail: number, ask: 'prices.set', only: true });
}
const decided = (user: User) => (can(user.role, 'prices.set') ? { approval: 'ok', approval_note: '', approved_by: user.id, approved_at: now() } : { approval: 'waiting', approval_note: '', approved_by: null, approved_at: null });
function announceAssigned(db: Db, user: User, id: number, title: string, number: string, assigned_to: number | null) {
  if (assigned_to) notify(db, user, 'job_assigned', { title, link: `/jobs/${id}`, detail: number, to: [assigned_to], only: true });
}

export const ASK_EXTRA = 'This is more than the job was planned with. Use “Reprint or extra” and say why.';
/** Takes the material out of stock. A reprint is waste, so reports show what mistakes cost. */
function takeExtra(db: Db, user: User, job: Row, request: Row): number {
  const material = loadMaterial(db, request.material_id);
  const what = request.kind === 'reprint' ? 'Reprint' : 'Extra material';
  insert(db, 'job_events', { job_id: job.id, note: `${what}: ${request.qty} ${material.unit} ${material.name}. ${request.reason}`, user_id: request.created_by, created_at: now() });
  return stockMove(db, user, material, request.kind === 'reprint' ? 'waste' : 'use', -request.qty, { job_id: job.id, note: `${what}: ${request.reason}` });
}

export const NOT_YET = 'This job is not in printing yet, so no material can be used on it';
export function jobRoutes(route: Route) {
  route('get', '/jobs', 'jobs.view', ({ db, user, query }) => {
    const shows: Record<string, string> = {
      open: "j.cancelled_at IS NULL AND j.stage <> 'delivered'", delivered: "j.cancelled_at IS NULL AND j.stage = 'delivered'", cancelled: 'j.cancelled_at IS NOT NULL',
      ...(can(user.role, 'money.view') ? { unpaid: "j.cancelled_at IS NULL AND j.stage IN ('ready', 'delivered') AND m.balance > 0" } : {}),
    };
    const where = `WHERE ${shows[query.show] ?? shows.open} AND (j.number LIKE ? ESCAPE '\\' OR j.title LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')
      ${query.mine ? 'AND j.assigned_to = ?' : ''}`;
    const args = [like(query.q), like(query.q), like(query.q), ...(query.mine ? [user.id] : [])];
    const order = query.show === 'delivered' ? 'j.delivered_at DESC' : query.show === 'cancelled' ? 'j.cancelled_at DESC' : 'j.urgent DESC, j.due_date, j.id';
    const settings = getSettings(db);
    return {
      rows: all(db, `${JOB_LIST} ${where} ORDER BY ${order} LIMIT 400`, ...args).map((row) => hideMoney({ ...row, ...depositState(settings, row) }, user)),
      count: one(db, `SELECT COUNT(*) AS n FROM jobs j JOIN customers c ON c.id = j.customer_id JOIN job_money m ON m.job_id = j.id ${where}`, ...args)!.n,
    };
  });

  route('get', '/jobs/:id', 'jobs.view', ({ db, user, id }) => {
    const job = found(one(db, `SELECT j.*, c.name AS customer_name, c.contact_person, c.phone AS customer_phone, u.name AS assignee, m.paid, m.confirmed, m.balance, p.number AS proforma_number, o.name AS deposit_override_name, a.name AS approved_by_name, w.name AS created_by_name, h.name AS handover_name, k.name AS credit_name
      FROM jobs j JOIN customers c ON c.id = j.customer_id JOIN job_money m ON m.job_id = j.id LEFT JOIN users u ON u.id = j.assigned_to
      LEFT JOIN proformas p ON p.id = j.proforma_id LEFT JOIN users o ON o.id = j.deposit_override_by LEFT JOIN users a ON a.id = j.approved_by LEFT JOIN users w ON w.id = j.created_by LEFT JOIN users h ON h.id = j.handover_by LEFT JOIN users k ON k.id = j.credit_by WHERE j.id = ?`, id), 'This job');
    if (!can(user.role, 'customers.view')) { delete job.customer_phone; delete job.contact_person; }
    Object.assign(job, depositState(getSettings(db), job));
    const materials = all(db, `SELECT s.material_id, a.name, a.unit, -SUM(s.qty) AS used, -SUM(CASE WHEN s.type = 'waste' THEN s.qty ELSE 0 END) AS wasted, ROUND(-SUM(s.qty * s.unit_cost)) AS cost
      FROM stock_moves s JOIN materials a ON a.id = s.material_id WHERE s.job_id = ? GROUP BY s.material_id ORDER BY a.name`, id);
    if (!can(user.role, 'costs')) for (const row of materials) delete row.cost;
    const taken = all(db, 'SELECT s.id, s.material_id, s.type, -s.qty AS qty, s.note, s.created_at, u.name AS user_name FROM stock_moves s LEFT JOIN users u ON u.id = s.user_id WHERE s.job_id = ? ORDER BY s.id', id);
    const watching = Boolean(one(db, 'SELECT 1 FROM job_watchers WHERE job_id = ? AND user_id = ?', id, user.id));
    const watchers = all(db, 'SELECT u.id, u.name FROM job_watchers w JOIN users u ON u.id = w.user_id WHERE w.job_id = ? ORDER BY u.name', id);
    return {
      job: hideMoney(job, user),
      items: loadItems(db, 'job_id', id).map((row) => hideMoney(row, user)),
      changes: can(user.role, 'money.view') ? offList(db, loadItems(db, 'job_id', id) as unknown as LineItem[]) : [],
      events: all(db, 'SELECT e.*, u.name AS user_name FROM job_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.job_id = ? ORDER BY e.id DESC', id),
      payments: can(user.role, 'money.view') ? all(db, 'SELECT p.*, u.name AS user_name FROM payments p LEFT JOIN users u ON u.id = p.user_id WHERE p.job_id = ? ORDER BY p.id DESC', id) : [],
      materials,
      taken,
      designs: designsOf(db, id),
      expected_materials: parseExpected(job.expected_materials),
      shortages: can(user.role, 'stock.view') ? jobShortages(db, user, job) : [],
      watching,
      watchers,
      requests: all(db, `SELECT r.*, a.name, a.unit, u.name AS user_name, d.name AS decided_by_name FROM material_requests r JOIN materials a ON a.id = r.material_id LEFT JOIN users u ON u.id = r.created_by LEFT JOIN users d ON d.id = r.decided_by WHERE r.job_id = ? ORDER BY r.id DESC`, id),
    };
  });

  route('post', '/jobs', 'jobs.edit', ({ db, user, body }) => {
    const customer_id = customerFor(db, user, body);
    const details = readDetails(db, body);
    const items = readItems(body);
    checkSpecs(db, user, items);
    const prices = priceFields(body, items);
    const approval = decided(user);
    const design_by: DesignBy = details.design_by !== 'none' ? details.design_by : items.some((i) => i.design_by === 'gp') ? 'gp' : items.some((i) => i.design_by === 'client') ? 'client' : 'none';
    const expected = resolveExpectedMaterials(db, items);
    const number = nextNumber(db, 'JO');
    const at = now();
    const id = insert(db, 'jobs', { ...details, design_by, expected_materials: JSON.stringify(expected), ...prices, ...approval, number, customer_id, created_by: user.id, created_at: at, updated_at: at, stage_since: at });
    saveItems(db, 'job_id', id, items);
    watch(db, id, user.id);
    watch(db, id, details.assigned_to);
    insert(db, 'job_events', { job_id: id, to_stage: 'design', user_id: user.id, created_at: at });
    log(db, user.id, `Opened job ${number} for ${money(prices.total)} birr`, `/jobs/${id}`);
    notify(db, user, 'job_new', { title: details.title, link: `/jobs/${id}`, detail: number, skip: [details.assigned_to ?? 0] });
    announceAssigned(db, user, id, details.title, number, details.assigned_to);
    if (approval.approval === 'waiting') askApproval(db, user, id, details.title, number);
    return { id, number, approval: approval.approval };
  });

  route('put', '/jobs/:id', 'jobs.edit', ({ db, user, body, id }) => {
    const job = loadJob(db, id);
    if (job.cancelled_at) bad('This job is cancelled. Restore it first.');
    refuseStale(job, body);
    const details = readDetails(db, body);
    const items = readItems(body);
    const before = loadItems(db, 'job_id', id);
    checkSpecs(db, user, items, before);
    const prices = priceFields(body, items);
    const same = samePrices(job, before, prices, items);
    // A price that was sent back asks again when it is saved.
    const approval: Partial<ReturnType<typeof decided>> = same && (job.approval === 'ok' || (job.approval === 'waiting' && !can(user.role, 'prices.set'))) ? {} : decided(user);
    const paid = one(db, 'SELECT paid FROM job_money WHERE job_id = ?', id)!.paid;
    if (prices.total < paid) bad('The customer has already paid {paid} birr, so the total cannot be lower than that', { paid: money(paid) });
    const design_by: DesignBy = details.design_by !== 'none' ? details.design_by : items.some((i) => i.design_by === 'gp') ? 'gp' : items.some((i) => i.design_by === 'client') ? 'client' : 'none';
    const currentExpected = parseExpected(job.expected_materials);
    const expected = same ? currentExpected : mergeExpected(currentExpected, resolveExpectedMaterials(db, items));
    // Other work is a new design for the customer to approve, unless it is already being printed.
    const redo = !same && STAGES.indexOf(job.stage) < STAGES.indexOf('printing') ? { client_approved_at: null, client_approved_by: null } : {};
    update(db, 'jobs', id, { ...details, design_by, expected_materials: JSON.stringify(expected), ...prices, ...approval, ...redo, updated_at: now() });
    saveItems(db, 'job_id', id, items);
    watch(db, id, details.assigned_to);
    if (prices.total !== job.total) {
      insert(db, 'job_events', { job_id: id, note: 'Items or price changed', user_id: user.id, created_at: now() });
      log(db, user.id, `Changed job ${job.number} from ${money(job.total)} to ${money(prices.total)} birr`, `/jobs/${id}`);
    } else log(db, user.id, `Edited job ${job.number}`, `/jobs/${id}`);
    if (approval.approval === 'waiting') askApproval(db, user, id, details.title, job.number);
    else if (approval.approved_by && job.approval !== 'ok') notify(db, user, 'job_approved', { title: details.title, link: `/jobs/${id}`, detail: job.number, to: [job.created_by], only: true });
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
    if (!mayMoveTo(user.role, job.stage, to)) bad(user.role === 'designer' ? 'A designer only finishes the design' : 'Production says when the work is printed and finished');
    if (job.stage === 'delivered' && !can(user.role, 'jobs.edit')) bad('Only the admin, sales manager or front desk can reopen a delivered job');
    const at = now();
    let client: Row = {};
    const forward = STAGES.indexOf(to) > STAGES.indexOf(job.stage);
    if (forward) refuseUnapproved(job);
    // Going back undoes somebody's work, so it says why.
    const why = forward ? '' : text(body, 'reason', 'Reason', { max: 300 });
    if (!forward && !why) throw new HttpError(409, 'Say why {title} goes back', { code: 'reason', vars: { title: job.title } });
    if (forward && job.stage === 'design') {
      // Whoever may start without the advance is asked for the design first, so that answer is not lost.
      if (can(user.role, 'prices.set')) checkDesign(db, job);
      checkDepositGate(db, user, job, body);
      checkDesign(db, job);
      client = { design_feedback: '' };
    }
    if (forward && usesMaterial(to)) {
      const [open] = undecided(loadItems(db, 'job_id', id) as unknown as { description: string; specs: Record<string, string> }[]);
      if (open) bad('Ask the customer first about {name}: {list}. Then press Edit and fill it in.', { name: open.item, list: open.names.join(', ') });
    }
    if (forward && STAGES.indexOf(job.stage) < STAGES.indexOf('printing') && STAGES.indexOf(to) >= STAGES.indexOf('printing')) client = { ...client, ...checkClientApproval(db, user, job, body, at) };
    // Back to design means there will be something new to approve.
    if (to === 'design') {
      client = { client_approved_at: null, client_approved_by: null, design_feedback: why };
      retireDesigns(db, id);
    }
    let unpaidReason = '';
    let credit: Row = noCredit;
    const held = one(db, 'SELECT balance, paid - confirmed AS unconfirmed FROM job_money WHERE job_id = ?', id)!;
    const balance = held.balance + held.unconfirmed;
    if (to === 'delivered' && balance > 0) {
      if (!can(user.role, 'money.view')) bad('This job is not fully paid. Ask the front desk before handing it over.');
      if (!body.allow_unpaid && !held.balance) throw new HttpError(409, 'Finance has not confirmed the last {amount} birr on this job yet', { code: 'unpaid', vars: { amount: money(balance) } });
      if (!body.allow_unpaid) throw new HttpError(409, 'The customer still owes {balance} birr on this job', { code: 'unpaid', credit: true, due: job.handover_due, vars: { balance: money(balance) } });
      if (!can(user.role, 'prices.set')) bad('Only the sales manager or the admin can hand over work that is not paid. Ask them and say why.');
      unpaidReason = text(body, 'unpaid_reason', 'Reason', { required: true, max: 300 });
      // What the customer has not paid yet is credit, and credit has a day.
      if (held.balance > 0) {
        const due = comingDay(body, 'credit_due', 'Payment day');
        credit = { credit_due: due, credit_follow_on: readFollow(body, due), credit_by: user.id };
      }
    }
    // The designer hands the job on to whoever prints it.
    const next = to === 'printing' && body.assigned_to != null && body.assigned_to !== job.assigned_to ? found(one(db, 'SELECT id, name FROM users WHERE id = ? AND active = 1', rowId(body, 'assigned_to', 'staff member')), 'This staff member') : null;
    update(db, 'jobs', id, { ...client, ...noHandover, ...credit, ...(next ? { assigned_to: next.id } : {}), stage: to, stage_since: at, updated_at: at, delivered_at: to === 'delivered' ? at : null });
    insert(db, 'job_events', { job_id: id, from_stage: job.stage, to_stage: to, note: unpaidReason ? `${credit.credit_due ? `Handed over on credit, to be paid on ${formatDate(credit.credit_due)}` : 'Handed over before it is paid'}: ${unpaidReason}` : why || text(body, 'note', 'Note', { max: 1000 }), user_id: user.id, created_at: at });
    log(db, user.id, `Moved job ${job.number} to ${STAGE_LABEL[to]}${to === 'delivered' && balance > 0 ? ` with ${money(balance)} birr unpaid: ${unpaidReason}` : why ? `: ${why}` : ''}`, `/jobs/${id}`);
    watch(db, id, user.id);
    if (next) {
      watch(db, id, next.id);
      insert(db, 'job_events', { job_id: id, note: `Assigned to ${next.name}`, user_id: user.id, created_at: at });
      announceAssigned(db, user, id, job.title, job.number, next.id);
    }
    // Notify everyone watching/involved in the job (creator, assignee, commenters, mentions) in real time.
    const recipients = [...new Set([...watchersOf(db, id), ...(to === 'approval' || to === 'ready' ? [job.created_by] : []), job.assigned_to])];
    const about = { title: job.title, link: `/jobs/${id}`, to: recipients };
    if (credit.credit_due) notify(db, user, 'credit_given', { title: job.title, link: `/jobs/${id}`, detail: `${formatDate(credit.credit_due)}. ${unpaidReason}`, ask: 'money.all', only: true });
    if (forward && to === 'approval' && job.design_by === 'gp') notify(db, user, 'design_ready', { ...about, detail: job.number });
    else if (to === 'design') notify(db, user, 'design_changes', { ...about, detail: why });
    else notify(db, user, 'job_moved', { ...about, vars: { stage: STAGE_LABEL[to] }, detail: why || unpaidReason || job.number });
    return { id };
  });

  // Sales may not hand over unpaid work alone. They say why it should be, and whoever sets prices answers.
  route('post', '/jobs/:id/handover', 'jobs.edit', ({ db, user, body, id }) => {
    const job = loadJob(db, id);
    if (job.cancelled_at) bad('This job is cancelled. Restore it first.');
    if (job.stage !== 'ready') bad('This job is not ready to hand over');
    const reason = text(body, 'reason', 'Reason', { required: true, max: 300 });
    const owes = one(db, 'SELECT balance FROM job_money WHERE job_id = ?', id)!.balance > 0;
    const handover_due = owes ? comingDay(body, 'credit_due', 'Payment day') : null;
    update(db, 'jobs', id, { handover_reason: reason, handover_due, handover_by: user.id, handover_at: now(), updated_at: now() });
    insert(db, 'job_events', { job_id: id, note: `Asked to hand over before it is paid${handover_due ? `, to be paid on ${formatDate(handover_due)}` : ''}: ${reason}`, user_id: user.id, created_at: now() });
    log(db, user.id, `Asked to hand over job ${job.number} before it is paid: ${reason}`, `/jobs/${id}`);
    notify(db, user, 'handover_ask', { title: job.title, link: `/jobs/${id}`, detail: reason, ask: 'prices.set', only: true });
    return { id };
  });
  route('post', '/jobs/:id/handover/refuse', 'prices.set', ({ db, user, body, id }) => {
    const job = loadJob(db, id);
    if (!job.handover_at) bad('Somebody already answered this request');
    const reason = text(body, 'reason', 'Reason', { required: true, max: 300 });
    update(db, 'jobs', id, { ...noHandover, updated_at: now() });
    insert(db, 'job_events', { job_id: id, note: `Not to be handed over before it is paid: ${reason}`, user_id: user.id, created_at: now() });
    log(db, user.id, `Did not allow handing over job ${job.number} before it is paid: ${reason}`, `/jobs/${id}`);
    notify(db, user, 'handover_refused', { title: job.title, link: `/jobs/${id}`, detail: reason, to: [job.handover_by], only: true });
    return { id };
  });

  // Finance writes down every call about a debt and when to ask again. Only whoever gave the credit may move the payment day.
  route('post', '/jobs/:id/credit', 'money.view', ({ db, user, body, id }) => {
    if (!can(user.role, 'money.all') && !can(user.role, 'prices.set')) throw new HttpError(403, 'Your account cannot do this');
    const job = loadJob(db, id);
    const { balance } = one(db, 'SELECT balance FROM job_money WHERE job_id = ?', id)!;
    if (job.stage !== 'delivered' || job.cancelled_at || balance <= 0) bad('Nothing is owed on delivered work here');
    const note = text(body, 'note', 'What the customer said', { required: true, max: 300 });
    const moved = Boolean(body.credit_due) && body.credit_due !== job.credit_due;
    if (moved && !can(user.role, 'prices.set')) bad('Only the sales manager or the admin can change the payment day');
    const credit_due = moved ? comingDay(body, 'credit_due', 'Payment day') : job.credit_due;
    const credit_follow_on = comingDay(body, 'credit_follow_on', 'Follow-up day');
    update(db, 'jobs', id, { credit_follow_on, ...(moved ? { credit_due, credit_by: user.id } : {}), updated_at: now() });
    insert(db, 'job_events', { job_id: id, note: `${moved ? `Payment day changed to ${formatDate(credit_due)}` : 'Asked for the payment'}: ${note}. Next follow-up ${formatDate(credit_follow_on)}`, user_id: user.id, created_at: now() });
    log(db, user.id, `${moved ? `Changed the payment day of job ${job.number} to ${credit_due}` : `Followed up the debt on job ${job.number}`}: ${note}`, `/jobs/${id}`);
    if (moved) notify(db, user, 'credit_moved', { title: job.title, link: `/jobs/${id}`, detail: `${formatDate(credit_due)}. ${note}`, ask: 'money.all', only: true });
    return { id };
  });

  route('post', '/jobs/:id/approve', 'prices.set', ({ db, user, body, id }) => {
    const job = loadJob(db, id);
    if (job.approval === 'ok') return { id };
    refuseStale(job, body);
    const approved = body.approved === true;
    const reason = approved ? '' : text(body, 'reason', 'Reason', { required: true, max: 300 });
    update(db, 'jobs', id, { approval: approved ? 'ok' : 'returned', approval_note: reason, approved_by: user.id, approved_at: now(), updated_at: now() });
    log(db, user.id, approved ? `Approved the prices on job ${job.number}` : `Sent back the prices on job ${job.number}: ${reason}`, `/jobs/${id}`);
    notify(db, user, approved ? 'job_approved' : 'job_returned', { title: job.title, link: `/jobs/${id}`, detail: reason || job.number, to: [job.created_by], only: true });
    return { id };
  });

  route('post', '/jobs/:id/send-design', 'jobs.assign', ({ db, user, body, id }) => {
    const job = loadJob(db, id);
    if (job.cancelled_at) bad('This job is cancelled. Restore it first.');
    refuseUnapproved(job);
    const back = job.stage !== 'design';
    if (back && job.stage !== 'approval') bad('Move the job back to Design first');
    checkDepositGate(db, user, job, body);
    const why = back ? text(body, 'reason', 'Reason', { required: true, max: 300 }) : '';
    if (back) retireDesigns(db, id);
    const assigned_to = body.assigned_to == null ? job.assigned_to : rowId(body, 'assigned_to', 'staff member');
    const staff = assigned_to ? found(one(db, 'SELECT id, name FROM users WHERE id = ? AND active = 1', assigned_to), 'This staff member') : null;
    update(db, 'jobs', id, { assigned_to: staff?.id ?? null, stage: 'design', ...(back ? { stage_since: now(), design_feedback: why } : {}), client_approved_at: null, client_approved_by: null, updated_at: now() });
    watch(db, id, staff?.id);
    insert(db, 'job_events', { job_id: id, note: `Sent to design${staff ? ` (${staff.name})` : ''}${why ? `: ${why}` : ''}`, user_id: user.id, created_at: now() });
    log(db, user.id, `Sent job ${job.number} to design${staff ? ` (${staff.name})` : ''}`, `/jobs/${id}`);
    notify(db, user, 'job_sent_design', { title: job.title, link: `/jobs/${id}`, detail: why || job.number, to: [...watchersOf(db, id), staff?.id] });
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
    if (!usesMaterial(job.stage)) bad(NOT_YET);
    const index = Number(body.index);
    const expected = parseExpected(job.expected_materials);
    if (!Number.isInteger(index) || index < 0 || index >= expected.length) bad('Material not found');
    const row = expected[index];
    const done = Boolean(body.done);
    if (done && !row.done) {
      const qty = row.material_id && !row.qty ? num(body, 'taken', 'Quantity', 0.001, 1e9) : body.qty == null ? row.qty : num(body, 'qty', 'Quantity', 0.001, 1e9);
      if (row.qty && qty > row.qty && !can(user.role, 'extra.approve')) bad(ASK_EXTRA);
      row.qty = qty;
      if (row.material_id && body.deduct !== false) {
        const material = loadMaterial(db, row.material_id);
        row.move_id = stockMove(db, user, material, 'use', -qty, { job_id: id, note: `Checked off on ${job.number}` });
      }
      let used = `Used ${row.qty} ${row.unit} ${row.name}`;
      if (!row.material_id) {
        // The plan names something the stock list does not have. What was really taken still has to leave the stock.
        if (body.material_id == null) throw new HttpError(409, 'This is not in the stock list. Choose the material that was given.', { code: 'choose_material' });
        const material = loadMaterial(db, rowId(body, 'material_id', 'material'));
        const taken = num(body, 'taken', 'Quantity', 0.001, 1e9);
        row.move_id = stockMove(db, user, material, 'use', -taken, { job_id: id, note: `For ${row.name} on ${job.number}` });
        used = `Used ${taken} ${material.unit} ${material.name}, for ${row.name}`;
      }
      row.done = true;
      insert(db, 'job_events', { job_id: id, note: used, user_id: user.id, created_at: now() });
    } else if (!done && row.done && !row.move_id) {
      row.done = false;
    }
    update(db, 'jobs', id, { expected_materials: JSON.stringify(expected), updated_at: now() });
    return { expected_materials: expected };
  });

  route('post', '/jobs/:id/extra', 'stock.use', ({ db, user, body, id }) => {
    const job = loadJob(db, id);
    if (job.cancelled_at) bad('This job is cancelled. Restore it first.');
    if (!usesMaterial(job.stage)) bad(NOT_YET);
    const material = loadMaterial(db, rowId(body, 'material_id', 'material'));
    const request: Row = {
      job_id: id, material_id: material.id, qty: num(body, 'qty', 'Quantity', 0.001, 1e9), kind: choice(body, 'kind', 'reason', ['extra', 'reprint'] as const),
      reason: text(body, 'reason', 'Reason', { required: true, max: 300 }), created_by: user.id, created_at: now(),
    };
    if (request.qty > material.quantity && countingNow(db, user).has(material.id)) bad(NOT_ENOUGH, { name: material.name });
    if (request.qty > material.quantity) bad('Only {left} {unit} of {name} is in stock', { left: quantity(material.quantity), unit: material.unit, name: material.name });
    const free = can(user.role, 'extra.approve') || getSettings(db).extra_material === 'take';
    const about = { title: job.title, link: `/jobs/${id}`, detail: `${quantity(request.qty)} ${material.unit} ${material.name}: ${request.reason}`, ask: 'extra.approve' as const };
    if (free) Object.assign(request, { status: 'approved', decided_at: now(), decided_by: can(user.role, 'extra.approve') ? user.id : null, move_id: takeExtra(db, user, job, request) });
    const requestId = insert(db, 'material_requests', request);
    log(db, user.id, `${free ? 'Took' : 'Asked for'} ${quantity(request.qty)} ${material.unit} of ${material.name} on job ${job.number} (${request.kind})`, `/jobs/${id}`);
    notify(db, user, free ? 'material_taken' : 'material_request', about);
    return { id: requestId, status: free ? 'approved' : 'waiting' };
  });
  route('post', '/material-requests/:id/decide', 'extra.approve', ({ db, user, body, id }) => {
    const request = found(one(db, 'SELECT * FROM material_requests WHERE id = ?', id), 'This request');
    if (request.status !== 'waiting') bad('Somebody already answered this request');
    const job = loadJob(db, request.job_id);
    const approved = body.approved === true;
    if (approved && job.cancelled_at) bad('This job is cancelled. Restore it first.');
    const note = approved ? '' : text(body, 'reason', 'Reason', { required: true, max: 300 });
    update(db, 'material_requests', id, { status: approved ? 'approved' : 'refused', decision_note: note, decided_by: user.id, decided_at: now(), move_id: approved ? takeExtra(db, user, job, request) : null });
    log(db, user.id, `${approved ? 'Approved' : 'Did not approve'} extra material on job ${job.number}`, `/jobs/${job.id}`);
    notify(db, user, approved ? 'material_approved' : 'material_refused', { title: job.title, link: `/jobs/${job.id}`, detail: note || job.number, to: [request.created_by], only: true });
    return { id };
  });

  route('post', '/jobs/:id/assign', 'jobs.assign', ({ db, user, body, id }) => {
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
