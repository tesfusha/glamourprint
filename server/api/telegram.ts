import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { can, DESIGN_FILE_MB, phoneDigits, todayInAddis, type Permission } from '../../shared/domain.ts';
import { all, insert, log, now, one, run, transaction, update, type Db, type Row } from '../db.ts';
import { bad, found, HttpError, like, rowId, text, type Route, type User } from '../http.ts';
import { emitLive } from '../live.ts';
import { chatFor, settle, type Line } from '../telegram.ts';
import { problemOf, type Account } from '../telegram-client.ts';
import { setStatus } from './proformas.ts';

/** Shown in the browser. Anything else is only downloaded, so a file from a customer never runs as a page of this system. */
const SHOWN = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf'];
/** Telegram blocks accounts that write to many strangers, so new conversations are counted. */
const NEW_CHATS_A_DAY = 20;
const OFF = { state: 'off', name: '', phone: '', problem: '' } as const;

export function telegramRoutes(route: Route, api: Router, db: Db, signedIn: (req: Request) => User, line?: Line | Account) {
  const chatOf = (id: number) => found(one(db, 'SELECT * FROM tg_chats WHERE id = ?', id), 'This chat');
  const live = () => {
    const state = line?.status().state;
    if (!line || (state !== 'on' && state !== 'sample')) throw new HttpError(400, 'Telegram is not connected. Ask the admin to connect it in Settings.');
    return line;
  };
  const account = (): Account => {
    if (!line || !('connect' in line)) throw new HttpError(400, 'This is a sample. A real Telegram account is never connected here.');
    return line;
  };

  route('get', '/telegram', 'telegram', ({ query }) => {
    const q = String(query.q ?? '').trim();
    const digits = q.replace(/\D/g, '').replace(/^0+/, '');
    const filter = query.show === 'waiting'
      ? "AND g.waiting_since IS NOT NULL AND g.kind = 'user'"
      : query.show === 'unlinked'
        ? "AND g.customer_id IS NULL AND g.kind = 'user'"
        : query.show === 'failed'
          ? "AND EXISTS (SELECT 1 FROM tg_messages m WHERE m.chat_id = g.id AND m.state = 'failed')"
          : '';
    return {
      status: line?.status() ?? OFF,
      rows: all(db, `SELECT g.*, c.name AS customer_name, u.name AS owner_name,
        (SELECT COUNT(*) FROM tg_messages m WHERE m.chat_id = g.id AND m.state = 'failed') AS failed
        FROM tg_chats g LEFT JOIN customers c ON c.id = g.customer_id LEFT JOIN users u ON u.id = g.owner_id
        WHERE (g.name LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\' OR g.username LIKE ? ESCAPE '\\' OR (length(?) >= 3 AND g.phone LIKE ?) OR (? <> '' AND EXISTS (SELECT 1 FROM tg_messages m WHERE m.chat_id = g.id AND m.text LIKE ? ESCAPE '\\')))
        ${filter} ORDER BY g.last_at DESC, g.id DESC LIMIT 200`, like(q), like(q), like(q), digits, `%${digits}%`, q, like(q)).map(({ peer: _, key: __, ...chat }) => chat),
      waiting: one(db, "SELECT COUNT(*) AS n FROM tg_chats WHERE waiting_since IS NOT NULL AND kind = 'user'")!.n,
      unlinked: one(db, "SELECT COUNT(*) AS n FROM tg_chats WHERE customer_id IS NULL AND kind = 'user'")!.n,
      failed: one(db, "SELECT COUNT(DISTINCT chat_id) AS n FROM tg_messages WHERE state = 'failed'")!.n,
    };
  });
  // Small enough to ask for often: the number in the menu.
  route('get', '/telegram/new', 'telegram', () => ({ count: one(db, 'SELECT COUNT(*) AS n FROM tg_chats WHERE unread > 0')!.n }));
  route('get', '/telegram/:id', 'telegram', ({ id }) => {
    const { peer: _, key: __, ...chat } = chatOf(id);
    return {
      status: line?.status() ?? OFF, chat,
      customer: chat.customer_id ? one(db, 'SELECT id, name, contact_person, phone FROM customers WHERE id = ?', chat.customer_id) : null,
      messages: all(db, 'SELECT m.*, u.name AS user_name FROM tg_messages m LEFT JOIN users u ON u.id = m.user_id WHERE m.chat_id = ? ORDER BY m.sent_at DESC, m.id DESC LIMIT 300', id).reverse(),
      proformas: chat.customer_id ? all(db, "SELECT id, number, subject, total, status, valid_until FROM proformas WHERE customer_id = ? AND approval = 'ok' AND status IN ('draft', 'sent') AND valid_until >= ? ORDER BY id DESC LIMIT 10", chat.customer_id, todayInAddis()) : [],
    };
  });
  route('put', '/telegram/:id/customer', 'telegram', ({ user, body, id }) => {
    const chat = chatOf(id);
    if (chat.kind !== 'user') bad('A group belongs to no single customer');
    const customer = body.customer_id == null ? null : found(one(db, 'SELECT id, name FROM customers WHERE id = ? AND archived = 0', rowId(body, 'customer_id', 'customer')), 'This customer');
    update(db, 'tg_chats', id, { customer_id: customer?.id ?? null });
    log(db, user.id, customer ? `Linked the Telegram chat ${chat.name} to ${customer.name}` : `Unlinked the Telegram chat ${chat.name}`, `/telegram/${id}`);
    return { id };
  });
  // “Thank you” needs no answer.
  route('post', '/telegram/:id/close', 'telegram', ({ id }) => {
    const chat = chatOf(id);
    update(db, 'tg_chats', id, { closed_at: chat.last_at, unread: 0 });
    settle(db, id);
    return { id };
  });

  // ---------------------------------------------------------------- what has to wait for Telegram
  /** Checks who asks, then waits for the answer. Telegram is never waited for inside a database transaction. */
  const slow = (permission: Permission, work: (user: User, req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = signedIn(req);
      if (!can(user.role, permission)) throw new HttpError(403, 'Your account cannot do this');
      const result = await work(user, req, res);
      if (!res.headersSent && result !== undefined) { emitLive({ type: 'change', topic: 'telegram' }); res.json(result); }
    } catch (error) { if (res.headersSent) res.destroy(); else next(error); }
  };
  const idOf = (req: Request) => { const id = Number(req.params.id); if (!Number.isInteger(id)) throw new HttpError(404, 'Page not found'); return id; };

  /** Writes the message down first, then sends it, so that nothing somebody wrote is ever lost. */
  async function deliver(user: User, chat: Row, message: Row, go: () => Promise<number>) {
    const id = transaction(db, () => {
      const made = insert(db, 'tg_messages', { chat_id: chat.id, outgoing: 1, user_id: user.id, state: 'sending', sent_at: now(), ...message });
      settle(db, chat.id);
      return made;
    });
    emitLive({ type: 'change', topic: 'telegram' });
    let tg_id: number;
    try { tg_id = await go(); } catch (error) {
      const problem = problemOf(error);
      update(db, 'tg_messages', id, { state: 'failed', problem });
      settle(db, chat.id);
      emitLive({ type: 'change', topic: 'telegram' });
      throw new HttpError(502, problem);
    }
    transaction(db, () => {
      // Telegram may have told us about our own message already.
      run(db, 'DELETE FROM tg_messages WHERE chat_id = ? AND tg_id = ? AND id <> ?', chat.id, tg_id, id);
      update(db, 'tg_messages', id, { state: 'sent', tg_id });
      update(db, 'tg_chats', chat.id, { unread: 0, ...(user.role === 'sales' || !chat.owner_id ? { owner_id: user.id } : {}) });
      settle(db, chat.id);
    });
    return id;
  }
  api.post('/telegram/:id/messages', slow('telegram', async (user, req) => {
    const chat = chatOf(idOf(req));
    const message = text(req.body, 'text', 'Message', { required: true, max: 4000 });
    const to = live();
    return { id: await deliver(user, chat, { text: message }, () => to.text(chat.peer, message)) };
  }));
  api.post('/telegram/messages/:id/retry', slow('telegram', async (user, req) => {
    const old = found(one(db, "SELECT * FROM tg_messages WHERE id = ? AND state = 'failed' AND file_name IS NULL", idOf(req)), 'This message');
    const chat = chatOf(old.chat_id);
    const to = live();
    run(db, 'DELETE FROM tg_messages WHERE id = ?', old.id);
    return { id: await deliver(user, chat, { text: old.text }, () => to.text(chat.peer, old.text)) };
  }));
  // Who is asking comes first, so nobody else can fill the memory with uploads.
  api.post('/telegram/:id/file', (req, _res, next) => { const user = signedIn(req); if (!can(user.role, 'telegram')) throw new HttpError(403, 'Your account cannot do this'); chatOf(idOf(req)); live(); next(); },
    express.raw({ type: 'application/octet-stream', limit: `${DESIGN_FILE_MB}mb` }), slow('telegram', async (user, req) => {
      const chat = chatOf(idOf(req));
      const name = text(req.query as Row, 'name', 'File name', { required: true, max: 200 }).replace(/[\\/\x00-\x1f]/g, '_');
      const caption = text(req.query as Row, 'text', 'Message', { max: 1000 });
      if (!Buffer.isBuffer(req.body) || !req.body.length) bad('This file is empty');
      const paper = req.query.proforma ? found(one(db, 'SELECT id, customer_id, approval, status, valid_until FROM proformas WHERE id = ?', Number(req.query.proforma)), 'This proforma') : null;
      if (paper) {
        // One customer's price must never reach another.
        if (!chat.customer_id || paper.customer_id !== chat.customer_id) bad('This proforma belongs to another customer');
        if (paper.approval !== 'ok') bad('The sales manager has to approve the prices first');
        if (paper.valid_until < todayInAddis()) bad('This proforma has expired. Change its last valid day first.');
      }
      const to = live();
      const id = await deliver(user, chat, { text: caption, file_name: name, file_size: req.body.length, file_mime: /\.pdf$/i.test(name) ? 'application/pdf' : '', proforma_id: paper?.id ?? null }, () => to.file(chat.peer, name, req.body, caption));
      if (paper?.status === 'draft') transaction(db, () => setStatus(db, user, paper.id, { status: 'sent' }));
      return { id };
    }));
  api.get('/telegram/messages/:id/file', slow('telegram', async (_user, req, res) => {
    const message = found(one(db, 'SELECT m.*, g.peer FROM tg_messages m JOIN tg_chats g ON g.id = m.chat_id WHERE m.id = ? AND m.file_name IS NOT NULL AND m.tg_id IS NOT NULL', idOf(req)), 'This file');
    let parts: AsyncIterator<Uint8Array>;
    let first: IteratorResult<Uint8Array>;
    try { parts = (await live().open(message.peer, message.tg_id))[Symbol.asyncIterator](); first = await parts.next(); } catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(502, problemOf(error)); }
    // The type is read from the file itself where it can be: a customer may call anything “photo.jpg”.
    const type = SHOWN.includes(message.file_mime) ? message.file_mime : /\.png$/i.test(message.file_name) ? 'image/png' : /\.jpe?g$/i.test(message.file_name) ? 'image/jpeg' : /\.pdf$/i.test(message.file_name) ? 'application/pdf' : null;
    res.set({ 'Content-Type': type ?? 'application/octet-stream', 'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'", 'Content-Disposition': `${type ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(message.file_name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}` });
    if (type === 'application/pdf') res.removeHeader('Content-Security-Policy');
    let gone = false;
    res.on('close', () => { gone = true; });
    for (let part = first; !part.done && !gone; part = await parts.next()) if (!res.write(part.value) && !gone) await new Promise<void>((go) => { res.once('drain', go); res.once('close', go); });
    res.end();
  }));
  api.post('/telegram/:id/read', slow('telegram', async (_user, req) => {
    const chat = chatOf(idOf(req));
    if (!chat.unread) return { id: chat.id };
    update(db, 'tg_chats', chat.id, { unread: 0 });
    // Telegram on the phone shows it as read too. It is no trouble when that fails.
    line?.read(chat.peer).catch(() => undefined);
    return { id: chat.id };
  }));
  /** Opens the chat of a customer, and finds the customer on Telegram by phone number the first time. */
  api.post('/telegram/start', slow('telegram', async (user, req) => {
    const customer = found(one(db, 'SELECT id, name, contact_person, phone_digits FROM customers WHERE id = ? AND archived = 0', rowId(req.body, 'customer_id', 'customer')), 'This customer');
    const open = one(db, "SELECT id FROM tg_chats WHERE customer_id = ? AND kind = 'user' ORDER BY last_at DESC LIMIT 1", customer.id) ?? (customer.phone_digits ? one(db, "SELECT id FROM tg_chats WHERE phone = ? AND kind = 'user'", customer.phone_digits) : undefined);
    if (open) { run(db, 'UPDATE tg_chats SET customer_id = ? WHERE id = ? AND customer_id IS NULL', customer.id, open.id); return { id: open.id }; }
    const digits = phoneDigits(customer.phone_digits);
    if (digits.length < 9) bad('This customer has no phone number yet');
    const to = live();
    if (one(db, 'SELECT COUNT(*) AS n FROM tg_chats WHERE started_by IS NOT NULL AND created_at > ?', new Date(Date.now() - 86400_000).toISOString())!.n >= NEW_CHATS_A_DAY) bad('You already wrote to many new people today. Telegram may block the account, so go on tomorrow.');
    let person;
    try { person = await to.find(digits, customer.contact_person || customer.name); } catch (error) { throw new HttpError(502, problemOf(error)); }
    if (!person) return bad('This phone number is not on Telegram, or its owner hides it');
    const { peer, name, username } = person;
    const id = transaction(db, () => {
      const made = chatFor(db, { peer, kind: 'user', name, username, phone: digits }, customer.id);
      update(db, 'tg_chats', made, { started_by: user.id });
      return made;
    });
    return { id };
  }));

  // ---------------------------------------------------------------- the account, for the admin
  api.post('/telegram/connect', slow('admin', async (user, req) => {
    const mine = account();
    const api_id = Number(text(req.body, 'api_id', 'API ID', { required: true, max: 12 }));
    if (!Number.isInteger(api_id) || api_id < 1) bad('The API ID is a number');
    const hash = text(req.body, 'api_hash', 'API hash', { required: true, max: 64 });
    if (!/^[0-9a-f]{32}$/i.test(hash)) bad('The API hash has 32 letters and numbers');
    const phone = phoneDigits(text(req.body, 'phone', 'Phone', { required: true, max: 40 }));
    if (phone.length < 9) bad('Write the whole phone number');
    try { await mine.connect(api_id, hash, `+${phone}`); } catch (error) { throw new HttpError(502, problemOf(error)); }
    log(db, user.id, `Started to connect the Telegram account +${phone}`, '/telegram');
    return { ok: true };
  }));
  for (const kind of ['code', 'password'] as const) api.post(`/telegram/${kind}`, slow('admin', async (_user, req) => {
    // A password may begin or end with a space.
    const value = kind === 'code' ? String(req.body.value ?? '').replace(/\D/g, '') : String(req.body.value ?? '');
    if (!value || value.length > 200) bad('Write what Telegram sent you');
    try { await account().answer(kind, value); } catch (error) { if (error instanceof HttpError) throw error; bad('Telegram is not waiting for this any more. Start again.'); }
    return { ok: true };
  }));
  api.post('/telegram/disconnect', slow('admin', async (user) => {
    await account().leave();
    log(db, user.id, 'Disconnected the Telegram account', '/telegram');
    return { ok: true };
  }));
}
