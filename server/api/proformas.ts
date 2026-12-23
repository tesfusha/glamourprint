import { addDays, can, lineTotal, money, SERVICE_CATEGORIES, todayInAddis, totals, UNITS, type LineItem } from '../../shared/domain.ts';
import { all, getSettings, insert, log, nextNumber, now, one, run, update, type Db, type Row } from '../db.ts';
import { amount, bad, choice, day, found, HttpError, like, num, rowId, text, type Route, type User } from '../http.ts';
import { notify } from '../notify.ts';
import { customerFor } from './customers.ts';

// ---------------------------------------------------------------- shared with jobs
export function readItems(body: Row): LineItem[] {
  const items: Row[] = Array.isArray(body.items) ? body.items : [];
  if (!items.length) bad('Add at least one item');
  if (items.length > 80) bad('Use at most 80 items');
  return items.map((item) => {
    const unit = choice(item, 'unit', 'unit', UNITS);
    const sized = unit === 'm²' && item.width != null && item.height != null;
    return {
      service_id: item.service_id == null ? null : rowId(item, 'service_id', 'service'),
      description: text(item, 'description', 'Item description', { required: true, max: 500 }),
      width: sized ? num(item, 'width', 'Width', 0.001, 1000) : null,
      height: sized ? num(item, 'height', 'Height', 0.001, 1000) : null,
      qty: num(item, 'qty', 'Quantity', 0.001, 1e7), unit, unit_price: amount(item, 'unit_price', 'Unit price'),
    };
  });
}
export function priceFields(body: Row, items: LineItem[]) {
  const vat_rate = num(body, 'vat_rate', 'VAT rate', 0, 100);
  return { ...totals(items, amount(body, 'discount', 'Discount'), vat_rate), vat_rate };
}
export interface PriceChange { description: string; unit: string; price: number; listed: number | null }
/** Lines whose price is not the one on the price list. */
export function offList(db: Db, items: LineItem[]): PriceChange[] {
  return items.flatMap((item) => {
    const service = item.service_id ? one(db, 'SELECT price, unit FROM services WHERE id = ?', item.service_id) : undefined;
    const listed = service && service.price > 0 && service.unit === item.unit ? (service.price as number) : null;
    return listed === item.unit_price ? [] : [{ description: item.description, unit: item.unit, price: item.unit_price, listed }];
  });
}
/** The list price for everyone; any other price or a discount only once somebody who may set prices agrees. */
function approvalOf(db: Db, user: User, items: LineItem[], values: { discount: number; subtotal: number }, before?: { row: Row; items: Row[] }): { approval?: string; approval_note?: string; approved_by?: number | null; approved_at?: string | null } {
  const changes = offList(db, items);
  if (!changes.length && !values.discount) return { approval: 'ok', approval_note: '', approved_by: null, approved_at: null };
  if (can(user.role, 'prices.set')) return { approval: 'ok', approval_note: '', approved_by: user.id, approved_at: now() };
  // What was agreed before stays agreed, as long as the customer gets no better deal than that.
  if (before?.row.approval === 'ok') {
    const agreed = (change: PriceChange) => {
      const ordered = (rows: Row[]) => rows.filter((row) => row.description === change.description && row.unit === change.unit && row.unit_price === change.price).reduce((sum, row) => sum + lineTotal(row as LineItem), 0);
      return ordered(before.items) > 0 && ordered(items) >= ordered(before.items);
    };
    if (changes.every(agreed) && (!values.discount || (values.discount <= before.row.discount && values.subtotal >= before.row.subtotal))) return {};
  }
  return { approval: 'waiting', approval_note: '', approved_by: null, approved_at: null };
}
export function saveItems(db: Db, owner: 'proforma_id' | 'job_id', id: number, items: LineItem[]) {
  run(db, `DELETE FROM line_items WHERE ${owner} = ?`, id);
  items.forEach((item, position) => insert(db, 'line_items', {
    [owner]: id, position, service_id: item.service_id ?? null, description: item.description, width: item.width ?? null, height: item.height ?? null,
    qty: item.qty, unit: item.unit, unit_price: item.unit_price, line_total: lineTotal(item),
  }));
}
export const loadItems = (db: Db, owner: 'proforma_id' | 'job_id', id: number) =>
  all(db, `SELECT service_id, description, width, height, qty, unit, unit_price, line_total FROM line_items WHERE ${owner} = ? ORDER BY position`, id);
