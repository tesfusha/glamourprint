import { can, SECTIONS, TOPICS, type Topic } from '../../shared/domain.ts';
import { all, insert, log, now, one, run, update, type Db, type Row } from '../db.ts';
import { bad, choice, found, HttpError, rowId, text, type Route, type User } from '../http.ts';
import { mentioned, notify } from '../notify.ts';

const TABLE: Record<Topic, { table: string; title: string }> = {
  job: { table: 'jobs', title: 'title' }, opportunity: { table: 'opportunities', title: 'title' }, proforma: { table: 'proformas', title: 'subject' },
  customer: { table: 'customers', title: 'name' }, purchase: { table: 'purchases', title: 'number' },
};
const TOPIC_KEYS = Object.keys(TOPICS) as Topic[];

/** Tells the people named with @, and the followers of the section, about a new note. Returns who was named but cannot open the page. */
export function announceNote(db: Db, user: User, topic: Topic, id: number, note: string, urgent = false, knows: number[] = []): string[] {
  const { section, needs, path } = TOPICS[topic];
  const { table, title } = TABLE[topic];
  const name = one(db, `SELECT ${title} AS title FROM ${table} WHERE id = ?`, id)!.title;
  const ids = mentioned(db, note);
  const named = all(db, 'SELECT id, name, role FROM users WHERE active = 1').filter((person) => person.id !== user.id && ids.includes(person.id));
  const able = named.filter((person) => can(person.role, needs));
  const told = able.map((person) => person.id as number).filter((person) => !knows.includes(person));
  const about = { title: name, link: `${path}/${id}`, detail: note, section, needs };
  if (topic === 'job') {
    run(db, 'INSERT OR IGNORE INTO job_watchers (job_id, user_id) VALUES (?, ?)', id, user.id);
    for (const userId of told) run(db, 'INSERT OR IGNORE INTO job_watchers (job_id, user_id) VALUES (?, ?)', id, userId);
  }
  if (told.length) notify(db, user, 'mention', { ...about, to: told, only: true, urgent });
  if (!knows.length) notify(db, user, 'comment', { ...about, skip: told });
  return named.filter((person) => !able.includes(person)).map((person) => person.name);
}

