import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp } from '../server/app.ts';
import { openDb, type Row } from '../server/db.ts';
import { seedDemo } from '../server/demo.ts';
import { addDays, todayInAddis } from '../shared/domain.ts';

const PASSWORD = 'a-test-password';
const db = openDb(':memory:');
let server: Server;
let base = '';
const cookies: Record<string, string> = {};

async function call(who: string, method: string, path: string, body?: Row, headers: Record<string, string> = {}): Promise<{ status: number; data: any; cookie: string }> {
  const response = await fetch(base + path, {
    method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), cookie: cookies[who] ?? '', ...headers }, body: body ? JSON.stringify(body) : undefined,
  });
  const type = response.headers.get('content-type') ?? '';
  return { status: response.status, data: type.includes('json') ? await response.json() : await response.arrayBuffer(), cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' };
}
const ok = async (who: string, method: string, path: string, body?: Row) => {
  const result = await call(who, method, path, body);
  assert.equal(result.status, 200, `${method} ${path}: ${JSON.stringify(result.data)}`);
  return result.data;
};
const today = todayInAddis();
const item = (extra: Row = {}) => ({ description: 'Business cards', qty: 1000, unit: 'pcs', unit_price: 600, ...extra });
const quote = (customer_id: number, extra: Row = {}) => ({ customer_id, subject: 'Cards', issue_date: today, valid_until: addDays(today, 7), discount: 0, vat_rate: 15, items: [item()], ...extra });
let phone = 100;
const newCustomer = async () => (await ok('owner', 'POST', '/customers', { name: `Customer ${++phone}`, phone: `0911000${phone}` })).id as number;
async function newJob(extra: Row = {}) {
  const { id } = await ok('sales', 'POST', '/proformas', quote(await newCustomer(), extra));
  return (await ok('sales', 'POST', `/proformas/${id}/accept`, { due_date: addDays(today, 5) })).id as number;
}

before(async () => {
  server = createApp(db, { setupCode: 'code' }).listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const setup = await call('', 'POST', '/setup', { name: 'Owner', username: 'owner', password: PASSWORD });
  assert.equal(setup.status, 200);
  cookies.owner = setup.cookie;
  for (const role of ['sales', 'production', 'finance']) {
    await ok('owner', 'POST', '/staff', { name: role, username: role, role, password: PASSWORD });
    cookies[role] = (await call('', 'POST', '/login', { username: role, password: PASSWORD })).cookie;
  }
});
after(() => server.close());

test('setup works once, and needs the code from another device', async () => {
  assert.equal((await call('', 'POST', '/setup', { name: 'X', username: 'intruder', password: PASSWORD })).status, 403);
  const fresh = createApp(openDb(':memory:'), { setupCode: 'code' }).listen(0, '127.0.0.1');
  await new Promise((done) => fresh.once('listening', done));
  const url = `http://127.0.0.1:${(fresh.address() as AddressInfo).port}/api/setup`;
  const attempt = (code: string) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.0.0.9' }, body: JSON.stringify({ name: 'A', username: 'admin', password: PASSWORD, code }) });
  assert.equal((await attempt('wrong')).status, 403);
  assert.equal((await attempt('code')).status, 200);
  fresh.close();
});

