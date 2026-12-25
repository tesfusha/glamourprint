import { addDays, can, formatDate, quantity, ROLES, todayInAddis, type Role, type Settings } from '../../shared/domain.ts';
import { search } from '../../shared/search.ts';
import { all, getSettings, insert, log, now, one, run, saveSettings, update, type Db, type Row } from '../db.ts';
import { hashPassword, newPassword } from '../auth.ts';
import { bad, choice, found, like, num, rowId, text, type Route } from '../http.ts';
import { unclosedDay } from './closing.ts';
import { countDue, countLate } from './counts.ts';
import { countingNow } from './stock.ts';
import { hideMoney, JOB_LIST, parseExpected } from './jobs.ts';

const ROLE_KEYS = Object.keys(ROLES) as Role[];
export function readUsername(body: Row): string {
  const username = text(body, 'username', 'Username', { required: true, max: 40 });
  if (!/^[a-z0-9._-]{3,}$/i.test(username)) bad('Use at least 3 letters or numbers for the username, without spaces');
  return username.toLowerCase();
}

function readTime(body: Row, key: string, usual: string): string {
  const time = body[key] == null ? usual : String(body[key]);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) bad('Choose a valid {label}', { label: 'time' });
  return time;
}

export function adminRoutes(route: Route) {
  // ---------------------------------------------------------------- Today
  route('get', '/today', 'jobs.view', ({ db, user }) => {
    const today = todayInAddis();
    const open = "j.cancelled_at IS NULL AND j.stage <> 'delivered'";
    const result: Row = {
      stages: Object.fromEntries(all(db, `SELECT stage, COUNT(*) AS jobs, SUM(due_date < ? AND stage <> 'ready') AS late FROM jobs j WHERE ${open} GROUP BY stage`, today).map((row) => [row.stage, row])),
      due: all(db, `${JOB_LIST} WHERE ${open} AND j.due_date <= ? ORDER BY j.due_date, j.urgent DESC LIMIT 12`, addDays(today, 1)).map((row) => hideMoney(row, user)),
      mine: all(db, `${JOB_LIST} WHERE ${open} AND j.assigned_to = ? ORDER BY j.urgent DESC, j.due_date LIMIT 12`, user.id).map((row) => hideMoney(row, user)),
      low: !can(user.role, 'stock.view') ? [] : all(db, `SELECT m.id, m.name, m.unit, m.quantity, m.reorder_level, COALESCE(o.qty, 0) AS on_order FROM materials m LEFT JOIN on_order o ON o.material_id = m.id
        WHERE m.active = 1 AND m.quantity <= m.reorder_level
          -- A paper that was never in the store has not run out.
          AND (m.reorder_level > 0 OR EXISTS (SELECT 1 FROM stock_moves s WHERE s.material_id = m.id)) ORDER BY m.quantity / MAX(m.reorder_level, 0.001) LIMIT 20`).filter((row) => !countingNow(db, user).has(row.id)).slice(0, 8),
      arriving: !can(user.role, 'stock.view') ? [] : all(db, `SELECT p.id, p.number, p.expected_on, s.name AS supplier_name, x.status FROM purchases p JOIN suppliers s ON s.id = p.supplier_id JOIN purchase_state x ON x.purchase_id = p.id
        WHERE x.status IN ('ordered', 'part') ORDER BY p.expected_on IS NULL, p.expected_on LIMIT 8`),
    };
    // What this person has to do before somebody else can go on.
    const todo: Row[] = [];
    if (can(user.role, 'prices.set')) {
      todo.push(...all(db, `SELECT CASE WHEN o.price_draft <> '' THEN 'send_price' ELSE 'price' END AS kind, o.urgent AS urgent, '/opportunities/' || o.id AS link, o.title, c.name || ' · ' || o.number AS detail, o.needed_on AS day FROM opportunities o JOIN customers c ON c.id = o.customer_id WHERE o.status = 'new' ORDER BY o.urgent DESC, o.needed_on IS NULL, o.needed_on, o.id LIMIT 60`));
      todo.push(...all(db, `SELECT 'approve_proforma' AS kind, COALESCE((SELECT o.urgent FROM opportunities o WHERE o.proforma_id = p.id), 0) AS urgent, '/proformas/' || p.id AS link, p.subject AS title, c.name || ' · ' || p.number AS detail FROM proformas p JOIN customers c ON c.id = p.customer_id WHERE p.approval = 'waiting' AND p.status IN ('draft', 'sent') ORDER BY urgent DESC, p.id LIMIT 60`));
      todo.push(...all(db, `SELECT 'approve_job' AS kind, j.urgent AS urgent, '/jobs/' || j.id AS link, j.title, c.name || ' · ' || j.number AS detail, j.due_date AS day FROM jobs j JOIN customers c ON c.id = j.customer_id WHERE j.approval = 'waiting' AND j.cancelled_at IS NULL ORDER BY j.urgent DESC, j.due_date, j.id LIMIT 60`));
      todo.push(...all(db, `SELECT 'handover' AS kind, j.urgent AS urgent, '/jobs/' || j.id AS link, j.title, u.name || ': ' || j.handover_reason AS detail, j.due_date AS day FROM jobs j JOIN users u ON u.id = j.handover_by WHERE j.handover_at IS NOT NULL AND j.stage = 'ready' AND j.cancelled_at IS NULL ORDER BY j.urgent DESC, j.due_date, j.id LIMIT 60`));
    }
    if (can(user.role, 'purchases.approve')) todo.push(...all(db, `SELECT 'approve_purchase' AS kind, '/purchases/' || p.id AS link, s.name AS title, p.number AS detail FROM purchases p JOIN suppliers s ON s.id = p.supplier_id WHERE p.approval = 'waiting' AND p.cancelled_at IS NULL AND (? = 'owner' OR p.created_by <> ?) ORDER BY p.id LIMIT 60`, user.role, user.id));
    if (can(user.role, 'extra.approve')) todo.push(...all(db, `SELECT 'approve_extra' AS kind, j.urgent AS urgent, '/jobs/' || j.id AS link, j.title, r.qty || ' ' || m.unit || ' ' || m.name || ': ' || r.reason AS detail FROM material_requests r JOIN jobs j ON j.id = r.job_id JOIN materials m ON m.id = r.material_id WHERE r.status = 'waiting' AND j.cancelled_at IS NULL ORDER BY j.urgent DESC, r.id LIMIT 60`));
    if (can(user.role, 'payments.confirm')) todo.push(...all(db, `SELECT 'confirm_payment' AS kind, j.urgent AS urgent, '/payments/' || p.id AS link, j.title, c.name || ' · ' || p.method || ' · ' || p.number AS detail FROM payments p JOIN jobs j ON j.id = p.job_id JOIN customers c ON c.id = j.customer_id WHERE p.confirmed_at IS NULL AND p.voided_at IS NULL ORDER BY j.urgent DESC, p.id LIMIT 60`));
    // Work handed over on credit comes back on the day finance asks again. The manager who gave it hears when the payment day has passed.
    const debts = `SELECT 'collect_credit' AS kind, j.urgent AS urgent, '/jobs/' || j.id AS link, j.title, c.name || ' · ' || c.phone || ' · ' || j.number AS detail, j.credit_due AS day FROM jobs j JOIN customers c ON c.id = j.customer_id JOIN job_money m ON m.job_id = j.id WHERE j.stage = 'delivered' AND j.cancelled_at IS NULL AND m.balance > 0`;
    if (can(user.role, 'money.all')) todo.push(...all(db, `${debts} AND j.credit_follow_on <= ? ORDER BY j.credit_due, j.id LIMIT 60`, today));
    else if (can(user.role, 'prices.set')) todo.push(...all(db, `${debts} AND j.credit_due < ? AND j.credit_by = ? ORDER BY j.credit_due, j.id LIMIT 60`, today, user.id).map((row) => ({ ...row, kind: 'credit_late' })));
    if (can(user.role, 'closing')) {
      const day = unclosedDay(db, today);
      if (day) todo.push({ kind: 'close_day', link: `/closing?day=${day}`, title: formatDate(day), detail: '', day });
    }
    if (can(user.role, 'counts.accept')) todo.push(...all(db, "SELECT 'check_count' AS kind, '/counts/' || id AS link, number AS title, category AS detail FROM stock_counts WHERE status = 'submitted' AND (? = 'owner' OR submitted_by <> ?) ORDER BY id", user.role, user.id));
    if (countDue(db, user)) todo.push({ kind: 'count_stock', link: '/counts', title: 'Stock count', detail: '' });
    else if (can(user.role, 'counts.accept')) {
      const day = countLate(db);
      if (day) todo.push({ kind: 'count_late', link: '/counts', title: 'Stock count', detail: '', day });
    }
    if (can(user.role, 'opportunities.edit')) {
      todo.push(...all(db, `SELECT 'quote' AS kind, o.urgent AS urgent, '/opportunities/' || o.id AS link, o.title, c.name || ' · ' || o.number AS detail, o.needed_on AS day FROM opportunities o JOIN customers c ON c.id = o.customer_id WHERE o.status = 'priced' AND o.created_by = ? ORDER BY o.urgent DESC, o.priced_at LIMIT 60`, user.id));
      todo.push(...all(db, `SELECT 'fix_proforma' AS kind, COALESCE((SELECT o.urgent FROM opportunities o WHERE o.proforma_id = p.id), 0) AS urgent, '/proformas/' || p.id AS link, p.subject AS title, p.approval_note AS detail FROM proformas p WHERE p.approval = 'returned' AND p.status IN ('draft', 'sent') AND p.created_by = ? ORDER BY urgent DESC, p.id LIMIT 60`, user.id));
      todo.push(...all(db, `SELECT 'fix_job' AS kind, urgent AS urgent, '/jobs/' || id AS link, title, approval_note AS detail FROM jobs WHERE approval = 'returned' AND cancelled_at IS NULL AND created_by = ? ORDER BY urgent DESC, id LIMIT 60`, user.id));
    }
    // Whatever leaves the store for a job is written down the same day, so the monthly count has little to find.
    if (user.role === 'stock') {
      for (const job of all(db, "SELECT id, title, urgent, due_date, expected_materials FROM jobs WHERE (stage IN ('printing', 'finishing', 'ready') OR (stage = 'delivered' AND delivered_at >= ?)) AND cancelled_at IS NULL AND approval = 'ok' ORDER BY urgent DESC, due_date, id LIMIT 200", addDays(today, -7))) {
        // Also what is not in the stock list, and work that moved on before it was written down.
        const left = parseExpected(job.expected_materials).filter((row) => !row.done);
        if (left.length) todo.push({ kind: 'give_material', urgent: job.urgent, link: `/jobs/${job.id}`, title: job.title, detail: left.map((row) => (row.qty ? `${quantity(row.qty)} ${row.unit} ${row.name}` : row.name)).join(', '), day: job.due_date });
      }
    }
    if (can(user.role, 'jobs.move')) todo.push(...all(db, `SELECT 'fix_design' AS kind, urgent AS urgent, '/jobs/' || id AS link, title, design_feedback AS detail, due_date AS day FROM jobs WHERE design_feedback <> '' AND stage = 'design' AND cancelled_at IS NULL AND assigned_to = ? ORDER BY urgent DESC, due_date, id LIMIT 60`, user.id));
    if (can(user.role, 'jobs.edit')) todo.push(...all(db, `SELECT 'ask_client' AS kind, j.urgent AS urgent, '/jobs/' || j.id AS link, j.title, c.name || ' · ' || j.number AS detail, j.due_date AS day FROM jobs j JOIN customers c ON c.id = j.customer_id WHERE j.stage = 'approval' AND j.cancelled_at IS NULL AND j.created_by = ? ORDER BY j.urgent DESC, j.due_date, j.id LIMIT 60`, user.id));
    // The work waits on the shelf until sales has called.
    if (user.role === 'sales') todo.push(...all(db, `SELECT 'tell_ready' AS kind, j.urgent AS urgent, '/jobs/' || j.id AS link, j.title, c.name || ' · ' || c.phone || ' · ' || j.number AS detail, j.due_date AS day FROM jobs j JOIN customers c ON c.id = j.customer_id WHERE j.stage = 'ready' AND j.cancelled_at IS NULL AND j.handover_at IS NULL ORDER BY j.urgent DESC, j.due_date, j.id LIMIT 60`));
    // A customer waits on Telegram. Whoever answers this customer sees it first, and the manager when it takes twice as long.
    const wait = getSettings(db).telegram_wait;
    if (wait && (user.role === 'sales' || user.role === 'manager')) {
      const late = new Date(Date.now() - wait * (user.role === 'manager' ? 2 : 1) * 60_000).toISOString();
      todo.push(...all(db, `SELECT 'answer_telegram' AS kind, 1 AS urgent, '/telegram/' || g.id AS link, COALESCE(c.name, g.name) AS title, g.last_text AS detail FROM tg_chats g LEFT JOIN customers c ON c.id = g.customer_id
        WHERE g.kind = 'user' AND g.waiting_since <= ? AND (? = 'manager' OR g.owner_id IS NULL OR g.owner_id = ?) ORDER BY g.waiting_since LIMIT 60`, late, user.role, user.id));
    }
    if (can(user.role, 'purchases.edit')) todo.push(...all(db, `SELECT 'fix_purchase' AS kind, '/purchases/' || p.id AS link, s.name || ', ' || p.number AS title, p.approval_note AS detail FROM purchases p JOIN suppliers s ON s.id = p.supplier_id WHERE p.approval = 'rejected' AND p.cancelled_at IS NULL AND p.created_by = ? ORDER BY p.id LIMIT 60`, user.id));
    // A colleague who writes "urgent" beside a name lifts that work to the top, or puts it here until it is opened.
    const calls = all(db, `SELECT n.link, n.vars, n.detail, n.read_at, u.name AS actor FROM notifications n LEFT JOIN users u ON u.id = n.actor_id WHERE n.user_id = ? AND n.urgent = 1 AND n.notice = 'mention' ORDER BY n.id DESC LIMIT 200`, user.id);
    const called = new Set(calls.map((row) => row.link));
    for (const row of todo) if (called.has(row.link)) row.urgent = 1;
    const listed = new Set(todo.map((row) => row.link));
    for (const row of calls) {
      if (row.read_at || listed.has(row.link)) continue;
      listed.add(row.link);
      todo.push({ kind: 'mention', urgent: 1, link: row.link, title: JSON.parse(row.vars).title ?? '', detail: `${row.actor ?? ''}: ${row.detail}` });
    }
    // Urgent first, then whatever is due today or late. The rest keeps its order.
    const weight = (row: Row) => (row.urgent ? 0 : row.day && row.kind !== 'close_day' && row.day <= today ? 1 : 2);
    todo.sort((x, y) => weight(x) - weight(y));
    result.todo = todo;
    if (can(user.role, 'telegram')) {
      result.telegram = {
        unread: one(db, 'SELECT COUNT(*) AS n FROM tg_chats WHERE unread > 0')!.n,
        waiting: one(db, "SELECT COUNT(*) AS n FROM tg_chats WHERE waiting_since IS NOT NULL AND kind = 'user'")!.n,
        unlinked: one(db, "SELECT COUNT(*) AS n FROM tg_chats WHERE customer_id IS NULL AND kind = 'user'")!.n,
        failed: one(db, "SELECT COUNT(DISTINCT chat_id) AS n FROM tg_messages WHERE state = 'failed'")!.n,
        rows: all(db, "SELECT g.id, g.name, c.name AS customer_name, g.last_text, g.last_at, g.unread, g.waiting_since FROM tg_chats g LEFT JOIN customers c ON c.id = g.customer_id WHERE g.unread > 0 OR (g.waiting_since IS NOT NULL AND g.kind = 'user') ORDER BY g.waiting_since IS NULL, g.last_at DESC LIMIT 5"),
      };
    }
    if (can(user.role, 'proformas.view')) {
      result.waiting = all(db, `SELECT p.id, p.number, p.subject, p.valid_until, p.total, p.status, c.name AS customer_name, c.phone AS customer_phone FROM proformas p JOIN customers c ON c.id = p.customer_id
        WHERE p.status = 'sent' ORDER BY p.valid_until LIMIT 8`);
      result.followups = all(db, `SELECT k.id, k.note, k.kind, k.follow_up_on, k.customer_id, c.name AS customer_name, c.phone AS customer_phone FROM contacts k JOIN customers c ON c.id = k.customer_id
        WHERE k.done_at IS NULL AND k.follow_up_on <= ? ORDER BY k.follow_up_on LIMIT 12`, today);
    }
    if (can(user.role, 'money.all')) {
      result.unpaid = one(db, 'SELECT COALESCE(SUM(balance), 0) AS amount, COUNT(*) AS jobs FROM job_money WHERE balance > 0');
      result.collected_today = one(db, 'SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE voided_at IS NULL AND paid_on = ?', today)!.n;
    }
    if (can(user.role, 'reports')) {
      const month = `${today.slice(0, 7)}-01`;
      result.month = {
        collected: one(db, 'SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE voided_at IS NULL AND paid_on >= ?', month)!.n,
        spent: one(db, 'SELECT COALESCE(SUM(amount), 0) AS n FROM expenses WHERE voided_at IS NULL AND spent_on >= ?', month)!.n,
      };
      const startDay = addDays(today, -6);
      const inMap = new Map(all(db, 'SELECT paid_on AS day, COALESCE(SUM(amount), 0) AS n FROM payments WHERE voided_at IS NULL AND paid_on >= ? AND paid_on <= ? GROUP BY paid_on', startDay, today).map((r) => [r.day as string, r.n as number]));
      const outMap = new Map(all(db, 'SELECT spent_on AS day, COALESCE(SUM(amount), 0) AS n FROM expenses WHERE voided_at IS NULL AND spent_on >= ? AND spent_on <= ? GROUP BY spent_on', startDay, today).map((r) => [r.day as string, r.n as number]));
      result.cash_week = Array.from({ length: 7 }, (_, i) => {
        const d = addDays(startDay, i);
        return { day: d, collected: inMap.get(d) ?? 0, spent: outMap.get(d) ?? 0 };
      });
    }
    if (can(user.role, 'opportunities.view')) {
      const counts = Object.fromEntries(all(db, 'SELECT status, COUNT(*) AS n FROM opportunities GROUP BY status').map((r) => [r.status as string, r.n as number]));
      result.funnel = { new: counts.new ?? 0, priced: counts.priced ?? 0, quoted: counts.quoted ?? 0, lost: counts.lost ?? 0 };
    }
    {
      const startDay = addDays(today, -6);
      const opened = new Map(all(db, 'SELECT date(created_at, \'+3 hours\') AS day, COUNT(*) AS n FROM jobs WHERE cancelled_at IS NULL AND date(created_at, \'+3 hours\') >= ? GROUP BY day', startDay).map((r) => [r.day as string, r.n as number]));
      const done = new Map(all(db, 'SELECT date(delivered_at, \'+3 hours\') AS day, COUNT(*) AS n FROM jobs WHERE cancelled_at IS NULL AND delivered_at IS NOT NULL AND date(delivered_at, \'+3 hours\') >= ? GROUP BY day', startDay).map((r) => [r.day as string, r.n as number]));
      result.activity = Array.from({ length: 7 }, (_, i) => {
        const d = addDays(startDay, i);
        return { day: d, opened: opened.get(d) ?? 0, delivered: done.get(d) ?? 0 };
      });
    }
    if (can(user.role, 'admin')) {
      const settings = getSettings(db);
      result.setup = {
        company: Boolean(settings.tin), bank: settings.bank_accounts.length > 0,
        prices: Boolean(one(db, 'SELECT 1 FROM services WHERE price > 0 LIMIT 1')), suppliers: Boolean(one(db, 'SELECT 1 FROM suppliers LIMIT 1')), stock: Boolean(one(db, 'SELECT 1 FROM materials LIMIT 1')),
        staff: one(db, 'SELECT COUNT(*) AS n FROM users')!.n > 1,
      };
    }
    return result;
  });

  // Quick find: a caller's phone number, a name, or a document number.
  route('get', '/search', 'jobs.view', ({ db, user, query }) => {
    const q = String(query.q ?? '').trim();
    if (q.length < 2) return { rows: [] };
    const digits = q.replace(/\D/g, '').replace(/^0+/, '');
    const rows: Row[] = [];
    if (can(user.role, 'customers.view')) {
      rows.push(...all(db, `SELECT 'Customer' AS kind, '/customers/' || id AS link, name AS title, phone AS detail FROM customers
        WHERE archived = 0 AND (name LIKE ? ESCAPE '\\' OR contact_person LIKE ? ESCAPE '\\' OR tin LIKE ? ESCAPE '\\' OR (length(?) >= 3 AND phone_digits LIKE ?)) LIMIT 6`, like(q), like(q), like(q), digits, `%${digits}%`));
    }
    rows.push(...all(db, `SELECT 'Job' AS kind, '/jobs/' || j.id AS link, j.number || ' · ' || j.title AS title, c.name AS detail FROM jobs j JOIN customers c ON c.id = j.customer_id
      WHERE j.number LIKE ? ESCAPE '\\' OR j.title LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\' ORDER BY j.id DESC LIMIT 6`, like(q), like(q), like(q)));
    if (can(user.role, 'proformas.view')) {
      rows.push(...all(db, `SELECT 'Proforma' AS kind, '/proformas/' || p.id AS link, p.number || ' · ' || p.subject AS title, c.name AS detail FROM proformas p JOIN customers c ON c.id = p.customer_id
        WHERE p.number LIKE ? ESCAPE '\\' OR p.subject LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\' ORDER BY p.id DESC LIMIT 6`, like(q), like(q), like(q)));
    }
    if (can(user.role, 'opportunities.view')) {
      rows.push(...all(db, `SELECT 'Opportunity' AS kind, '/opportunities/' || o.id AS link, o.number || ' · ' || o.title AS title, c.name AS detail FROM opportunities o JOIN customers c ON c.id = o.customer_id
        WHERE o.number LIKE ? ESCAPE '\\' OR o.title LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\' ORDER BY o.id DESC LIMIT 6`, like(q), like(q), like(q)));
    }
    if (can(user.role, 'telegram')) rows.push(...all(db, `SELECT 'Telegram chat' AS kind, '/telegram/' || id AS link, name AS title, last_text AS detail FROM tg_chats WHERE name LIKE ? ESCAPE '\\\\' OR username LIKE ? ESCAPE '\\\\' ORDER BY last_at DESC LIMIT 6`, like(q), like(q)));
    if (can(user.role, 'stock.view')) rows.push(...search(all(db, "SELECT 'Material' AS kind, '/stock/' || id AS link, name AS title, location AS detail, category FROM materials WHERE active = 1 ORDER BY name"), q, (row) => `${row.title} ${row.category}`).slice(0, 6));
    if (can(user.role, 'purchases.view')) {
      rows.push(...all(db, `SELECT 'Supplier' AS kind, '/suppliers/' || id AS link, name AS title, phone AS detail FROM suppliers
        WHERE archived = 0 AND (name LIKE ? ESCAPE '\\' OR contact_person LIKE ? ESCAPE '\\' OR (length(?) >= 3 AND phone_digits LIKE ?)) LIMIT 6`, like(q), like(q), digits, `%${digits}%`));
      rows.push(...all(db, `SELECT 'Purchase' AS kind, '/purchases/' || p.id AS link, p.number AS title, s.name AS detail FROM purchases p JOIN suppliers s ON s.id = p.supplier_id
        WHERE p.number LIKE ? ESCAPE '\\' OR p.invoice_no LIKE ? ESCAPE '\\' ORDER BY p.id DESC LIMIT 6`, like(q), like(q)));
    }
    return { rows };
  });

  // ---------------------------------------------------------------- Settings
  route('put', '/settings', 'admin', ({ db, user, body }) => {
    const logo = body.logo == null ? '' : String(body.logo);
    if (logo && !/^https:\/\/\S+$/.test(logo) && !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(logo)) bad('Upload the logo as a PNG, JPG or WebP image');
    if (logo.length > 1_000_000) bad('Use a logo image smaller than 700 KB');
    const accounts: Row[] = Array.isArray(body.bank_accounts) ? body.bank_accounts : [];
    if (accounts.length > 8) bad('Use at most 8 payment accounts');
    const values: Settings = {
      company_name: text(body, 'company_name', 'Company name', { required: true }), legal_name: text(body, 'legal_name', 'Registered name'),
      tin: text(body, 'tin', 'TIN', { max: 30 }), vat_no: text(body, 'vat_no', 'VAT registration number', { max: 30 }),
      phone: text(body, 'phone', 'Phone', { max: 80 }), email: text(body, 'email', 'Email'), address: text(body, 'address', 'Address', { max: 300 }), website: text(body, 'website', 'Website'),
      logo, vat_rate: num(body, 'vat_rate', 'VAT rate', 0, 100), valid_days: Math.round(num(body, 'valid_days', 'Days valid', 1, 365)), deposit_percent: num(body, 'deposit_percent', 'Advance payment', 0, 100),
      deposit_for: body.deposit_for === 'gp' ? 'gp' : 'all',
      telegram_wait: body.telegram_wait == null ? 30 : Math.round(num(body, 'telegram_wait', 'Minutes', 0, 1440)),
      extra_material: body.extra_material === 'take' ? 'take' : 'ask', count_every: body.count_every === 'week' || body.count_every === 'off' ? body.count_every : 'month',
      count_by: body.count_by == null ? null : (found(one(db, 'SELECT id, role FROM users WHERE id = ? AND active = 1', rowId(body, 'count_by', 'staff member')), 'This staff member').id as number),
      count_day: body.count_day == null ? 1 : Math.round(num(body, 'count_day', 'day', 0, 6)), count_from: readTime(body, 'count_from', '09:00'), count_to: readTime(body, 'count_to', '11:00'),
      design_fee: body.design_fee == null ? 0 : Math.max(0, Math.round(Number(body.design_fee) || 0)),
      pickup_hours: text(body, 'pickup_hours', 'Pickup hours', { max: 160 }),
      terms: text(body, 'terms', 'Terms', { max: 2000 }),
      bank_accounts: accounts.map((account) => ({
        bank: text(account, 'bank', 'Bank', { required: true, max: 80 }), holder: text(account, 'holder', 'Account holder', { max: 120 }), number: text(account, 'number', 'Account number', { required: true, max: 60 }),
      })),
    };
    if (values.count_from >= values.count_to) bad('The count has to end after it starts');
    const before = getSettings(db);
    saveSettings(db, values);
    const accountsChanged = JSON.stringify(before.bank_accounts) !== JSON.stringify(values.bank_accounts);
    log(db, user.id, accountsChanged ? 'Changed the payment accounts printed on proformas' : 'Changed company settings', '/settings');
    return getSettings(db);
  });

  // ---------------------------------------------------------------- Staff
  const readTeam = (db: Db, body: Row) => (body.team_id == null ? null : (found(one(db, 'SELECT id FROM teams WHERE id = ?', rowId(body, 'team_id', 'team')), 'This team').id as number));
  route('get', '/staff', 'admin', ({ db }) => ({
    rows: all(db, 'SELECT u.id, u.name, u.username, u.role, u.phone, u.active, u.team_id, t.name AS team, u.created_at FROM users u LEFT JOIN teams t ON t.id = u.team_id ORDER BY u.active DESC, u.name'), teams: all(db, 'SELECT id, name FROM teams ORDER BY id'),
  }));
  route('post', '/staff', 'admin', ({ db, user, body }) => {
    const username = readUsername(body);
    if (one(db, 'SELECT 1 FROM users WHERE username = ?', username)) bad('The username {username} is taken', { username });
    const name = text(body, 'name', 'Name', { required: true, max: 120 });
    const role = choice(body, 'role', 'role', ROLE_KEYS);
    const id = insert(db, 'users', { name, username, role, team_id: readTeam(db, body), phone: text(body, 'phone', 'Phone', { max: 40 }), password_hash: hashPassword(newPassword(body.password)), created_at: now() });
    log(db, user.id, `Added ${name} as ${ROLES[role]}`, '/settings/staff');
    return { id };
  });
  route('put', '/staff/:id', 'admin', ({ db, user, body, id }) => {
    const before = found(one(db, 'SELECT * FROM users WHERE id = ?', id), 'This staff member');
    const role = choice(body, 'role', 'role', ROLE_KEYS);
    const active = body.active === false ? 0 : 1;
    const otherOwners = one(db, "SELECT COUNT(*) AS n FROM users WHERE role = 'owner' AND active = 1 AND id <> ?", id)!.n;
    if (before.role === 'owner' && !otherOwners && (role !== 'owner' || !active)) bad('Keep at least one active admin account');
    const name = text(body, 'name', 'Name', { required: true, max: 120 });
    update(db, 'users', id, { name, role, active, phone: text(body, 'phone', 'Phone', { max: 40 }), ...(body.team_id === undefined ? {} : { team_id: readTeam(db, body) }) });
    if (body.password) update(db, 'users', id, { password_hash: hashPassword(newPassword(body.password)) });
    // A new password or a closed account signs that person out everywhere.
    if ((body.password && id !== user.id) || !active) run(db, 'DELETE FROM sessions WHERE user_id = ?', id);
    log(db, user.id, `${active ? 'Edited' : 'Closed'} the account of ${name}${body.password ? ' and reset the password' : ''}`, '/settings/staff');
    return { id };
  });

  route('get', '/activity', 'admin', ({ db, query }) => ({
    rows: all(db, `SELECT a.*, u.name AS user_name FROM activity a LEFT JOIN users u ON u.id = a.user_id WHERE a.summary LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\' ORDER BY a.id DESC LIMIT 300`, like(query.q), like(query.q)),
  }));
}