export function teamRoutes(route: Route) {
  // ---------------------------------------------------------------- Notifications
  const shown = (row: Row): Row => ({ ...row, vars: JSON.parse(row.vars) });
  route('get', '/notifications', 'jobs.view', ({ db, user, query }) => {
    const active = all(db, 'SELECT id, name, role FROM users WHERE active = 1');
    const byId = new Map(active.map((person) => [person.id as number, { id: person.id as number, name: person.name as string, role: person.role as string }]));
    const list = (where: string, ...args: unknown[]) => all(db, `SELECT n.*, u.name AS actor FROM notifications n LEFT JOIN users u ON u.id = n.actor_id WHERE n.user_id = ? AND ${where} ORDER BY n.id DESC LIMIT 60`, user.id, ...args).map(shown);
    const rawRows = query.show === 'me' ? list('n.direct = 1') : Object.keys(SECTIONS).flatMap((section) => list('n.section = ?', section));
    const jobIds = [...new Set(rawRows.map((row) => /^\/jobs\/(\d+)/.exec(String(row.link ?? ''))?.[1]).filter(Boolean).map(Number))];
    const oppIds = [...new Set(rawRows.map((row) => /^\/opportunities\/(\d+)/.exec(String(row.link ?? ''))?.[1]).filter(Boolean).map(Number))];
    const watchersByJob = new Map<number, { id: number; name: string; role: string }[]>();
    if (jobIds.length) {
      const marks = jobIds.map(() => '?').join(',');
      for (const watch of all(db, `SELECT w.job_id, u.id, u.name, u.role FROM job_watchers w JOIN users u ON u.id = w.user_id WHERE w.job_id IN (${marks}) AND u.active = 1 ORDER BY u.name`, ...jobIds)) {
        const current = watchersByJob.get(watch.job_id) ?? [];
        current.push({ id: watch.id, name: watch.name, role: watch.role });
        watchersByJob.set(watch.job_id, current);
      }
    }
    const detailsByOpp = new Map<number, string>();
    if (oppIds.length) {
      const marks = oppIds.map(() => '?').join(',');
      for (const opp of all(db, `SELECT id, details FROM opportunities WHERE id IN (${marks})`, ...oppIds)) {
        detailsByOpp.set(opp.id, String(opp.details ?? ''));
      }
    }
    const rows = rawRows.map((row) => {
      const map = new Map<number, { id: number; name: string; role: string }>();
      const link = String(row.link ?? '');
      const jobMatch = /^\/jobs\/(\d+)/.exec(link);
      if (jobMatch) for (const person of watchersByJob.get(Number(jobMatch[1])) ?? []) map.set(person.id, person);
      const oppMatch = /^\/opportunities\/(\d+)/.exec(link);
      const mentionText = [typeof row.detail === 'string' ? row.detail : '', oppMatch ? detailsByOpp.get(Number(oppMatch[1])) ?? '' : ''].join(' ');
      if (mentionText.includes('@')) {
        for (const id of mentioned(db, mentionText)) {
          const person = byId.get(id);
          if (person) map.set(person.id, person);
        }
      }
      if (!map.size && row.actor_id) {
        const actor = byId.get(row.actor_id);
        if (actor) map.set(actor.id, actor);
      }
      return { ...row, people: [...map.values()] };
    });
    return {
      // Each section has its own share, so a busy one never pushes the others out.
      rows,
      unread: Object.fromEntries(all(db, 'SELECT section, COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL GROUP BY section', user.id).map((row) => [row.section, row.n])),
      direct: one(db, 'SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND direct = 1 AND read_at IS NULL', user.id)!.n,
      team: one(db, 'SELECT t.name FROM users u JOIN teams t ON t.id = u.team_id WHERE u.id = ?', user.id)?.name ?? null,
    };
  });
  // Small enough to ask for often: the number on the bell, and which pages have news.
  route('get', '/notifications/new', 'jobs.view', ({ db, user }) => {
    const latest = one(db, 'SELECT * FROM notifications WHERE user_id = ? AND direct = 1 AND read_at IS NULL ORDER BY id DESC LIMIT 1', user.id);
    return {
      count: one(db, 'SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', user.id)!.n,
      links: all(db, 'SELECT DISTINCT link FROM notifications WHERE user_id = ? AND read_at IS NULL LIMIT 500', user.id).map((row) => row.link),
      latest: latest ? shown(latest) : null,
    };
  });
  route('post', '/notifications/read', 'jobs.view', ({ db, user, body }) => {
    if (body.id !== undefined) run(db, 'UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND id = ?', now(), user.id, rowId(body, 'id', 'notification'));
    else if (body.link) run(db, 'UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND link = ?', now(), user.id, String(body.link));
    else if (body.section) run(db, 'UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND section = ?', now(), user.id, String(body.section));
    else run(db, 'UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', now(), user.id);
    return { ok: true };
  });

  // ---------------------------------------------------------------- Notes with @mentions
  const topicOf = (db: Db, user: User, row: Row) => {
    const topic = choice(row, 'topic', 'page', TOPIC_KEYS);
    if (!can(user.role, TOPICS[topic].needs)) throw new HttpError(403, 'Your account cannot do this');
    const id = Number(row.id);
    found(one(db, `SELECT 1 FROM ${TABLE[topic].table} WHERE id = ?`, Number.isInteger(id) ? id : 0));
    return { topic, id };
  };
  route('get', '/comments', 'jobs.view', ({ db, user, query }) => {
    const { topic, id } = topicOf(db, user, query);
    return { rows: all(db, 'SELECT k.*, u.name AS user_name FROM comments k LEFT JOIN users u ON u.id = k.user_id WHERE k.topic = ? AND k.topic_id = ? ORDER BY k.id DESC LIMIT 300', topic, id) };
  });
  // A note is saved first, only for whoever wrote it, and sent after it was read once more.
  route('get', '/comments/draft', 'jobs.view', ({ db, user, query }) => {
    const { topic, id } = topicOf(db, user, query);
    return { note: one(db, 'SELECT note FROM note_drafts WHERE user_id = ? AND topic = ? AND topic_id = ?', user.id, topic, id)?.note ?? '' };
  });
  route('put', '/comments/draft', 'jobs.view', ({ db, user, body }) => {
    const { topic, id } = topicOf(db, user, body);
    const note = text(body, 'note', 'Note', { max: 1000 });
    run(db, 'DELETE FROM note_drafts WHERE user_id = ? AND topic = ? AND topic_id = ?', user.id, topic, id);
    if (note) insert(db, 'note_drafts', { user_id: user.id, topic, topic_id: id, note, created_at: now() });
    return { note };
  });
  route('post', '/comments', 'jobs.view', ({ db, user, body }) => {
    const { topic, id } = topicOf(db, user, body);
    const note = text(body, 'note', 'Note', { required: true, max: 1000 });
    const urgent = body.urgent ? 1 : 0;
    if (urgent && !mentioned(db, note).some((person) => person !== user.id)) bad('Name somebody with @ to send this as urgent');
    run(db, 'DELETE FROM note_drafts WHERE user_id = ? AND topic = ? AND topic_id = ?', user.id, topic, id);
    // Notes on a job belong to its history, beside the stage changes.
    const noteId = topic === 'job' ? insert(db, 'job_events', { job_id: id, note, urgent, user_id: user.id, created_at: now() }) : insert(db, 'comments', { topic, topic_id: id, note, urgent, user_id: user.id, created_at: now() });
    return { id: noteId, missed: announceNote(db, user, topic, id, note, Boolean(urgent)) };
  });

  // ---------------------------------------------------------------- Teams
  route('get', '/people', 'jobs.view', ({ db }) => ({
    rows: all(db, 'SELECT id, name, role, team_id FROM users WHERE active = 1 ORDER BY name'), teams: all(db, 'SELECT id, name FROM teams ORDER BY id'),
  }));
  route('get', '/teams', 'admin', ({ db }) => ({
    rows: all(db, 'SELECT * FROM teams ORDER BY id').map((team) => ({ ...team, sections: JSON.parse(team.sections), members: all(db, 'SELECT id, name, role FROM users WHERE team_id = ? AND active = 1 ORDER BY name', team.id) })),
    people: all(db, 'SELECT id, name, role, team_id FROM users WHERE active = 1 ORDER BY name'),
  }));
  function read(db: Db, body: Row, exceptId = 0) {
    const name = text(body, 'name', 'Team name', { required: true, max: 60 });
    if (/[@\n]/.test(name)) bad('Leave @ out of the team name');
    if (one(db, 'SELECT 1 FROM teams WHERE name = ? AND id <> ?', name, exceptId)) bad('There is already a team called {name}', { name });
    const chosen: unknown[] = Array.isArray(body.sections) ? body.sections : [];
    return { name, sections: JSON.stringify(Object.keys(SECTIONS).filter((key) => chosen.includes(key))) };
  }
  function setMembers(db: Db, id: number, body: Row) {
    if (!Array.isArray(body.members)) return;
    const members = body.members.map((member: unknown) => rowId({ member }, 'member', 'staff member'));
    for (const member of members) found(one(db, 'SELECT id FROM users WHERE id = ?', member), 'This staff member');
    run(db, 'UPDATE users SET team_id = NULL WHERE team_id = ? AND active = 1', id);
    for (const member of members) update(db, 'users', member, { team_id: id });
  }
  route('post', '/teams', 'admin', ({ db, user, body }) => {
    const values = read(db, body);
    const id = insert(db, 'teams', { ...values, created_at: now() });
    setMembers(db, id, body);
    log(db, user.id, `Added the team ${values.name}`, '/settings/teams');
    return { id };
  });
  route('put', '/teams/:id', 'admin', ({ db, user, body, id }) => {
    found(one(db, 'SELECT id FROM teams WHERE id = ?', id), 'This team');
    const values = read(db, body, id);
    update(db, 'teams', id, values);
    setMembers(db, id, body);
    log(db, user.id, `Edited the team ${values.name}`, '/settings/teams');
    return { id };
  });
  route('delete', '/teams/:id', 'admin', ({ db, user, id }) => {
    const team = found(one(db, 'SELECT name FROM teams WHERE id = ?', id), 'This team');
    if (one(db, 'SELECT 1 FROM users WHERE team_id = ? AND active = 1', id)) bad('Move the people in this team to another team first');
    run(db, 'UPDATE users SET team_id = NULL WHERE team_id = ?', id);
    run(db, 'DELETE FROM teams WHERE id = ?', id);
    log(db, user.id, `Deleted the team ${team.name}`, '/settings/teams');
    return { id };
  });
}
