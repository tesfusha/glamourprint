import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/app.ts';
import { MIGRATIONS, one, openDb, type Row } from '../server/db.ts';
import { seedCatalog } from '../server/catalog.ts';
import { seedDemo } from '../server/demo.ts';
import { addDays, todayInAddis } from '../shared/domain.ts';

const PASSWORD = 'a-test-password';
const db = openDb(':memory:');
let server: Server;
let base = '';
const cookies: Record<string, string> = {};
const people: Record<string, number> = {};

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
// At the price on the price list, so sales can send it without asking.
let cards = 0;
const item = (extra: Row = {}) => ({ service_id: cards, description: 'Business cards', qty: 1000, unit: 'pcs', unit_price: 600, ...extra });
const quote = (customer_id: number, extra: Row = {}) => ({ customer_id, subject: 'Cards', issue_date: today, valid_until: addDays(today, 7), discount: 0, vat_rate: 15, items: [item()], ...extra });
let phone = 100;
const newCustomer = async () => (await ok('owner', 'POST', '/customers', { name: `Customer ${++phone}`, phone: `0911000${phone}` })).id as number;
const agree = async (id: number) => ok('manager', 'POST', `/proformas/${id}/approve`, { approved: true, updated_at: (await ok('manager', 'GET', `/proformas/${id}`)).proforma.updated_at });
/** Material is only used once a job is printing. */
const printing = (id: number) => db.prepare("UPDATE jobs SET stage = 'printing' WHERE id = ?").run(id);
/** Finance writes it down, so it is confirmed at once. */
const paid = (job_id: number, amount: number) => ok('finance', 'POST', '/payments', { job_id, amount, method: 'Cash', paid_on: today });
async function newJob(extra: Row = {}) {
  const { id } = await ok('sales', 'POST', '/proformas', quote(await newCustomer(), extra));
  await agree(id);
  return (await ok('sales', 'POST', `/proformas/${id}/accept`, { due_date: addDays(today, 5) })).id as number;
}

before(async () => {
  server = createApp(db, { setupCode: 'code' }).listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const setup = await call('', 'POST', '/setup', { name: 'Owner', username: 'owner', password: PASSWORD });
  assert.equal(setup.status, 200);
  cookies.owner = setup.cookie;
  const { rows } = await ok('owner', 'GET', '/services');
  cards = rows.find((row: Row) => row.name === 'Business cards').id;
  db.prepare("UPDATE services SET price = 600, unit = 'pcs' WHERE id = ?").run(cards);
  // Whatever weekday the tests run on, the weekly count does not get in their way.
  await ok('owner', 'PUT', '/settings', { ...(await call('owner', 'GET', '/session')).data.settings, count_every: 'off' });
  // Teams 2, 3 and 4 come with a new system: sales, production and finance.
  for (const [role, team_id] of Object.entries({ manager: 2, sales: 2, production: 3, stock: 5, finance: 4 })) {
    people[role] = (await ok('owner', 'POST', '/staff', { name: role[0].toUpperCase() + role.slice(1), username: role, role, team_id, password: PASSWORD })).id;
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
    ['manager', 'GET', '/reports'], ['manager', 'GET', '/expenses'], ['manager', 'GET', '/staff'], ['manager', 'POST', '/purchases/1/approve', {}], ['manager', 'POST', '/materials/prices', {}], ['sales', 'POST', '/payments/1/confirm', {}], ['manager', 'POST', '/payments/1/confirm', {}], ['sales', 'GET', '/closings'], ['sales', 'GET', '/payments'], ['sales', 'GET', '/unpaid'], ['manager', 'GET', '/unpaid'], ['sales', 'GET', '/purchases'], ['sales', 'GET', '/suppliers'], ['production', 'GET', '/suppliers'], ['sales', 'POST', '/materials/1/use', {}], ['production', 'POST', '/materials/1/receive', {}], ['manager', 'GET', '/day'], ['production', 'GET', '/counts'], ['stock', 'POST', '/counts/1/decide', {}], ['production', 'POST', '/material-requests/1/decide', {}], ['stock', 'GET', '/customers'], ['stock', 'GET', '/payments'],
    ['sales', 'POST', '/opportunities/1/price', {}], ['sales', 'POST', '/proformas/1/approve', {}], ['production', 'GET', '/opportunities'], ['finance', 'GET', '/opportunities'], ['sales', 'GET', '/teams'], ['manager', 'POST', '/teams', {}],
  ];
  for (const [who, method, path, body] of denied) assert.equal((await call(who, method, path, body)).status, 403, `${who} ${method} ${path}`);
});

test('workshop staff never receive prices or customer phones', async () => {
  const id = await newJob();
  const material = (await ok('owner', 'POST', '/materials', { name: 'Card', category: 'Paper', unit: 'sheet', opening: 50, reorder_level: 5, unit_cost: 3200 })).id;
  printing(id);
  await ok('production', 'POST', `/materials/${material}/use`, { type: 'use', qty: 5, job_id: id, note: 'The cover' });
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
  await agree(id);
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
  await paid(id, 345000);
  for (const stage of ['approval', 'printing', 'finishing', 'ready']) await ok('production', 'POST', `/jobs/${id}/stage`, { stage, client_approved: true, client_note: 'By phone' });
  assert.equal((await call('production', 'POST', `/jobs/${id}/stage`, { stage: 'delivered', allow_unpaid: true })).status, 400);
  const warning = await call('sales', 'POST', `/jobs/${id}/stage`, { stage: 'delivered' });
  assert.deepEqual([warning.status, warning.data.code], [409, 'unpaid']);
  // Sales asks with a reason, and only whoever sets prices allows it.
  assert.equal((await call('sales', 'POST', `/jobs/${id}/stage`, { stage: 'delivered', allow_unpaid: true, unpaid_reason: 'Trusted' })).status, 400);
  assert.equal((await call('sales', 'POST', `/jobs/${id}/handover`, {})).status, 400, 'a reason is required');
  const waits = async () => (await ok('manager', 'GET', '/today')).todo.some((row: Row) => row.kind === 'handover' && row.link === `/jobs/${id}`);
  await ok('sales', 'POST', `/jobs/${id}/handover`, { reason: 'Pays on Friday', credit_due: addDays(today, 2) });
  assert.equal((await ok('manager', 'GET', `/jobs/${id}`)).job.handover_due, addDays(today, 2));
  assert.equal((await news('manager'))[0].detail, 'Pays on Friday');
  assert.ok(await waits());
  assert.equal((await call('sales', 'POST', `/jobs/${id}/handover/refuse`, { reason: 'x' })).status, 403);
  assert.equal((await call('manager', 'POST', `/jobs/${id}/handover/refuse`, {})).status, 400, 'a refusal needs a reason too');
  await ok('manager', 'POST', `/jobs/${id}/handover/refuse`, { reason: 'Late last time' });
  assert.deepEqual([(await news('sales'))[0].notice, (await news('sales'))[0].detail, await waits()], ['handover_refused', 'Late last time', false]);
  assert.equal((await call('manager', 'POST', `/jobs/${id}/stage`, { stage: 'delivered', allow_unpaid: true })).status, 400);
  await ok('manager', 'POST', `/jobs/${id}/stage`, { stage: 'delivered', allow_unpaid: true, unpaid_reason: 'The owner agreed', credit_due: addDays(today, 3) });
  assert.ok((await ok('sales', 'GET', `/jobs/${id}`)).events[0].note.includes('The owner agreed'));
  assert.equal((await call('production', 'POST', `/jobs/${id}/stage`, { stage: 'printing' })).status, 400);
  assert.ok((await ok('finance', 'GET', '/unpaid')).rows.some((row: Row) => row.id === id));
});

test('the logo is served only to people who signed in, and only as a picture', async () => {
  assert.equal((await call('nobody', 'GET', '/logo')).status, 401);
  const stored = db.prepare("SELECT value FROM settings WHERE key = 'logo'").get();
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('logo', '\"\"')").run();
  assert.equal((await call('sales', 'GET', '/logo')).status, 404, 'no logo');
  if (stored) db.prepare("UPDATE settings SET value = ? WHERE key = 'logo'").run((stored as Row).value); else db.prepare("DELETE FROM settings WHERE key = 'logo'").run();
});

test('planned material that is not in the stock list still leaves the stock', async () => {
  const id = await newJob();
  await paid(id, 345000);
  for (const stage of ['approval', 'printing']) await ok('production', 'POST', `/jobs/${id}/stage`, { stage, client_approved: true, client_note: 'By phone' });
  db.prepare('UPDATE jobs SET expected_materials = ? WHERE id = ?').run(JSON.stringify([{ material_id: null, name: 'Art paper 170 gsm, A4', unit: 'sheet', qty: 315, done: false }]), id);
  const reminded = async () => (await ok('stock', 'GET', '/today')).todo.some((row: Row) => row.kind === 'give_material' && row.link === `/jobs/${id}`);
  assert.equal(await reminded(), true);
  for (const stage of ['finishing', 'ready']) await ok('production', 'POST', `/jobs/${id}/stage`, { stage });
  assert.equal(await reminded(), true, 'work that moved on is not forgotten');
  assert.equal((await call('stock', 'POST', `/jobs/${id}/materials/check`, { index: 0, done: true })).data.code, 'choose_material');
  const given = db.prepare('SELECT id, quantity FROM materials WHERE active = 1 AND quantity > 5 LIMIT 1').get() as Row;
  await ok('stock', 'POST', `/jobs/${id}/materials/check`, { index: 0, done: true, material_id: given.id, taken: 5 });
  assert.equal((db.prepare('SELECT quantity FROM materials WHERE id = ?').get(given.id) as Row).quantity, given.quantity - 5);
  assert.equal(await reminded(), false);
});

test('a paper without a known amount is still named, and asks for the amount when it is given', async () => {
  const service = one(db, "SELECT id FROM services WHERE name = 'Bookmark'")!.id;
  const paper = one(db, "SELECT id FROM materials WHERE name = 'Art card 300 gsm, A4'")!.id as number;
  await ok('owner', 'POST', `/materials/${paper}/count`, { counted: 90, note: 'Opening' });
  const { id } = await ok('manager', 'POST', '/jobs', { customer_id: await newCustomer(), title: 'Bookmarks', due_date: today, discount: 0, vat_rate: 0, items: [{ service_id: service, description: 'Bookmark', qty: 100, unit: 'pcs', unit_price: 500, specs: { Paper: 'Thick card (art card), 300 gsm' } }] });
  const plan = async () => (await ok('stock', 'GET', `/jobs/${id}`)).expected_materials.map((row: Row) => [row.material_id, row.qty, row.done]);
  assert.deepEqual(await plan(), [[paper, 0, false]]);
  printing(id);
  assert.equal((await call('stock', 'POST', `/jobs/${id}/materials/check`, { index: 0, done: true })).status, 400, 'how much is asked');
  await ok('stock', 'POST', `/jobs/${id}/materials/check`, { index: 0, done: true, taken: 12 });
  assert.deepEqual([await plan(), one(db, 'SELECT quantity FROM materials WHERE id = ?', paper)!.quantity], [[[paper, 12, true]], 78]);
});

