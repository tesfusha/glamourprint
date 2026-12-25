import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { insert, now, one, openDb, saveSettings, type Row } from '../server/db.ts';
import { peerKey, receive, remind, type Line } from '../server/telegram.ts';
import { problemOf, telegramAccount, vault, type Account } from '../server/telegram-client.ts';
import { addDays, todayInAddis } from '../shared/domain.ts';

const db = openDb(':memory:');
const PASSWORD = 'a-test-password';
const cookies: Record<string, string> = {};
const sent: Row[] = [];
let fail = '';
let base = '';
let server: Server;
let next = 5000;
const going = () => { if (fail) throw Object.assign(new Error(fail), { errorMessage: fail }); return ++next; };
const line: Line = {
  status: () => ({ state: 'on', name: 'Glamour', phone: '+251900000000', problem: '' }),
  async text(peer, text) { const id = going(); sent.push({ peer, text }); return id; },
  async file(peer, name, body, caption) { const id = going(); sent.push({ peer, name, size: body.length, caption }); return id; },
  async open() { return (async function* () { yield Buffer.from('hello '); yield Buffer.from('file'); })(); },
  async find(phone, name) { return phone === '251911999999' ? null : { peer: `user/${phone}/77`, name, username: '' }; },
  async read(peer) { sent.push({ read: peer }); },
};
async function call(who: string, method: string, path: string, body?: Row | Buffer): Promise<{ status: number; data: any; headers: Headers; cookie: string }> {
  const file = Buffer.isBuffer(body);
  const response = await fetch(base + path, { method, headers: { ...(body ? { 'Content-Type': file ? 'application/octet-stream' : 'application/json' } : {}), cookie: cookies[who] ?? '' }, body: body ? (file ? new Uint8Array(body) : JSON.stringify(body)) : undefined });
  const text = await response.text();
  return { status: response.status, data: response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text, headers: response.headers, cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' };
}
const ok = async (who: string, method: string, path: string, body?: Row | Buffer) => { const result = await call(who, method, path, body); assert.equal(result.status, 200, `${method} ${path}: ${JSON.stringify(result.data)}`); return result.data; };
const minutes = (n: number, from = Date.now()) => new Date(from - n * 60_000).toISOString();
let incoming = 0;
const from = (id: string, text: string, extra: Row = {}) => receive(db, { peer: `user/${id}/1`, kind: 'user', name: `Person ${id}`, tg_id: ++incoming, outgoing: false, text, sent_at: now(), ...extra } as Parameters<typeof receive>[1]);
const chat = (id: number) => one(db, 'SELECT * FROM tg_chats WHERE id = ?', id)!;

before(async () => {
  server = createApp(db, { setupCode: 'code', telegram: line as Account }).listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  cookies.owner = (await call('', 'POST', '/setup', { name: 'Owner', username: 'owner', password: PASSWORD })).cookie;
  for (const role of ['manager', 'sales', 'designer', 'production', 'stock', 'finance']) {
    await ok('owner', 'POST', '/staff', { name: role, username: role, role, team_id: 2, password: PASSWORD });
    cookies[role] = (await call('', 'POST', '/login', { username: role, password: PASSWORD })).cookie;
  }
});
after(() => server.close());

test('a message is kept once, and finds its customer by phone number', async () => {
  const { id: customer } = await ok('sales', 'POST', '/customers', { name: 'Tana', phone: '0911 22 33 44' });
  const id = from('1', 'Hello', { phone: '251911223344' })!;
  assert.equal(receive(db, { peer: 'user/1/other-key', kind: 'user', name: 'Person 1', tg_id: incoming, outgoing: false, text: 'Hello', sent_at: now() }), null);
  assert.equal(chat(id).customer_id, customer);
  assert.equal(chat(id).unread, 1);
  assert.equal(chat(id).peer, 'user/1/other-key', 'the newest way to reach the person is kept');
  assert.equal(peerKey('user/1/other-key'), 'user/1');
  assert.equal((await ok('sales', 'GET', '/telegram/new')).count, 1);
  await ok('sales', 'POST', `/telegram/${id}/read`, {});
  assert.equal(chat(id).unread, 0);
  assert.ok(sent.some((row) => row.read), 'read on the phone too');
});
test('only sales, the manager and the admin see the chats, and only the admin connects the account', async () => {
  const id = from('2', 'Secret')!;
  for (const who of ['designer', 'production', 'stock', 'finance', '']) {
    const status = who ? 403 : 401;
    for (const [method, path, body] of [['GET', '/telegram'], ['GET', `/telegram/${id}`], ['POST', `/telegram/${id}/messages`, { text: 'x' }], ['POST', `/telegram/${id}/file?name=x`, Buffer.from('x')], ['GET', '/telegram/messages/1/file'], ['POST', '/telegram/start', { customer_id: 1 }]] as const) {
      assert.equal((await call(who, method, path, body as Row)).status, status, `${who} ${method} ${path}`);
    }
  }
  for (const who of ['sales', 'manager']) for (const path of ['connect', 'code', 'password', 'disconnect']) assert.equal((await call(who, 'POST', `/telegram/${path}`, {})).status, 403);
  const { rows } = await ok('sales', 'GET', '/telegram');
  assert.ok(rows.every((row: Row) => row.peer === undefined && row.key === undefined), 'the way to reach an account stays on the server');
});
test('an answer goes out, ends the waiting, and a failure is kept with its reason', async () => {
  const id = from('3', 'Price?', { sent_at: minutes(10) })!;
  assert.ok(chat(id).waiting_since);
  await ok('sales', 'POST', `/telegram/${id}/messages`, { text: 'Soon' });
  assert.equal(sent.at(-1)!.text, 'Soon');
  assert.equal(chat(id).waiting_since, null);
  assert.ok(chat(id).owner_id);
  // Telegram tells us about our own message as well.
  receive(db, { peer: 'user/3/1', kind: 'user', name: 'Person 3', tg_id: next, outgoing: true, text: 'Soon', sent_at: now() });
  assert.equal((await ok('sales', 'GET', `/telegram/${id}`)).messages.length, 2);
  from('3', 'And now?');
  fail = 'PEER_FLOOD';
  const refused = await call('sales', 'POST', `/telegram/${id}/messages`, { text: 'Again' });
  fail = '';
  assert.equal(refused.status, 502);
  assert.match(refused.data.error, /slow down/);
  const lost = (await ok('sales', 'GET', `/telegram/${id}`)).messages.at(-1);
  assert.equal(lost.state, 'failed');
  assert.ok(chat(id).waiting_since, 'the customer still waits');
  const failedList = await ok('sales', 'GET', '/telegram?show=failed');
  assert.equal(failedList.failed, 1);
  assert.ok(failedList.rows.some((row: Row) => row.id === id && row.failed === 1));
  const unlinkedList = await ok('sales', 'GET', '/telegram?show=unlinked');
  assert.ok(unlinkedList.unlinked >= 1 && unlinkedList.rows.every((row: Row) => row.customer_id == null));
  const todaySales = await ok('sales', 'GET', '/today');
  assert.ok(todaySales.telegram && todaySales.telegram.failed === 1 && todaySales.telegram.waiting >= 1);
  const todayProd = await ok('production', 'GET', '/today');
  assert.equal(todayProd.telegram, undefined);
  await ok('sales', 'POST', `/telegram/messages/${lost.id}/retry`, {});
  const { messages } = await ok('sales', 'GET', `/telegram/${id}`);
  assert.deepEqual(messages.filter((row: Row) => row.text === 'Again').map((row: Row) => row.state), ['sent']);
});
test('a proforma goes only to its own customer, only once approved, and is then marked as sent', async () => {
  const { id: customer } = await ok('sales', 'POST', '/customers', { name: 'Paper buyer', phone: '0911555555' });
  const { id: other } = await ok('sales', 'POST', '/telegram/start', { customer_id: (await ok('sales', 'POST', '/customers', { name: 'Somebody else', phone: '0911666666' })).id });
  const { id } = await ok('sales', 'POST', '/telegram/start', { customer_id: customer });
  assert.equal((await ok('sales', 'POST', '/telegram/start', { customer_id: customer })).id, id, 'the same chat again');
  const today = todayInAddis();
  const { id: paper } = await ok('sales', 'POST', '/proformas', { customer_id: customer, subject: 'Cards', issue_date: today, valid_until: addDays(today, 5), discount: 0, vat_rate: 15, items: [{ service_id: null, description: 'Cards', qty: 10, unit: 'pcs', unit_price: 1000 }] });
  const post = (to: number) => call('sales', 'POST', `/telegram/${to}/file?name=offer.pdf&text=Hello&proforma=${paper}`, Buffer.from('%PDF-1'));
  assert.equal((await post(id)).status, 400, 'not approved yet');
  await ok('manager', 'POST', `/proformas/${paper}/approve`, { approved: true, updated_at: (await ok('manager', 'GET', `/proformas/${paper}`)).proforma.updated_at });
  assert.equal((await post(other)).status, 400, 'another customer');
  assert.equal((await post(id)).status, 200);
  assert.equal(sent.at(-1)!.name, 'offer.pdf');
  assert.equal((await ok('sales', 'GET', `/proformas/${paper}`)).proforma.status, 'sent');
  db.prepare('UPDATE proformas SET valid_until = ? WHERE id = ?').run(addDays(today, -1), paper);
  assert.equal((await post(id)).status, 400, 'expired');
  const nobody = await ok('sales', 'POST', '/customers', { name: 'Not there', phone: '0911999999' });
  assert.equal((await call('sales', 'POST', '/telegram/start', { customer_id: nobody.id })).status, 400);
});
test('a file from a customer is downloaded and never runs as a page', async () => {
  const id = from('4', '', { file: { name: 'page.html', size: 10, mime: 'text/html' } })!;
  const message = one(db, 'SELECT id FROM tg_messages WHERE chat_id = ?', id)!.id;
  const { data, headers } = await call('sales', 'GET', `/telegram/messages/${message}/file`);
  assert.equal(data, 'hello file');
  assert.equal(headers.get('content-type'), 'application/octet-stream');
  assert.match(headers.get('content-disposition')!, /^attachment/);
});
test('sales is reminded once, then the manager, but not at night or on Sunday', async () => {
  db.exec('DELETE FROM tg_messages; DELETE FROM tg_chats; DELETE FROM notifications');
  const noon = Date.parse('2026-12-23T09:00:00Z');
  const id = from('9', 'Anybody?', { sent_at: minutes(31, noon) })!;
  const told = (role: string) => one(db, "SELECT COUNT(*) AS n FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.role = ? AND n.notice = 'telegram_waiting'", role)!.n;
  assert.equal(remind(db, Date.parse('2026-12-23T22:00:00Z')), 0, 'night');
  assert.equal(remind(db, Date.parse('2026-12-27T09:00:00Z')), 0, 'Sunday');
  assert.equal(remind(db, noon), 1);
  assert.equal(remind(db, noon), 0);
  assert.deepEqual([told('sales'), told('manager')], [1, 0]);
  remind(db, noon + 30 * 60_000);
  assert.deepEqual([told('sales'), told('manager')], [1, 1]);
  assert.ok((await ok('sales', 'GET', '/today')).todo.some((row: Row) => row.link === `/telegram/${id}`));
  await ok('sales', 'POST', `/telegram/${id}/close`, {});
  assert.equal(chat(id).waiting_since, null, '“Thank you” needs no answer');
  from('9', 'One more thing');
  assert.ok(chat(id).waiting_since, 'a new message waits again');
  saveSettings(db, { telegram_wait: 0 });
  assert.equal(remind(db, noon), 0);
});
test('the demo never connects a real account', async () => {
  const demo = openDb(':memory:');
  insert(demo, 'users', { name: 'Hana', username: 'hana', role: 'owner', password_hash: 'x', created_at: now() });
  const shown = createApp(demo, { demo: true }).listen(0, '127.0.0.1');
  await new Promise((done) => shown.once('listening', done));
  const at = `http://127.0.0.1:${(shown.address() as AddressInfo).port}/api`;
  const login = await fetch(`${at}/demo-login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"id":1}' });
  const answer = await fetch(`${at}/telegram/connect`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: login.headers.get('set-cookie')!.split(';')[0] }, body: JSON.stringify({ api_id: '1', api_hash: 'a'.repeat(32), phone: '0911000000' }) });
  shown.close();
  assert.equal(answer.status, 400);
});
test('the key of the account is locked with a file outside the database', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'glamour-')), 'telegram.key');
  const box = vault(file);
  const locked = box.lock('session');
  assert.ok(!locked.includes('session') && readFileSync(file).length === 32);
  assert.equal(box.open(locked), 'session');
  assert.throws(() => vault(`${file}2`).open(locked));
  assert.equal(telegramAccount(openDb(':memory:'), file).status().state, 'off');
  assert.match(problemOf({ errorMessage: 'PHONE_CODE_INVALID' }), /code/);
});
