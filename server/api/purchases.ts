import { can, EXPENSE_CATEGORIES, lineTotal, MATERIAL_CATEGORIES, money, PAYMENT_METHODS, phoneDigits, quantity, todayInAddis, totals, UNITS } from '../../shared/domain.ts';
import { all, getSettings, insert, log, nextNumber, now, one, run, update, type Db, type Row } from '../db.ts';
import { amount, bad, choice, day, found, HttpError, like, num, rowId, text, type Route, type User } from '../http.ts';
import { notify } from '../notify.ts';
import { countingNow, loadMaterial, move, round } from './stock.ts';

const MONEY_KEYS = ['unit_price', 'line_total', 'subtotal', 'vat', 'vat_rate', 'total', 'paid', 'balance', 'spent', 'bank_details'];
const hideMoney = <T extends Row>(row: T, user: User): T => {
  if (!can(user.role, 'costs')) for (const key of MONEY_KEYS) delete row[key];
  return row;
};
const PURCHASE_LIST = `SELECT p.*, s.name AS supplier_name, x.status, x.paid, x.balance,
  (SELECT group_concat(description, ', ') FROM (SELECT description FROM purchase_items WHERE purchase_id = p.id ORDER BY position LIMIT 3)) AS products,
  (SELECT COUNT(*) FROM purchase_items WHERE purchase_id = p.id) AS lines
  FROM purchases p JOIN suppliers s ON s.id = p.supplier_id JOIN purchase_state x ON x.purchase_id = p.id`;
const loadPurchase = (db: Db, id: number) => found(one(db, `${PURCHASE_LIST} WHERE p.id = ?`, id), 'This purchase');
const loadSupplier = (db: Db, id: number) => found(one(db, 'SELECT * FROM suppliers WHERE id = ?', id), 'This supplier');
const supplierRow = (row: Row, user: User) => hideMoney({ ...row, supplies: JSON.parse(row.supplies) } as Row, user);

const readSupplier = (body: Row) => {
  const phone = text(body, 'phone', 'Phone', { max: 40 });
  const supplies: unknown[] = Array.isArray(body.supplies) ? body.supplies : [];
  return {
    name: text(body, 'name', 'Supplier name', { required: true, max: 160 }), contact_person: text(body, 'contact_person', 'Contact person', { max: 120 }),
    phone, phone_digits: phoneDigits(phone), alt_phone: text(body, 'alt_phone', 'Other phone', { max: 40 }), email: text(body, 'email', 'Email', { max: 160 }),
    tin: text(body, 'tin', 'TIN', { max: 30 }), address: text(body, 'address', 'Address', { max: 240 }),
    supplies: JSON.stringify(MATERIAL_CATEGORIES.filter((category) => supplies.includes(category))),
    bank_details: text(body, 'bank_details', 'Bank account', { max: 240 }), notes: text(body, 'notes', 'Notes', { max: 2000 }),
  };
};
const sameSupplier = (db: Db, name: string, exceptId = 0) => one(db, 'SELECT 1 FROM suppliers WHERE name = ? COLLATE NOCASE AND id <> ?', name, exceptId);

