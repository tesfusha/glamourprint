import { useRef, useState, type FormEvent } from 'react';
import { AtSign } from '../icons.ts';
import { can, formatTime, TOPICS, type Topic } from '../../shared/domain.ts';
import { lang, t } from '../i18n.ts';
import { send, session, toast, useApi, type Row } from '../lib.tsx';
import { Button, Empty, intoView, Panel, Urgent } from '../ui.tsx';

const useNames = () => {
  const { data } = useApi('/people');
  return { people: (data?.rows ?? []) as Row[], teams: (data?.teams ?? []) as Row[] };
};
/** A note with the people and teams named in it standing out. */
export function NoteText({ children }: { children: string }) {
  const { people, teams } = useNames();
  const names = [...people, ...teams].map((row) => row.name as string).sort((a, b) => b.length - a.length).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!names.length || !children.includes('@')) return <p className="prose">{children}</p>;
  const parts = children.split(new RegExp(`(@(?:${names.join('|')})(?![\\p{L}\\p{N}]))`, 'giu'));
  return <p className="prose">{parts.map((part, index) => (index % 2 ? <span key={index} className="mention">{part}</span> : part))}</p>;
}

/** Type @ to name a colleague or a whole team; they get a notification. Only people who can open the page are offered. */
export function NoteForm({ topic, id }: { topic: Topic; id: number }) {
  const { people, teams } = useNames();
  const [note, setNote] = useState('');
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const [urgent, setUrgent] = useState(false);
  const names = note.includes('@');
  const box = useRef<HTMLTextAreaElement>(null);
  const me = session().user!.id;
  const able = people.filter((person) => can(person.role, TOPICS[topic].needs));
  const choices = [
    ...able.filter((person) => person.id !== me).map((person) => ({ key: `p${person.id}`, name: person.name as string, sub: '' })),
    ...teams.filter((team) => able.some((person) => person.team_id === team.id && person.id !== me)).map((team) => ({ key: `t${team.id}`, name: team.name as string, sub: t('Whole team') })),
  ];
  const typed = (query ?? '').toLowerCase();
  const shown = query === null ? [] : choices.filter(({ name }) => name.toLowerCase().startsWith(typed) || name.toLowerCase().split(/\s+/).some((word) => word.startsWith(typed)));
  // The name being typed runs from the last @ to the cursor.
  const look = () => { const { value, selectionStart } = box.current!; const match = /(?:^|[\s(])@([^@\n]{0,40})$/.exec(value.slice(0, selectionStart)); setQuery(match ? match[1] : null); setActive(0); };
  function put(text: string, from: number, to: number) {
    const next = note.slice(0, from) + text + note.slice(to);
    setNote(next);
    requestAnimationFrame(() => { box.current!.focus(); box.current!.setSelectionRange(from + text.length, from + text.length); look(); });
  }
  const pick = (name: string) => { const end = box.current!.selectionStart; put(`@${name} `, end - (query ?? '').length - 1, end); };
  const start = () => { const at = box.current!.selectionStart; put(at && !/\s/.test(note[at - 1]) ? ' @' : '@', at, at); };
  async function save(event?: FormEvent) {
    event?.preventDefault();
    if (!note.trim() || busy) return;
    setBusy(true);
    try {
      const { missed } = await send('POST', '/comments', { topic, id, note, urgent: urgent && names });
      setNote(''); setUrgent(false);
      if (missed.length) toast(t('{names} cannot open this page, so they were not told', { names: missed.join(', ') }));
    } catch (problem) { toast((problem as Error).message); } finally { setBusy(false); }
  }
  const list = `mentions-${topic}`;
  return (
    <form className="note-form" onSubmit={save}>
      <div className="combo">
        <textarea ref={box} rows={2} role="combobox" aria-expanded={shown.length > 0} aria-controls={list} aria-autocomplete="list" aria-activedescendant={shown.length ? `${list}-${active}` : undefined}
          aria-label={t('Add a note')} placeholder={t('Write a note. Type @ to tell someone.')} value={note}
          onChange={(event) => { setNote(event.target.value); look(); }} onClick={look} onBlur={() => setQuery(null)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); save(); return; }
            if (!shown.length) return;
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setActive((active + (event.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length); }
            else if ((event.key === 'Enter' || event.key === 'Tab') && !event.nativeEvent.isComposing) { event.preventDefault(); pick(shown[active].name); }
            else if (event.key === 'Escape') { event.preventDefault(); setQuery(null); }
          }} />
        {shown.length > 0 && <ul ref={intoView} role="listbox" id={list} aria-label={t('People and teams')} onMouseDown={(event) => event.preventDefault()}>
          {shown.map((choice, index) => <li key={choice.key} id={`${list}-${index}`} role="option" aria-selected={index === active} onMouseEnter={() => setActive(index)} onClick={() => pick(choice.name)}><span>{choice.name}{choice.sub && <span className="sub">{choice.sub}</span>}</span></li>)}</ul>}
      </div>
      <div className="actions"><Button kind="quiet" icon={AtSign} onMouseDown={(event) => event.preventDefault()} onClick={start}>{t('Mention')}</Button>{names && <label className="check urgent-check"><input type="checkbox" checked={urgent} onChange={(event) => setUrgent(event.target.checked)} />{t('Urgent')}</label>}<Button type="submit" disabled={busy || !note.trim()}>{t('Add note')}</Button></div>
    </form>
  );
}

export function NotesPanel({ topic, id }: { topic: Exclude<Topic, 'job'>; id: number }) {
  const { data } = useApi(`/comments?topic=${topic}&id=${id}`);
  return (
    <Panel title={t('Notes')} className="no-print"><NoteForm topic={topic} id={id} />
      {data && (data.rows.length ? <ul className="timeline">{data.rows.map((row: Row) => <li key={row.id}>{row.urgent ? <Urgent /> : null}<NoteText>{row.note}</NoteText><p className="small muted">{row.user_name} · {formatTime(row.created_at, lang())}</p></li>)}</ul> : <Empty>{t('No notes yet')}</Empty>)}</Panel>
  );
}