test('an order says when the stock is not enough', async () => {
  const mat = await newMaterial({ name: 'Short card 300g', unit: 'sheet', opening: 60 });
  const service = await ok('owner', 'POST', '/services', { name: 'Short stock cards', category: 'Printing', unit: 'pcs', price: 600, active: true, recipe: [{ material_id: mat, material_name: 'Short card 300g', per_qty: 10, qty: 1 }, { material_id: null, material_name: 'Gold ribbon', per_qty: 100, qty: 1, unit: 'roll' }] });
  const line = (qty: number) => ({ service_id: service.id, description: 'Short stock cards', qty, unit: 'pcs', unit_price: 600 });
  const check = async (qty: number, who = 'sales') => (await ok(who, 'POST', '/stock-check', { items: [line(qty), { service_id: 5 }, {}] })).rows as Row[];
  assert.deepEqual((await check(500)).map((row) => row.name), ['Gold ribbon'], 'enough card, and the ribbon is not in the stock list');
  assert.deepEqual((await check(700)).find((row) => row.material_id === mat), { material_id: mat, name: 'Short card 300g', unit: 'sheet', need: 70, left: 60, promised: 0, coming: 0 });
  assert.equal((await call('stock', 'POST', '/stock-check', { items: [] })).status, 403);
  const customer = await newCustomer();
  const job = await ok('manager', 'POST', '/jobs', { customer_id: customer, title: 'Takes 50', due_date: addDays(today, 3), items: [line(500)], discount: 0, vat_rate: 15 });
  assert.deepEqual((await ok('manager', 'GET', `/jobs/${job.id}`)).shortages.map((row: Row) => row.name), ['Gold ribbon'], 'a job does not count against itself');
  assert.deepEqual((await check(200)).find((row) => row.material_id === mat), { material_id: mat, name: 'Short card 300g', unit: 'sheet', need: 20, left: 60, promised: 50, coming: 0 }, 'what another job still takes is gone');
  const asked = await ok('sales', 'POST', '/opportunities', { customer_id: customer, title: 'More cards', items: [line(700)] });
  assert.equal((await ok('manager', 'GET', `/opportunities/${asked.id}`)).shortages.length, 2);
});

test('credit has a payment day, and finance is reminded until it is paid', async () => {
  const id = await newJob();
  await paid(id, 345000);
  for (const stage of ['approval', 'printing', 'finishing', 'ready']) await ok('production', 'POST', `/jobs/${id}/stage`, { stage, client_approved: true, client_note: 'By phone' });
  const give = (extra: Row) => call('manager', 'POST', `/jobs/${id}/stage`, { stage: 'delivered', allow_unpaid: true, unpaid_reason: 'Regular customer', ...extra });
  assert.deepEqual([(await give({})).status, (await give({ credit_due: addDays(today, -1) })).status], [400, 400], 'credit needs a day that has not passed');
  assert.equal((await give({ credit_due: addDays(today, 10), credit_follow_on: today })).status, 200);
  assert.equal((await news('finance'))[0].notice, 'credit_given');
  const asks = async (who = 'finance', kind = 'collect_credit') => (await ok(who, 'GET', '/today')).todo.some((row: Row) => row.kind === kind && row.link === `/jobs/${id}`);
  assert.equal(await asks(), true);
  assert.equal((await ok('finance', 'GET', '/unpaid')).rows.find((row: Row) => row.id === id).credit_due, addDays(today, 10));
  assert.ok(!('credit_due' in (await ok('production', 'GET', `/jobs/${id}`)).job), 'the workshop does not see who owes');
  const follow = (who: string, extra: Row) => call(who, 'POST', `/jobs/${id}/credit`, { note: 'Will pay soon', credit_follow_on: addDays(today, 3), ...extra });
  assert.deepEqual([(await follow('sales', {})).status, (await follow('finance', { note: '' })).status, (await follow('finance', { credit_due: addDays(today, 20) })).status], [403, 400, 400]);
  assert.equal((await follow('finance', { credit_due: addDays(today, 10) })).status, 200);
  assert.equal(await asks(), false, 'asked today, and again in three days');
  assert.equal((await follow('manager', { credit_due: addDays(today, 20) })).status, 200);
  assert.equal((await news('finance'))[0].notice, 'credit_moved');
  db.prepare('UPDATE jobs SET credit_due = ?, credit_follow_on = ? WHERE id = ?').run(addDays(today, -1), addDays(today, -1), id);
  assert.deepEqual([await asks(), await asks('manager', 'credit_late')], [true, true]);
  await paid(id, 345000);
  assert.deepEqual([await asks(), await asks('manager', 'credit_late'), (await follow('finance', {})).status], [false, false, 400], 'paid, so nobody is asked any more');
});

test('a job moved by someone else is not moved twice', async () => {
  const id = await newJob();
  await paid(id, 345000);
  await ok('production', 'POST', `/jobs/${id}/stage`, { stage: 'approval', from: 'design' });
  assert.equal((await call('sales', 'POST', `/jobs/${id}/stage`, { stage: 'approval', from: 'design' })).status, 409);
});

