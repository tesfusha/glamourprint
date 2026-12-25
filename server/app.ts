import express, { type Request, type Response } from 'express';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { can, PRACTICE, ROLES, type PracticePerson } from '../shared/domain.ts';
import { all, getSettings, insert, log, now, one, transaction, update, type Db } from './db.ts';
import { checkPassword, createLogin, endSession, hashPassword, hasUsers, newPassword, sessionUser, startSession } from './auth.ts';
import { HttpError, text, type Route, type User } from './http.ts';
import { customerRoutes } from './api/customers.ts';
import { opportunityRoutes } from './api/opportunities.ts';
import { proformaRoutes } from './api/proformas.ts';
import { jobRoutes } from './api/jobs.ts';
import { designFiles, designRoutes } from './api/designs.ts';
import { shortageRoutes } from './api/shortages.ts';
import { stockRoutes } from './api/stock.ts';
import { moneyRoutes } from './api/money.ts';
import { purchaseRoutes } from './api/purchases.ts';
import { adminRoutes, readUsername } from './api/admin.ts';
import { teamRoutes } from './api/team.ts';
import { closingRoutes } from './api/closing.ts';
import { countRoutes } from './api/counts.ts';
import { addLiveClient, emitLive, liveRoom } from './live.ts';
import { practiceRooms, practiceToken } from './practice.ts';
import { sampleLine } from './telegram.ts';
import { telegramRoutes } from './api/telegram.ts';
import type { Account } from './telegram-client.ts';

const isLocal = (req: Request) =>
  !req.headers['x-forwarded-for'] && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');

export interface AppOptions { demo?: boolean; setupCode?: string; /** Where uploaded designs are kept. */ files?: string; /** Set inside a practice room: who is signed in there. */ practice?: { user: number; person: PracticePerson }; /** The company's Telegram account. The demo and practice have a sample instead. */ telegram?: Account }

