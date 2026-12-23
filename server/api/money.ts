import { EXPENSE_CATEGORIES, money, PAYMENT_METHODS, todayInAddis, can } from '../../shared/domain.ts';
import { all, insert, log, nextNumber, now, one, update } from '../db.ts';
import { amount, bad, choice, day, found, HttpError, like, rowId, text, type Route } from '../http.ts';
import { notify } from '../notify.ts';
import { loadJob } from './jobs.ts';

const LIVE = 'voided_at IS NULL';
// Stored times are UTC; Addis Ababa is always three hours ahead.
const localDay = (column: string) => `date(${column}, '+3 hours')`;

export function moneyRoutes(route: Route) {
  route('get', '/unpaid', 'money.view', ({ db }) => ({
    rows: all(db, `SELECT j.id, j.number, j.title, j.stage, j.created_at, j.delivered_at, j.total, m.paid, m.balance, j.customer_id, c.name AS customer_name, c.phone AS customer_phone
      FROM jobs j JOIN job_money m ON m.job_id = j.id JOIN customers c ON c.id = j.customer_id WHERE m.balance > 0
      ORDER BY j.stage = 'delivered' DESC, COALESCE(j.delivered_at, j.created_at)`),
    refunds: all(db, `SELECT j.id, j.number, j.title, m.paid, c.name AS customer_name FROM jobs j JOIN job_money m ON m.job_id = j.id JOIN customers c ON c.id = j.customer_id
      WHERE j.cancelled_at IS NOT NULL AND m.paid > 0`),
  }));

  route('get', '/payments', 'money.view', ({ db, query }) => ({
    rows: all(db, `SELECT p.*, j.number AS job_number, j.title, c.name AS customer_name, u.name AS user_name FROM payments p JOIN jobs j ON j.id = p.job_id JOIN customers c ON c.id = j.customer_id
      LEFT JOIN users u ON u.id = p.user_id WHERE p.number LIKE ? ESCAPE '\\' OR p.reference LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\' OR j.number LIKE ? ESCAPE '\\'
      ORDER BY p.paid_on DESC, p.id DESC LIMIT 300`, like(query.q), like(query.q), like(query.q), like(query.q)),
    today: all(db, `SELECT method, SUM(amount) AS amount FROM payments WHERE ${LIVE} AND paid_on = ? GROUP BY method ORDER BY 2 DESC`, todayInAddis()),
  }));
  route('get', '/payments/:id', 'money.view', ({ db, id }) => {
    const payment = found(one(db, 'SELECT p.*, u.name AS user_name FROM payments p LEFT JOIN users u ON u.id = p.user_id WHERE p.id = ?', id), 'This payment');
    return {
      payment,
      job: one(db, 'SELECT j.id, j.number, j.title, j.total, m.paid, m.balance FROM jobs j JOIN job_money m ON m.job_id = j.id WHERE j.id = ?', payment.job_id),
      customer: one(db, 'SELECT c.* FROM customers c JOIN jobs j ON j.customer_id = c.id WHERE j.id = ?', payment.job_id),
    };
  });

  route('post', '/payments', 'payments.record', ({ db, user, body }) => {
    const job = loadJob(db, rowId(body, 'job_id', 'job'));
    const refund = body.refund === true;
    const value = amount(body, 'amount', 'Amount', 1);
    const method = choice(body, 'method', 'payment method', PAYMENT_METHODS);
    const reference = text(body, 'reference', 'Reference', { max: 80 });
    const paid_on = day(body, 'paid_on', 'Date');
    if (paid_on > todayInAddis()) bad('The payment date is in the future');
    const { paid, balance } = one(db, 'SELECT paid, balance FROM job_money WHERE job_id = ?', job.id)!;
    if (refund) {
      if (!can(user.role, 'payments.void')) throw new HttpError(403, 'Only the admin or finance can record a refund');
      if (value > paid) bad('Only {paid} birr has been paid on this job', { paid: money(paid) });
    } else {
      if (job.cancelled_at) bad('This job is cancelled. Restore it first.');
      if (job.approval !== 'ok') bad('The sales manager has not approved the price of this job yet');
      if (value > balance) bad('Only {balance} birr is still due on this job', { balance: money(balance) });
      // The same bank or Telebirr slip must not be counted twice.
      const used = reference && one(db, `SELECT number FROM payments WHERE ${LIVE} AND method = ? AND reference = ? COLLATE NOCASE`, method, reference);
      if (used) bad('Reference {reference} is already recorded on receipt {number}', { reference, number: used.number });
    }
    const number = nextNumber(db, 'RC');
    const id = insert(db, 'payments', {
      number, job_id: job.id, amount: refund ? -value : value, method, reference, paid_on, note: text(body, 'note', 'Note', { max: 300 }), user_id: user.id, created_at: now(),
    });
    log(db, user.id, `${refund ? 'Refunded' : 'Received'} ${money(value)} birr (${method}) on job ${job.number}`, `/payments/${id}`);
    notify(db, user, refund ? 'payment_refund' : 'payment_in', { title: job.title, link: `/payments/${id}`, detail: `${money(value)}, ${method}` });
    return { id, number };
  });
  route('post', '/payments/:id/void', 'payments.void', ({ db, user, body, id }) => {
    const payment = found(one(db, 'SELECT * FROM payments WHERE id = ?', id), 'This payment');
    if (payment.voided_at) return { id };
    const paid = one(db, 'SELECT paid FROM job_money WHERE job_id = ?', payment.job_id)!.paid;
    if (paid - payment.amount < 0) bad('Void the refund on this job first');
    const reason = text(body, 'reason', 'Reason', { required: true, max: 300 });
    update(db, 'payments', id, { voided_at: now(), void_reason: reason });
    log(db, user.id, `Voided receipt ${payment.number} (${money(payment.amount)} birr): ${reason}`, `/payments/${id}`);
    notify(db, user, 'payment_void', { title: payment.number, link: `/payments/${id}`, detail: reason, to: [payment.user_id] });
    return { id };
  });

  route('get', '/expenses', 'expenses', ({ db, query }) => ({
    rows: all(db, `SELECT e.*, u.name AS user_name, p.number AS purchase_number FROM expenses e LEFT JOIN users u ON u.id = e.user_id LEFT JOIN purchases p ON p.id = e.purchase_id WHERE e.description LIKE ? ESCAPE '\\' OR e.category LIKE ? ESCAPE '\\'
      ORDER BY e.spent_on DESC, e.id DESC LIMIT 300`, like(query.q), like(query.q)),
  }));
  route('post', '/expenses', 'expenses', ({ db, user, body }) => {
    const row = {
      spent_on: day(body, 'spent_on', 'Date'), category: choice(body, 'category', 'category', EXPENSE_CATEGORIES), description: text(body, 'description', 'Description', { required: true, max: 240 }),
      amount: amount(body, 'amount', 'Amount', 1), method: choice(body, 'method', 'payment method', PAYMENT_METHODS),
    };
    if (row.spent_on > todayInAddis()) bad('The payment date is in the future');
    const id = insert(db, 'expenses', { ...row, user_id: user.id, created_at: now() });
    log(db, user.id, `Recorded expense ${row.description} (${money(row.amount)} birr)`, '/money/expenses');
    notify(db, user, 'expense_new', { title: row.description, link: '/money/expenses', detail: `${money(row.amount)}, ${row.method}` });
    return { id };
  });
  route('post', '/expenses/:id/void', 'expenses', ({ db, user, body, id }) => {
    const expense = found(one(db, 'SELECT * FROM expenses WHERE id = ?', id), 'This expense');
    if (expense.voided_at) return { id };
    const reason = text(body, 'reason', 'Reason', { required: true, max: 300 });
    update(db, 'expenses', id, { voided_at: now(), void_reason: reason });
    log(db, user.id, `Voided expense ${expense.description} (${money(expense.amount)} birr): ${reason}`, '/money/expenses');
    notify(db, user, 'expense_void', { title: expense.description, link: '/money/expenses', detail: reason });
    return { id };
  });

  route('get', '/reports', 'reports', ({ db, query }) => {
    const from = day(query, 'from', 'From');
    const to = day(query, 'to', 'To');
    if (to < from) bad('The end date is before the start date');
    const range = [from, to];
    const inRange = `${localDay('j.created_at')} BETWEEN ? AND ? AND j.cancelled_at IS NULL`;
    const collected = `SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE ${LIVE} AND paid_on BETWEEN ? AND ?`;
    const spent = `SELECT COALESCE(SUM(amount), 0) AS n FROM expenses WHERE ${LIVE} AND spent_on BETWEEN ? AND ?`;
    const [year, month] = to.split('-').map(Number);
    const months = Array.from({ length: 6 }, (_, index) => {
      const first = new Date(Date.UTC(year, month - 6 + index, 1));
      const bounds = [first.toISOString().slice(0, 10), new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).toISOString().slice(0, 10)];
      return { month: bounds[0], collected: one(db, collected, ...bounds)!.n, spent: one(db, spent, ...bounds)!.n };
    });
    return {
      collected: one(db, collected, ...range)!.n,
      spent: one(db, spent, ...range)!.n,
      unpaid: one(db, 'SELECT COALESCE(SUM(balance), 0) AS n FROM job_money')!.n,
      booked: one(db, `SELECT COUNT(*) AS jobs, COALESCE(SUM(j.subtotal - j.discount), 0) AS net, COALESCE(SUM(j.vat), 0) AS vat, COALESCE(SUM(j.total), 0) AS total FROM jobs j WHERE ${inRange}`, ...range),
      purchased: one(db, `SELECT COUNT(*) AS orders, COALESCE(SUM(subtotal), 0) AS net, COALESCE(SUM(vat), 0) AS vat FROM purchases p JOIN purchase_state x ON x.purchase_id = p.id WHERE x.counted AND p.ordered_on BETWEEN ? AND ?`, ...range),
      to_suppliers: one(db, 'SELECT COALESCE(SUM(balance), 0) AS n FROM purchase_state')!.n,
      by_supplier: all(db, `SELECT s.id, s.name, COUNT(*) AS orders, SUM(p.total) AS amount FROM purchases p JOIN suppliers s ON s.id = p.supplier_id JOIN purchase_state x ON x.purchase_id = p.id
        WHERE x.counted AND p.ordered_on BETWEEN ? AND ? GROUP BY s.id ORDER BY 4 DESC LIMIT 8`, ...range),
      material_cost: Math.round(one(db, `SELECT COALESCE(-SUM(qty * unit_cost), 0) AS n FROM stock_moves WHERE type IN ('use', 'waste', 'return') AND ${localDay('created_at')} BETWEEN ? AND ?`, ...range)!.n),
      delivered: one(db, `SELECT COUNT(*) AS jobs, COALESCE(SUM(${localDay('delivered_at')} <= due_date), 0) AS on_time FROM jobs WHERE cancelled_at IS NULL AND ${localDay('delivered_at')} BETWEEN ? AND ?`, ...range),
      proformas: one(db, `SELECT COUNT(*) AS issued, COALESCE(SUM(status = 'accepted'), 0) AS accepted, COALESCE(SUM(status = 'declined'), 0) AS declined, COALESCE(SUM(total), 0) AS value
        FROM proformas WHERE status <> 'draft' AND issue_date BETWEEN ? AND ?`, ...range),
      by_method: all(db, `SELECT method AS name, SUM(amount) AS amount FROM payments WHERE ${LIVE} AND paid_on BETWEEN ? AND ? GROUP BY method ORDER BY 2 DESC`, ...range),
      by_expense: all(db, `SELECT category AS name, SUM(amount) AS amount FROM expenses WHERE ${LIVE} AND spent_on BETWEEN ? AND ? GROUP BY category ORDER BY 2 DESC`, ...range),
      by_service: all(db, `SELECT COALESCE(s.name, 'Other work') AS name, SUM(l.line_total) AS amount, COUNT(DISTINCT j.id) AS jobs FROM line_items l JOIN jobs j ON j.id = l.job_id
        LEFT JOIN services s ON s.id = l.service_id WHERE ${inRange} GROUP BY 1 ORDER BY 2 DESC LIMIT 8`, ...range),
      by_customer: all(db, `SELECT c.id, c.name, COUNT(*) AS jobs, SUM(j.total) AS amount FROM jobs j JOIN customers c ON c.id = j.customer_id WHERE ${inRange} GROUP BY c.id ORDER BY 4 DESC LIMIT 8`, ...range),
      by_material: all(db, `SELECT a.name, a.unit, -SUM(s.qty) AS used, ROUND(-SUM(s.qty * s.unit_cost)) AS amount FROM stock_moves s JOIN materials a ON a.id = s.material_id
        WHERE s.type IN ('use', 'waste', 'return') AND ${localDay('s.created_at')} BETWEEN ? AND ? GROUP BY a.id ORDER BY 4 DESC LIMIT 8`, ...range),
      months,
    };
  });
}