test('a cancelled job owes nothing and shows what to refund', async () => {
  const id = await newJob();
  await ok('sales', 'POST', '/payments', { job_id: id, amount: 200000, method: 'Cash', paid_on: today });
  assert.equal((await call('sales', 'POST', `/jobs/${id}/cancel`, {})).status, 400, 'a reason is required');
  await ok('sales', 'POST', `/jobs/${id}/cancel`, { reason: 'Client stopped' });
  assert.equal((await ok('sales', 'GET', `/jobs/${id}`)).job.balance, 0);
  assert.ok((await ok('finance', 'GET', '/unpaid')).refunds.some((row: Row) => row.id === id && row.paid === 200000));
  await ok('finance', 'POST', '/payments', { job_id: id, amount: 200000, method: 'Cash', paid_on: today, refund: true });
  assert.ok(!(await ok('finance', 'GET', '/unpaid')).refunds.some((row: Row) => row.id === id));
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
const approve = async (id: number) => ok('owner', 'POST', `/purchases/${id}/approve`, { approved: true, updated_at: (await ok('owner', 'GET', `/purchases/${id}`)).purchase.updated_at });
const stockOf = async (id: number) => { const { material } = await ok('owner', 'GET', `/materials/${id}`); return [material.quantity, material.unit_cost, material.on_order]; };

test('goods enter stock as they arrive, at the price on the purchase', async () => {
  const material = await newMaterial();
  const { id } = await ok('finance', 'POST', '/purchases', order(await newSupplier(), [{ material_id: material, qty: 100, unit_price: 2000 }, { description: 'Cutter blades', unit: 'pcs', qty: 2, unit_price: 5000 }]));
  await approve(id);
  const detail = async () => ok('owner', 'GET', `/purchases/${id}`);
  let { purchase, items } = await detail();
  assert.deepEqual([purchase.subtotal, purchase.vat, purchase.total, purchase.status, purchase.balance], [210000, 31500, 241500, 'ordered', 241500]);
  assert.deepEqual(await stockOf(material), [100, 1000, 100], 'ordering alone does not change stock');
  await ok('stock', 'POST', `/purchases/${id}/receive`, { items: [{ id: items[0].id, qty: 60 }] });
  assert.deepEqual(await stockOf(material), [160, 1375, 40], 'average of 100 at 10.00 and 60 at 20.00, without VAT');
  assert.equal((await detail()).purchase.status, 'part');
  assert.equal((await call('stock', 'POST', `/purchases/${id}/receive`, { items: [{ id: items[0].id, qty: 41 }] })).status, 400, 'more than was ordered');
  assert.equal((await call('stock', 'POST', `/purchases/${id}/receive`, { items: [] })).status, 400, 'nothing entered');
  await ok('stock', 'POST', `/purchases/${id}/receive`, {});
  assert.deepEqual(await stockOf(material), [200, 1500, 0]);
  assert.equal((await detail()).purchase.status, 'received');
  assert.equal((await ok('owner', 'GET', `/materials/${material}`)).moves[0].purchase_number, purchase.number);
});

test('sending goods back restores the stock and its cost', async () => {
  const material = await newMaterial();
  const { id } = await ok('owner', 'POST', '/purchases', order(await newSupplier(), [{ material_id: material, qty: 100, unit_price: 9000 }], { received: true }));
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
  await approve(id);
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
  await ok('owner', 'POST', '/purchases', order(supplier, [{ description: 'A', unit: 'pcs', qty: 1, unit_price: 100 }], { received: true, payment: { method: 'Telebirr', reference: 'ONCE' } }));
  assert.equal((await call('owner', 'POST', '/purchases', order(supplier, [{ material_id: material, qty: 5, unit_price: 100 }], { received: true, payment: { method: 'Telebirr', reference: 'ONCE' } }))).status, 400);
  assert.equal(await count(), before + 1);
  assert.deepEqual(await stockOf(material), [100, 1000, 0], 'the goods were not received either');
  assert.equal((await call('finance', 'POST', '/purchases', order(supplier, [{ material_id: material, qty: 1, unit_price: 1 }, { material_id: material, qty: 1, unit_price: 1 }]))).status, 400, 'the same product twice');
  assert.equal((await call('finance', 'POST', '/purchases', order(supplier, []))).status, 400);
});

test('buying prices stay with the owner and finance', async () => {
  const supplier = await newSupplier();
  await ok('finance', 'PUT', `/suppliers/${supplier}`, { name: `Supplier ${++phone}`, bank_details: 'CBE 123' });
  const { id } = await ok('owner', 'POST', '/purchases', order(supplier, [{ material_id: await newMaterial(), qty: 1, unit_price: 777 }], { payment: { method: 'Cash' } }));
  for (const who of ['sales', 'production']) assert.equal((await call(who, 'GET', '/purchases')).status, 403);
  for (const who of ['stock']) {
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
  printing(job_id);
  const { id } = await ok('owner', 'POST', '/materials', { name: 'Flex', category: 'Banner & vinyl', unit: 'm²', opening: 10, reorder_level: 4, unit_cost: 10000 });
  await ok('stock', 'POST', `/materials/${id}/receive`, { qty: 30, total_cost: 600000 });
  assert.equal((await ok('owner', 'GET', `/materials/${id}`)).material.unit_cost, 17500, 'average of 10 at 100 birr and 30 at 200 birr');
  assert.equal((await call('production', 'POST', `/materials/${id}/use`, { type: 'use', qty: 40.5, job_id })).status, 400);
  await ok('production', 'POST', `/materials/${id}/use`, { type: 'use', qty: 12.5, job_id, note: 'Main banner' });
  assert.equal((await call('production', 'POST', `/materials/${id}/use`, { type: 'use', qty: 1, job_id })).status, 400, 'material outside the plan says what it was for');
  const taken = (await ok('production', 'GET', `/jobs/${job_id}`)).taken;
  assert.deepEqual([taken[0].qty, taken[0].note, taken[0].user_name], [12.5, 'Main banner', (await ok('production', 'GET', '/session')).user.name]);
  assert.equal((await call('production', 'POST', `/materials/${id}/use`, { type: 'waste', qty: 1.5, note: 'Torn', job_id })).data.code, 'extra', 'wasted paper on a job is a reprint');
  await ok('manager', 'POST', `/materials/${id}/use`, { type: 'waste', qty: 1.5, note: 'Torn', job_id });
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

// ---------------------------------------------------------------- opportunities, approvals, teams and notifications
const news = async (who: string) => (await ok(who, 'GET', '/notifications?show=me')).rows as Row[];
const wanted = (extra: Row = {}) => ({ description: 'Printed mugs', qty: 50, unit: 'pcs', ...extra });
const request = async (extra: Row = {}) => ok('sales', 'POST', '/opportunities', { customer_id: await newCustomer(), title: 'Mugs', items: [wanted()], ...extra });

test('sales asks, the manager prices from resource costs, sales gets a proforma', async () => {
  const mug = await newMaterial({ name: 'White mug', unit: 'pcs', unit_cost: 9000 });
  const { id } = await request({ title: 'Mugs for the party', items: [wanted({ unit_price: 1 })] });
  let detail = await ok('sales', 'GET', `/opportunities/${id}`);
  assert.deepEqual([detail.opportunity.status, detail.items[0].unit_price], ['new', 0], 'a price typed by sales is ignored');
  assert.equal((await news('manager'))[0].notice, 'opportunity_new');
  assert.equal((await call('sales', 'POST', `/opportunities/${id}/proforma`, {})).status, 400, 'no price yet');
  const answer = { updated_at: detail.opportunity.updated_at, discount: 0, vat_rate: 15, price_note: 'Delivery included', items: [{ id: detail.items[0].id, unit_price: 25000, costing: { materials: [{ material_id: mug, qty: 52, price: 1 }], other: 30000 } }] };
  assert.equal((await call('manager', 'POST', `/opportunities/${id}/price`, { ...answer, items: [] })).status, 400, 'every item needs a price');
  assert.equal((await ok('manager', 'POST', `/opportunities/${id}/price`, answer)).cost, 52 * 9000 + 30000, 'the current resource price counts, not one sent along');
  assert.equal((await call('manager', 'POST', `/opportunities/${id}/price`, answer)).status, 409, 'someone priced it first');
  assert.deepEqual([(await news('sales'))[0].notice, (await news('sales'))[0].link], ['opportunity_priced', `/opportunities/${id}`]);
  detail = await ok('sales', 'GET', `/opportunities/${id}`);
  assert.deepEqual([detail.opportunity.total, detail.items[0].costing], [1437500, undefined], 'sales sees the price, not what it costs');
  assert.equal((await ok('manager', 'GET', `/opportunities/${id}`)).items[0].costing.materials[0].name, 'White mug');
  const made = await ok('sales', 'POST', `/opportunities/${id}/proforma`, {});
  assert.equal((await call('sales', 'POST', `/opportunities/${id}/proforma`, {})).status, 400, 'only once');
  assert.equal((await ok('sales', 'GET', `/proformas/${made.id}`)).proforma.total, 1437500);
  await ok('sales', 'POST', `/proformas/${made.id}/status`, { status: 'sent' });
});

test('changing what is wanted asks for a new price, other changes do not', async () => {
  const { id } = await request();
  const load = async () => ok('manager', 'GET', `/opportunities/${id}`);
  let { opportunity, items } = await load();
  await ok('manager', 'POST', `/opportunities/${id}/price`, { updated_at: opportunity.updated_at, discount: 0, vat_rate: 15, items: [{ id: items[0].id, unit_price: 20000 }] });
  const save = async (extra: Row) => ok('sales', 'PUT', `/opportunities/${id}`, { customer_id: opportunity.customer_id, title: 'Mugs', items: [wanted()], updated_at: (await load()).opportunity.updated_at, ...extra });
  await save({ title: 'Mugs, white' });
  assert.equal((await load()).opportunity.status, 'priced');
  await save({ items: [wanted({ qty: 80 })] });
  assert.equal((await load()).opportunity.status, 'new');
  assert.equal((await news('manager'))[0].notice, 'opportunity_changed');
  await ok('sales', 'POST', `/opportunities/${id}/lost`, { reason: 'Too late' });
  assert.equal((await load()).opportunity.status, 'lost');
  await ok('sales', 'POST', `/opportunities/${id}/lost`, { lost: false });
  assert.equal((await load()).opportunity.status, 'new');
});

test('every price waits for the manager, and a change asks again', async () => {
  const customer = await newCustomer();
  const save = (extra: Row) => ok('sales', 'POST', '/proformas', quote(customer, extra));
  assert.equal((await save({})).approval, 'waiting', 'also at the price on the list');
  assert.equal((await save({ vat_rate: 0 })).approval, 'waiting');
  assert.equal((await save({ discount: 100 })).approval, 'waiting');
  assert.equal((await save({ items: [{ description: 'Something new', qty: 1, unit: 'pcs', unit_price: 100 }] })).approval, 'waiting');
  const { id } = await save({ items: [item({ unit_price: 500 })] });
  for (const [path, body] of [['status', { status: 'sent' }], ['accept', { due_date: today }]] as const) assert.equal((await call('sales', 'POST', `/proformas/${id}/${path}`, body)).status, 400, path);
  const load = async () => ok('manager', 'GET', `/proformas/${id}`);
  let { proforma, changes } = await load();
  assert.deepEqual([changes[0].price, changes[0].listed], [500, null], 'its choices have no prices yet');
  assert.equal((await call('manager', 'POST', `/proformas/${id}/approve`, { approved: false, updated_at: proforma.updated_at })).status, 400, 'sending back needs a reason');
  await ok('manager', 'POST', `/proformas/${id}/approve`, { approved: false, reason: 'At least 5.50', updated_at: proforma.updated_at });
  assert.deepEqual([(await news('sales'))[0].notice, (await news('sales'))[0].detail], ['proforma_returned', 'At least 5.50']);
  proforma = (await load()).proforma;
  assert.equal((await ok('sales', 'PUT', `/proformas/${id}`, quote(customer, { items: [item({ unit_price: 550 })], updated_at: proforma.updated_at }))).approval, 'waiting');
  assert.equal((await call('manager', 'POST', `/proformas/${id}/approve`, { approved: true, updated_at: proforma.updated_at })).status, 409, 'it changed since it was read');
  await ok('manager', 'POST', `/proformas/${id}/approve`, { approved: true, updated_at: (await load()).proforma.updated_at });
  const edit = async (price: number, qty = 1000) => { await ok('sales', 'PUT', `/proformas/${id}`, quote(customer, { items: [item({ unit_price: price, qty })], updated_at: (await load()).proforma.updated_at })); return (await load()).proforma.approval; };
  assert.equal(await edit(550), 'ok', 'nothing about the price changed');
  assert.equal(await edit(550, 1200), 'waiting', 'another quantity');
  await agree(id);
  await ok('sales', 'PUT', `/proformas/${id}`, quote(customer, { vat_rate: 0, items: [item({ unit_price: 550, qty: 1200 })], updated_at: (await load()).proforma.updated_at }));
  assert.equal((await load()).proforma.approval, 'waiting', 'leaving out VAT');
  await agree(id);
  assert.equal((await call('sales', 'POST', `/proformas/${id}/status`, { status: 'sent' })).status, 200);
  assert.equal((await ok('manager', 'POST', '/proformas', quote(customer, { items: [item({ unit_price: 400 })] }))).approval, 'ok', 'the manager decides on the spot');
});

test('only the admin releases a purchase', async () => {
  const supplier = await newSupplier();
  const material = await newMaterial();
  const lines = [{ material_id: material, qty: 10, unit_price: 2000 }];
  assert.equal((await call('finance', 'POST', '/purchases', order(supplier, lines, { received: true }))).status, 400);
  const { id, approval } = await ok('finance', 'POST', '/purchases', order(supplier, lines));
  assert.equal(approval, 'waiting');
  assert.deepEqual(await stockOf(material), [100, 1000, 10], 'it counts as on its way, so nobody asks for the same paper twice');
  assert.equal((await news('owner'))[0].notice, 'purchase_approval');
  assert.equal((await call('stock', 'POST', `/purchases/${id}/receive`, {})).status, 400);
  assert.equal((await call('finance', 'POST', `/purchases/${id}/pay`, { amount: 100, method: 'Cash', spent_on: today, category: 'Materials' })).status, 400);
  const load = async () => (await ok('finance', 'GET', `/purchases/${id}`)).purchase;
  await ok('owner', 'POST', `/purchases/${id}/approve`, { approved: false, reason: 'Ask for a better price', updated_at: (await load()).updated_at });
  assert.deepEqual([(await load()).status, (await news('finance'))[0].detail], ['rejected', 'Ask for a better price']);
  assert.deepEqual(await stockOf(material), [100, 1000, 0]);
  const items = (await ok('finance', 'GET', `/purchases/${id}`)).items;
  const edit = async (extra: Row) => ok('finance', 'PUT', `/purchases/${id}`, order(supplier, [{ ...items[0], ...extra }], { updated_at: (await load()).updated_at }));
  assert.equal((await edit({ unit_price: 1800 })).approval, 'waiting');
  await approve(id);
  assert.deepEqual(await stockOf(material), [100, 1000, 10]);
  assert.equal((await edit({ unit_price: 1800, qty: 8 })).approval, 'ok', 'a smaller order stays approved');
  assert.equal((await edit({ unit_price: 1900 })).approval, 'waiting', 'a bigger one does not');
});

test('a new customer is saved together with the form, once', async () => {
  const count = async () => (await ok('sales', 'GET', '/customers')).count;
  const before = await count();
  const body = (extra: Row = {}) => { const { customer_id, ...rest } = quote(0); return { ...rest, new_customer: { name: 'Walk-in Cafe', phone: '0955 000 111', tin: '0099', ...extra } }; };
  const { id } = await ok('sales', 'POST', '/proformas', body());
  const { customer } = await ok('sales', 'GET', `/proformas/${id}`);
  assert.deepEqual([customer.name, customer.tin, await count()], ['Walk-in Cafe', '0099', before + 1]);
  const again = await call('sales', 'POST', '/proformas', body({ name: 'Another Cafe' }));
  assert.deepEqual([again.status, again.data.code, again.data.id, again.data.name], [409, 'duplicate', customer.id, 'Walk-in Cafe']);
  assert.equal((await call('sales', 'POST', '/proformas', { ...body({ phone: '' }), subject: '' })).status, 400);
  assert.equal((await call('sales', 'POST', '/proformas', body({ name: '' }))).status, 400);
  assert.equal(await count(), before + 1, 'a refused form adds no customer');
  await ok('sales', 'POST', '/jobs', { title: 'Flyers', due_date: today, discount: 0, vat_rate: 15, items: [item()], new_customer: { name: 'Job Walk-in' } });
  await ok('sales', 'POST', '/opportunities', { title: 'Sign', items: [wanted()], new_customer: { name: 'Another Cafe', phone: '0955000111', allow_duplicate: true } });
  assert.equal(await count(), before + 3);
});

test('a mention reaches people and teams who may open the page', async () => {
  const job = await newJob();
  const { missed } = await ok('production', 'POST', '/comments', { topic: 'job', id: job, note: 'Colours ready @Sales and @finance, mail a@manager.com' });
  assert.deepEqual(missed, []);
  for (const who of ['sales', 'finance']) assert.deepEqual([(await news(who))[0].notice, (await news(who))[0].link], ['mention', `/jobs/${job}`], who);
  assert.ok(!(await news('manager')).some((row) => row.notice === 'mention' && row.link === `/jobs/${job}`), 'an email address is not a mention');
  assert.match((await ok('sales', 'GET', `/jobs/${job}`)).events[0].note, /Colours ready/);
  const customer = await newCustomer();
  const team = await ok('sales', 'POST', '/comments', { topic: 'customer', id: customer, note: '@Design & production please call, @Manager too' });
  assert.deepEqual(team.missed, ['Production'], 'the workshop cannot open customers');
  assert.equal((await news('manager'))[0].link, `/customers/${customer}`);
  assert.equal((await call('production', 'GET', `/comments?topic=customer&id=${customer}`)).status, 403);
  assert.equal((await call('sales', 'POST', '/comments', { topic: 'customer', id: 99999, note: 'x' })).status, 404);
});

test('each team hears about its own sections, and nobody about what they may not see', async () => {
  const sections = async (who: string) => new Set(((await ok(who, 'GET', '/notifications?show=all')).rows as Row[]).map((row) => row.section));
  await ok('sales', 'POST', '/payments', { job_id: await newJob(), amount: 1000, method: 'Cash', paid_on: today });
  assert.deepEqual([...await sections('production')].filter((section) => !['jobs', 'stock'].includes(section)), []);
  assert.ok((await sections('finance')).has('money') && (await sections('owner')).has('sales'));
  const workshop = JSON.stringify((await ok('production', 'GET', '/notifications?show=all')).rows);
  assert.ok(!/birr|payment_|proforma_|purchase_approval/.test(workshop));
  const link = (await ok('sales', 'GET', '/notifications?show=all')).rows.find((row: Row) => !row.read_at).link;
  assert.ok((await ok('sales', 'GET', '/notifications/new')).links.includes(link));
  await ok('sales', 'POST', '/notifications/read', { link });
  assert.ok(!(await ok('sales', 'GET', '/notifications/new')).links.includes(link));
  await ok('sales', 'POST', '/notifications/read', {});
  assert.equal((await ok('sales', 'GET', '/notifications/new')).count, 0);
  assert.ok((await ok('owner', 'GET', '/notifications/new')).count > 0, 'reading is personal');
});

test('the admin makes teams and moves people between them', async () => {
  const { id } = await ok('owner', 'POST', '/teams', { name: 'Delivery', sections: ['jobs', 'made-up'], members: [people.production] });
  const load = async () => (await ok('owner', 'GET', '/teams')).rows as Row[];
  const team = (await load()).find((row) => row.id === id)!;
  assert.deepEqual([team.sections, team.members.map((row: Row) => row.id)], [['jobs'], [people.production]]);
  assert.equal((await load()).find((row) => row.id === 3)!.members.length, 0, 'a person is in one team');
  assert.equal((await call('owner', 'POST', '/teams', { name: 'delivery' })).status, 400, 'the name is taken');
  assert.equal((await call('owner', 'DELETE', `/teams/${id}`, {})).status, 400, 'it still has people');
  await ok('owner', 'PUT', `/staff/${people.production}`, { name: 'Production', role: 'production', team_id: 3 });
  await ok('owner', 'DELETE', `/teams/${id}`, {});
  assert.ok(!(await load()).some((row) => row.id === id));
});

test('resource prices keep their history and stay away from sales', async () => {
  const paper = await newMaterial({ unit_cost: 4000 });
  assert.equal((await ok('owner', 'POST', '/materials/prices', { note: 'New list', prices: [{ id: paper, price: 4600 }] })).changed, 1);
  const { material, prices } = await ok('manager', 'GET', `/materials/${paper}`);
  assert.deepEqual([material.price, material.unit_cost, prices[0].old_price, prices[0].price, prices[0].note], [4600, 4000, 4000, 4600, 'New list'], 'the value of what is in stock does not change');
  assert.equal((await call('owner', 'POST', '/materials/prices', { prices: [{ id: paper, price: 0 }] })).status, 400);
  const seen = JSON.stringify([await ok('sales', 'GET', `/materials/${paper}`), await ok('production', 'GET', '/materials')]);
  for (const key of ['"price"', '"old_price"', '4600']) assert.ok(!seen.includes(key), key);
});

test('a database from before teams opens with everything in place', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'glamour-')), 'old.db');
  const old = new DatabaseSync(file);
  for (const sql of MIGRATIONS.slice(0, 2)) old.exec(sql);
  old.exec(`PRAGMA user_version = 2;
    INSERT INTO users (id, name, username, role, password_hash, created_at) VALUES (1, 'A', 'a', 'owner', 'x', '2026-01-01'), (2, 'B', 'b', 'sales', 'x', '2026-01-01');
    INSERT INTO sessions VALUES ('t', 2, '2030-01-01');
    INSERT INTO customers (id, name, created_at, created_by) VALUES (1, 'C', '2026-01-01', 2);
    INSERT INTO proformas (id, number, customer_id, subject, issue_date, valid_until, subtotal, discount, vat_rate, vat, total, created_by, created_at, updated_at) VALUES (1, 'PF-1', 1, 'S', '2026-01-01', '2026-01-08', 100, 10, 15, 14, 104, 2, '2026-01-01', '2026-01-01');
    INSERT INTO materials (id, name, category, unit, quantity, unit_cost, created_at) VALUES (1, 'Paper', 'Paper', 'sheet', 5, 700, '2026-01-01');
    INSERT INTO suppliers (id, name, created_at) VALUES (1, 'Shop', '2026-01-01');
    INSERT INTO purchases (id, number, supplier_id, ordered_on, subtotal, vat_rate, vat, total, created_by, created_at, updated_at) VALUES (1, 'PO-1', 1, '2026-01-01', 100, 0, 0, 100, 1, '2026-01-01', '2026-01-01');`);
  old.close();
  const now = openDb(file);
  const row = (sql: string) => ({ ...now.prepare(sql).get() });
  assert.ok(existsSync(join(dirname(file), 'backups', `before-version-${MIGRATIONS.length}.db`)), 'a copy from before the upgrade');
  assert.deepEqual(row('SELECT name, role, team_id FROM users WHERE id = 2'), { name: 'B', role: 'sales', team_id: 2 });
  assert.deepEqual(row('SELECT COUNT(*) AS n FROM sessions'), { n: 1 }, 'nobody is signed out');
  assert.deepEqual(row('SELECT approval FROM proformas'), { approval: 'ok' }, 'older proformas can still be sent');
  assert.deepEqual(row('SELECT approval FROM purchases'), { approval: 'ok' });
  assert.deepEqual(row('SELECT price FROM materials'), { price: 700 });
  assert.equal(now.prepare('PRAGMA foreign_keys').get()!.foreign_keys, 1);
  now.exec("INSERT INTO users (name, username, role, password_hash, created_at) VALUES ('M', 'm', 'manager', 'x', '2026-01-01')");
  now.close();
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

test('specs, recipes, 50% deposit gate for GP design, check-off, and watchers work end-to-end', async () => {
  const mat = await newMaterial({ name: 'Art Card Test 300g', unit: 'sheet', opening: 100 });
  const card = (await ok('owner', 'GET', '/services')).rows.find((s: Row) => s.name === 'Business cards');
  assert.ok(card && card.options.length > 0, 'starter Business cards template exists');

  // Admin links recipe to real material and sets design fee override
  await ok('owner', 'PUT', `/services/${card.id}`, {
    name: card.name, category: card.category, unit: card.unit, price: 600, design_fee: 45000, active: true,
    options: card.options,
    recipe: [{ material_id: mat, material_name: 'Art Card Test 300g', per_qty: 100, qty: 10, waste_percent: 10 }],
  });

  // The sales manager adds a brand-new option value right to the shared dropdown; sales choose from it
  assert.equal((await call('sales', 'POST', `/services/${card.id}/option`, { group: 'Lamination', value: 'Gold foil' })).status, 403);
  const added = await ok('manager', 'POST', `/services/${card.id}/option`, { group: 'Lamination', value: 'Gold foil' });
  assert.ok(added.options.find((g: Row) => g.name === 'Lamination').choices.includes('Gold foil'));

  // Opportunity carries specs and design_by='gp', and auto-suggests material quantities to manager
  const customer = await newCustomer();
  const opp = await ok('sales', 'POST', '/opportunities', {
    customer_id: customer, title: 'VIP Cards', items: [{ service_id: card.id, description: 'Business cards', qty: 200, unit: 'pcs', specs: { 'Paper weight': '300g Art Card', Lamination: 'Gold foil' }, design_by: 'gp' }],
  });
  const oppDetail = await ok('manager', 'GET', `/opportunities/${opp.id}`);
  assert.equal(oppDetail.items[0].suggested_materials[0].qty, 22, '200 cards = 20 sheets + 10% waste = 22');
  assert.equal(oppDetail.items[0].specs.Lamination, 'Gold foil');

  // Manager prices, sales converts to proforma, marks sent (records sent_at/sent_by), customer approves
  await ok('manager', 'POST', `/opportunities/${opp.id}/price`, {
    updated_at: oppDetail.opportunity.updated_at, discount: 0, vat_rate: 15,
    items: [{ id: oppDetail.items[0].id, unit_price: 600, costing: { materials: oppDetail.items[0].suggested_materials.map((m: Row) => ({ material_id: m.material_id, qty: m.qty })), other: 0 } }],
  });
  const pf = await ok('sales', 'POST', `/opportunities/${opp.id}/proforma`, {});
  await ok('sales', 'POST', `/proformas/${pf.id}/status`, { status: 'sent' });
  const pfDetail = await ok('sales', 'GET', `/proformas/${pf.id}`);
  assert.ok(pfDetail.proforma.sent_at && pfDetail.proforma.sent_by_name);

  const job = await ok('sales', 'POST', `/proformas/${pf.id}/accept`, { due_date: addDays(today, 3), design_by: 'gp' });
  const jobDetail = await ok('sales', 'GET', `/jobs/${job.id}`);
  assert.equal(jobDetail.job.design_by, 'gp');
  assert.equal(jobDetail.items[0].specs.Lamination, 'Gold foil');
  assert.equal(jobDetail.expected_materials[0].qty, 22);

  // Moving past Design without 50% deposit is blocked with code 'deposit'
  const blocked = await call('production', 'POST', `/jobs/${job.id}/stage`, { stage: 'approval' });
  assert.deepEqual([blocked.status, blocked.data.code], [409, 'deposit']);

  // Paying 50% unlocks Design -> Client approval
  await paid(job.id, jobDetail.job.deposit_needed);
  assert.equal((await call('production', 'POST', `/jobs/${job.id}/stage`, { stage: 'approval' })).data.code, 'design', 'a design made here is added first');
  await ok('production', 'POST', `/jobs/${job.id}/designs`, { url: 'https://drive.google.com/x' });
  await ok('production', 'POST', `/jobs/${job.id}/stage`, { stage: 'approval' });

  // Production checks off expected material -> stock deducts cleanly once
  assert.equal((await call('production', 'POST', `/jobs/${job.id}/materials/check`, { index: 0, done: true })).status, 400, 'nothing is used before printing');
  assert.equal((await call('sales', 'POST', `/jobs/${job.id}/materials/check`, { index: 0, done: true })).status, 403);
  await ok('production', 'POST', `/jobs/${job.id}/stage`, { stage: 'printing', client_approved: true, client_note: 'By phone' });
  assert.equal((await call('sales', 'POST', `/jobs/${job.id}/stage`, { stage: 'finishing' })).status, 400, 'production says when it is printed');
  assert.equal((await call('sales', 'POST', `/jobs/${job.id}/stage`, { stage: 'delivered', allow_unpaid: true })).status, 400, 'nor can production be skipped');
  const giving = async () => (await ok('stock', 'GET', '/today')).todo.some((row: Row) => row.kind === 'give_material' && row.link === `/jobs/${job.id}`);
  assert.equal(await giving(), true, 'the keeper is reminded to write down what was given');
  const checked = await ok('stock', 'POST', `/jobs/${job.id}/materials/check`, { index: 0, done: true });
  assert.equal(await giving(), false);
  assert.equal(checked.expected_materials[0].done, true);
  assert.equal((await stockOf(mat))[0], 78, '100 - 22 = 78 remaining in stock');

  // Manager can follow job and toggle watching
  const watchOn = await ok('manager', 'POST', `/jobs/${job.id}/watch`, { watching: true });
  assert.equal(watchOn.watching, true);
  const watchOff = await ok('manager', 'POST', `/jobs/${job.id}/watch`, { watching: false });
  assert.equal(watchOff.watching, false);
});

const product = async (name: string) => (await ok('owner', 'GET', '/services')).rows.find((row: Row) => row.name === name) as Row;
const PAPER = (gsm: number) => `Thick card (art card), ${gsm} gsm`;
/** A business card with every choice priced, and two papers in stock. */
async function pricedCard() {
  const row = await product('Standard business card');
  const extra: Row = { [PAPER(250)]: 0, [PAPER(300)]: 100, [PAPER(350)]: 180, 'One side': 0, 'Two sides': 150, 'No lamination': 0, 'Matt lamination': 80, 'Gloss lamination': 80, 'Soft-touch (velvet) lamination': 200 };
  await ok('owner', 'PUT', `/services/${row.id}`, { ...row, active: true, price: 500, auto_max_qty: 1000, options: row.options.map((group: Row) => ({ ...group, prices: Object.fromEntries(group.choices.map((name: string) => [name, extra[name]])) })) });
  return row.id as number;
}
const choices = (gsm: number, extra: Row = {}) => ({ Paper: PAPER(gsm), Sides: 'Two sides', Lamination: 'Matt lamination', ...extra });

test('the catalog fills the price list once, without prices', async () => {
  const { rows } = await ok('owner', 'GET', '/services');
  const catalog = rows.filter((row: Row) => row.catalog_id);
  assert.equal(catalog.length, 110);
  assert.equal(new Set(catalog.map((row: Row) => row.category)).size, 13);
  assert.equal(new Set(catalog.map((row: Row) => `${row.category}/${row.subcategory}`)).size, 58);
  assert.equal(catalog.filter((row: Row) => row.pricing_mode === 'auto').length, 14);
  const fresh = openDb(':memory:');
  const count = (sql: string) => fresh.prepare(sql).get()!.n;
  assert.equal(count('SELECT COUNT(*) AS n FROM services WHERE price > 0'), 0);
  assert.equal(count("SELECT COUNT(*) AS n FROM services WHERE name = 'Letterhead'"), 1, 'a product that was there is not added again');
  assert.equal(count('SELECT COUNT(*) AS n FROM services WHERE catalog_id IS NOT NULL AND active = 1'), 110);
  assert.equal(count("SELECT COUNT(*) AS n FROM services WHERE name = 'Company profile' AND category = 'Branding'"), 1, 'designing a profile is not printing one');
  const before = count('SELECT COUNT(*) AS n FROM services');
  seedCatalog(fresh);
  assert.equal(count('SELECT COUNT(*) AS n FROM services'), before);
  fresh.close();
});

test('the choices change the calculated price, and a missing one leaves it to the manager', async () => {
  const id = await pricedCard();
  const listed = async (extra: Row, specs: Row) => {
    const made = await ok('sales', 'POST', '/opportunities', { customer_id: await newCustomer(), title: 'Cards', items: [{ service_id: id, description: 'Standard business card', qty: 200, unit: 'pcs', specs, ...extra }] });
    return (await ok('sales', 'GET', `/opportunities/${made.id}`)).items[0].listed;
  };
  assert.equal(await listed({}, choices(300)), 830, '5.00 + 1.00 + 1.50 + 0.80');
  assert.equal(await listed({}, choices(250)), 730);
  assert.equal(await listed({ qty: 1000 }, choices(300)), 830);
  assert.equal(await listed({ qty: 1001 }, choices(300)), null, 'above the largest quantity');
  assert.equal(await listed({}, { Paper: PAPER(300), Sides: 'One side' }), null, 'lamination was not chosen');
  const bad = await call('sales', 'POST', '/opportunities', { customer_id: await newCustomer(), title: 'Cards', items: [{ service_id: id, description: 'Standard business card', qty: 200, unit: 'pcs', specs: choices(300, { Paper: '90 gsm' }) }] });
  assert.equal(bad.status, 400);
  const box = await product('Product box');
  assert.equal(await listed({ service_id: box.id, description: 'Product box' }, {}), null);
});

test('the material follows the paper that was chosen, and the quantity', async () => {
  const card = await pricedCard();
  // Every paper that sales can choose is in the stock list from the start.
  const thick = one(db, "SELECT id FROM materials WHERE name = 'Art card 350 gsm, A4'")!.id as number;
  await ok('owner', 'POST', `/materials/${thick}/count`, { counted: 500, note: 'Opening' });
  const lines = (qty: number) => [{ service_id: card, description: 'Standard business card', qty, unit: 'pcs', unit_price: 910, specs: choices(350, { Lamination: 'No lamination' }) }];
  const body = (qty: number, extra: Row = {}) => ({ title: 'Cards', due_date: today, discount: 0, vat_rate: 15, items: lines(qty), ...extra });
  const { id } = await ok('manager', 'POST', '/jobs', { ...body(200), customer_id: await newCustomer() });
  const load = async () => ok('manager', 'GET', `/jobs/${id}`);
  const expected = async () => (await load()).expected_materials.map((row: Row) => [row.material_id, row.qty, row.done]);
  assert.deepEqual(await expected(), [[thick, 21, false]], '20 sheets and 5% waste');
  printing(id);
  await ok('production', 'POST', `/jobs/${id}/materials/check`, { index: 0, done: true });
  await ok('manager', 'PUT', `/jobs/${id}`, body(2000, { updated_at: (await load()).job.updated_at }));
  assert.deepEqual(await expected(), [[thick, 21, true], [thick, 189, false]], 'what was used stays, the rest is still to come');
});

test('a job opened by sales waits for the manager before work or money', async () => {
  const customer_id = await newCustomer();
  const body = { customer_id, title: 'Walk-in cards', due_date: today, discount: 0, vat_rate: 15, items: [item({ unit_price: 1 })] };
  const { id, approval } = await ok('sales', 'POST', '/jobs', body);
  assert.equal(approval, 'waiting');
  assert.equal((await news('manager'))[0].notice, 'job_approval');
  assert.ok((await ok('manager', 'GET', '/today')).todo.some((row: Row) => row.kind === 'approve_job' && row.link === `/jobs/${id}`));
  const pay = () => call('sales', 'POST', '/payments', { job_id: id, amount: 100, method: 'Cash', paid_on: today });
  const move = (extra: Row = {}) => call('production', 'POST', `/jobs/${id}/stage`, { stage: 'approval', ...extra });
  assert.deepEqual([(await pay()).status, (await move()).status, (await call('production', 'POST', `/jobs/${id}/send-design`, {})).status], [400, 400, 400]);
  assert.equal((await call('sales', 'POST', `/jobs/${id}/approve`, { approved: true })).status, 403);
  const load = async (who = 'sales') => (await ok(who, 'GET', `/jobs/${id}`)).job;
  await ok('manager', 'POST', `/jobs/${id}/approve`, { approved: false, reason: 'Far too low', updated_at: (await load()).updated_at });
  assert.equal((await news('sales'))[0].detail, 'Far too low');
  await ok('sales', 'PUT', `/jobs/${id}`, { ...body, items: [item()], updated_at: (await load()).updated_at });
  assert.equal((await load()).approval, 'waiting');
  await ok('manager', 'POST', `/jobs/${id}/approve`, { approved: true, updated_at: (await load()).updated_at });
  assert.equal((await pay()).status, 200);
  await ok('sales', 'PUT', `/jobs/${id}`, { ...body, items: [item()], instructions: 'Call first', updated_at: (await load()).updated_at });
  assert.equal((await load()).approval, 'ok', 'an instruction is not a price');
});

test('printing needs the advance and the word of the customer, on every kind of job', async () => {
  const id = await newJob();
  const move = (stage: string, extra: Row = {}, who = 'production') => call(who, 'POST', `/jobs/${id}/stage`, { stage, ...extra });
  assert.equal((await move('printing', { client_approved: true, client_note: 'By phone' })).data.code, 'deposit', 'no design by us, and still an advance');
  await paid(id, 345000);
  assert.equal((await move('printing')).data.code, 'client_approval');
  assert.equal((await move('approval')).status, 200);
  assert.equal((await move('printing')).data.code, 'client_approval');
  assert.equal((await move('printing', { client_approved: true, client_note: 'WhatsApp' })).status, 200);
  const { job, events } = await ok('sales', 'GET', `/jobs/${id}`);
  assert.ok(job.client_approved_at && events.some((event: Row) => event.note === 'Customer approved: WhatsApp' && event.user_name === 'Production'));
  assert.equal((await move('design')).data.code, 'reason', 'going back says why');
  assert.equal((await move('design', { reason: 'New phone number' })).status, 200);
  assert.equal((await move('printing')).data.code, 'client_approval', 'a new design is approved again');
  const { settings } = (await call('owner', 'GET', '/session')).data;
  await ok('owner', 'PUT', '/settings', { ...settings, deposit_for: 'gp' });
  const other = await newJob();
  await ok('production', 'POST', `/jobs/${other}/stage`, { stage: 'approval' });
  await ok('owner', 'PUT', '/settings', { ...settings, deposit_for: 'all' });
});

test('an expired proforma is not accepted, and a new date asks again', async () => {
  const customer = await newCustomer();
  const old = { issue_date: addDays(today, -20), valid_until: addDays(today, -10) };
  const { id } = await ok('sales', 'POST', '/proformas', quote(customer, old));
  await agree(id);
  assert.equal((await call('sales', 'POST', `/proformas/${id}/accept`, { due_date: today })).status, 400);
  const { updated_at } = (await ok('sales', 'GET', `/proformas/${id}`)).proforma;
  assert.equal((await ok('sales', 'PUT', `/proformas/${id}`, quote(customer, { updated_at }))).approval, 'waiting');
});

test('work starts on money that finance has seen', async () => {
  const id = await newJob();
  const { id: receipt, confirmed } = await ok('sales', 'POST', '/payments', { job_id: id, amount: 690000, method: 'Telebirr', reference: 'SEEN1', paid_on: today });
  assert.equal(confirmed, false);
  assert.equal((await news('finance'))[0].notice, 'payment_check');
  const move = (stage: string, who = 'production') => call(who, 'POST', `/jobs/${id}/stage`, { stage, client_approved: true, client_note: 'By phone' });
  const early = await move('approval');
  assert.deepEqual([early.status, early.data.code], [409, 'deposit']);
  assert.ok((await ok('finance', 'GET', '/today')).todo.some((row: Row) => row.kind === 'confirm_payment' && row.link === `/payments/${receipt}`));
  await ok('finance', 'POST', `/payments/${receipt}/confirm`, {});
  assert.equal((await news('sales')).find((row) => row.link === `/jobs/${id}`)!.notice, 'job_deposit_met');
  assert.equal((await move('approval')).status, 200);
  const other = await newJob();
  await paid(other, 345000);
  await ok('sales', 'POST', '/payments', { job_id: other, amount: 345000, method: 'Cash', paid_on: today });
  for (const stage of ['approval', 'printing', 'finishing', 'ready']) await ok('production', 'POST', `/jobs/${other}/stage`, { stage, client_approved: true, client_note: 'By phone' });
  assert.equal((await call('sales', 'POST', `/jobs/${other}/stage`, { stage: 'delivered' })).data.code, 'unpaid', 'paid in full, and not seen yet');
});

test('calls and offers are written down with the customer by themselves', async () => {
  const customer = await newCustomer();
  await ok('sales', 'POST', '/opportunities', { customer_id: customer, title: 'Mugs', source: 'Phone', items: [wanted()] });
  const { id } = await ok('sales', 'POST', '/proformas', quote(customer));
  await agree(id);
  await ok('sales', 'POST', `/proformas/${id}/status`, { status: 'sent' });
  const load = async () => (await ok('sales', 'GET', `/customers/${customer}`)).contacts as Row[];
  let [sent, asked] = await load();
  assert.deepEqual([asked.kind, sent.kind, sent.link, sent.follow_up_on], ['Call', 'Message', `/proformas/${id}`, addDays(today, 2)]);
  await ok('sales', 'POST', `/proformas/${id}/accept`, { due_date: today });
  assert.ok((await load()).find((row) => row.id === sent.id)!.done_at, 'nobody has to call any more');
});

test('finance approves what others buy, and says whether it had VAT', async () => {
  const supplier = await newSupplier();
  const lines = [{ description: 'Glue', unit: 'pcs', qty: 1, unit_price: 10000 }];
  const own = await ok('finance', 'POST', '/purchases', order(supplier, lines));
  const load = async (id: number) => (await ok('finance', 'GET', `/purchases/${id}`)).purchase;
  assert.equal((await call('finance', 'POST', `/purchases/${own.id}/approve`, { approved: true, updated_at: (await load(own.id)).updated_at })).status, 400, 'not its own');
  const { id } = await ok('manager', 'POST', '/purchases', order(supplier, lines));
  await ok('finance', 'POST', `/purchases/${id}/approve`, { approved: true, updated_at: (await load(id)).updated_at });
  assert.ok((await ok('finance', 'GET', '/purchases?show=receipt')).rows.some((row: Row) => row.id === id), 'the VAT receipt is missing');
  await ok('finance', 'POST', `/purchases/${id}/receipt`, { invoice_no: 'FS-1' });
  assert.ok(!(await ok('finance', 'GET', '/purchases?show=receipt')).rows.some((row: Row) => row.id === id));
  const expense = (extra: Row) => call('finance', 'POST', '/expenses', { spent_on: today, category: 'Other', description: 'Tape', amount: 11500, method: 'Cash', ...extra });
  assert.deepEqual([(await expense({})).status, (await expense({ with_vat: true })).status, (await expense({ with_vat: false })).status], [400, 400, 200]);
  const saved = (await expense({ with_vat: true, receipt_no: 'FS-2' })).data.id;
  assert.equal((await ok('finance', 'GET', '/expenses')).rows.find((row: Row) => row.id === saved).vat, 1500, '15% inside 115.00');
});

test('a day is closed against what was counted, and nothing is counted twice', async () => {
  const get = async (day = today) => ok('finance', 'GET', `/closings?day=${day}`);
  for (const row of (await get()).waiting) await ok('finance', 'POST', `/payments/${row.id}/confirm`, {});
  const book = await get();
  assert.equal(book.first, true);
  const answer = (lines: Row[], opening: number, off = 0) => lines.map((line) => ({ method: line.method, counted: line.expected + (line.method === 'Cash' ? opening + off : 0), reason: line.method === 'Cash' && off ? 'Taxi' : '', banked: line.method === 'Cash' ? 1000 : 0 }));
  // Enough in the drawer whatever the other tests paid out.
  const opening = 100_000_000;
  const wrong = answer(book.lines, opening, -500).map((line) => ({ ...line, reason: '' }));
  assert.equal((await call('finance', 'POST', '/closings', { day: today, opening, lines: wrong })).status, 400, 'a difference needs a reason');
  assert.equal((await call('finance', 'POST', '/closings', { day: addDays(today, 1), opening, lines: [] })).status, 400);
  const { id, difference } = await ok('finance', 'POST', '/closings', { day: today, opening, lines: answer(book.lines, opening, -500) });
  assert.equal(difference, -500);
  assert.equal((await call('finance', 'POST', '/closings', { day: today, lines: [] })).status, 400, 'closed once');
  const cash = book.lines.find((line: Row) => line.method === 'Cash').expected + opening - 500 - 1000;
  // Move this closing a day back, so there is a new day to close.
  db.prepare('UPDATE closings SET day = ? WHERE id = ?').run(addDays(today, -1), id);
  let next = await get();
  assert.deepEqual([next.opening, next.lines], [cash, [{ method: 'Cash', opening: cash, in: 0, out: 0, moved: 0, expected: cash }, { method: 'Bank transfer', opening: 0, in: 0, out: 0, moved: 1000, expected: 1000 }]], 'cash taken to the bank is on the next statement');
  const job = await newJob();
  const late = await ok('finance', 'POST', '/payments', { job_id: job, amount: 5000, method: 'Cash', paid_on: addDays(today, -3) });
  const old = (await ok('finance', 'GET', '/payments')).rows.find((row: Row) => row.method === 'Cash' && row.amount > 0 && !row.voided_at && row.id !== late.id);
  await ok('finance', 'POST', `/payments/${old.id}/void`, { reason: 'Bounced' });
  next = await get();
  assert.equal(next.lines[0].in, 5000 - old.amount, 'written down late, and voided late');
  assert.equal((await call('finance', 'POST', `/closings/${id}/redo`, {})).status, 400, 'correcting a closed day says why');
  await ok('finance', 'POST', `/closings/${id}/redo`, { reason: 'Counted twice' });
  assert.equal((await get()).first, true, 'the last closing can be done again');
  const report = await ok('owner', 'GET', `/day?day=${today}`);
  assert.ok(report.opened.length && report.expenses.length && report.received.length);
});

test('the keeper counts blind, and the stock changes once finance accepts', async () => {
  const material = await newMaterial({ category: 'Packaging' });
  await ok('owner', 'PUT', '/settings', { ...(await call('owner', 'GET', '/session')).data.settings, count_every: 'week', count_day: new Date(`${today}T00:00:00Z`).getUTCDay(), count_from: '00:00', count_to: '23:59' });
  assert.ok((await ok('stock', 'GET', '/today')).todo.some((row: Row) => row.kind === 'count_stock'));
  const { id } = await ok('stock', 'POST', '/counts', { category: 'Packaging' });
  assert.equal((await call('finance', 'POST', '/counts', {})).status, 400, 'one count at a time');
  const load = async (who = 'stock') => ok(who, 'GET', `/counts/${id}`);
  let { count, lines } = await load();
  assert.ok(!JSON.stringify(lines).includes('system_qty'));
  const line = lines.find((row: Row) => row.material_id === material);
  const save = (extra: Row, submit = true) => call('stock', 'PUT', `/counts/${id}`, { updated_at: count.updated_at, submit, lines: lines.map((row: Row) => ({ id: row.id, counted: 0, ...(row.id === line.id ? extra : {}) })) });
  assert.equal((await save({ counted: null })).status, 400, 'every line');
  assert.equal((await save({ counted: 90, damaged: 6 })).status, 400, 'what happened to the damaged ones');
  assert.equal((await save({ counted: 90, damaged: 6, note: 'Wet' })).status, 200);
  assert.deepEqual(await stockOf(material), [100, 1000, 0], 'not yet');
  // Work goes on while finance looks.
  await ok('stock', 'POST', `/materials/${material}/use`, { type: 'use', qty: 10 });
  const seen = (await load('finance')).lines.find((row: Row) => row.id === line.id);
  assert.deepEqual([seen.system_qty, seen.difference, seen.loss], [100, -4, 10000]);
  assert.equal((await call('finance', 'POST', `/counts/${id}/decide`, { approved: true })).status, 403, 'the manager accepts it');
  assert.ok((await ok('manager', 'GET', '/today')).todo.some((row: Row) => row.kind === 'check_count' && row.link === `/counts/${id}`));
  await ok('manager', 'POST', `/counts/${id}/decide`, { approved: true });
  assert.deepEqual(await stockOf(material), [80, 1000, 0]);
  const { moves } = await ok('owner', 'GET', `/materials/${material}`);
  assert.deepEqual(moves.slice(0, 2).map((row: Row) => [row.type, row.qty]), [['waste', -6], ['adjust', -4]]);
  assert.ok((await ok('stock', 'GET', '/today')).todo.some((row: Row) => row.kind === 'count_stock'), 'part of the stock is not the weekly count');
  await ok('owner', 'PUT', '/settings', { ...(await call('owner', 'GET', '/session')).data.settings, count_every: 'off' });
});

test('material used while somebody is still counting is not missing', async () => {
  const material = await newMaterial({ category: 'Finishing' });
  const { id } = await ok('stock', 'POST', '/counts', { category: 'Finishing' });
  const load = async (who = 'stock') => { const { count, lines } = await ok(who, 'GET', `/counts/${id}`); return { count, lines, line: lines.find((row: Row) => row.material_id === material) }; };
  const save = async (counted: number, submit: boolean, extra: Row = {}) => { const { count, lines, line } = await load(); return ok('stock', 'PUT', `/counts/${id}`, { updated_at: count.updated_at, submit, lines: lines.map((row: Row) => ({ id: row.id, counted: row.id === line.id ? counted : 0, ...(row.id === line.id ? extra : {}) })) }); };
  const use = () => ok('stock', 'POST', `/materials/${material}/use`, { type: 'use', qty: 10 });
  await save(100, false);
  await use();
  await save(100, true);
  assert.equal((await load('finance')).line.difference, 0, 'saved first, used after');
  await ok('manager', 'POST', `/counts/${id}/decide`, { approved: false, reason: 'Look again' });
  await use();
  db.prepare("UPDATE stock_moves SET created_at = ? WHERE material_id = ? AND type = 'use'").run(new Date(Date.now() - 60_000).toISOString(), material);
  db.prepare("UPDATE stock_moves SET created_at = ? WHERE material_id = ? AND type <> 'use'").run(new Date(Date.now() - 3600_000).toISOString(), material);
  await save(90, true, { ago: 0 });
  assert.deepEqual([(await load('finance')).line.system_qty, (await load('finance')).line.difference], [80, 10], 'counted again, so compared again');
  await ok('manager', 'POST', `/counts/${id}/decide`, { approved: false, reason: 'Once more' });
  await save(100, true, { ago: 120_000 });
  assert.equal((await load('finance')).line.difference, 0, 'written down before the material was used, sent after');
  await ok('manager', 'POST', `/counts/${id}/decide`, { approved: true });
  assert.equal((await stockOf(material))[0], 80);
  const { id: other } = await ok('stock', 'POST', '/counts', { category: 'Finishing' });
  assert.equal((await call('stock', 'POST', `/counts/${other}/cancel`, {})).status, 400, 'a cancelled count says why');
  // Until it is sent, no page tells the keeper what the system has. Everybody else still sees it.
  const shown = async (who: string) => (await ok(who, 'GET', '/materials')).rows.find((row: Row) => row.id === material).quantity;
  assert.deepEqual([await shown('stock'), await shown('production')], [null, 80]);
  const page = await ok('stock', 'GET', `/materials/${material}`);
  assert.deepEqual([page.material.quantity, page.moves], [null, []]);
  const short = await call('stock', 'POST', `/materials/${material}/use`, { type: 'use', qty: 5000 });
  assert.ok(short.status === 400 && !JSON.stringify(short.data).includes('80'));
  await ok('stock', 'POST', `/counts/${other}/cancel`, { reason: 'Wrong category' });
  assert.equal(await shown('stock'), 80);
});

test('the count has its day and hours, and the number is hidden from its first hour', async () => {
  const { countWindow, clock } = await import('../shared/domain.ts');
  const plan = { count_every: 'week' as const, count_day: 1, count_from: '09:00', count_to: '11:00' };
  // Monday 28 December 2026. Addis Ababa is three hours ahead of UTC.
  const at = (time: string) => { const { day, today: same, late } = countWindow(plan, new Date(`2026-12-${time}:00Z`)); return [day, same, late]; };
  assert.deepEqual(at('28T05:59'), ['2026-12-21', false, true]);
  assert.deepEqual(at('28T06:00'), ['2026-12-28', true, false]);
  assert.deepEqual(at('28T08:00'), ['2026-12-28', true, true]);
  assert.deepEqual(at('30T09:00'), ['2026-12-28', false, true]);
  const month = (time: string) => countWindow({ ...plan, count_every: 'month' }, new Date(`${time}:00Z`)).day;
  assert.deepEqual([month('2026-12-24T06:00'), month('2027-01-04T05:59'), month('2027-01-04T06:00'), month('2027-02-01T07:00')], ['2026-12-07', '2026-12-07', '2027-01-04', '2027-02-01'], 'the first Monday of the month');
  assert.deepEqual([clock('09:00', 'am'), clock('11:00', 'am')], ['ጠዋት 3:00 ሰዓት', 'ጠዋት 5:00 ሰዓት']);

  const { settings } = (await call('owner', 'GET', '/session')).data;
  const number = async (who: string) => (await ok(who, 'GET', '/materials')).rows[0].quantity;
  db.prepare("DELETE FROM stock_count_lines").run(); db.prepare('DELETE FROM stock_counts').run();
  assert.equal((await call('owner', 'PUT', '/settings', { ...settings, count_from: '11:00', count_to: '09:00' })).status, 400);
  await ok('owner', 'PUT', '/settings', { ...settings, count_every: 'week', count_day: new Date(`${today}T00:00:00Z`).getUTCDay(), count_from: '00:00', count_to: '00:01' });
  assert.equal(await number('stock'), null, 'before the count is even opened');
  assert.notEqual(await number('finance'), null);
  assert.ok((await ok('manager', 'GET', '/today')).todo.some((row: Row) => row.kind === 'count_late'));
  const { id } = await ok('stock', 'POST', '/counts', { category: '' });
  const { count, lines } = await ok('stock', 'GET', `/counts/${id}`);
  await ok('stock', 'PUT', `/counts/${id}`, { updated_at: count.updated_at, submit: true, lines: lines.map((row: Row) => ({ id: row.id, counted: 0 })) });
  assert.notEqual(await number('stock'), null, 'sent, so it shows again');
  assert.ok(!(await ok('manager', 'GET', '/today')).todo.some((row: Row) => row.kind === 'count_late'));
  await ok('manager', 'POST', `/counts/${id}/decide`, { approved: false, reason: 'Only a test' });
  await ok('stock', 'POST', `/counts/${id}/cancel`, { reason: 'Only a test' });
  await ok('owner', 'PUT', '/settings', { ...settings, count_every: 'off' });
});

test('a reprint is asked for, or taken with a reason', async () => {
  const job = await newJob();
  printing(job);
  const material = await newMaterial();
  const ask = (extra: Row = {}) => call('production', 'POST', `/jobs/${job}/extra`, { material_id: material, qty: 2, kind: 'reprint', reason: 'Wrong colour', ...extra });
  assert.equal((await ask({ reason: '' })).status, 400);
  const { data } = await ask();
  assert.equal(data.status, 'waiting');
  assert.equal((await stockOf(material))[0], 100);
  assert.equal((await news('manager'))[0].notice, 'material_request');
  await ok('manager', 'POST', `/material-requests/${data.id}/decide`, { approved: true });
  assert.equal((await call('finance', 'POST', `/material-requests/${data.id}/decide`, { approved: true })).status, 400, 'answered once');
  assert.equal((await stockOf(material))[0], 98);
  assert.equal((await ok('production', 'GET', `/jobs/${job}`)).materials[0].wasted, 2);
  const { settings } = (await call('owner', 'GET', '/session')).data;
  await ok('owner', 'PUT', '/settings', { ...settings, extra_material: 'take' });
  assert.equal((await ask({ kind: 'extra' })).data.status, 'approved');
  assert.equal((await stockOf(material))[0], 96);
  await ok('owner', 'PUT', '/settings', { ...settings, extra_material: 'ask' });
});

test('money recorded before this version stays confirmed', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'glamour-')), 'paid.db');
  const old = new DatabaseSync(file);
  for (const sql of MIGRATIONS.slice(0, 5)) old.exec(sql);
  old.exec(`PRAGMA user_version = 5;
    INSERT INTO customers (id, name, created_at) VALUES (1, 'C', '2026-01-01');
    INSERT INTO jobs (id, number, customer_id, title, due_date, subtotal, discount, vat_rate, vat, total, created_at, updated_at, stage_since) VALUES (1, 'J', 1, 'T', '2026-01-01', 100, 0, 0, 0, 100, 'x', 'x', 'x');
    INSERT INTO payments (number, job_id, amount, method, paid_on, created_at) VALUES ('R', 1, 60, 'Cash', '2026-01-01', 'x');`);
  old.close();
  const now = openDb(file);
  assert.deepEqual({ ...now.prepare('SELECT paid, confirmed, balance FROM job_money').get() }, { paid: 60, confirmed: 60, balance: 40 });
  assert.equal(now.prepare('SELECT closing_id FROM payments').get()!.closing_id, 0);
  now.close();
});

