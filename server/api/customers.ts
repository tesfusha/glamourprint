import { can, CONTACT_KINDS, phoneDigits, todayInAddis } from '../../shared/domain.ts';
import { all, insert, log, now, one, run, update, type Db, type Row } from '../db.ts';
import { bad, choice, day, found, HttpError, like, rowId, text, type Route, type User } from '../http.ts';
import { notify } from '../notify.ts';

const read = (body: Row) => {
  const phone = text(body, 'phone', 'Phone', { max: 40 });
  return {
    name: text(body, 'name', 'Customer name', { required: true, max: 160 }),
    contact_person: text(body, 'contact_person', 'Contact person', { max: 120 }),
    phone, phone_digits: phoneDigits(phone),
    alt_phone: text(body, 'alt_phone', 'Other phone', { max: 40 }),
    email: text(body, 'email', 'Email', { max: 160 }),
    tin: text(body, 'tin', 'TIN', { max: 30 }),
    address: text(body, 'address', 'Address', { max: 240 }),
    source: text(body, 'source', 'Source', { max: 60 }),
    notes: text(body, 'notes', 'Notes', { max: 2000 }),
  };
};
const samePhone = (db: Db, digits: string, exceptId = 0) =>
  digits ? one(db, 'SELECT id, name FROM customers WHERE phone_digits = ? AND id <> ? AND archived = 0', digits, exceptId) : undefined;
function refuseDuplicate(db: Db, body: Row, digits: string, exceptId = 0) {
  const match = samePhone(db, digits, exceptId);
  if (match && !body.allow_duplicate) {
    throw new HttpError(409, '{name} already uses this phone number', { code: 'duplicate', id: match.id, name: match.name, vars: { name: match.name } });
  }
}

function add(db: Db, user: User, body: Row): number {
  const values = read(body);
  refuseDuplicate(db, body, values.phone_digits);
  const id = insert(db, 'customers', { ...values, created_at: now(), created_by: user.id });
  log(db, user.id, `Added customer ${values.name}`, `/customers/${id}`);
  notify(db, user, 'customer_new', { title: values.name, link: `/customers/${id}` });
  return id;
}
/** The customer on an opportunity, proforma or job. A new one is saved together with it, or not at all. */
export function customerFor(db: Db, user: User, body: Row): number {
  if (body.new_customer && typeof body.new_customer === 'object') return add(db, user, body.new_customer);
  const id = rowId(body, 'customer_id', 'customer');
  if (!one(db, 'SELECT 1 FROM customers WHERE id = ? AND archived = 0', id)) bad('Choose a valid {label}', { label: 'customer' });
  return id;
}

/** Writes what happened with an opportunity or proforma into the customer's calls and messages, so nobody has to. */
export function recordContact(db: Db, user: User, customer_id: number, note: string, link: string, options: { kind?: string; follow_up_on?: string | null } = {}) {
  insert(db, 'contacts', { customer_id, kind: options.kind ?? 'Note', note, link, follow_up_on: options.follow_up_on ?? null, user_id: user.id, created_at: now() });
}
/** The customer answered, so nobody has to call about this page any more. */
export const contactAnswered = (db: Db, link: string) => run(db, 'UPDATE contacts SET done_at = ? WHERE link = ? AND follow_up_on IS NOT NULL AND done_at IS NULL', now(), link);

