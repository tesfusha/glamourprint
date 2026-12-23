import { useEffect, useRef, useState } from 'react';
import { AtSign, ChevronDown, CheckCheck } from 'lucide-react';
import { formatTime, NOTICES, SECTIONS, type Notice, type Section } from '../../shared/domain.ts';
import { lang, t } from '../i18n.ts';
import { Link, send, toast, useApi, type Row } from '../lib.tsx';
import { ActionButton, Empty, Loading, Page, Panel, remember, remembered, Tabs } from '../ui.tsx';

/** The sentence for one notification. Only names of stages are translated; titles stay as people typed them. */
export function noticeText(row: Row) {
  const vars = { ...row.vars, ...(row.vars.stage ? { stage: t(row.vars.stage) } : {}) };
  return t(NOTICES[row.notice as Notice]?.[2] ?? row.notice, vars);
}

/** Checks for news every 20 seconds, says so when something is meant for this person, and marks a page's news as read once it is open. */
export function useNews(path: string): number {
  const { data } = useApi('/notifications/new', 20_000);
  const last = useRef<number | null>(null);
  const clearing = useRef('');
  useEffect(() => {
    if (!data) return;
    const id = data.latest?.id ?? 0;
    if (last.current !== null && id > last.current && data.latest.link !== path) toast(noticeText(data.latest));
    last.current = Math.max(last.current ?? 0, id);
    if (data.links.includes(path) && clearing.current !== path && !document.hidden) {
      clearing.current = path;
      send('POST', '/notifications/read', { link: path }).catch(() => {}).finally(() => { clearing.current = ''; });
    }
  }, [data, path]);
  return data?.count ?? 0;
}

function NoticeRow({ row }: { row: Row }) {
  const note = row.notice === 'mention' || row.notice === 'comment';
  return (
    <li className={row.read_at ? 'notice-row' : 'notice-row unread'}>
      <div>{row.link ? <Link to={row.link}>{noticeText(row)}</Link> : <strong>{noticeText(row)}</strong>}{!row.read_at && <span className="sr-only"> ({t('New')})</span>}
        {note && <span className="sub">{row.detail}</span>}<span className="sub">{note ? row.actor : [row.detail, row.actor].filter(Boolean).join(' · ')}{row.notice === 'mention' ? <> · <AtSign size={14} aria-hidden /> {t('Mention')}</> : null}</span></div>
      <span className="side muted small">{formatTime(row.created_at, lang())}</span>
    </li>
  );
}

export function NotificationsPage() {
  const [show, setShow] = useState(() => remembered('glamour-news', 'me'));
  const [closed, setClosed] = useState<string[]>(() => remembered('glamour-news-closed', []));
  const { data, error } = useApi(`/notifications?show=${show}`);
  const choose = (value: string) => { setShow(value); remember('glamour-news', value); };
  const toggle = (key: string) => { const next = closed.includes(key) ? closed.filter((other) => other !== key) : [...closed, key]; setClosed(next); remember('glamour-news-closed', next); };
  const total = data ? Object.values(data.unread as Record<string, number>).reduce((sum, n) => sum + n, 0) : 0;
  const rows: Row[] = data?.rows ?? [];
  const sections = (Object.keys(SECTIONS) as Section[]).map((key) => ({ key, rows: rows.filter((row) => row.section === key), unread: data?.unread[key] ?? 0 })).filter((section) => section.rows.length);
  const count = (n: number) => (n ? <> <span className="num">{n}</span></> : null);
  return (
    <Page title={t('Notifications')} actions={total > 0 && <ActionButton icon={CheckCheck} run={() => send('POST', '/notifications/read')}>{t('Mark all as read')}</ActionButton>}>
      <div className="toolbar"><Tabs label={t('Show')} value={show} onChange={choose} options={[['me', <>{t('For you')}{count(data?.direct ?? 0)}</>], ['all', <>{t('By section')}{count(total)}</>]]} />
        {data && <span className="muted">{data.team ? t('Your team: {team}', { team: t(data.team) }) : t('You are not in a team yet, so you only see what is meant for you')}</span>}</div>
      {!data ? <Loading error={error} /> : show === 'me' ? (
        <Panel>{rows.length ? <ul className="rows">{rows.map((row) => <NoticeRow key={row.id} row={row} />)}</ul> : <Empty>{t('Nothing is waiting for you. Mentions, approvals and work assigned to you show here.')}</Empty>}</Panel>
      ) : sections.length ? <div className="stack">{sections.map((section) => {
        const open = !closed.includes(section.key);
        return (
          <section key={section.key} className="panel">
            <header className="panel-head"><h2><button type="button" className="fold" aria-expanded={open} onClick={() => toggle(section.key)}><ChevronDown size={18} aria-hidden /> {t(SECTIONS[section.key])}{section.unread > 0 && <span className="badge">{section.unread}</span>}</button></h2>
              {section.unread > 0 && <ActionButton kind="quiet" run={() => send('POST', '/notifications/read', { section: section.key })}>{t('Mark as read')}</ActionButton>}</header>
            {open && <ul className="rows">{section.rows.map((row) => <NoticeRow key={row.id} row={row} />)}</ul>}
          </section>
        );
      })}</div> : <Panel><Empty>{t('No changes yet. Whatever your team follows shows here, section by section.')}</Empty></Panel>}
    </Page>
  );
}