function readPurchase(db: Db, body: Row) {
  const supplier = loadSupplier(db, rowId(body, 'supplier_id', 'supplier'));
  if (supplier.archived) bad('This supplier is archived. Restore it first.');
  const list: Row[] = Array.isArray(body.items) ? body.items : [];
  if (!list.length) bad('Add at least one product');
  if (list.length > 100) bad('Use at most 100 lines');
  const seen = new Set<number>();
  const items = list.map((item) => {
    const material = item.material_id == null ? null : loadMaterial(db, rowId(item, 'material_id', 'product'));
    if (material && seen.has(material.id)) bad('{name} is on this purchase twice. Use one line.', { name: material.name });
    if (material) seen.add(material.id);
    const values = {
      // Stock products keep their own name and unit, so received quantities always fit the stock count.
      material_id: material?.id ?? null, description: material?.name ?? text(item, 'description', 'Description', { required: true, max: 240 }),
      unit: material?.unit ?? choice(item, 'unit', 'unit', UNITS), qty: num(item, 'qty', 'Quantity', 0.001, 1e9), unit_price: amount(item, 'unit_price', 'Price'),
    };
    return { id: Number.isInteger(item.id) ? (item.id as number) : 0, values: { ...values, line_total: lineTotal(values) } };
  });
  const vat_rate = num(body, 'vat_rate', 'VAT rate', 0, 100);
  const { subtotal, vat, total } = totals(items.map((item) => item.values), 0, vat_rate);
  const ordered_on = day(body, 'ordered_on', 'Date');
  if (ordered_on > todayInAddis()) bad('The purchase date is in the future');
  const expected_on = body.expected_on ? day(body, 'expected_on', 'Expected date') : null;
  if (expected_on && expected_on < ordered_on) bad('The expected date is before the purchase date');
  return {
    supplier, items,
    values: { supplier_id: supplier.id as number, ordered_on, expected_on, invoice_no: text(body, 'invoice_no', 'Supplier invoice number', { max: 80 }), notes: text(body, 'notes', 'Notes', { max: 2000 }), vat_rate, subtotal, vat, total },
  };
}

/** Puts goods into stock (or takes them back out, with a negative quantity) at the price on the purchase. */
function moveGoods(db: Db, user: User, purchase: Row, item: Row, change: number, note: string) {
  update(db, 'purchase_items', item.id, { received_qty: round(item.received_qty + change) });
  if (!item.material_id) return;
  // A company that charges VAT claims it back, so stock is valued without it. Otherwise VAT is part of the cost.
  const cost = getSettings(db).vat_rate > 0 ? item.unit_price : Math.round(item.unit_price * (1 + purchase.vat_rate / 100));
  // Without a price, the stock keeps its current average cost.
  move(db, user, loadMaterial(db, item.material_id), 'in', change, { unit_cost: cost || undefined, purchase_id: purchase.id, note });
}
/** Goods and money move only on a purchase somebody approved. */
function refuseUnapproved(purchase: Row) {
  if (purchase.cancelled_at) bad('This purchase is cancelled');
  if (purchase.approval !== 'ok') bad('This purchase is not approved yet');
}
/** The admin buys without asking. Everybody else, finance included, has somebody else look first. */
const decides = (user: User) => user.role === 'owner';
const named = (purchase: Row) => `${purchase.supplier_name}, ${purchase.number}`;
const askApproval = (db: Db, user: User, purchase: Row) => notify(db, user, 'purchase_approval', { title: named(purchase), link: `/purchases/${purchase.id}`, detail: purchase.products, ask: 'purchases.approve' });

