// Practice rooms: a throwaway system with sample records for each browser tab in which somebody is practising.
// Nothing done in a room can reach the real records: it has its own database in memory, its own files and its own live updates.
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Express, Request } from 'express';
import { mayPractise, type PracticePerson } from '../shared/domain.ts';
import { getSettings, one, openDb, run, saveSettings, type Db } from './db.ts';
import { seedDemo } from './demo.ts';
import { HttpError, type User } from './http.ts';
import { liveRoom } from './live.ts';

interface Room { app: Express; db: Db; owner: number; files: string; used: number }
const IDLE = 2 * 3600_000;
const MOST = 20;
/** Some share one account, on two computers. */
const EACH = 3;

export const practiceToken = (req: Request) => String(req.headers['x-practice'] ?? req.query.practice ?? '');

export function practiceRooms(real: Db, open: (db: Db, options: { practice: { user: number; person: PracticePerson }; files: string }) => Express) {
  const rooms = new Map<string, Room>();
  const close = (token: string) => {
    const room = rooms.get(token);
    if (!room) return;
    rooms.delete(token);
    room.db.close();
    rmSync(room.files, { recursive: true, force: true });
  };
  const tidy = () => { for (const [token, room] of rooms) if (Date.now() - room.used > IDLE) close(token); };
  setInterval(tidy, 600_000).unref();
  return {
    start(user: User, person: PracticePerson) {
      if (!mayPractise(user.role, person)) throw new HttpError(403, 'Your account cannot do this');
      // The oldest closes first, so one account never fills the memory.
      const own = [...rooms].filter(([, room]) => room.owner === user.id).map(([token]) => token);
      own.slice(0, Math.max(own.length - EACH + 1, 0)).forEach(close);
      tidy();
      if (rooms.size >= MOST) throw new HttpError(503, 'Too many people are practising now. Try again later.');
      const token = randomBytes(24).toString('hex');
      const files = join(tmpdir(), `glamour-practice-${token}`);
      const db = openDb(':memory:');
      const { company_name, logo } = getSettings(real);
      // Inside its own room, so that filling in the samples tells nobody outside.
      const app = liveRoom.run(token, () => {
        seedDemo(db);
        // The sample count waits for the manager, and a stock keeper could not start another one before that.
        if (person === 'bekele') run(db, "UPDATE stock_counts SET status = 'approved' WHERE status = 'submitted'");
        saveSettings(db, { ...getSettings(db), company_name, logo });
        return open(db, { files, practice: { user: one(db, 'SELECT id FROM users WHERE username = ?', person)!.id as number, person } });
      });
      rooms.set(token, { app, db, owner: user.id, files, used: Date.now() });
      return token;
    },
    find(token: string, user: User) {
      const room = rooms.get(token);
      if (!room || room.owner !== user.id) throw new HttpError(410, 'This practice has ended. Start it again.');
      room.used = Date.now();
      return room.app;
    },
    stop(token: string, user: User) { if (rooms.get(token)?.owner === user.id) close(token); },
  };
}
