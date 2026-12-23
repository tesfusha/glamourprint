import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { all, one, run, type Db } from './db.ts';
import { HttpError, type User } from './http.ts';

const SESSION_DAYS = 7;
const MAX_FAILURES = 8;
const WINDOW_MS = 15 * 60_000;

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(password, salt, 64).toString('hex')}`;
}
export function checkPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  const expected = Buffer.from(hash, 'hex');
  return timingSafeEqual(scryptSync(password, Buffer.from(salt, 'hex'), expected.length), expected);
}
export function newPassword(value: unknown): string {
  if (typeof value !== 'string' || value.length < 8 || value.length > 200) throw new HttpError(400, 'Use a password of at least 8 characters');
  return value;
}

const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
export function startSession(db: Db, userId: number): string {
  const token = randomBytes(32).toString('base64url');
  run(db, 'DELETE FROM sessions WHERE expires_at < ?', new Date().toISOString());
  run(db, 'INSERT INTO sessions VALUES (?, ?, ?)', tokenHash(token), userId, new Date(Date.now() + SESSION_DAYS * 86400000).toISOString());
  return token;
}
export const endSession = (db: Db, token: string) => run(db, 'DELETE FROM sessions WHERE token_hash = ?', tokenHash(token));
export function sessionUser(db: Db, token: string | undefined): User | undefined {
  if (!token) return undefined;
  return one(db, `SELECT u.id, u.name, u.username, u.role FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`, tokenHash(token), new Date().toISOString()) as User | undefined;
}

const DUMMY_HASH = hashPassword(randomBytes(12).toString('hex'));
/** Slows password guessing: 8 wrong tries per username and address, then a 15-minute pause. */
export function createLogin(db: Db) {
  const failures = new Map<string, { count: number; until: number }>();
  return (username: string, password: string, address: string): User => {
    const key = `${username.toLowerCase()}|${address}`;
    const record = failures.get(key);
    if (record && record.until < Date.now()) failures.delete(key);
    else if (record && record.count >= MAX_FAILURES) throw new HttpError(429, 'Too many wrong passwords. Wait 15 minutes and try again.');
    const user = one(db, 'SELECT id, name, username, role, password_hash FROM users WHERE username = ? AND active = 1', username);
    const matches = checkPassword(password, user?.password_hash ?? DUMMY_HASH);
    if (!user || !matches) {
      if (failures.size > 5000) failures.clear();
      failures.set(key, { count: (failures.get(key)?.count ?? 0) + 1, until: Date.now() + WINDOW_MS });
      throw new HttpError(401, 'That username and password do not match');
    }
    failures.delete(key);
    return { id: user.id, name: user.name, username: user.username, role: user.role };
  };
}
export const hasUsers = (db: Db) => all(db, 'SELECT 1 FROM users LIMIT 1').length > 0;
