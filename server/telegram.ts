// The Telegram chats of the company. Texts are kept in the database; files stay on Telegram and are fetched when somebody opens one.
import { deflateSync } from 'node:zlib';
import { phoneDigits } from '../shared/domain.ts';
import { all, getSettings, insert, now, one, run, update, type Db, type Row } from './db.ts';
import { emitLive } from './live.ts';
import { notify } from './notify.ts';
import type { User } from './http.ts';

export interface Incoming {
  /** How this chat is reached again. Only the connection understands it. */
  peer: string; kind: 'user' | 'group'; name: string; username?: string; phone?: string;
  tg_id: number; outgoing: boolean; text: string; sent_at: string; sender?: string;
  file?: { name: string; size: number; mime: string } | null;
  /** An older message, read when the account was connected. Nobody is told about it. */
  old?: boolean;
}
export type State = 'off' | 'connecting' | 'code' | 'password' | 'on' | 'sample';
export interface Status { state: State; name: string; phone: string; problem: string }
/** What the pages need from Telegram. The sample and the real account both answer to it. */
export interface Line {
  status(): Status;
  text(peer: string, text: string): Promise<number>;
  file(peer: string, name: string, body: Buffer, caption: string): Promise<number>;
  open(peer: string, tgId: number): Promise<AsyncIterable<Uint8Array>>;
  /** The Telegram account behind a phone number, or null when there is none. */
  find(phone: string, name: string): Promise<{ peer: string; name: string; username: string } | null>;
  read(peer: string): Promise<void>;
}

/** Which chat a peer is, whatever its access key says today. */
export const peerKey = (peer: string) => peer.split('/').slice(0, 2).join('/');
const shortOf = (message: { text: string; file?: { name: string } | null }) => (message.text || message.file?.name || '').replace(/\s+/g, ' ').slice(0, 160);

export function chatFor(db: Db, who: { peer: string; kind: 'user' | 'group'; name: string; username?: string; phone?: string }, customer?: number): number {
  const key = peerKey(who.peer);
  const chat = one(db, 'SELECT id, customer_id, phone FROM tg_chats WHERE key = ?', key);
  const digits = phoneDigits(who.phone ?? '') || chat?.phone || '';
  const known = customer ?? chat?.customer_id ?? (digits && who.kind === 'user' ? one(db, 'SELECT id FROM customers WHERE phone_digits = ? AND archived = 0 ORDER BY id LIMIT 1', digits)?.id : null) ?? null;
  const values = { peer: who.peer, kind: who.kind, name: who.name.slice(0, 160) || '?', username: who.username ?? '', phone: digits, customer_id: known };
  if (!chat) return insert(db, 'tg_chats', { key, ...values, created_at: now() });
  update(db, 'tg_chats', chat.id, values);
  return chat.id;
}

/** A message from Telegram, or one somebody wrote on the phone. The same message arriving twice is kept once. */
export function receive(db: Db, message: Incoming): number | null {
  const chat = chatFor(db, message);
  const at = message.sent_at;
  const added = run(db, `INSERT OR IGNORE INTO tg_messages (chat_id, tg_id, outgoing, text, sender, file_name, file_size, file_mime, sent_at, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'sent')`,
    chat, message.tg_id, message.outgoing ? 1 : 0, message.text.slice(0, 8000), message.sender ?? '', message.file?.name.slice(0, 200) ?? null, message.file?.size ?? null, message.file?.mime ?? null, at);
  if (!added.changes) return null;
  settle(db, chat);
  if (message.old) return chat;
  if (!message.outgoing) {
    run(db, 'UPDATE tg_chats SET unread = unread + 1 WHERE id = ?', chat);
    tell(db, chat, message);
  }
  return chat;
}
/** What the list shows, worked out again from the messages themselves. */
export function settle(db: Db, chat: number) {
  const last = one(db, 'SELECT * FROM tg_messages WHERE chat_id = ? ORDER BY sent_at DESC, id DESC LIMIT 1', chat);
  if (!last) return;
  const before = one(db, 'SELECT closed_at, waiting_since FROM tg_chats WHERE id = ?', chat)!;
  // The customer waits since the first message nobody has answered. A message that did not go out is no answer.
  const answered = one(db, "SELECT MAX(sent_at) AS at FROM tg_messages WHERE chat_id = ? AND outgoing = 1 AND state <> 'failed'", chat)!.at ?? '';
  const since = one(db, 'SELECT MIN(sent_at) AS at FROM tg_messages WHERE chat_id = ? AND outgoing = 0 AND sent_at > ?', chat, [answered, before.closed_at ?? ''].sort()[1])!.at ?? null;
  update(db, 'tg_chats', chat, { last_text: shortOf({ text: last.text, file: last.file_name ? { name: last.file_name } : null }), last_out: last.outgoing, last_at: last.sent_at, waiting_since: since, ...(since !== before.waiting_since ? { reminded: 0 } : {}) });
}
const answerers = (db: Db, chat: Row) => (chat.owner_id && one(db, "SELECT 1 FROM users WHERE id = ? AND active = 1 AND role IN ('owner','manager','sales')", chat.owner_id) ? [chat.owner_id as number] : all(db, "SELECT id FROM users WHERE role = 'sales' AND active = 1").map((row) => row.id as number));
function tell(db: Db, id: number, message: Incoming) {
  const chat = one(db, 'SELECT * FROM tg_chats WHERE id = ?', id)!;
  if (chat.kind === 'user') emitLive({ type: 'notice', link: `/telegram/${id}`, toast: '{name} wrote on Telegram: {text}', vars: { name: chat.name, text: shortOf(message).slice(0, 80) } }, answerers(db, chat));
  emitLive({ type: 'change', topic: 'telegram' });
}