test('nothing is readable without signing in, and other sites cannot post', async () => {
  for (const path of ['/customers', '/proformas', '/jobs', '/materials', '/payments', '/reports', '/staff', '/backup', '/today']) assert.equal((await call('', 'GET', path)).status, 401, path);
  assert.equal((await call('owner', 'POST', '/customers', { name: 'X' }, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await call('owner', 'POST', '/customers', { name: 'X' }, { 'Content-Type': 'text/plain' })).status, 403);
  const session = (await call('', 'GET', '/session')).data;
  assert.equal(session.settings.bank_accounts, undefined);
  assert.equal(session.demo, null);
  assert.equal((await call('', 'POST', '/demo-login', { id: 1 })).status, 404, 'one-click sign-in exists only in the demo');
});

test('each role reaches only its own work', async () => {
  const denied: [string, string, string, Row?][] = [
    ['production', 'GET', '/customers'], ['production', 'GET', '/proformas'], ['production', 'GET', '/payments'], ['production', 'GET', '/unpaid'], ['production', 'GET', '/reports'],
    ['sales', 'GET', '/reports'], ['sales', 'GET', '/expenses'], ['sales', 'GET', '/staff'], ['sales', 'GET', '/activity'], ['sales', 'PUT', '/settings', {}], ['sales', 'GET', '/backup'],
    ['finance', 'POST', '/proformas', {}], ['finance', 'POST', '/staff', {}], ['finance', 'POST', '/jobs/1/stage', {}], ['sales', 'POST', '/materials/1/count', {}],
  ];
  for (const [who, method, path, body] of denied) assert.equal((await call(who, method, path, body)).status, 403, `${who} ${method} ${path}`);
});

test('workshop staff never receive prices or customer phones', async () => {
  const id = await newJob();
  const material = (await ok('owner', 'POST', '/materials', { name: 'Card', category: 'Paper', unit: 'sheet', opening: 50, reorder_level: 5, unit_cost: 3200 })).id;
  await ok('production', 'POST', `/materials/${material}/use`, { type: 'use', qty: 5, job_id: id });
  const seen = JSON.stringify([await ok('production', 'GET', `/jobs/${id}`), await ok('production', 'GET', '/jobs'), await ok('production', 'GET', '/today'), await ok('production', 'GET', '/materials'), await ok('production', 'GET', `/materials/${material}`)]);
  for (const key of ['"total"', '"paid"', '"balance":6', '"unit_price"', '"line_total"', '"vat"', '"unit_cost"', '"cost"', '"customer_phone"', '"unpaid"']) assert.ok(!seen.includes(key), key);
  assert.ok((await ok('finance', 'GET', `/jobs/${id}`)).materials[0].cost === 16000);
});

test('the server works out totals itself', async () => {
  const { id } = await ok('sales', 'POST', '/proformas', quote(await newCustomer(), { total: 1, discount: 50000, items: [item({ line_total: 1 }), item({ description: 'Banner', unit: 'm²', width: 3, height: 2, qty: 2, unit_price: 42000 })] }));
  const { proforma, items } = await ok('sales', 'GET', `/proformas/${id}`);
  assert.equal(items[1].line_total, 504000);
  assert.deepEqual([proforma.subtotal, proforma.discount, proforma.vat, proforma.total], [1104000, 50000, 158100, 1212100]);
});

test('accepting a proforma opens exactly one job with the same price', async () => {
  const { id } = await ok('sales', 'POST', '/proformas', quote(await newCustomer()));
  await ok('sales', 'POST', `/proformas/${id}/status`, { status: 'sent' });
  const job = await ok('sales', 'POST', `/proformas/${id}/accept`, { due_date: addDays(today, 3), urgent: true });
  assert.equal((await call('sales', 'POST', `/proformas/${id}/accept`, { due_date: today })).status, 400);
  const detail = await ok('sales', 'GET', `/jobs/${job.id}`);
  assert.deepEqual([detail.job.total, detail.job.stage, detail.items.length], [690000, 'design', 1]);
  assert.equal((await call('sales', 'PUT', `/proformas/${id}`, quote(1))).status, 400, 'an accepted proforma is locked');
  assert.equal((await call('sales', 'DELETE', `/proformas/${id}`, {})).status, 400);
});

test('two people editing the same proforma do not overwrite each other', async () => {
  const customer = await newCustomer();
  const { id } = await ok('sales', 'POST', '/proformas', quote(customer));
  const { updated_at } = (await ok('sales', 'GET', `/proformas/${id}`)).proforma;
  await new Promise((done) => setTimeout(done, 5));
  await ok('owner', 'PUT', `/proformas/${id}`, quote(customer, { updated_at, subject: 'First' }));
  assert.equal((await call('sales', 'PUT', `/proformas/${id}`, quote(customer, { updated_at, subject: 'Second' }))).status, 409);
  assert.equal((await ok('sales', 'GET', `/proformas/${id}`)).proforma.subject, 'First');
});

test('payments cannot exceed the balance or reuse a bank slip', async () => {
  const id = await newJob();
  const pay = (amount: number, extra: Row = {}) => call('sales', 'POST', '/payments', { job_id: id, amount, method: 'Telebirr', reference: 'ABC123', paid_on: today, ...extra });
  assert.equal((await pay(690001)).status, 400);
  assert.equal((await pay(300000)).status, 200);
  assert.equal((await pay(1000)).status, 400, 'same reference');
  assert.equal((await pay(1000, { reference: 'NEW', paid_on: addDays(today, 1) })).status, 400, 'future date');
  assert.equal((await pay(100, { refund: true })).status, 403, 'front desk cannot refund');
  assert.equal((await ok('sales', 'GET', `/jobs/${id}`)).job.balance, 390000);
  const receipt = (await ok('sales', 'GET', `/jobs/${id}`)).payments[0].id;
  assert.equal((await call('sales', 'POST', `/payments/${receipt}/void`, { reason: 'x' })).status, 403);
  await ok('finance', 'POST', `/payments/${receipt}/void`, { reason: 'Wrong job' });
  assert.equal((await ok('sales', 'GET', `/jobs/${id}`)).job.balance, 690000);
  assert.equal((await pay(300000)).status, 200, 'a voided slip can be entered again');
});

test('handing over an unpaid job needs a clear decision', async () => {
  const id = await newJob();
  for (const stage of ['approval', 'printing', 'finishing', 'ready']) await ok('production', 'POST', `/jobs/${id}/stage`, { stage });
  assert.equal((await call('production', 'POST', `/jobs/${id}/stage`, { stage: 'delivered', allow_unpaid: true })).status, 400);
  const warning = await call('sales', 'POST', `/jobs/${id}/stage`, { stage: 'delivered' });
  assert.deepEqual([warning.status, warning.data.code], [409, 'unpaid']);
  await ok('sales', 'POST', `/jobs/${id}/stage`, { stage: 'delivered', allow_unpaid: true });
  assert.equal((await call('production', 'POST', `/jobs/${id}/stage`, { stage: 'printing' })).status, 400);
  assert.ok((await ok('sales', 'GET', '/unpaid')).rows.some((row: Row) => row.id === id));
});

test('a job moved by someone else is not moved twice', async () => {
  const id = await newJob();
  await ok('production', 'POST', `/jobs/${id}/stage`, { stage: 'approval', from: 'design' });
  assert.equal((await call('sales', 'POST', `/jobs/${id}/stage`, { stage: 'approval', from: 'design' })).status, 409);
});

test('a cancelled job owes nothing and shows what to refund', async () => {
  const id = await newJob();
  await ok('sales', 'POST', '/payments', { job_id: id, amount: 200000, method: 'Cash', paid_on: today });
  assert.equal((await call('sales', 'POST', `/jobs/${id}/cancel`, {})).status, 400, 'a reason is required');
  await ok('sales', 'POST', `/jobs/${id}/cancel`, { reason: 'Client stopped' });
  assert.equal((await ok('sales', 'GET', `/jobs/${id}`)).job.balance, 0);
  assert.ok((await ok('sales', 'GET', '/unpaid')).refunds.some((row: Row) => row.id === id && row.paid === 200000));
  await ok('finance', 'POST', '/payments', { job_id: id, amount: 200000, method: 'Cash', paid_on: today, refund: true });
  assert.ok(!(await ok('sales', 'GET', '/unpaid')).refunds.some((row: Row) => row.id === id));
  await ok('sales', 'POST', `/jobs/${id}/cancel`, { cancelled: false });
  assert.equal((await ok('sales', 'GET', `/jobs/${id}`)).job.balance, 690000);
});

test('a job price cannot drop below what was paid', async () => {
  const id = await newJob();
  await ok('sales', 'POST', '/payments', { job_id: id, amount: 690000, method: 'Cash', paid_on: today });
  const { job } = await ok('sales', 'GET', `/jobs/${id}`);
  const edit = (qty: number) => call('sales', 'PUT', `/jobs/${id}`, { title: 'Cards', due_date: today, discount: 0, vat_rate: 15, updated_at: job.updated_at, items: [item({ qty })] });
  assert.equal((await edit(500)).status, 400);
  assert.equal((await edit(1200)).status, 200);
  assert.equal((await ok('sales', 'GET', `/jobs/${id}`)).job.balance, 138000);
});

const newSupplier = async () => (await ok('finance', 'POST', '/suppliers', { name: `Supplier ${++phone}`, phone: `0922000${phone}`, supplies: ['Paper', 'Made up'] })).id as number;
const newMaterial = async (extra: Row = {}) => (await ok('owner', 'POST', '/materials', { name: `Material ${++phone}`, category: 'Paper', unit: 'sheet', opening: 100, reorder_level: 10, unit_cost: 1000, ...extra })).id as number;
const order = (supplier_id: number, items: Row[], extra: Row = {}) => ({ supplier_id, ordered_on: today, vat_rate: 15, items, ...extra });
const stockOf = async (id: number) => { const { material } = await ok('owner', 'GET', `/materials/${id}`); return [material.quantity, material.unit_cost, material.on_order]; };

test('goods enter stock as they arrive, at the price on the purchase', async () => {
  const material = await newMaterial();
  const { id } = await ok('finance', 'POST', '/purchases', order(await newSupplier(), [{ material_id: material, qty: 100, unit_price: 2000 }, { description: 'Cutter blades', unit: 'pcs', qty: 2, unit_price: 5000 }]));
  const detail = async () => ok('owner', 'GET', `/purchases/${id}`);
  let { purchase, items } = await detail();
  assert.deepEqual([purchase.subtotal, purchase.vat, purchase.total, purchase.status, purchase.balance], [210000, 31500, 241500, 'ordered', 241500]);
  assert.deepEqual(await stockOf(material), [100, 1000, 100], 'ordering alone does not change stock');
  await ok('production', 'POST', `/purchases/${id}/receive`, { items: [{ id: items[0].id, qty: 60 }] });
  assert.deepEqual(await stockOf(material), [160, 1375, 40], 'average of 100 at 10.00 and 60 at 20.00, without VAT');
  assert.equal((await detail()).purchase.status, 'part');
  assert.equal((await call('production', 'POST', `/purchases/${id}/receive`, { items: [{ id: items[0].id, qty: 41 }] })).status, 400, 'more than was ordered');
  assert.equal((await call('production', 'POST', `/purchases/${id}/receive`, { items: [] })).status, 400, 'nothing entered');
  await ok('production', 'POST', `/purchases/${id}/receive`, {});
  assert.deepEqual(await stockOf(material), [200, 1500, 0]);
  assert.equal((await detail()).purchase.status, 'received');
  assert.equal((await ok('owner', 'GET', `/materials/${material}`)).moves[0].purchase_number, purchase.number);
});

test('sending goods back restores the stock and its cost', async () => {
  const material = await newMaterial();
  const { id } = await ok('finance', 'POST', '/purchases', order(await newSupplier(), [{ material_id: material, qty: 100, unit_price: 9000 }], { received: true }));
  assert.deepEqual(await stockOf(material), [200, 5000, 0]);
  const { items, purchase } = await ok('finance', 'GET', `/purchases/${id}`);
  const back = (qty: number, reason = 'Wrong price') => call('finance', 'POST', `/purchases/${id}/return`, { item_id: items[0].id, qty, reason });
  assert.equal((await call('finance', 'PUT', `/purchases/${id}`, order(purchase.supplier_id, [{ ...items[0], unit_price: 900 }], { updated_at: purchase.updated_at }))).status, 400, 'the price is locked once goods arrive');
  assert.equal((await call('finance', 'POST', `/purchases/${id}/cancel`, { reason: 'x' })).status, 400, 'goods have arrived');
  assert.equal((await back(101)).status, 400);
  assert.equal((await back(100, '')).status, 400, 'a reason is required');
  assert.equal((await back(100)).status, 200);
  assert.deepEqual(await stockOf(material), [100, 1000, 100]);
  const now = (await ok('finance', 'GET', `/purchases/${id}`)).purchase;
  await ok('finance', 'PUT', `/purchases/${id}`, order(purchase.supplier_id, [{ ...items[0], unit_price: 900 }], { updated_at: now.updated_at }));
  assert.equal((await call('finance', 'PUT', `/purchases/${id}`, order(purchase.supplier_id, [items[0]], { updated_at: now.updated_at }))).status, 409, 'someone saved first');
  await ok('finance', 'POST', `/purchases/${id}/cancel`, { reason: 'Found it cheaper' });
  assert.deepEqual(await stockOf(material), [100, 1000, 0]);
});

test('paying a supplier is one expense, and voiding it brings the debt back', async () => {
  const spent = async () => (await ok('owner', 'GET', `/reports?from=${today}&to=${today}`)).spent;
  const before = await spent();
  const supplier = await newSupplier();
  const { id } = await ok('finance', 'POST', '/purchases', order(supplier, [{ description: 'Blades', unit: 'pcs', qty: 10, unit_price: 10000 }]));
  const pay = (amount: number, extra: Row = {}) => call('finance', 'POST', `/purchases/${id}/pay`, { amount, method: 'Telebirr', reference: 'SUP1', spent_on: today, category: 'Materials', ...extra });
  assert.equal((await pay(115001)).status, 400, 'more than the balance');
  assert.equal((await pay(65000)).status, 200);
  assert.equal((await pay(100)).status, 400, 'same reference');
  assert.equal(await spent(), before + 65000);
  let { purchase, payments } = await ok('finance', 'GET', `/purchases/${id}`);
  assert.equal(purchase.balance, 50000);
  assert.equal((await call('finance', 'PUT', `/purchases/${id}`, order(supplier, [{ description: 'Blades', unit: 'pcs', qty: 5, unit_price: 10000 }], { updated_at: purchase.updated_at }))).status, 400, 'below what was paid');
  assert.equal((await call('finance', 'POST', `/suppliers/${supplier}/archive`, { archived: true })).status, 400, 'still owed');
  await ok('finance', 'POST', `/expenses/${payments[0].id}/void`, { reason: 'Wrong supplier' });
  assert.equal((await ok('finance', 'GET', `/purchases/${id}`)).purchase.balance, 115000);
  assert.equal(await spent(), before);
  const counter = await ok('owner', 'POST', '/purchases', order(supplier, [{ description: 'Tape', unit: 'pcs', qty: 1, unit_price: 20000 }], { received: true, payment: { method: 'Cash' } }));
  purchase = (await ok('owner', 'GET', `/purchases/${counter.id}`)).purchase;
  assert.deepEqual([purchase.status, purchase.balance], ['received', 0], 'bought and paid at the counter in one step');
});

test('a failed purchase saves nothing', async () => {
  const supplier = await newSupplier();
  const material = await newMaterial();
  const count = async () => (await ok('owner', 'GET', '/purchases')).count;
  const before = await count();
  await ok('finance', 'POST', '/purchases', order(supplier, [{ description: 'A', unit: 'pcs', qty: 1, unit_price: 100 }], { received: true, payment: { method: 'Telebirr', reference: 'ONCE' } }));
  assert.equal((await call('finance', 'POST', '/purchases', order(supplier, [{ material_id: material, qty: 5, unit_price: 100 }], { received: true, payment: { method: 'Telebirr', reference: 'ONCE' } }))).status, 400);
  assert.equal(await count(), before + 1);
  assert.deepEqual(await stockOf(material), [100, 1000, 0], 'the goods were not received either');
  assert.equal((await call('finance', 'POST', '/purchases', order(supplier, [{ material_id: material, qty: 1, unit_price: 1 }, { material_id: material, qty: 1, unit_price: 1 }]))).status, 400, 'the same product twice');
  assert.equal((await call('finance', 'POST', '/purchases', order(supplier, []))).status, 400);
});

test('buying prices stay with the owner and finance', async () => {
  const supplier = await newSupplier();
  await ok('finance', 'PUT', `/suppliers/${supplier}`, { name: `Supplier ${++phone}`, bank_details: 'CBE 123' });
  const { id } = await ok('finance', 'POST', '/purchases', order(supplier, [{ material_id: await newMaterial(), qty: 1, unit_price: 777 }], { payment: { method: 'Cash' } }));
  for (const who of ['sales', 'production']) {
    const seen = JSON.stringify([await ok(who, 'GET', '/purchases'), await ok(who, 'GET', '/purchases?show=unpaid'), await ok(who, 'GET', `/purchases/${id}`), await ok(who, 'GET', '/suppliers'), await ok(who, 'GET', `/suppliers/${supplier}`), await ok(who, 'GET', '/materials')]);
    for (const key of ['"unit_price"', '"line_total"', '"total"', '"subtotal"', '"vat"', '"paid"', '"balance"', '"spent"', '"to_pay"', '"month"', '"last_price"', '"unit_cost"', '"bank_details"', '"amount"', 'CBE 123']) assert.ok(!seen.includes(key), `${who} ${key}`);
    for (const [method, path] of [['POST', '/purchases'], ['PUT', `/purchases/${id}`], ['POST', `/purchases/${id}/pay`], ['POST', `/purchases/${id}/cancel`], ['POST', `/purchases/${id}/return`], ['POST', '/suppliers'], ['POST', '/import/suppliers']]) assert.equal((await call(who, method, path, {})).status, 403, `${who} ${path}`);
  }
});

test('suppliers have one record per name, also when imported', async () => {
  const id = await newSupplier();
  const { supplier } = await ok('owner', 'GET', `/suppliers/${id}`);
  assert.deepEqual(supplier.supplies, ['Paper']);
  assert.equal((await call('owner', 'POST', '/suppliers', { name: supplier.name.toUpperCase() })).status, 400);
  const result = await ok('owner', 'POST', '/import/suppliers', { rows: [{ name: supplier.name }, { name: 'Imported Shop', supplies: 'paper; Packaging, Unknown' }, { name: '' }] });
  assert.deepEqual([result.added, result.skipped.length], [1, 2]);
  await ok('owner', 'POST', '/import/materials', { rows: [{ name: 'Imported card', supplier: 'imported shop', opening: 1, unit_cost: 1, reorder_level: 0 }] });
  const shop = (await ok('owner', 'GET', '/suppliers?q=Imported Shop')).rows;
  assert.deepEqual([shop.length, shop[0].supplies, shop[0].materials], [1, ['Paper', 'Packaging'], 1]);
});

test('stock never goes below zero and history explains every balance', async () => {
  const job_id = await newJob();
  const { id } = await ok('owner', 'POST', '/materials', { name: 'Flex', category: 'Banner & vinyl', unit: 'm²', opening: 10, reorder_level: 4, unit_cost: 10000 });
  await ok('sales', 'POST', `/materials/${id}/receive`, { qty: 30, total_cost: 600000 });
  assert.equal((await ok('owner', 'GET', `/materials/${id}`)).material.unit_cost, 17500, 'average of 10 at 100 birr and 30 at 200 birr');
  assert.equal((await call('production', 'POST', `/materials/${id}/use`, { type: 'use', qty: 40.5, job_id })).status, 400);
  await ok('production', 'POST', `/materials/${id}/use`, { type: 'use', qty: 12.5, job_id });
  await ok('production', 'POST', `/materials/${id}/use`, { type: 'waste', qty: 1.5, job_id });
  assert.equal((await call('production', 'POST', `/materials/${id}/use`, { type: 'return', qty: 13, job_id })).status, 400, 'cannot return more than was used');
  await ok('production', 'POST', `/materials/${id}/use`, { type: 'return', qty: 2, job_id });
  await ok('finance', 'POST', `/materials/${id}/count`, { counted: 27, note: 'Monthly count' });
  const { material, moves } = await ok('owner', 'GET', `/materials/${id}`);
  assert.equal(material.quantity, 27);
  assert.equal(moves.reduce((sum: number, move: Row) => sum + move.qty, 0), 27);
  assert.equal(moves[0].balance, 27);
});

test('duplicate phones are caught in forms and imports', async () => {
  await ok('sales', 'POST', '/customers', { name: 'First', phone: '0922 111 222' });
  const again = await call('sales', 'POST', '/customers', { name: 'Second', phone: '+251922111222' });
  assert.deepEqual([again.status, again.data.code], [409, 'duplicate']);
  const result = await ok('sales', 'POST', '/import/customers', { rows: [{ name: 'Third', phone: '0922111222' }, { name: '', phone: '0933' }, { name: 'Fourth', phone: '0944555666' }] });
  assert.deepEqual([result.added, result.skipped.map((row: Row) => row.row)], [1, [2, 3]]);
  assert.equal((await ok('sales', 'GET', '/customers?q=0944 555')).rows[0].name, 'Fourth');
  assert.equal((await ok('sales', 'GET', '/customers?q=%25')).count, 0, 'a percent sign is ordinary text');
});

test('a failed save changes nothing', async () => {
  const before = (await ok('owner', 'GET', '/proformas')).count;
  const result = await call('sales', 'POST', '/proformas', quote(await newCustomer(), { items: [item({ service_id: 99999 })] }));
  assert.equal(result.status, 500);
  assert.equal((await ok('owner', 'GET', '/proformas')).count, before);
});

test('the last owner cannot be locked out, and closed accounts are signed out', async () => {
  const owner = (await ok('owner', 'GET', '/staff')).rows.find((row: Row) => row.role === 'owner');
  assert.equal((await call('owner', 'PUT', `/staff/${owner.id}`, { name: 'Owner', role: 'sales' })).status, 400);
  const { id } = await ok('owner', 'POST', '/staff', { name: 'Temp', username: 'temp', role: 'sales', password: PASSWORD });
  cookies.temp = (await call('', 'POST', '/login', { username: 'TEMP', password: PASSWORD })).cookie;
  await ok('temp', 'GET', '/customers');
  await ok('owner', 'PUT', `/staff/${id}`, { name: 'Temp', role: 'sales', active: false });
  assert.equal((await call('temp', 'GET', '/customers')).status, 401);
  assert.equal((await call('', 'POST', '/login', { username: 'temp', password: PASSWORD })).status, 401);
});

test('password guessing is slowed down', async () => {
  for (let i = 0; i < 8; i++) assert.equal((await call('', 'POST', '/login', { username: 'nobody', password: 'wrong' })).status, 401);
  assert.equal((await call('', 'POST', '/login', { username: 'nobody', password: 'wrong' })).status, 429);
});

test('settings refuse unsafe logos, and a backup is a real database', async () => {
  const { settings } = (await call('owner', 'GET', '/session')).data;
  assert.equal((await call('owner', 'PUT', '/settings', { ...settings, logo: 'javascript:alert(1)' })).status, 400);
  assert.equal((await ok('owner', 'PUT', '/settings', { ...settings, tin: '123', bank_accounts: [{ bank: 'CBE', holder: 'G', number: '1' }] })).bank_accounts.length, 1);
  const backup = await call('owner', 'GET', '/backup');
  assert.equal(Buffer.from(backup.data).subarray(0, 15).toString(), 'SQLite format 3');
});

test('sample data loads and its report adds up', async () => {
  const demo = openDb(':memory:');
  seedDemo(demo);
  const app = createApp(demo, { demo: true }).listen(0, '127.0.0.1');
  await new Promise((done) => app.once('listening', done));
  const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}/api`;
  const login = await fetch(`${url}/demo-login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"id":1}' });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const report: any = await (await fetch(`${url}/reports?from=${addDays(today, -200)}&to=${today}`, { headers: { cookie } })).json();
  const sum = (rows: Row[]) => rows.reduce((total, row) => total + row.amount, 0);
  assert.ok(report.collected > 0 && report.booked.jobs === 18);
  assert.equal(sum(report.by_method), report.collected);
  assert.equal(sum(report.by_expense), report.spent);
  assert.equal(report.booked.total - report.collected, report.unpaid);
  app.close();
});