/** Two people editing the same record: the second save is refused instead of silently replacing the first. */
export function refuseStale(row: Row, body: Row) {
  if (body.updated_at !== row.updated_at) throw new HttpError(409, 'Someone else changed this while you were editing. Reload and make your change again.');
}

const LIST = `SELECT p.id, p.number, p.subject, p.status, p.issue_date, p.valid_until, p.total, p.approval, p.customer_id, c.name AS customer_name, u.name AS created_by_name
  FROM proformas p JOIN customers c ON c.id = p.customer_id LEFT JOIN users u ON u.id = p.created_by`;

function read(db: Db, user: User, body: Row) {
  const issue_date = day(body, 'issue_date', 'Date');
  const valid_until = day(body, 'valid_until', 'Valid until');
  if (valid_until < issue_date) bad('The proforma cannot expire before its own date');
  const items = readItems(body);
  return {
    items,
    values: {
      customer_id: customerFor(db, user, body), subject: text(body, 'subject', 'Subject', { required: true, max: 200 }), issue_date, valid_until,
      delivery_time: text(body, 'delivery_time', 'Delivery time', { max: 120 }), terms: text(body, 'terms', 'Terms', { max: 2000 }), ...priceFields(body, items),
    },
  };
}
const load = (db: Db, id: number) => found(one(db, 'SELECT * FROM proformas WHERE id = ?', id), 'This proforma');
const NOT_APPROVED = 'The prices on this proforma are not approved yet';
const askApproval = (db: Db, user: User, id: number, title: string, number: string) =>
  notify(db, user, 'proforma_approval', { title, link: `/proformas/${id}`, detail: number, ask: 'prices.set' });