test('history names who did what, and cannot be changed', async () => {
  const customer = await newCustomer();
  const { id } = await ok('sales', 'POST', '/proformas', quote(customer));
  const { rows } = await ok('owner', 'GET', '/activity');
  assert.ok(rows.some((row: Row) => row.link === `/proformas/${id}` && row.user_name));
  assert.equal((await call('manager', 'GET', '/activity')).status, 403);
  assert.throws(() => db.exec('DELETE FROM activity'), /cannot be deleted/);
  assert.throws(() => db.exec("UPDATE activity SET summary = 'x'"), /cannot be changed/);
});

test('every product asks its own questions, and the price waits for the answers', async () => {
  const { rows } = await ok('sales', 'GET', '/services');
  const catalog = rows.filter((row: Row) => row.catalog_id);
  assert.equal(catalog.length, 110);
  assert.deepEqual(catalog.filter((row: Row) => !row.options.length && row.unit !== 'm²').map((row: Row) => row.name), []);
  const book = catalog.find((row: Row) => row.name === 'Paperback book');
  assert.deepEqual(book.options.map((group: Row) => group.name), ['Size', 'Pages', 'Cover paper', 'Cover lamination', 'Inside paper', 'Inside colour', 'Binding', 'Extras']);
  const answer = (extra: Row = {}) => ({ Size: 'A5 (148 × 210 mm)', Pages: '120', 'Cover paper': 'Thick card (art card), 250 gsm', 'Cover lamination': 'Matt lamination', 'Inside paper': 'Office paper (bond), 80 gsm', 'Inside colour': 'Black and white', Binding: 'Glued (perfect binding)', Extras: 'Spot UV + Foil', ...extra });
  const customer_id = await newCustomer();
  const ask = (specs: Row) => ({ customer_id, title: 'School book', items: [{ service_id: book.id, description: book.name, qty: 200, unit: 'pcs', unit_price: 0, specs }] });
  for (const wrong of [{ Pages: 'many' }, { Extras: 'Spot UV + Gold' }, { Size: 'A9' }]) assert.equal((await call('sales', 'POST', '/opportunities', ask(answer(wrong)))).status, 400, JSON.stringify(wrong));
  const { id } = await ok('sales', 'POST', '/opportunities', ask(answer({ 'Inside paper': 'Not decided yet' })));
  const load = async () => ok('manager', 'GET', `/opportunities/${id}`);
  const price = async () => { const { opportunity, items } = await load(); return call('manager', 'POST', `/opportunities/${id}/price`, { updated_at: opportunity.updated_at, discount: 0, vat_rate: 15, items: items.map((row: Row) => ({ id: row.id, unit_price: 20000, costing: { materials: [], other: 0 } })) }); };
  assert.equal((await price()).data.vars.list, 'Inside paper');
  await ok('sales', 'PUT', `/opportunities/${id}`, { ...ask(answer()), updated_at: (await load()).opportunity.updated_at });
  assert.equal((await price()).status, 200);
});

