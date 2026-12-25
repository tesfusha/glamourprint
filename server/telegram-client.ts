// The real Telegram account of the company, the way Telegram's own app signs in: a phone number, a code, and the password if there is one.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Api, TelegramClient } from 'teleproto';
import { now, one, run, transaction, type Db } from './db.ts';
import { emitLive } from './live.ts';
import { peerKey, receive, type Incoming, type Line, type Status } from './telegram.ts';

/** Telegram itself writes from this account, and its messages carry sign-in codes. They never enter the system. */
const TELEGRAM_ITSELF = '777000';
const CHATS = 100;
const OLD_MESSAGES = 30;

export interface Account extends Line {
  /** Signs in again with the saved session, when there is one. */
  start(): void;
  connect(apiId: number, apiHash: string, phone: string): Promise<void>;
  answer(kind: 'code' | 'password', value: string): Promise<void>;
  leave(): Promise<void>;
}

/** The key lies beside the database and not in it, so a backup alone never opens the Telegram account. */
export function vault(file: string) {
  const key = () => {
    if (!existsSync(file)) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, randomBytes(32), { mode: 0o600, flag: 'wx' }); }
    return readFileSync(file);
  };
  return {
    lock(text: string) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key(), iv);
      const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
    },
    open(locked: string) {
      const raw = Buffer.from(locked, 'base64');
      const decipher = createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12));
      decipher.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
    },
  };
}

/** Telegram's own word for what went wrong, in a sentence. */
export function problemOf(error: unknown): string {
  const code = String((error as { errorMessage?: string })?.errorMessage ?? (error as Error)?.message ?? '');
  if (/API_ID|API_HASH/.test(code)) return 'Telegram does not know this API ID and hash. Copy them again from my.telegram.org.';
  if (/PHONE_NUMBER|PHONE_NOT/.test(code)) return 'Telegram does not know this phone number';
  if (/PHONE_CODE/.test(code)) return 'The code is not correct or is too old';
  if (/PASSWORD/.test(code)) return 'The Telegram password is not correct';
  if (/PEER_FLOOD|FLOOD|SLOWMODE/.test(code)) return 'Telegram asked us to slow down. Wait a while before writing to more people.';
  if (/AUTH_KEY|SESSION|USER_DEACTIVATED/.test(code)) return 'Telegram signed this account out. The admin has to connect it again.';
  if (/PRIVACY|BLOCKED|WRITE_FORBIDDEN/.test(code)) return 'This customer does not accept messages from this account';
  return 'Telegram did not answer. Check the internet and try again.';
}

