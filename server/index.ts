import express from 'express';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from './app.ts';
import { hasUsers } from './auth.ts';
import { openDb, type Db } from './db.ts';
import { seedDemo } from './demo.ts';
import { remind } from './telegram.ts';
import { telegramAccount } from './telegram-client.ts';
import { todayInAddis } from '../shared/domain.ts';

const flag = (name: string) => process.argv.includes(`--${name}`);
const value = (name: string) => process.argv[process.argv.indexOf(`--${name}`) + 1];
const demo = flag('demo');
const dev = flag('dev');
const port = Number(flag('port') ? value('port') : process.env.PORT || 4300);
const host = process.env.HOST || (flag('lan') ? '0.0.0.0' : '127.0.0.1');
const root = resolve(import.meta.dirname, '..');
const dataDir = resolve(process.env.DATA_DIR || join(root, 'data'));

// The demo has its own file and starts fresh each time. It never touches the real database.
const file = join(dataDir, demo ? 'demo.db' : 'glamour.db');
const files = join(dataDir, demo ? 'demo-designs' : 'designs');
if (demo) rmSync(files, { recursive: true, force: true });
if (demo) for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true });
const db = openDb(file);
if (demo) seedDemo(db);

/** One backup per day, keeping the latest 30. */
function dailyBackup(database: Db) {
  const folder = join(dataDir, 'backups');
  mkdirSync(folder, { recursive: true });
  const target = join(folder, `glamour-${todayInAddis()}.db`);
  if (!existsSync(target)) {
    rmSync(`${target}.part`, { force: true });
    database.prepare('VACUUM INTO ?').run(`${target}.part`);
    renameSync(`${target}.part`, target);
  }
  for (const old of readdirSync(folder).filter((name) => /^glamour-\d{4}-\d{2}-\d{2}\.db$/.test(name)).sort().slice(0, -30)) rmSync(join(folder, old));
}
if (!demo) {
  const attempt = () => { try { dailyBackup(db); } catch (error) { console.error('Backup failed:', error); } };
  if (hasUsers(db)) attempt();
  setInterval(attempt, 3600_000).unref();
}

const setupCode = randomBytes(4).toString('hex');
// The demo has no passwords, so it never touches a real Telegram account.
const telegram = demo ? undefined : telegramAccount(db, join(dataDir, 'telegram.key'));
const app = createApp(db, { demo, setupCode, files, telegram });
telegram?.start();
setInterval(() => { try { remind(db); } catch (error) { console.error('Telegram reminder failed:', error); } }, 60_000).unref();
if (dev) {
  const { createServer } = await import('vite');
  const vite = await createServer({ root, server: { middlewareMode: true }, appType: 'spa' });
  app.use(vite.middlewares);
} else {
  const dist = join(root, 'dist');
  if (!existsSync(join(dist, 'index.html'))) {
    console.error('The app is not built yet. Run "npm run build" first.');
    process.exit(1);
  }
  app.use((_req, res, next) => {
    res.set('Content-Security-Policy', "default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    next();
  });
  app.use('/assets', express.static(join(dist, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }));
  app.use(express.static(dist, { index: false }));
  app.use((_req, res) => { res.set('Cache-Control', 'no-cache').sendFile(join(dist, 'index.html')); });
}

app.listen(port, host, (error) => {
  if (error) { console.error(error.message); process.exit(1); }
  console.log(`Glamour ERP${demo ? ' (sample data)' : ''} is running at http://localhost:${port}`);
  if (host === '0.0.0.0') {
    for (const address of Object.values(networkInterfaces()).flat()) {
      if (address?.family === 'IPv4' && !address.internal) console.log(`  On other devices in the office: http://${address.address}:${port}`);
    }
  }
  if (!hasUsers(db) && host !== '127.0.0.1') console.log(`  Setup code for the first account: ${setupCode}`);
});