test('a database from before gets the questions, and keeps choices somebody filled in', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'glamour-')), 'ask.db');
  const first = openDb(file);
  first.exec("UPDATE services SET options = '[]' WHERE catalog_id = 'paperback-book'; UPDATE services SET options = '[{\"name\":\"Mine\",\"choices\":[\"X\"]}]' WHERE catalog_id = 'magazine'; " + ['opportunities', 'notifications', 'comments', 'job_events'].map((table) => `ALTER TABLE ${table} DROP COLUMN urgent;`).join(' ') + ' DROP TABLE designs; DROP TABLE note_drafts; DROP TABLE tg_messages; DROP TABLE tg_chats; DROP TABLE tg_account; ALTER TABLE opportunities DROP COLUMN price_draft;' + ['design_feedback', 'handover_reason', 'handover_by', 'handover_at', 'handover_due', 'credit_due', 'credit_follow_on', 'credit_by'].map((column) => `ALTER TABLE jobs DROP COLUMN ${column};`).join(' ') + " PRAGMA user_version = 7;");
  first.close();
  const now = openDb(file);
  const names = (id: string) => JSON.parse(now.prepare('SELECT options FROM services WHERE catalog_id = ?').get(id)!.options as string).map((group: Row) => group.name);
  assert.equal(names('paperback-book')[0], 'Size');
  assert.deepEqual(names('magazine'), ['Mine']);
  now.close();
});