export function telegramAccount(db: Db, keyFile: string): Account {
  const box = vault(keyFile);
  let client: TelegramClient | null = null;
  let lib: typeof import('teleproto') | null = null;
  let status: Status = { state: 'off', name: '', phone: '', problem: '' };
  let asked: { kind: 'code' | 'password'; give: (value: string) => void } | null = null;
  /** Raised each time somebody connects or disconnects, so an old attempt never answers for a new one. */
  let turn = 0;
  const show = (next: Partial<Status>) => { status = { ...status, ...next }; emitLive({ type: 'change', topic: 'telegram' }); };
  const on = () => { if (!client || status.state !== 'on') throw new Error('NOT_CONNECTED'); return client; };

  async function open(apiId: number, apiHash: string, session: string) {
    lib = await import('teleproto');
    const { StringSession } = await import('teleproto/sessions');
    const made = new lib.TelegramClient(new StringSession(session), apiId, apiHash, { connectionRetries: 5, autoReconnect: true, floodSleepThreshold: 30, deviceModel: 'Glamour ERP', appVersion: '1.0' } as ConstructorParameters<typeof lib.TelegramClient>[3]);
    made.setLogLevel('error' as Parameters<TelegramClient['setLogLevel']>[0]);
    return made;
  }

  const peerOf = (peer: string): Api.TypeInputPeer => {
    const { Api: api, helpers } = lib!;
    const [kind, id, hash = '0'] = peer.split('/');
    if (kind === 'user') return new api.InputPeerUser({ userId: helpers.returnBigInt(id), accessHash: helpers.returnBigInt(hash) });
    if (kind === 'channel') return new api.InputPeerChannel({ channelId: helpers.returnBigInt(id), accessHash: helpers.returnBigInt(hash) });
    return new api.InputPeerChat({ chatId: helpers.returnBigInt(id) });
  };
  /** Whom a message belongs to. Bots, broadcast channels and Telegram's own notices are left out. */
  function chatOf(entity: any): Pick<Incoming, 'peer' | 'kind' | 'name' | 'username' | 'phone'> | null {
    const id = String(entity?.id ?? '');
    if (entity?.className === 'User') {
      if (id === TELEGRAM_ITSELF || entity.bot || entity.self || entity.support) return null;
      return { peer: `user/${id}/${entity.accessHash ?? 0}`, kind: 'user', name: entity.deleted ? 'Deleted account' : [entity.firstName, entity.lastName].filter(Boolean).join(' ') || entity.username || entity.phone || '?', username: entity.username ?? '', phone: entity.phone ?? '' };
    }
    if (entity?.className === 'Chat') return { peer: `chat/${id}`, kind: 'group', name: entity.title ?? '?' };
    if (entity?.className === 'Channel' && entity.megagroup) return { peer: `channel/${id}/${entity.accessHash ?? 0}`, kind: 'group', name: entity.title ?? '?', username: entity.username ?? '' };
    return null;
  }
  function read(chat: NonNullable<ReturnType<typeof chatOf>>, message: any, old = false): Incoming | null {
    if (message?.className !== 'Message') return null;
    const media = message.media;
    const document = media?.document;
    let file: Incoming['file'] = null;
    if (document?.className === 'Document') {
      const named = document.attributes?.find((row: any) => row.fileName)?.fileName;
      const audio = document.attributes?.some((row: any) => row.className === 'DocumentAttributeAudio');
      file = { name: named ?? (audio ? 'voice.ogg' : `file.${String(document.mimeType ?? '').split('/')[1] ?? 'bin'}`), size: Number(document.size ?? 0), mime: document.mimeType ?? '' };
    } else if (media?.photo?.className === 'Photo') file = { name: 'photo.jpg', size: 0, mime: 'image/jpeg' };
    const text = String(message.message ?? '');
    if (!text && !file) return null;
    const sender = chat.kind === 'group' && !message.out ? [message.sender?.firstName, message.sender?.lastName].filter(Boolean).join(' ') : '';
    return { ...chat, tg_id: message.id, outgoing: Boolean(message.out), text, file, sender, sent_at: new Date(message.date * 1000).toISOString(), old };
  }
  const keep = (message: Incoming | null) => { if (message) transaction(db, () => receive(db, message)); };

  /** Reads what was written while the system was closed, and the last messages of every chat the first time. */
  async function catchUp(made: TelegramClient) {
    for (const dialog of await made.getDialogs({ limit: CHATS })) {
      const chat = chatOf(dialog.entity);
      if (!chat) continue;
      const newest = one(db, 'SELECT MAX(m.tg_id) AS id FROM tg_messages m JOIN tg_chats c ON c.id = m.chat_id WHERE c.key = ?', peerKey(chat.peer))?.id as number | null;
      if (dialog.message && newest && dialog.message.id <= newest) continue;
      const messages = await made.getMessages(dialog.inputEntity, { limit: newest ? 100 : OLD_MESSAGES, ...(newest ? { minId: newest } : {}) });
      transaction(db, () => {
        for (const message of [...messages].reverse()) { const row = read(chat, message, true); if (row) receive(db, row); }
        run(db, 'UPDATE tg_chats SET unread = ? WHERE key = ?', dialog.unreadCount ?? 0, peerKey(chat.peer));
        // The first time, chats from before are listed as waiting, but nobody gets a hundred notifications.
        if (!newest) run(db, 'UPDATE tg_chats SET reminded = 2 WHERE key = ?', peerKey(chat.peer));
      });
      emitLive({ type: 'change', topic: 'telegram' });
    }
  }

  async function ready(made: TelegramClient, mine: number) {
    const me = await made.getMe() as Api.User;
    const { NewMessage, EditedMessage } = await import('teleproto/events');
    if (mine !== turn) return;
    client = made;
    made.addEventHandler(async (event) => {
      try {
        if (client !== made) return;
        const message = event.message as any;
        const chat = chatOf(await message.getChat());
        if (chat && chat.kind === 'group' && !message.sender) await message.getSender().catch(() => undefined);
        if (chat) keep(read(chat, message));
      } catch (error) { console.error('Telegram message was not saved:', (error as Error).message); }
    }, new NewMessage({}));
    made.addEventHandler(async (event) => {
      try {
        if (client !== made) return;
        const message = event.message as any;
        const chat = chatOf(await message.getChat());
        if (!chat) return;
        run(db, 'UPDATE tg_messages SET text = ? WHERE tg_id = ? AND chat_id = (SELECT id FROM tg_chats WHERE key = ?)', String(message.message ?? '').slice(0, 8000), message.id, peerKey(chat.peer));
        emitLive({ type: 'change', topic: 'telegram' });
      } catch (error) { console.error('Telegram edit was not saved:', (error as Error).message); }
    }, new EditedMessage({}));
    show({ state: 'on', name: [me.firstName, me.lastName].filter(Boolean).join(' '), phone: me.phone ? `+${me.phone}` : '', problem: '' });
    catchUp(made).catch((error) => console.error('Telegram chats were not read:', (error as Error).message));
  }
  async function close() {
    turn++;
    asked = null;
    const old = client;
    client = null;
    await old?.destroy().catch(() => undefined);
  }
  const saved = () => one(db, 'SELECT * FROM tg_account WHERE id = 1');

  return {
    status: () => status,
    start() {
      const row = saved();
      if (!row) return;
      const mine = ++turn;
      show({ state: 'connecting', phone: row.phone, problem: '' });
      (async () => {
        const { apiId, apiHash, session } = JSON.parse(box.open(row.secret));
        const made = await open(apiId, apiHash, session);
        await made.connect();
        if (!(await made.checkAuthorization())) { await made.destroy(); throw new Error('AUTH_KEY'); }
        await ready(made, mine);
      })().catch((error) => {
        if (mine !== turn) return;
        const problem = problemOf(error);
        show({ state: 'off', problem });
        // No internet when the computer started: try again by itself.
        if (/did not answer/.test(problem)) setTimeout(() => { if (mine === turn) this.start(); }, 60_000).unref();
      });
    },
    async connect(apiId, apiHash, phone) {
      await close();
      const mine = turn;
      show({ state: 'connecting', name: '', phone, problem: '' });
      const made = await open(apiId, apiHash, '');
      let failed: unknown = null;
      const ask = (kind: 'code' | 'password') => new Promise<string>((give) => { asked = { kind, give }; show({ state: kind, problem: failed ? problemOf(failed) : '' }); failed = null; });
      // It goes on by itself while the person looks for the code.
      made.start({
        phoneNumber: phone, phoneCode: () => ask('code'), password: () => ask('password'),
        onError: async (error) => { failed = error; return !/PHONE_CODE_(INVALID|EMPTY)|PASSWORD_HASH_INVALID/.test(String((error as { errorMessage?: string }).errorMessage)); },
      }).then(async () => {
        if (mine !== turn) { await made.destroy(); return; }
        const session = (made.session as unknown as { save(): string }).save();
        run(db, 'INSERT OR REPLACE INTO tg_account (id, phone, secret, connected_at) VALUES (1, ?, ?, ?)', phone, box.lock(JSON.stringify({ apiId, apiHash, session })), now());
        await ready(made, mine);
      }).catch(async (error) => {
        await made.destroy().catch(() => undefined);
        if (mine === turn) { asked = null; show({ state: 'off', problem: problemOf(failed ?? error) }); }
      });
    },
    async answer(kind, value) {
      if (asked?.kind !== kind) throw new Error('NOT_ASKED');
      const { give } = asked;
      asked = null;
      show({ state: 'connecting', problem: '' });
      give(value);
    },
    async leave() {
      // Also ends the session on Telegram, so a copy of it is worth nothing.
      await client?.logOut().catch(() => undefined);
      await close();
      run(db, 'DELETE FROM tg_account');
      show({ state: 'off', name: '', phone: '', problem: '' });
    },
    async text(peer, text) { return (await on().sendMessage(peerOf(peer), { message: text, parseMode: false } as Parameters<TelegramClient['sendMessage']>[1])).id; },
    async file(peer, name, body, caption) {
      const { CustomFile } = await import('teleproto/client/uploads');
      return (await on().sendFile(peerOf(peer), { file: new CustomFile(name, body.length, '', body), caption, forceDocument: !/\.(jpe?g|png|webp)$/i.test(name), parseMode: false } as Parameters<TelegramClient['sendFile']>[1])).id;
    },
    async open(peer, id) {
      const [message] = await on().getMessages(peerOf(peer), { ids: id });
      if (!message?.media) throw new Error('NO_FILE');
      return on().iterDownload(message, {});
    },
    async find(phone, name) {
      const made = on();
      const { Api: api, helpers } = lib!;
      let user: any = await made.invoke(new api.contacts.ResolvePhone({ phone })).then((found) => found.users[0], (error) => { if (/PHONE_NOT_OCCUPIED/.test(String(error?.errorMessage))) return null; throw error; });
      if (!user) user = (await made.invoke(new api.contacts.ImportContacts({ contacts: [new api.InputPhoneContact({ clientId: helpers.returnBigInt(Date.now()), phone: `+${phone}`, firstName: name, lastName: '' })] }))).users[0];
      const chat = user && chatOf(user);
      return chat ? { peer: chat.peer, name: chat.name, username: chat.username ?? '' } : null;
    },
    async read(peer) { await on().markAsRead(peerOf(peer)); },
  };
}
