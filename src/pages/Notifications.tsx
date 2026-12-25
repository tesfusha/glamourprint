import { useEffect, useRef, useState } from 'react';
import { AtSign, Check, ChevronDown, CheckCheck } from '../icons.ts';
import { Avatar } from '@/components/base/avatar/avatar';
import { formatTime, NOTICES, ROLES, SECTIONS, type Notice, type Role, type Section } from '../../shared/domain.ts';
import { lang, t } from '../i18n.ts';
import { Link, navigate, send, toast, useApi, type Row } from '../lib.tsx';
import { ActionButton, Button, Empty, Loading, Page, Panel, remember, remembered, Tabs, Urgent, Few, usePages } from '../ui.tsx';

/** The sentence for one notification. Only names of stages are translated; titles stay as people typed them. */
export function noticeText(row: Row) {
  const vars = { ...row.vars, ...(row.vars.stage ? { stage: t(row.vars.stage) } : {}) };
  return t(NOTICES[row.notice as Notice]?.[2] ?? row.notice, vars);
}

/** Checks for news every 20 seconds, says so when something is meant for this person, and marks a page's news as read once it is open. */
export function useNews(path: string, userId?: number): number {
  const { data } = useApi('/notifications/new', 20_000);
  const last = useRef<number | null>(null);
  const clearing = useRef('');
  useEffect(() => { last.current = null; clearing.current = ''; }, [userId]);
  useEffect(() => {
    if (!data) return;
    const id = data.latest?.id ?? 0;
    if (last.current !== null && id > last.current && data.latest.link !== path) {
      toast(noticeText(data.latest), { link: data.latest.link || undefined, kind: 'notice' });
    }
    last.current = Math.max(last.current ?? 0, id);
    if (data.links.includes(path) && clearing.current !== path && !document.hidden) {
      clearing.current = path;
      send('POST', '/notifications/read', { link: path }).catch(() => {}).finally(() => { clearing.current = ''; });
    }
  }, [data, path]);
  return data?.count ?? 0;
}

export function AvatarStack({ people }: { people: { id: number; name: string; role?: string }[] }) {
  if (!people.length) return null;
  const shown = people.slice(0, 4);
  const extra = people.length - shown.length;
  const names = people.map((person) => person.name).join(', ');
  return (
    <span className="notice-people" title={`${t('Mentioned')}: ${names}`}>
      <span className="avatar-stack" aria-hidden>
        {shown.map((person) => (
          <span key={person.id} className="stack-av" title={`${person.name}${person.role ? ` (${t(ROLES[person.role as Role])})` : ''}`}>
            <Avatar size="sm" initials={[...person.name.trim()][0]?.toUpperCase()} />
          </span>
        ))}
        {extra > 0 && <span className="stack-more">+{extra}</span>}
      </span>
      <span className="notice-names">{shown.map((person) => person.name).join(', ')}{extra > 0 ? ` +${extra}` : ''}</span>
    </span>
  );
}

export function NoticeRow({ row }: { row: Row }) {
  const note = row.notice === 'mention' || row.notice === 'comment';
  const people = (row.people ?? []) as { id: number; name: string; role?: string }[];
  return (
    <li className={row.read_at ? 'notice-row' : 'notice-row unread'}>
      <div className="notice-main">
        {row.link ? <Link to={row.link} className="notice-title">{noticeText(row)}</Link> : <strong className="notice-title">{noticeText(row)}</strong>}
        {row.urgent ? <> <Urgent /></> : null}
        {!row.read_at && <span className="sr-only"> ({t('New')})</span>}
        {note && row.detail && <span className="sub">{row.detail}</span>}
        <span className="sub notice-meta">
          {note ? row.actor : [row.detail, row.actor].filter(Boolean).join(' · ')}
          {row.notice === 'mention' ? <> · <AtSign size={13} aria-hidden /> {t('Mention')}</> : null}
          {' · '}{formatTime(row.created_at, lang())}
        </span>
        {people.length > 0 && <AvatarStack people={people} />}
      </div>
      <div className="notice-action">
        {!row.read_at && (
          <button type="button" className="icon-button notice-read" aria-label={t('Mark as read')} title={t('Mark as read')}
            onClick={() => { send('POST', '/notifications/read', { id: row.id }).catch((error) => toast((error as Error).message)); }}>
            <Check size={16} aria-hidden />
          </button>
        )}
        {row.link && <Button className="notice-view" onClick={() => navigate(row.link)}>{t('View')}</Button>}
      </div>
    </li>
  );
}

export function NotificationsPage() {
  const [show, setShow] = useState(() => remembered('glamour-news', 'me'));
  const [closed, setClosed] = useState<string[]>(() => remembered('glamour-news-closed', []));
  const { data, error } = useApi(`/notifications?show=${show}`);
  const choose = (value: string) => { setShow(value); remember('glamour-news', value); };
  const toggle = (key: string) => { const next = closed.includes(key) ? closed.filter((other) => other !== key) : [...closed, key]; setClosed(next); remember('glamour-news-closed', next); };
  const list = usePages<Row>(show === 'me' ? data?.rows ?? [] : [], show);
  const total = data ? Object.values(data.unread as Record<string, number>).reduce((sum, n) => sum + n, 0) : 0;
  const rows: Row[] = data?.rows ?? [];
  const sections = (Object.keys(SECTIONS) as Section[]).map((key) => ({ key, rows: rows.filter((row) => row.section === key), unread: data?.unread[key] ?? 0 })).filter((section) => section.rows.length);
  const count = (n: number) => (n ? <> <span className="num">{n}</span></> : null);
  return (
    <Page title={t('Notifications')} actions={total > 0 && <ActionButton icon={CheckCheck} run={() => send('POST', '/notifications/read')}>{t('Mark all as read')}</ActionButton>}>
      <div className="toolbar"><Tabs label={t('Show')} value={show} onChange={choose} options={[['me', <>{t('For you')}{count(data?.direct ?? 0)}</>], ['all', <>{t('By section')}{count(total)}</>]]} />
        {data && <span className="muted">{data.team ? t('Your team: {team}', { team: t(data.team) }) : t('You are not in a team yet, so you only see what is meant for you')}</span>}</div>
      {!data ? <Loading error={error} /> : show === 'me' ? (
        <Panel>{rows.length ? <><ul className="rows">{list.shown.map((row) => <NoticeRow key={row.id} row={row} />)}</ul>{list.pager}</> : <Empty>{t('Nothing is waiting for you. Mentions, approvals and work assigned to you show here.')}</Empty>}</Panel>
      ) : sections.length ? <div className="stack">{sections.map((section) => {
        const open = !closed.includes(section.key);
        return (
          <section key={section.key} className="panel">
            <header className="panel-head"><h2><button type="button" className="fold" aria-expanded={open} onClick={() => toggle(section.key)}><ChevronDown size={18} aria-hidden /> {t(SECTIONS[section.key])}{section.unread > 0 && <span className="badge">{section.unread}</span>}</button></h2>
              {section.unread > 0 && <ActionButton kind="quiet" run={() => send('POST', '/notifications/read', { section: section.key })}>{t('Mark as read')}</ActionButton>}</header>
            {open && <Few rows={section.rows}>{(shown) => <ul className="rows">{shown.map((row) => <NoticeRow key={row.id} row={row} />)}</ul>}</Few>}
          </section>
        );
      })}</div> : <Panel><Empty>{t('No changes yet. Whatever your team follows shows here, section by section.')}</Empty></Panel>}
    </Page>
  );
}