function receive(db: Db, user: User, purchase: Row, lines: Row[] | null) {
  refuseUnapproved(purchase);
  const items = all(db, 'SELECT * FROM purchase_items WHERE purchase_id = ? ORDER BY position', purchase.id);
  let count = 0;
  for (const item of items) {
    const left = round(Math.max(item.qty - item.received_qty, 0));
    const line = lines?.find((row) => row.id === item.id);
    const qty = lines ? (line ? num(line, 'qty', 'Quantity', 0, 1e9) : 0) : left;
    if (!qty) continue;
    if (qty > left) bad('Only {left} {unit} of {name} is still expected. Change the purchase if more arrived.', { left: quantity(left), unit: item.unit, name: item.description });
    moveGoods(db, user, purchase, item, qty, purchase.supplier_name);
    count++;
  }
  if (!count) bad('Enter how much arrived');
  update(db, 'purchases', purchase.id, { updated_at: now() });
  log(db, user.id, `Received goods on ${purchase.number} from ${purchase.supplier_name}`, `/purchases/${purchase.id}`);
  notify(db, user, 'purchase_received', { title: named(purchase), link: `/purchases/${purchase.id}`, detail: purchase.products, to: [purchase.created_by] });
}
/** A supplier payment is an expense tied to its purchase, so money spent is only ever recorded once. */
function pay(db: Db, user: User, purchase: Row, body: Row) {
  if (!can(user.role, 'expenses')) throw new HttpError(403, 'Your account cannot do this');
  refuseUnapproved(purchase);
  const value = amount(body, 'amount', 'Amount', 1);
  if (value > purchase.balance) bad('Only {balance} birr is left to pay on this purchase', { balance: money(purchase.balance) });
  const method = choice(body, 'method', 'payment method', PAYMENT_METHODS);
  const reference = text(body, 'reference', 'Reference', { max: 80 });
  const spent_on = day(body, 'spent_on', 'Date');
  if (spent_on > todayInAddis()) bad('The payment date is in the future');
  const used = reference && one(db, 'SELECT description FROM expenses WHERE voided_at IS NULL AND method = ? AND reference = ? COLLATE NOCASE', method, reference);
  if (used) bad('Reference {reference} is already recorded on {name}', { reference, name: used.description });
  insert(db, 'expenses', {
    spent_on, category: choice(body, 'category', 'category', EXPENSE_CATEGORIES), description: `${purchase.supplier_name}, ${purchase.number}`,
    amount: value, method, reference, purchase_id: purchase.id, user_id: user.id, created_at: now(),
  });
  log(db, user.id, `Paid ${money(value)} birr (${method}) to ${purchase.supplier_name} for ${purchase.number}`, `/purchases/${purchase.id}`);
  notify(db, user, 'purchase_paid', { title: named(purchase), link: `/purchases/${purchase.id}`, detail: `${money(value)}, ${method}` });
}