export function createApp(db: Db, options: AppOptions = {}): express.Express {
  // Browsers share cookies between ports, so the demo needs its own name to run beside the real system.
  const cookieName = options.demo ? 'glamour_demo_session' : 'glamour_erp_session';
  const cookie = (req: Request) => req.headers.cookie?.split(/;\s*/).find((part) => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
  const app = express();
  const login = createLogin(db);
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' });
    next();
  });

  const api = express.Router();
  app.use('/api', api);
  api.use((req, _res, next) => {
    // Changes must come from this app's own pages, as JSON or as an uploaded file. Other sites cannot send either without being asked first.
    if (req.method !== 'GET') {
      const site = req.headers['sec-fetch-site'];
      if ((site && site !== 'same-origin') || !req.is(['application/json', 'application/octet-stream'])) return next(new HttpError(403, 'This request was blocked'));
    }
    next();
  });
  // Before anything can answer: a browser may keep “this has ended” and show it for ever.
  api.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  /** In a practice room the person was chosen when it opened; the cookie belongs to the real system. */
  const whoAsks = (req: Request) => (options.practice
    ? one(db, 'SELECT id, name, username, role FROM users WHERE id = ?', options.practice.user) as User
    : sessionUser(db, cookie(req)));
  const rooms = options.practice ? null : practiceRooms(db, createApp);
  api.use((req, res, next) => {
    if (options.practice) return /^\/(login|logout|setup|demo-login|password|backup|practice)\b/i.test(req.path) ? next(new HttpError(403, 'This cannot be practised. Leave the practice first.')) : next();
    const token = practiceToken(req);
    if (!token || req.path === '/practice') return next();
    const room = rooms!.find(token, signedIn(req));
    req.url = req.originalUrl;
    req.baseUrl = '';
    liveRoom.run(token, () => room(req, res));
  });
  api.use(express.json({ limit: '6mb' }));

  const sessionPayload = (req: Request, user: User | null | undefined) => {
    const { company_name, logo, ...rest } = getSettings(db);
    return {
      state: user ? 'in' : hasUsers(db) ? 'out' : 'setup',
      user: user ?? null,
      settings: user ? { company_name, logo, ...rest } : { company_name, logo },
      needs_code: !isLocal(req),
      practice: options.practice?.person ?? null,
      demo: options.demo ? all(db, "SELECT id, name, role FROM users ORDER BY instr('owner manager sales designer production stock finance', role), id") : null,
    };
  };

  const signIn = (req: Request, res: Response, user: User) => {
    const oldToken = cookie(req);
    if (oldToken) endSession(db, oldToken);
    const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
    res.cookie(cookieName, startSession(db, user.id), { httpOnly: true, sameSite: 'strict', secure, path: '/', maxAge: 7 * 86400000 });
    res.json({ ok: true, session: sessionPayload(req, user) });
  };

  api.get('/session', (req, res) => {
    res.json(sessionPayload(req, whoAsks(req)));
  });
  api.post('/setup', (req, res) => {
    if (hasUsers(db)) throw new HttpError(403, 'This system is already set up. Sign in instead.');
    // Anyone could reach a new server on a network, so only this computer may skip the code printed in its terminal.
    if (!isLocal(req) && (!options.setupCode || req.body.code !== options.setupCode)) throw new HttpError(403, 'Enter the setup code shown in the server window');
    const name = text(req.body, 'name', 'Name', { required: true, max: 120 });
    const username = readUsername(req.body);
    const id = transaction(db, () => {
      const userId = insert(db, 'users', { name, username, role: 'owner', team_id: one(db, 'SELECT id FROM teams ORDER BY id LIMIT 1')?.id ?? null, password_hash: hashPassword(newPassword(req.body.password)), created_at: now() });
      log(db, userId, `Set up the system and added ${name} as ${ROLES.owner}`);
      return userId;
    });
    signIn(req, res, { id, name, username, role: 'owner' });
  });
  api.post('/login', (req, res) => {
    signIn(req, res, login(String(req.body.username ?? '').trim(), String(req.body.password ?? ''), req.socket.remoteAddress ?? ''));
  });
  api.post('/demo-login', (req, res) => {
    const user = options.demo ? one(db, 'SELECT id, name, username, role FROM users WHERE id = ?', Number(req.body.id)) : undefined;
    if (!user) throw new HttpError(404, 'Page not found');
    signIn(req, res, user as User);
  });
  api.post('/logout', (req, res) => {
    const token = cookie(req);
    if (token) endSession(db, token);
    res.clearCookie(cookieName, { path: '/' }).json({ ok: true, session: sessionPayload(req, null) });
  });

  const signedIn = (req: Request): User => {
    const user = whoAsks(req);
    if (!user) throw new HttpError(401, 'Your session has ended. Sign in again.');
    return user;
  };
  api.post('/practice', (req, res) => {
    const person = String(req.body.person ?? '');
    if (!Object.hasOwn(PRACTICE, person)) throw new HttpError(404, 'Page not found');
    res.json({ token: rooms!.start(signedIn(req), person as PracticePerson) });
  });
  api.delete('/practice', (req, res) => {
    rooms!.stop(practiceToken(req), signedIn(req));
    res.json({ ok: true });
  });
  api.get('/events', (req, res) => {
    const user = signedIn(req);
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    res.write(': connected\n\n');
    addLiveClient(user.id, res);
    const keep = setInterval(() => { try { res.write(': ping\n\n'); } catch { clearInterval(keep); } }, 25_000);
    req.on('close', () => clearInterval(keep));
  });
  api.post('/password', (req, res) => {
    const user = signedIn(req);
    const stored = one(db, 'SELECT password_hash FROM users WHERE id = ?', user.id)!.password_hash;
    if (!checkPassword(String(req.body.current ?? ''), stored)) throw new HttpError(400, 'Your current password is not correct');
    update(db, 'users', user.id, { password_hash: hashPassword(newPassword(req.body.password)) });
    log(db, user.id, 'Changed their password');
    res.json({ ok: true });
  });
  // The company logo from this address. A browser may not put a picture from another website into a PDF.
  let kept: { from: string; type: string; body: Buffer } | null = null;
  api.get('/logo', async (req, res) => {
    signedIn(req);
    const { logo } = getSettings(db);
    if (kept?.from !== logo) {
      kept = null;
      const answer = logo.startsWith('https://') ? await fetch(logo, { redirect: 'error', signal: AbortSignal.timeout(8000) }).catch(() => null) : null;
      const type = answer?.headers.get('content-type')?.split(';')[0] ?? '';
      if (!answer?.ok || !/^image\/(png|jpeg|webp)$/.test(type) || Number(answer.headers.get('content-length')) > 3_000_000) throw new HttpError(404, 'Page not found');
      kept = { from: logo, type, body: Buffer.from(await answer.arrayBuffer()) };
    }
    res.set({ 'Content-Type': kept!.type, 'Cache-Control': 'no-cache' }).send(kept!.body);
  });
  api.get('/backup', (req, res, next) => {
    const user = signedIn(req);
    if (!can(user.role, 'admin')) throw new HttpError(403, 'Your account cannot do this');
    const file = join(tmpdir(), `glamour-${randomBytes(8).toString('hex')}.db`);
    db.prepare('VACUUM INTO ?').run(file);
    log(db, user.id, 'Downloaded a backup');
    res.download(file, `glamour-backup-${now().slice(0, 10)}.db`, (error) => {
      rmSync(file, { force: true });
      if (error && !res.headersSent) next(error);
    });
  });

  // Every business route: check who is asking, then run it. Changes are saved completely or not at all.
  const route: Route = (method, path, permission, handler) => {
    api[method](path, (req: Request, res: Response) => {
      const user = signedIn(req);
      if (!can(user.role, permission)) throw new HttpError(403, 'Your account cannot do this');
      const id = req.params.id === undefined ? 0 : Number(req.params.id);
      if (!Number.isInteger(id)) throw new HttpError(404, 'Page not found');
      const context = { db, user, id, body: req.body ?? {}, query: req.query };
      const result = method === 'get' ? handler(context) : transaction(db, () => handler(context));
      if (method !== 'get') emitLive({ type: 'change', topic: path.split('/')[1] });
      res.json(result);
    });
  };
  customerRoutes(route);
  opportunityRoutes(route);
  proformaRoutes(route);
  jobRoutes(route);
  designRoutes(route);
  designFiles(api, db, options.files ?? join(tmpdir(), 'glamour-designs'), signedIn);
  stockRoutes(route);
  shortageRoutes(route);
  purchaseRoutes(route);
  moneyRoutes(route);
  adminRoutes(route);
  teamRoutes(route);
  closingRoutes(route);
  countRoutes(route);
  telegramRoutes(route, api, db, signedIn, options.demo || options.practice ? sampleLine(db) : options.telegram);

  api.use(() => { throw new HttpError(404, 'Page not found'); });
  api.use((error: any, _req: Request, res: Response, _next: unknown) => {
    if (error instanceof HttpError) return res.status(error.status).json({ error: error.message, ...error.details });
    if (error?.type === 'entity.too.large') return res.status(413).json({ error: 'This file is too large' });
    if (error?.type === 'entity.parse.failed') return res.status(400).json({ error: 'This request was blocked' });
    console.error(error);
    res.status(500).json({ error: 'Something went wrong on the server. Nothing was saved.' });
  });
  return app;
}