test('products are found by part of a name, in English and Amharic', async () => {
  const { nearest } = await import('../src/find.ts');
  const { rows } = await ok('owner', 'GET', '/services');
  const find = (text: string) => nearest(rows, text).filter((row) => row.far < 4).map((row) => row.service.name);
  for (const text of ['book', 'Books', '500 books for school', 'መጽሐፍ', 'መፅሀፍ', 'ቡክ']) assert.ok(find(text).slice(0, 8).includes('Paperback book'), text);
  assert.equal(find('Paperback book')[0], 'Paperback book');
  assert.deepEqual(find('zzzz'), []);
});

test('urgent work comes first, and an urgent mention stays until it is opened', async () => {
  const customer_id = await newCustomer();
  const open = async (title: string, extra: Row = {}) => (await ok('sales', 'POST', '/opportunities', { customer_id, title, items: [wanted()], ...extra })).id as number;
  const plain = await open('Plain'); const rush = await open('Rush', { urgent: true }); const later = await open('Lifted');
  const list = async () => (await ok('manager', 'GET', '/today')).todo as Row[];
  const at = async (id: number) => (await list()).findIndex((row) => row.link === `/opportunities/${id}`);
  assert.ok(await at(rush) < await at(plain) && await at(plain) < await at(later));
  const manager = (await call('manager', 'GET', '/session')).data.user;
  const note = (id: number, topic: string, extra: Row = {}) => call('sales', 'POST', '/comments', { topic, id, note: `@${manager.name} please look`, urgent: true, ...extra });
  assert.equal((await note(later, 'opportunity', { note: 'no name' })).status, 400);
  await note(later, 'opportunity');
  assert.ok(await at(later) < await at(plain), 'a mention lifts it');
  assert.equal((await list()).filter((row) => row.link === `/opportunities/${later}`).length, 1);
  const link = `/customers/${customer_id}`;
  await note(customer_id, 'customer', { urgent: false });
  assert.ok(!(await list()).some((row) => row.link === link));
  await note(customer_id, 'customer');
  assert.equal((await list()).find((row) => row.link === link)!.kind, 'mention');
  await ok('manager', 'POST', '/notifications/read', { link });
  assert.ok(!(await list()).some((row) => row.link === link), 'opened');
  assert.equal((await call('sales', 'GET', '/today')).data.todo.some((row: Row) => row.link === link), false);
});

