// Who hears about a change. Teams follow sections; some notices also go straight to a person who has to act.
import { can, NOTICES, type Notice, type Permission, type Role, type Section } from '../shared/domain.ts';
import { all, insert, now, run, type Db, type Row } from './db.ts';
import type { User } from './http.ts';
import { emitLive } from './live.ts';

const KEEP_DAYS = 90;

export interface About {
  title?: string;
  link: string;
  /** Free text shown under the title, such as a reason or a quantity. */
  detail?: string;
  vars?: Row;
  /** People this is meant for, whatever their team follows. */
  to?: (number | null | undefined)[];
  /** Everyone who may do this is meant personally, such as approving. */
  ask?: Permission;
  /** Leave the followers out. */
  only?: boolean;
  /** People who already heard about this another way. */
  skip?: number[];
  /** It cannot wait. Only for the people it is meant for. */
  urgent?: boolean;
  section?: Section;
  needs?: Permission;
}

/** Writes one notification per person. The person who made the change hears nothing. */
export function notify(db: Db, user: User, notice: Notice, about: About) {
  const [defaultSection, defaultNeeds, template] = NOTICES[notice];
  const section = about.section ?? defaultSection;
  const needs = about.needs ?? defaultNeeds;
  const at = now();
  run(db, 'DELETE FROM notifications WHERE created_at < ?', new Date(Date.now() - KEEP_DAYS * 86400000).toISOString());
  const people = all(db, 'SELECT u.id, u.role, t.sections FROM users u LEFT JOIN teams t ON t.id = u.team_id WHERE u.active = 1 AND u.id <> ?', user.id);
  const directUsers: number[] = [];
  const passiveUsers: number[] = [];
  for (const person of people) {
    const role = person.role as Role;
    if (!can(role, needs) || about.skip?.includes(person.id)) continue;
    const direct = about.to?.includes(person.id) || (about.ask && can(role, about.ask));
    if (!direct && (about.only || !(JSON.parse(person.sections ?? '[]') as string[]).includes(section))) continue;
    const vars = { ...about.vars, ...(about.title === undefined ? {} : { title: about.title }) };
    insert(db, 'notifications', {
      user_id: person.id, section, notice, vars: JSON.stringify(vars),
      detail: (about.detail ?? '').slice(0, 300), link: about.link, direct: direct ? 1 : 0, urgent: direct && about.urgent ? 1 : 0, actor_id: user.id || null, created_at: at,
    });
    (direct ? directUsers : passiveUsers).push(person.id);
  }
  const vars = { ...about.vars, ...(about.title === undefined ? {} : { title: about.title }) };
  if (directUsers.length) emitLive({ type: 'notice', link: about.link, toast: template, vars }, directUsers);
  if (passiveUsers.length) emitLive({ type: 'change', link: about.link }, passiveUsers);
}

const plain = (text: string) => text.toLowerCase();
/** People named with @ in a note: "@Meron", "@meron" or a whole team, such as "@Finance". Longer names win. */
export function mentioned(db: Db, note: string): number[] {
  if (!note.includes('@')) return [];
  const users = all(db, 'SELECT id, name, username, team_id FROM users WHERE active = 1');
  const names = new Map<string, number[]>();
  const add = (name: string, ids: number[]) => names.set(plain(name), [...(names.get(plain(name)) ?? []), ...ids]);
  for (const user of users) for (const name of new Set([plain(user.name), plain(user.username)])) add(name, [user.id]);
  for (const team of all(db, 'SELECT id, name FROM teams')) add(team.name, users.filter((user) => user.team_id === team.id).map((user) => user.id));
  const longest = [...names.keys()].sort((a, b) => b.length - a.length);
  const text = plain(note);
  const ids = new Set<number>();
  for (let at = text.indexOf('@'); at >= 0; at = text.indexOf('@', at + 1)) {
    // An email address is not a mention.
    if (at > 0 && /[\p{L}\p{N}._-]/u.test(text[at - 1])) continue;
    const name = longest.find((key) => text.startsWith(key, at + 1) && !/[\p{L}\p{N}]/u.test(text[at + 1 + key.length] ?? ''));
    if (name) for (const id of names.get(name)!) ids.add(id);
  }
  return [...ids];
}