const SYSTEM: User = { id: 0, name: '', username: '', role: 'owner' };
/** Minutes since the customer has been waiting, and who should hear of it. Run every minute. */
export function remind(db: Db, at = Date.now()): number {
  const wait = getSettings(db).telegram_wait;
  if (!wait) return 0;
  // Nobody is disturbed at night or on a Sunday.
  const clock = new Date(at + 3 * 3600_000);
  if (clock.getUTCDay() === 0 || clock.getUTCHours() < 8 || clock.getUTCHours() >= 19) return 0;
  const late = (minutes: number) => new Date(at - minutes * 60_000).toISOString();
  let told = 0;
  for (const chat of all(db, "SELECT * FROM tg_chats WHERE kind = 'user' AND reminded < 2 AND waiting_since IS NOT NULL AND waiting_since <= ? AND waiting_since > ?", late(wait), late(7 * 24 * 60))) {
    // First whoever answers this customer; after twice as long, the sales manager too.
    const twice = chat.waiting_since <= late(wait * 2);
    if (chat.reminded && !twice) continue;
    const managers = twice ? all(db, "SELECT id FROM users WHERE role = 'manager' AND active = 1").map((row) => row.id as number) : [];
    const to = [...new Set([...(chat.reminded ? [] : answerers(db, chat)), ...managers])];
    if (to.length) notify(db, SYSTEM, 'telegram_waiting', { title: chat.name, link: `/telegram/${chat.id}`, detail: chat.last_out ? '' : chat.last_text, to, only: true, urgent: true });
    update(db, 'tg_chats', chat.id, { reminded: twice ? 2 : 1 });
    told++;
  }
  return told;
}

// ---------------------------------------------------------------- the sample account
/** A small PNG, so that a sample file really opens. */
function picture(): Buffer {
  const [w, h] = [480, 300];
  const rows = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const d = Math.hypot(x - 240, (y - 150) * 1.1);
    const [r, g, b] = d < 60 ? [255, 255, 255] : d < 100 ? [122, 74, 38] : d < 108 ? [214, 170, 14] : [250, 243, 224];
    rows.set([r, g, b], y * (w * 3 + 1) + 1 + x * 3);
  }
  const table = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    let crc = 0xffffffff;
    for (const byte of body) crc = table[(crc ^ byte) & 255] ^ (crc >>> 8);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
const REPLIES = ['እሺ፣ አመሰግናለሁ። አይቼው እመለሳለሁ።', 'በጣም ጥሩ! መቼ ይደርሳል?', 'ገባኝ፣ አመሰግናለሁ 🙏'];
/** Stands in for Telegram in the demo and in practice. Nothing leaves this computer, and an invented customer answers. */
export function sampleLine(db: Db, answerAfter = 4000): Line {
  let next = 1_000_000 + (one(db, 'SELECT COALESCE(MAX(tg_id), 0) AS n FROM tg_messages')!.n as number);
  const kept = new Map<number, Buffer>();
  const answer = (peer: string, text: string) => {
    setTimeout(() => {
      try {
        const chat = one(db, 'SELECT * FROM tg_chats WHERE key = ?', peerKey(peer));
        if (chat && chat.kind === 'user') receive(db, { peer: chat.peer, kind: chat.kind, name: chat.name, username: chat.username, phone: chat.phone, tg_id: ++next, outgoing: false, text, sent_at: now() });
      } catch { /* the demo or the practice was closed meanwhile */ }
    }, answerAfter).unref();
  };
  return {
    status: () => ({ state: 'sample', name: 'Glamour Design & Print', phone: '', problem: '' }),
    async text(peer) { answer(peer, REPLIES[next % REPLIES.length]); return ++next; },
    async file(peer, _name, body) {
      const id = ++next;
      kept.set(id, body);
      // Only the newest few, so a long demo does not fill the memory.
      if (kept.size > 20) kept.delete(kept.keys().next().value!);
      answer(peer, 'ፋይሉ ደርሶኛል፣ አመሰግናለሁ። አይቼው እመለሳለሁ።');
      return id;
    },
    async open(_peer, id) { const body = kept.get(id) ?? picture(); return (async function* () { yield body; })(); },
    async find(phone, name) { return { peer: `user/${phoneDigits(phone)}`, name, username: '' }; },
    async read() { /* nobody to tell */ },
  };
}