test('a finished design is a file or a link, and a refused one makes way for a new one', async () => {
  const { id: quoted } = await ok('sales', 'POST', '/proformas', quote(await newCustomer()));
  await agree(quoted);
  const { id } = await ok('sales', 'POST', `/proformas/${quoted}/accept`, { due_date: today, design_by: 'gp', assigned_to: people.production });
  const put = (who: string, name: string, body: string, type = 'application/octet-stream') => fetch(`${base}/jobs/${id}/designs/file?name=${encodeURIComponent(name)}&note=Check`, { method: 'POST', headers: { 'Content-Type': type, cookie: cookies[who] ?? '' }, body });
  const move = (stage: string, extra: Row = {}, who = 'production') => call(who, 'POST', `/jobs/${id}/stage`, { stage, ...extra });
  await paid(id, 345000);
  assert.equal((await move('approval')).data.code, 'design');
  assert.equal((await call('production', 'POST', `/jobs/${id}/designs`, { url: 'javascript:alert(1)' })).status, 400);
  assert.deepEqual([(await put('', 'a.pdf', 'x')).status, (await put('finance', 'a.pdf', 'x')).status, (await put('production', 'a.pdf', '')).status, (await put('production', 'a.pdf', 'x', 'text/plain')).status], [401, 403, 400, 403]);
  assert.equal((await put('production', '../ካርድ.html', '<script>1</script>')).status, 200);
  assert.equal((await put('production', 'card.png', 'picture')).status, 200);
  const load = async () => (await ok('sales', 'GET', `/jobs/${id}`));
  const [picture, page] = (await load()).designs;
  const open = (design: Row, who = 'sales') => fetch(`${base}/designs/${design.id}/file`, { headers: { cookie: cookies[who] ?? '' } });
  const [shown, saved] = [await open(picture), await open(page)];
  assert.deepEqual([shown.headers.get('content-type'), await shown.text()], ['image/png', 'picture']);
  assert.ok(saved.headers.get('content-disposition')!.startsWith('attachment'), 'a page is never opened inside the system');
  assert.equal((await open(picture, '')).status, 401);
  assert.equal(page.name, '.._ካርድ.html');

  assert.equal((await move('approval')).status, 200);
  assert.equal((await news('sales'))[0].notice, 'design_ready');
  assert.ok((await ok('sales', 'GET', '/today')).todo.some((row: Row) => row.kind === 'ask_client' && row.link === `/jobs/${id}`));
  assert.equal((await move('printing', { client_approved: true })).status, 400, 'how the customer approved is written down');
  assert.equal((await move('design', { reason: 'Bigger logo' }, 'sales')).status, 200);
  assert.deepEqual([(await news('production'))[0].notice, (await news('production'))[0].detail], ['design_changes', 'Bigger logo']);
  assert.ok((await ok('production', 'GET', '/today')).todo.some((row: Row) => row.kind === 'fix_design' && row.detail === 'Bigger logo'));
  assert.equal((await move('approval')).data.code, 'design', 'the refused design does not count');
  await ok('production', 'POST', `/jobs/${id}/designs`, { url: 'https://drive.google.com/new' });
  assert.equal((await move('approval')).status, 200);
  assert.equal((await load()).job.design_feedback, '');
  assert.equal((await move('printing', { client_approved: true, client_note: 'Signed the proof' })).status, 200);
  assert.equal((await call('production', 'POST', `/jobs/${id}/designs`, { url: 'https://drive.google.com/late' })).status, 400, 'what is printed is what was approved');
});