export function purchaseRoutes(route: Route) {
  // ---------------------------------------------------------------- Suppliers
  route('get', '/suppliers', 'purchases.view', ({ db, user, query }) => {
    const q = String(query.q ?? '').trim();
    const digits = q.replace(/\D/g, '').replace(/^0+/, '');
    return {
      rows: all(db, `SELECT s.*, COALESCE(t.orders, 0) AS orders, COALESCE(t.open, 0) AS open, COALESCE(t.spent, 0) AS spent, COALESCE(t.balance, 0) AS balance, t.last_on,
          (SELECT COUNT(*) FROM materials m WHERE m.supplier_id = s.id AND m.active = 1) AS materials
        FROM suppliers s LEFT JOIN (
          SELECT p.supplier_id, COUNT(*) AS orders, SUM(x.status IN ('ordered', 'part')) AS open, SUM(p.total) AS spent, SUM(x.balance) AS balance, MAX(p.ordered_on) AS last_on
          FROM purchases p JOIN purchase_state x ON x.purchase_id = p.id WHERE x.counted GROUP BY p.supplier_id
        ) t ON t.supplier_id = s.id
        WHERE s.archived = ? AND (s.name LIKE ? ESCAPE '\\' OR s.contact_person LIKE ? ESCAPE '\\' OR s.supplies LIKE ? ESCAPE '\\' OR (? <> '' AND s.phone_digits LIKE ?))
        ORDER BY s.name COLLATE NOCASE LIMIT 1000`, query.show === 'archived' ? 1 : 0, like(q), like(q), like(q), digits, `%${digits}%`).map((row) => supplierRow(row, user)),
    };
  });
  route('get', '/suppliers/:id', 'purchases.view', ({ db, user, id }) => ({
    supplier: supplierRow(loadSupplier(db, id), user),
    purchases: all(db, `${PURCHASE_LIST} WHERE p.supplier_id = ? ORDER BY p.ordered_on DESC, p.id DESC LIMIT 200`, id).map((row) => hideMoney(row, user)),
    materials: all(db, 'SELECT id, name, unit, quantity, reorder_level FROM materials WHERE supplier_id = ? AND active = 1 ORDER BY name COLLATE NOCASE', id).map((row) => (countingNow(db, user).has(row.id) ? { ...row, quantity: null } : row)),
  }));
  route('post', '/suppliers', 'purchases.edit', ({ db, user, body }) => {
    const values = readSupplier(body);
    if (sameSupplier(db, values.name)) bad('{name} is already in the supplier list', { name: values.name });
    const id = insert(db, 'suppliers', { ...values, created_at: now(), created_by: user.id });
    log(db, user.id, `Added supplier ${values.name}`, `/suppliers/${id}`);
    return { id };
  });
  route('put', '/suppliers/:id', 'purchases.edit', ({ db, user, body, id }) => {
    const before = loadSupplier(db, id);
    const values = readSupplier(body);
    if (sameSupplier(db, values.name, id)) bad('{name} is already in the supplier list', { name: values.name });
    update(db, 'suppliers', id, values);
    log(db, user.id, `${before.bank_details !== values.bank_details ? 'Changed the bank account of' : 'Edited'} supplier ${values.name}`, `/suppliers/${id}`);
    return { id };
  });
  route('post', '/suppliers/:id/archive', 'purchases.edit', ({ db, user, body, id }) => {
    const supplier = loadSupplier(db, id);
    const busy = one(db, "SELECT 1 FROM purchases p JOIN purchase_state x ON x.purchase_id = p.id WHERE p.supplier_id = ? AND (x.status IN ('waiting', 'ordered', 'part') OR x.balance > 0) LIMIT 1", id);
    if (body.archived && busy) bad('This supplier still has a purchase to receive or pay');
    update(db, 'suppliers', id, { archived: body.archived ? 1 : 0 });
    log(db, user.id, `${body.archived ? 'Archived' : 'Restored'} supplier ${supplier.name}`, `/suppliers/${id}`);
    return { id };
  });
  route('post', '/import/suppliers', 'purchases.edit', ({ db, user, body }) => {
    const rows: Row[] = Array.isArray(body.rows) ? body.rows : [];
    if (!rows.length || rows.length > 5000) bad('Import between 1 and 5,000 rows at a time');
    let added = 0;
    const skipped: { row: number; reason: string }[] = [];
    rows.forEach((row, index) => {
      try {
        const supplies = String(row.supplies ?? '').split(/[,;/]/).map((part) => part.trim().toLowerCase());
        const values = readSupplier({ ...row, supplies: MATERIAL_CATEGORIES.filter((category) => supplies.includes(category.toLowerCase())) });
        if (sameSupplier(db, values.name)) skipped.push({ row: index + 2, reason: 'Already in the supplier list' });
        else { insert(db, 'suppliers', { ...values, created_at: now(), created_by: user.id }); added++; }
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        skipped.push({ row: index + 2, reason: error.message.replace('{label}', error.details.vars?.label ?? '') });
      }
    });
    log(db, user.id, `Imported ${added} suppliers`, '/suppliers');
    return { added, skipped };
  });

  // ---------------------------------------------------------------- Purchases
  route('get', '/purchases', 'purchases.view', ({ db, user, query }) => {
    const filter: Record<string, string> = { open: "AND x.status IN ('ordered', 'part')", unpaid: can(user.role, 'costs') ? 'AND x.balance > 0' : '', cancelled: "AND x.status = 'cancelled'", approval: "AND p.approval = 'waiting' AND p.cancelled_at IS NULL", receipt: "AND x.counted AND p.vat_rate > 0 AND p.invoice_no = ''" };
    const where = `WHERE (p.number LIKE ? ESCAPE '\\' OR s.name LIKE ? ESCAPE '\\' OR p.invoice_no LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM purchase_items i WHERE i.purchase_id = p.id AND i.description LIKE ? ESCAPE '\\'))
      ${filter[String(query.show ?? '')] ?? "AND x.status <> 'cancelled'"}`;
    const args = [like(query.q), like(query.q), like(query.q), like(query.q)];
    const today = todayInAddis();
    return {
      rows: all(db, `${PURCHASE_LIST} ${where} ORDER BY p.ordered_on DESC, p.id DESC LIMIT 300`, ...args).map((row) => hideMoney(row, user)),
      count: one(db, `SELECT COUNT(*) AS n FROM purchases p JOIN suppliers s ON s.id = p.supplier_id JOIN purchase_state x ON x.purchase_id = p.id ${where}`, ...args)!.n,
      waiting: one(db, "SELECT COUNT(*) AS n FROM purchases WHERE approval = 'waiting' AND cancelled_at IS NULL")!.n,
      open: one(db, "SELECT COUNT(*) AS n, COALESCE(SUM(p.expected_on < ?), 0) AS late FROM purchases p JOIN purchase_state x ON x.purchase_id = p.id WHERE x.status IN ('ordered', 'part')", today),
      ...(can(user.role, 'costs') ? {
        to_pay: one(db, 'SELECT COALESCE(SUM(balance), 0) AS n FROM purchase_state')!.n,
        month: one(db, 'SELECT COALESCE(SUM(p.total), 0) AS n FROM purchases p JOIN purchase_state x ON x.purchase_id = p.id WHERE x.counted AND p.ordered_on >= ?', `${today.slice(0, 7)}-01`)!.n,
      } : {}),
    };
  });
  route('get', '/purchases/:id', 'purchases.view', ({ db, user, id }) => ({
    purchase: { ...hideMoney(loadPurchase(db, id), user), ...one(db, 'SELECT u.name AS created_by_name, a.name AS approved_by_name FROM purchases p LEFT JOIN users u ON u.id = p.created_by LEFT JOIN users a ON a.id = p.approved_by WHERE p.id = ?', id) },
    supplier: supplierRow(one(db, 'SELECT s.* FROM suppliers s JOIN purchases p ON p.supplier_id = s.id WHERE p.id = ?', id)!, user),
    items: all(db, `SELECT i.*, m.quantity AS in_stock FROM purchase_items i LEFT JOIN materials m ON m.id = i.material_id WHERE i.purchase_id = ? ORDER BY i.position`, id).map((row) => hideMoney(countingNow(db, user).has(row.material_id) ? { ...row, in_stock: null } : row, user)),
    moves: all(db, `SELECT v.id, v.qty, v.note, v.created_at, m.name, m.unit, m.id AS material_id, u.name AS user_name FROM stock_moves v JOIN materials m ON m.id = v.material_id LEFT JOIN users u ON u.id = v.user_id
      WHERE v.purchase_id = ? ORDER BY v.id DESC`, id),
    payments: can(user.role, 'costs') ? all(db, 'SELECT e.*, u.name AS user_name FROM expenses e LEFT JOIN users u ON u.id = e.user_id WHERE e.purchase_id = ? ORDER BY e.spent_on DESC, e.id DESC', id) : [],
  }));

  route('post', '/purchases', 'purchases.edit', ({ db, user, body }) => {
    const { supplier, items, values } = readPurchase(db, body);
    const approver = decides(user);
    if (!approver && (body.received === true || body.payment)) bad('A purchase is approved before goods are received or paid');
    const number = nextNumber(db, 'PO');
    const approval = approver ? { approval: 'ok', approved_by: user.id, approved_at: now() } : { approval: 'waiting' };
    const id = insert(db, 'purchases', { number, ...values, ...approval, created_by: user.id, created_at: now(), updated_at: now() });
    items.forEach((item, position) => insert(db, 'purchase_items', { purchase_id: id, position, ...item.values }));
    log(db, user.id, `Opened purchase ${number} from ${supplier.name}`, `/purchases/${id}`);
    const purchase = loadPurchase(db, id);
    if (approver) notify(db, user, 'purchase_new', { title: named(purchase), link: `/purchases/${id}`, detail: purchase.products });
    else askApproval(db, user, purchase);
    // Bought at the counter: goods and money change hands on the spot.
    if (body.received === true) receive(db, user, loadPurchase(db, id), null);
    if (body.payment) pay(db, user, loadPurchase(db, id), { category: EXPENSE_CATEGORIES[0], ...body.payment, amount: values.total, spent_on: values.ordered_on });
    return { id, number, approval: approval.approval };
  });
  route('put', '/purchases/:id', 'purchases.edit', ({ db, user, body, id }) => {
    const purchase = loadPurchase(db, id);
    if (purchase.cancelled_at) bad('This purchase is cancelled');
    if (body.updated_at !== purchase.updated_at) throw new HttpError(409, 'Someone else changed this purchase while you were editing. Open it again to see their version.');
    const { supplier, items, values } = readPurchase(db, body);
    const before = all(db, 'SELECT * FROM purchase_items WHERE purchase_id = ?', id);
    const vatInCost = getSettings(db).vat_rate === 0 && values.vat_rate !== purchase.vat_rate;
    for (const old of before.filter((row) => row.received_qty > 0)) {
      const next = items.find((item) => item.id === old.id)?.values;
      if (!next || next.material_id !== old.material_id) bad('{name} has already arrived. Send it back before removing it.', { name: old.description });
      if (next!.qty < old.received_qty) bad('{n} {unit} of {name} has already arrived', { n: quantity(old.received_qty), unit: old.unit, name: old.description });
      // The stock was valued at this price when it came in.
      if (next!.unit_price !== old.unit_price || vatInCost) bad('The price of {name} cannot change after it arrived. Send it back, correct the price, then receive it again.', { name: old.description });
    }
    if (values.total < purchase.paid) bad('This purchase cannot cost less than the {paid} birr already paid', { paid: money(purchase.paid) });
    const kept = items.filter((item) => before.some((old) => old.id === item.id)).map((item) => item.id);
    for (const old of before) if (!kept.includes(old.id)) run(db, 'DELETE FROM purchase_items WHERE id = ?', old.id);
    items.forEach((item, position) => {
      if (kept.includes(item.id)) update(db, 'purchase_items', item.id, { position, ...item.values });
      else insert(db, 'purchase_items', { purchase_id: id, position, ...item.values });
    });
    // Spending more, another supplier or another product is a new decision. Dates, notes and smaller orders are not.
    const bigger = values.total > purchase.total || supplier.id !== purchase.supplier_id || items.some(({ values: item }) => !before.some((old) => old.material_id === item.material_id && old.description === item.description));
    const approver = decides(user);
    const approval = approver ? { approval: 'ok', approval_note: '', ...(purchase.approval === 'ok' ? {} : { approved_by: user.id, approved_at: now() }) }
      : bigger || purchase.approval === 'rejected' ? { approval: 'waiting', approval_note: '', approved_by: null, approved_at: null } : { approval: purchase.approval };
    update(db, 'purchases', id, { ...values, ...approval, updated_at: now() });
    log(db, user.id, `Edited purchase ${purchase.number} from ${supplier.name}`, `/purchases/${id}`);
    const saved = loadPurchase(db, id);
    if (approval.approval === 'waiting') askApproval(db, user, saved);
    else notify(db, user, purchase.approval === 'ok' ? 'purchase_changed' : 'purchase_approved', { title: named(saved), link: `/purchases/${id}`, detail: saved.products, to: [purchase.created_by] });
    return { id, approval: approval.approval };
  });
  route('post', '/purchases/:id/approve', 'purchases.approve', ({ db, user, body, id }) => {
    const purchase = loadPurchase(db, id);
    if (purchase.cancelled_at) bad('This purchase is cancelled');
    if (purchase.approval === 'ok') return { id };
    if (purchase.created_by === user.id && !decides(user)) bad('Somebody else approves a purchase you asked for');
    if (body.updated_at !== purchase.updated_at) throw new HttpError(409, 'Someone else changed this purchase while you were reading it. Check it again before you decide.');
    const approved = body.approved === true;
    const reason = approved ? '' : text(body, 'reason', 'Reason', { required: true, max: 300 });
    update(db, 'purchases', id, { approval: approved ? 'ok' : 'rejected', approval_note: reason, approved_by: user.id, approved_at: now(), updated_at: now() });
    log(db, user.id, approved ? `Approved purchase ${purchase.number} from ${purchase.supplier_name}` : `Did not approve purchase ${purchase.number}: ${reason}`, `/purchases/${id}`);
    notify(db, user, approved ? 'purchase_approved' : 'purchase_rejected', { title: named(purchase), link: `/purchases/${id}`, detail: reason || purchase.products, to: [purchase.created_by] });
    return { id };
  });
  route('post', '/purchases/:id/receive', 'stock.receive', ({ db, user, body, id }) => {
    const purchase = loadPurchase(db, id);
    receive(db, user, purchase, Array.isArray(body.items) ? body.items : null);
    const invoice_no = text(body, 'invoice_no', 'Supplier invoice number', { max: 80 });
    if (invoice_no) update(db, 'purchases', id, { invoice_no });
    return { id };
  });
  route('post', '/purchases/:id/receipt', 'purchases.edit', ({ db, user, body, id }) => {
    const purchase = loadPurchase(db, id);
    if (purchase.cancelled_at) bad('This purchase is cancelled');
    const invoice_no = text(body, 'invoice_no', 'VAT receipt number', { required: true, max: 80 });
    update(db, 'purchases', id, { invoice_no, updated_at: now() });
    log(db, user.id, `Added receipt ${invoice_no} to ${purchase.number}`, `/purchases/${id}`);
    return { id };
  });
  route('post', '/purchases/:id/return', 'stock.manage', ({ db, user, body, id }) => {
    const purchase = loadPurchase(db, id);
    const item = found(one(db, 'SELECT * FROM purchase_items WHERE id = ? AND purchase_id = ?', rowId(body, 'item_id', 'product'), id), 'This product');
    const qty = num(body, 'qty', 'Quantity', 0.001, 1e9);
    if (qty > item.received_qty) bad('Only {n} {unit} of {name} has arrived', { n: quantity(item.received_qty), unit: item.unit, name: item.description });
    const reason = text(body, 'reason', 'Reason', { required: true, max: 300 });
    moveGoods(db, user, purchase, item, -qty, reason);
    update(db, 'purchases', id, { updated_at: now() });
    log(db, user.id, `Sent back ${quantity(qty)} ${item.unit} of ${item.description} on ${purchase.number}: ${reason}`, `/purchases/${id}`);
    notify(db, user, 'purchase_returned', { title: `${item.description}, ${purchase.number}`, link: `/purchases/${id}`, detail: reason });
    return { id };
  });
  route('post', '/purchases/:id/pay', 'expenses', ({ db, user, body, id }) => {
    pay(db, user, loadPurchase(db, id), body);
    return { id };
  });
  route('post', '/purchases/:id/cancel', 'purchases.edit', ({ db, user, body, id }) => {
    const purchase = loadPurchase(db, id);
    if (purchase.cancelled_at) return { id };
    if (!['waiting', 'rejected', 'ordered'].includes(purchase.status)) bad('Some goods have arrived. Send them back before cancelling.');
    if (purchase.paid) bad('Void the payments on this purchase before cancelling');
    const reason = text(body, 'reason', 'Reason', { required: true, max: 300 });
    update(db, 'purchases', id, { cancelled_at: now(), cancel_reason: reason, updated_at: now() });
    log(db, user.id, `Cancelled purchase ${purchase.number}: ${reason}`, `/purchases/${id}`);
    notify(db, user, 'purchase_cancelled', { title: named(purchase), link: `/purchases/${id}`, detail: reason, to: [purchase.created_by] });
    return { id };
  });
}
