import express, { type Request, type Response, type Router } from 'express';
import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { can, DESIGN_FILE_MB, usesMaterial } from '../../shared/domain.ts';
import { all, insert, log, now, one, run, transaction, type Db, type Row } from '../db.ts';
import { bad, found, HttpError, text, type Route, type User } from '../http.ts';
import { emitLive } from '../live.ts';

/** Shown in the browser. Anything else is only downloaded, so a file can never run as a page of this system. */
const SHOWN: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.pdf': 'application/pdf' };

export const designsOf = (db: Db, jobId: number) => all(db, `SELECT d.id, d.kind, d.name, d.url, d.size, d.note, d.retired, d.created_at, u.name AS user_name
  FROM designs d LEFT JOIN users u ON u.id = d.user_id WHERE d.job_id = ? ORDER BY d.id DESC`, jobId);
export const hasDesign = (db: Db, jobId: number) => Boolean(one(db, 'SELECT 1 FROM designs WHERE job_id = ? AND retired = 0', jobId));
/** The customer wants something else, so the next design has to be a new one. The old ones stay to look at. */
export const retireDesigns = (db: Db, jobId: number) => run(db, 'UPDATE designs SET retired = 1 WHERE job_id = ?', jobId);

function openJob(db: Db, id: number): Row {
  const job = found(one(db, 'SELECT * FROM jobs WHERE id = ?', id), 'This job');
  if (job.cancelled_at) bad('This job is cancelled. Restore it first.');
  // What is being printed is what the customer approved.
  if (usesMaterial(job.stage)) bad('The customer approved the design already. Move the job back to Design to change it.');
  return job;
}
function save(db: Db, user: User, job: Row, design: Row) {
  const at = now();
  const id = insert(db, 'designs', { ...design, job_id: job.id, user_id: user.id, created_at: at });
  insert(db, 'job_events', { job_id: job.id, note: `Design added: ${design.name}${design.note ? `. ${design.note}` : ''}`, user_id: user.id, created_at: at });
  run(db, 'INSERT OR IGNORE INTO job_watchers (job_id, user_id) VALUES (?, ?)', job.id, user.id);
  log(db, user.id, `Added a design to job ${job.number}: ${design.name}`, `/jobs/${job.id}`);
  return { id };
}

export function designRoutes(route: Route) {
  route('post', '/jobs/:id/designs', 'jobs.move', ({ db, user, body, id }) => {
    const job = openJob(db, id);
    const url = text(body, 'url', 'Design link', { required: true, max: 1000 });
    if (!/^https?:\/\/[^\s/]+\S*$/i.test(url)) bad('Paste the whole link, starting with https://');
    return save(db, user, job, { kind: 'link', name: url, url, note: text(body, 'note', 'Note', { max: 500 }) });
  });
}

/** Files travel as they are, not as JSON, and are kept beside the database so that it stays small. */
export function designFiles(api: Router, db: Db, folder: string, signedIn: (req: Request) => User) {
  const allowed = (req: Request, permission: 'jobs.move' | 'jobs.view') => {
    const user = signedIn(req);
    if (!can(user.role, permission)) throw new HttpError(403, 'Your account cannot do this');
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(404, 'Page not found');
    return { user, id };
  };
  // Who is asking comes first, so nobody else can fill the memory with uploads.
  api.post('/jobs/:id/designs/file', (req, _res, next) => { const { id } = allowed(req, 'jobs.move'); openJob(db, id); next(); },
    express.raw({ type: 'application/octet-stream', limit: `${DESIGN_FILE_MB}mb` }), (req: Request, res: Response) => {
      const { user, id } = allowed(req, 'jobs.move');
      const name = text(req.query as Row, 'name', 'File name', { required: true, max: 200 }).replace(/[\\/\x00-\x1f]/g, '_');
      const note = text(req.query as Row, 'note', 'Note', { max: 500 });
      if (!Buffer.isBuffer(req.body) || !req.body.length) bad('This file is empty');
      const stored = `${id}-${randomBytes(12).toString('hex')}`;
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, stored), req.body);
      try {
        const result = transaction(db, () => save(db, user, openJob(db, id), { kind: 'file', name, stored, size: req.body.length, note }));
        emitLive({ type: 'change', topic: 'jobs' });
        res.json(result);
      } catch (error) {
        rmSync(join(folder, stored), { force: true });
        throw error;
      }
    });
  api.get('/designs/:id/file', (req: Request, res: Response) => {
    const { id } = allowed(req, 'jobs.view');
    const design = found(one(db, "SELECT name, stored FROM designs WHERE id = ? AND kind = 'file'", id), 'This file');
    const file = join(folder, design.stored);
    if (!existsSync(file)) throw new HttpError(404, '{what} was not found. It may have been removed.', { vars: { what: 'This file' } });
    const type = SHOWN[extname(design.name).toLowerCase()];
    res.set({
      'Content-Type': type ?? 'application/octet-stream', 'Content-Length': String(statSync(file).size),
      'Content-Disposition': `${type ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(design.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
    });
    createReadStream(file).pipe(res);
  });
}