export function customerRoutes(route: Route) {
  route('get', '/customers', 'customers.view', ({ db, query }) => {
    const q = String(query.q ?? '').trim();
    const digits = q.replace(/\D/g, '').replace(/^0+/, '');
    const where = `c.archived = ? AND (c.name LIKE ? ESCAPE '\\' OR c.contact_person LIKE ? ESCAPE '\\' OR c.tin LIKE ? ESCAPE '\\' OR (? <> '' AND c.phone_digits LIKE ?))
      ${query.show === 'owing' ? 'AND s.balance > 0' : ''}`;
    const args = [query.show === 'archived' ? 1 : 0, like(q), like(q), like(q), digits, `%${digits}%`];
    const from = `FROM customers c LEFT JOIN (
        SELECT j.customer_id, SUM(m.balance) AS balance, SUM(j.stage <> 'delivered' AND j.cancelled_at IS NULL) AS open_jobs, MAX(j.created_at) AS last_job
        FROM jobs j JOIN job_money m ON m.job_id = j.id GROUP BY j.customer_id
      ) s ON s.customer_id = c.id WHERE ${where}`;
    return {
      rows: all(db, `SELECT c.*, COALESCE(s.balance, 0) AS balance, COALESCE(s.open_jobs, 0) AS open_jobs, s.last_job ${from} ORDER BY c.name COLLATE NOCASE LIMIT 300`, ...args),
      count: one(db, `SELECT COUNT(*) AS n ${from}`, ...args)!.n,
    };
  });

  route('get', '/customers/:id', 'customers.view', ({ db, user, id }) => ({
    customer: found(one(db, 'SELECT * FROM customers WHERE id = ?', id), 'This customer'),
    contacts: all(db, 'SELECT k.*, u.name AS user_name FROM contacts k LEFT JOIN users u ON u.id = k.user_id WHERE customer_id = ? ORDER BY k.id DESC', id),
    opportunities: can(user.role, 'opportunities.view') ? all(db, 'SELECT id, number, title, status, needed_on FROM opportunities WHERE customer_id = ? ORDER BY id DESC', id) : [],
    proformas: all(db, 'SELECT id, number, subject, status, issue_date, valid_until, total FROM proformas WHERE customer_id = ? ORDER BY id DESC', id),
    jobs: all(db, `SELECT j.id, j.number, j.title, j.stage, j.due_date, j.total, j.cancelled_at, j.created_at, m.paid, m.balance
      FROM jobs j JOIN job_money m ON m.job_id = j.id WHERE j.customer_id = ? ORDER BY j.id DESC`, id),
    payments: all(db, `SELECT p.*, j.number AS job_number FROM payments p JOIN jobs j ON j.id = p.job_id WHERE j.customer_id = ? AND p.voided_at IS NULL ORDER BY p.paid_on DESC, p.id DESC`, id),
  }));

  route('post', '/customers', 'customers.edit', ({ db, user, body }) => ({ id: add(db, user, body) }));
  route('put', '/customers/:id', 'customers.edit', ({ db, user, body, id }) => {
    found(one(db, 'SELECT id FROM customers WHERE id = ?', id), 'This customer');
    const values = read(body);
    refuseDuplicate(db, body, values.phone_digits, id);
    update(db, 'customers', id, values);
    log(db, user.id, `Edited customer ${values.name}`, `/customers/${id}`);
    notify(db, user, 'customer_changed', { title: values.name, link: `/customers/${id}` });
    return { id };
  });
  route('post', '/customers/:id/archive', 'customers.edit', ({ db, user, body, id }) => {
    const customer = found(one(db, 'SELECT name FROM customers WHERE id = ?', id), 'This customer');
    const open = one(db, "SELECT COUNT(*) AS n FROM jobs WHERE customer_id = ? AND stage <> 'delivered' AND cancelled_at IS NULL", id)!.n;
    if (body.archived && open) bad('This customer still has open jobs. Deliver or cancel them first.');
    update(db, 'customers', id, { archived: body.archived ? 1 : 0 });
    log(db, user.id, `${body.archived ? 'Archived' : 'Restored'} customer ${customer.name}`, `/customers/${id}`);
    return { id };
  });

  route('post', '/customers/:id/contacts', 'customers.edit', ({ db, user, body, id }) => {
    found(one(db, 'SELECT id FROM customers WHERE id = ?', id), 'This customer');
    return {
      id: insert(db, 'contacts', {
        customer_id: id, kind: choice(body, 'kind', 'contact type', CONTACT_KINDS), note: text(body, 'note', 'Note', { required: true, max: 1000 }),
        link: /^\/(opportunities|proformas|jobs)\/\d+$/.test(String(body.link ?? '')) ? String(body.link) : '',
        follow_up_on: body.follow_up_on ? day(body, 'follow_up_on', 'Follow-up date') : null, user_id: user.id, created_at: now(),
      }),
    };
  });
  route('post', '/contacts/:id/done', 'customers.edit', ({ db, id }) => {
    run(db, 'UPDATE contacts SET done_at = ? WHERE id = ? AND done_at IS NULL', now(), id);
    return { id };
  });

  route('post', '/import/customers', 'customers.edit', ({ db, user, body }) => {
    const rows: Row[] = Array.isArray(body.rows) ? body.rows : [];
    if (!rows.length || rows.length > 5000) bad('Import between 1 and 5,000 rows at a time');
    let added = 0;
    const skipped: { row: number; reason: string }[] = [];
    rows.forEach((row, index) => {
      try {
        const values = read(row);
        const match = samePhone(db, values.phone_digits);
        if (match) skipped.push({ row: index + 2, reason: `Same phone as ${match.name}` });
        else { insert(db, 'customers', { ...values, created_at: now(), created_by: user.id }); added++; }
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        skipped.push({ row: index + 2, reason: error.message.replace('{label}', error.details.vars?.label ?? '') });
      }
    });
    log(db, user.id, `Imported ${added} customers`, '/customers');
    return { added, skipped, on: todayInAddis() };
  });
}