export function proformaRoutes(route: Route) {
  route('get', '/proformas', 'proformas.view', ({ db, query }) => {
    const today = todayInAddis();
    const filters: Record<string, string> = {
      draft: "p.status = 'draft'", sent: `p.status = 'sent' AND p.valid_until >= '${today}'`, expired: `p.status = 'sent' AND p.valid_until < '${today}'`,
      accepted: "p.status = 'accepted'", declined: "p.status = 'declined'", approval: "p.approval <> 'ok' AND p.status IN ('draft', 'sent')",
    };
    const where = `WHERE ${filters[query.status] ?? '1'} AND (p.number LIKE ? ESCAPE '\\' OR p.subject LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')`;
    const args = [like(query.q), like(query.q), like(query.q)];
    return {
      rows: all(db, `${LIST} ${where} ORDER BY p.id DESC LIMIT 300`, ...args),
      count: one(db, `SELECT COUNT(*) AS n FROM proformas p JOIN customers c ON c.id = p.customer_id ${where}`, ...args)!.n,
      counts: Object.fromEntries(Object.entries(filters).map(([key, sql]) => [key, one(db, `SELECT COUNT(*) AS n FROM proformas p WHERE ${sql}`)!.n])),
    };
  });
  route('get', '/proformas/:id', 'proformas.view', ({ db, id }) => ({
    proforma: found(one(db, `SELECT p.*, COALESCE(u.name, '') AS created_by_name, a.name AS approved_by_name FROM proformas p LEFT JOIN users u ON u.id = p.created_by LEFT JOIN users a ON a.id = p.approved_by WHERE p.id = ?`, id), 'This proforma'),
    items: loadItems(db, 'proforma_id', id),
    changes: offList(db, loadItems(db, 'proforma_id', id) as LineItem[]),
    opportunity: one(db, 'SELECT id, number FROM opportunities WHERE proforma_id = ?', id) ?? null,
    customer: one(db, 'SELECT c.* FROM customers c JOIN proformas p ON p.customer_id = c.id WHERE p.id = ?', id),
    job: one(db, 'SELECT id, number, stage, cancelled_at FROM jobs WHERE proforma_id = ?', id) ?? null,
  }));

  route('post', '/proformas', 'proformas.edit', ({ db, user, body }) => {
    const { items, values } = read(db, user, body);
    const number = nextNumber(db, 'PF');
    const approval = approvalOf(db, user, items, values);
    const id = insert(db, 'proformas', { ...values, ...approval, number, created_by: user.id, created_at: now(), updated_at: now() });
    saveItems(db, 'proforma_id', id, items);
    log(db, user.id, `Created proforma ${number} for ${money(values.total)} birr`, `/proformas/${id}`);
    if (approval.approval === 'waiting') askApproval(db, user, id, values.subject, number);
    else notify(db, user, 'proforma_new', { title: values.subject, link: `/proformas/${id}`, detail: number });
    return { id, number, approval: approval.approval };
  });
  route('put', '/proformas/:id', 'proformas.edit', ({ db, user, body, id }) => {
    const row = load(db, id);
    if (row.status !== 'draft' && row.status !== 'sent') bad('This proforma is already closed. Duplicate it to make a new version.');
    refuseStale(row, body);
    const { items, values } = read(db, user, body);
    const approval = approvalOf(db, user, items, values, { row, items: loadItems(db, 'proforma_id', id) });
    update(db, 'proformas', id, { ...values, ...approval, updated_at: now() });
    saveItems(db, 'proforma_id', id, items);
    log(db, user.id, `Edited proforma ${row.number}, now ${money(values.total)} birr`, `/proformas/${id}`);
    const about = { title: values.subject, link: `/proformas/${id}`, detail: row.number };
    if (approval.approval === 'waiting') askApproval(db, user, id, values.subject, row.number);
    else if (approval.approved_by && row.approval !== 'ok') notify(db, user, 'proforma_approved', { ...about, to: [row.created_by] });
    else notify(db, user, 'proforma_changed', about);
    return { id, approval: approval.approval ?? row.approval };
  });
  route('delete', '/proformas/:id', 'proformas.edit', ({ db, user, id }) => {
    const row = load(db, id);
    if (row.status !== 'draft') bad('Only drafts can be deleted. Mark this proforma as declined instead.');
    // The opportunity behind it keeps its price and can make a new proforma.
    run(db, "UPDATE opportunities SET status = 'priced', proforma_id = NULL, updated_at = ? WHERE proforma_id = ?", now(), id);
    run(db, 'DELETE FROM comments WHERE topic = ? AND topic_id = ?', 'proforma', id);
    run(db, 'DELETE FROM proformas WHERE id = ?', id);
    run(db, 'DELETE FROM notifications WHERE link = ?', `/proformas/${id}`);
    log(db, user.id, `Deleted draft proforma ${row.number}`);
    return { id };
  });

  route('post', '/proformas/:id/status', 'proformas.edit', ({ db, user, body, id }) => {
    const row = load(db, id);
    const status = choice(body, 'status', 'status', ['draft', 'sent', 'declined'] as const);
    if (row.status === 'accepted') bad('This proforma is already closed. Duplicate it to make a new version.');
    if (status === 'sent' && row.total <= 0) bad('Add prices before sending this proforma');
    if (status === 'sent' && row.approval !== 'ok') bad(NOT_APPROVED);
    update(db, 'proformas', id, {
      status, updated_at: now(), decided_at: status === 'declined' ? now() : null,
      decline_reason: status === 'declined' ? text(body, 'reason', 'Reason', { max: 300 }) : '',
    });
    log(db, user.id, `Marked proforma ${row.number} as ${status}`, `/proformas/${id}`);
    if (status !== 'draft') notify(db, user, status === 'sent' ? 'proforma_sent' : 'proforma_declined', { title: row.subject, link: `/proformas/${id}`, detail: status === 'declined' ? text(body, 'reason', 'Reason', { max: 300 }) : row.number, to: [row.created_by] });
    return { id };
  });

  route('post', '/proformas/:id/duplicate', 'proformas.edit', ({ db, user, id }) => {
    const row = load(db, id);
    if (one(db, 'SELECT archived FROM customers WHERE id = ?', row.customer_id)!.archived) bad('This customer is archived. Restore the customer first.');
    const today = todayInAddis();
    const number = nextNumber(db, 'PF');
    const { id: _id, decided_at: _decided, decline_reason: _reason, approval: _approval, approval_note: _note, approved_by: _by, approved_at: _at, ...copy } = row;
    const items = loadItems(db, 'proforma_id', id) as LineItem[];
    // An old special price is not a promise for today, so a copy asks again.
    const special = offList(db, items).length > 0 || row.discount > 0;
    const approval = !special ? {} : can(user.role, 'prices.set') ? { approved_by: user.id, approved_at: now() } : { approval: 'needed' };
    const newId = insert(db, 'proformas', {
      ...copy, ...approval, number, status: 'draft', issue_date: today, valid_until: addDays(today, getSettings(db).valid_days), created_by: user.id, created_at: now(), updated_at: now(),
    });
    saveItems(db, 'proforma_id', newId, items);
    log(db, user.id, `Copied proforma ${row.number} to ${number}`, `/proformas/${newId}`);
    return { id: newId, number };
  });

  route('post', '/proformas/:id/ask', 'proformas.edit', ({ db, user, id }) => {
    const row = load(db, id);
    if (row.approval !== 'needed' && row.approval !== 'returned') return { id };
    update(db, 'proformas', id, { approval: 'waiting', approval_note: '', updated_at: now() });
    askApproval(db, user, id, row.subject, row.number);
    return { id };
  });
  route('post', '/proformas/:id/approve', 'prices.set', ({ db, user, body, id }) => {
    const row = load(db, id);
    if (row.approval === 'ok') return { id };
    refuseStale(row, body);
    const approved = body.approved === true;
    const reason = approved ? '' : text(body, 'reason', 'Reason', { required: true, max: 300 });
    update(db, 'proformas', id, { approval: approved ? 'ok' : 'returned', approval_note: reason, approved_by: user.id, approved_at: now(), updated_at: now() });
    log(db, user.id, approved ? `Approved the prices on proforma ${row.number}` : `Sent back the prices on proforma ${row.number}: ${reason}`, `/proformas/${id}`);
    notify(db, user, approved ? 'proforma_approved' : 'proforma_returned', { title: row.subject, link: `/proformas/${id}`, detail: reason || row.number, to: [row.created_by] });
    return { id };
  });

  // Accepting a proforma opens the job order with the same items and price.
  route('post', '/proformas/:id/accept', 'proformas.edit', ({ db, user, body, id }) => {
    const row = load(db, id);
    if (row.status === 'accepted') bad('This proforma already has a job order');
    if (row.total <= 0) bad('Add prices before accepting this proforma');
    if (row.approval !== 'ok') bad(NOT_APPROVED);
    const assigned_to = body.assigned_to == null ? null : rowId(body, 'assigned_to', 'staff member');
    const number = nextNumber(db, 'JO');
    const at = now();
    const jobId = insert(db, 'jobs', {
      number, proforma_id: id, customer_id: row.customer_id, title: row.subject, due_date: day(body, 'due_date', 'Due date'), urgent: body.urgent ? 1 : 0, assigned_to,
      instructions: text(body, 'instructions', 'Instructions', { max: 4000 }), subtotal: row.subtotal, discount: row.discount, vat_rate: row.vat_rate, vat: row.vat, total: row.total,
      created_by: user.id, created_at: at, updated_at: at, stage_since: at,
    });
    saveItems(db, 'job_id', jobId, loadItems(db, 'proforma_id', id) as LineItem[]);
    insert(db, 'job_events', { job_id: jobId, to_stage: 'design', note: `From proforma ${row.number}`, user_id: user.id, created_at: at });
    update(db, 'proformas', id, { status: 'accepted', decided_at: at, updated_at: at });
    log(db, user.id, `Accepted proforma ${row.number} and opened job ${number}`, `/jobs/${jobId}`);
    notify(db, user, 'proforma_accepted', { title: row.subject, link: `/proformas/${id}`, detail: row.number, to: [row.created_by] });
    notify(db, user, 'job_new', { title: row.subject, link: `/jobs/${jobId}`, detail: number, skip: [assigned_to ?? 0] });
    if (assigned_to) notify(db, user, 'job_assigned', { title: row.subject, link: `/jobs/${jobId}`, detail: number, to: [assigned_to], only: true });
    return { id: jobId, number };
  });

  // Price list
  route('get', '/services', 'proformas.view', ({ db }) => ({ rows: all(db, 'SELECT * FROM services ORDER BY active DESC, category, name') }));
  const readService = (body: Row) => ({
    name: text(body, 'name', 'Name', { required: true, max: 120 }), category: choice(body, 'category', 'category', SERVICE_CATEGORIES),
    unit: choice(body, 'unit', 'unit', UNITS), price: amount(body, 'price', 'Price'), active: body.active === false ? 0 : 1,
  });
  route('post', '/services', 'admin', ({ db, user, body }) => {
    const values = readService(body);
    log(db, user.id, `Added ${values.name} to the price list`, '/settings/prices');
    return { id: insert(db, 'services', values) };
  });
  route('put', '/services/:id', 'admin', ({ db, user, body, id }) => {
    const before = found(one(db, 'SELECT * FROM services WHERE id = ?', id), 'This service');
    const values = readService(body);
    update(db, 'services', id, values);
    log(db, user.id, before.price === values.price ? `Edited ${values.name} in the price list` : `Changed the price of ${values.name} from ${money(before.price)} to ${money(values.price)} birr`, '/settings/prices');
    if (before.price !== values.price) notify(db, user, 'service_changed', { title: values.name, link: '', detail: `${money(before.price)} → ${money(values.price)}` });
    return { id };
  });
}