test('practice happens in a room of its own', async () => {
  const count = () => ['jobs', 'users', 'customers', 'activity', 'notifications'].map((table) => one(db, `SELECT COUNT(*) AS n FROM ${table}`)!.n);
  const before = count();
  assert.equal((await call('sales', 'POST', '/practice', { person: 'selam' })).status, 403, 'only their own work');
  assert.equal((await call('', 'POST', '/practice', { person: 'meron' })).status, 401);
  const { token } = await ok('sales', 'POST', '/practice', { person: 'meron' });
  const inside = (who: string, method: string, path: string, body?: Row) => call(who, method, path, body, { 'X-Practice': token });
  const session = (await inside('sales', 'GET', '/session')).data;
  assert.deepEqual([session.user.name, session.user.role, session.practice, session.demo], ['Meron', 'sales', 'meron', null]);
  assert.equal((await ok('sales', 'GET', '/session')).practice, null, 'without the token it is the real system');
  assert.equal((await inside('sales', 'POST', '/customers', { name: 'Only for practice', phone: '0911999999' })).status, 200);
  assert.ok((await inside('sales', 'GET', '/customers?q=Only')).data.rows.length);
  assert.equal((await ok('sales', 'GET', '/customers?q=Only+for')).rows.length, 0);
  assert.equal((await inside('sales', 'GET', '/closings')).status, 403, 'the same rules hold in practice');
  for (const path of ['/logout', '/password', '/login', '/practice/']) assert.equal((await inside('sales', 'POST', path, {})).status, 403, path);
  assert.equal((await inside('sales', 'GET', '/backup')).status, 403);
  assert.equal((await inside('manager', 'GET', '/session')).status, 410, 'nobody else can use the token');
  assert.equal((await inside('', 'GET', '/session')).status, 401, 'the real sign-in is still needed');
  assert.deepEqual(count(), before);

  // Live news of the practice stays in the practice, and the other way round.
  const heard: string[] = [];
  const stop = new AbortController();
  const listen = async (query: string, name: string) => {
    const reader = (await fetch(`${base}/events${query}`, { headers: { cookie: cookies.sales }, signal: stop.signal })).body!.getReader();
    await reader.read();
    void (async () => { for (;;) { const { done, value } = await reader.read(); if (done) return; if (new TextDecoder().decode(value).includes('data:')) heard.push(name); } })().catch(() => undefined);
  };
  await listen('', 'real');
  await listen(`?practice=${token}`, 'practice');
  await inside('sales', 'POST', '/customers', { name: 'Second', phone: '0911999998' });
  await new Promise((done) => setTimeout(done, 100));
  assert.deepEqual([...new Set(heard)], ['practice']);
  heard.length = 0;
  await newCustomer();
  await new Promise((done) => setTimeout(done, 100));
  assert.deepEqual([...new Set(heard)], ['real']);
  stop.abort();

  assert.equal((await call('sales', 'DELETE', '/practice', {}, { 'X-Practice': token })).status, 200);
  assert.equal((await inside('sales', 'GET', '/session')).status, 410);
  assert.equal((await fetch(`${base}/session`, { headers: { cookie: cookies.sales, 'X-Practice': token } })).headers.get('cache-control'), 'no-store', 'a kept 410 would lock the browser out');
  const first = (await ok('owner', 'POST', '/practice', { person: 'yared' })).token;
  for (const person of ['hana', 'abel']) await ok('owner', 'POST', '/practice', { person });
  assert.equal((await call('owner', 'GET', '/session', undefined, { 'X-Practice': first })).status, 200, 'two people may share an account');
  await ok('owner', 'POST', '/practice', { person: 'selam' });
  assert.equal((await call('owner', 'GET', '/session', undefined, { 'X-Practice': first })).status, 410, 'the oldest room closes');
});

test('a price and a note are saved first, and told only when they are sent', async () => {
  const customer_id = await newCustomer();
  const { id } = await ok('sales', 'POST', '/opportunities', { customer_id, title: 'Saved price', details: 'Cards', items: [{ service_id: cards, description: 'Business cards', qty: 100, unit: 'pcs' }] });
  const { opportunity, items } = await ok('manager', 'GET', `/opportunities/${id}`);
  const body = { updated_at: opportunity.updated_at, discount: 0, vat_rate: 15, price_note: 'Not below 8 @owner', items: [{ id: items[0].id, unit_price: 900, costing: { materials: [], other: 0 } }] };
  const news = async (who: string) => (await ok(who, 'GET', '/notifications?show=me')).rows.filter((row: Row) => row.link === `/opportunities/${id}`).map((row: Row) => row.notice);
  assert.equal((await call('sales', 'POST', `/opportunities/${id}/price`, { ...body, draft: true })).status, 403);
  await ok('manager', 'POST', `/opportunities/${id}/price`, { ...body, draft: true });
  const mine = await ok('manager', 'GET', `/opportunities/${id}`);
  assert.deepEqual([mine.opportunity.status, mine.draft.items[0].unit_price, mine.draft.price_note], ['new', 900, 'Not below 8 @owner']);
  assert.ok((await ok('manager', 'GET', '/today')).todo.some((row: Row) => row.kind === 'send_price' && row.link === `/opportunities/${id}`));
  const seen = await ok('sales', 'GET', `/opportunities/${id}`);
  assert.deepEqual([seen.draft, 'price_draft' in seen.opportunity, JSON.stringify(seen).includes('Not below 8'), await news('sales')], [null, false, false, []]);
  assert.equal((await call('sales', 'POST', `/opportunities/${id}/proforma`, {})).status, 400);
  await ok('manager', 'POST', `/opportunities/${id}/price`, { ...body, updated_at: mine.opportunity.updated_at });
  assert.deepEqual([(await ok('manager', 'GET', `/opportunities/${id}`)).draft, (await ok('sales', 'GET', `/opportunities/${id}`)).opportunity.price_note], [null, 'Not below 8 @owner']);
  assert.deepEqual(await news('sales'), ['opportunity_priced'], 'told once');
  assert.ok((await news('owner')).includes('mention'));

  await ok('manager', 'PUT', '/comments/draft', { topic: 'opportunity', id, note: 'Call them today' });
  assert.equal((await ok('manager', 'GET', `/comments/draft?topic=opportunity&id=${id}`)).note, 'Call them today');
  assert.equal((await ok('owner', 'GET', `/comments/draft?topic=opportunity&id=${id}`)).note, '', 'only for whoever wrote it');
  assert.equal((await ok('sales', 'GET', `/comments?topic=opportunity&id=${id}`)).rows.length, 0);
  assert.equal((await call('production', 'PUT', '/comments/draft', { topic: 'opportunity', id, note: 'x' })).status, 403);
  await ok('manager', 'POST', '/comments', { topic: 'opportunity', id, note: 'Call them today' });
  assert.equal((await ok('manager', 'GET', `/comments/draft?topic=opportunity&id=${id}`)).note, '');
});

test('a designer finishes the design and nothing else', async () => {
  await ok('owner', 'POST', '/staff', { name: 'Drawer', username: 'drawer', role: 'designer', password: PASSWORD });
  cookies.designer = (await call('', 'POST', '/login', { username: 'drawer', password: PASSWORD })).cookie;
  const id = await newJob();
  await paid(id, 100_000_000).catch(() => undefined);
  for (const [method, path, body] of [['GET', '/materials'], ['GET', '/customers'], ['GET', '/opportunities'], ['GET', '/proformas'], ['POST', `/jobs/${id}/assign`, { assigned_to: null }], ['POST', `/jobs/${id}/extra`, {}], ['GET', '/purchases'], ['GET', '/payments']] as [string, string, Row?][]) assert.equal((await call('designer', method, path, body)).status, 403, path);
  const seen = await ok('designer', 'GET', `/jobs/${id}`);
  assert.ok(!('total' in seen.job) && !('customer_phone' in seen.job) && !seen.shortages.length && !seen.payments.length);
  assert.ok(!(await ok('designer', 'GET', '/search?q=art')).rows.some((row: Row) => row.kind === 'Material'));
  db.prepare("UPDATE jobs SET stage = 'approval' WHERE id = ?").run(id);
  for (const stage of ['printing', 'design']) assert.equal((await call('designer', 'POST', `/jobs/${id}/stage`, { stage, reason: 'x', client_approved: true, client_note: 'x' })).status, 400, stage);
});

test('sales find the jobs that are not paid yet', async () => {
  const id = await newJob();
  db.prepare("UPDATE jobs SET stage = 'ready' WHERE id = ?").run(id);
  assert.ok((await ok('sales', 'GET', '/jobs?show=unpaid')).rows.some((row: Row) => row.id === id));
  assert.ok((await ok('sales', 'GET', '/today')).todo.some((row: Row) => row.kind === 'tell_ready' && row.link === `/jobs/${id}`));
  assert.ok(!(await ok('designer', 'GET', '/jobs?show=unpaid')).rows.some((row: Row) => row.stage === 'delivered'), 'who owes is not for the workshop');
});
