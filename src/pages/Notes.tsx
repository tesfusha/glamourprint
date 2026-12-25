import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Save, Send } from '../icons.ts';
import { can, formatTime, ROLES, TOPICS, type Role, type Topic } from '../../shared/domain.ts';
import { lang, t } from '../i18n.ts';
import { send, session, toast, useApi, type Row } from '../lib.tsx';
import { Button, Empty, intoView, Panel, Urgent, useFew } from '../ui.tsx';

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

/** A text box in which @ offers colleagues and teams. Only people who can open the page are offered. */
export function MentionBox({ topic, value, onChange, onEnter, label, placeholder, rows = 3 }: { topic: Topic; value: string; onChange: (value: string) => void; onEnter?: () => void; label: string; placeholder?: string; rows?: number }) {
  const { people, teams } = useNames();
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLTextAreaElement>(null);
  const me = session().user!.id;
  const able = people.filter((person) => can(person.role, TOPICS[topic].needs));
  const choices = [
    ...able.filter((person) => person.id !== me).map((person) => ({ key: `p${person.id}`, name: person.name as string, sub: t(ROLES[person.role as Role]) })),
    ...teams.filter((team) => able.some((person) => person.team_id === team.id && person.id !== me)).map((team) => ({ key: `t${team.id}`, name: team.name as string, sub: t('Whole team') })),
  ];
  const typed = (query ?? '').toLowerCase();
  const shown = query === null ? [] : choices.filter(({ name }) => name.toLowerCase().startsWith(typed) || name.toLowerCase().split(/\s+/).some((word) => word.startsWith(typed)));
  // The name being typed runs from the last @ to the cursor.
  const look = () => { const { value: text, selectionStart } = box.current!; const match = /(?:^|[\s(])@([^@\n]{0,40})$/.exec(text.slice(0, selectionStart)); setQuery(match ? match[1] : null); setActive(0); };
  function put(text: string, from: number, to: number) {
    onChange(value.slice(0, from) + text + value.slice(to));
    requestAnimationFrame(() => { if (!box.current) return; box.current.focus(); box.current.setSelectionRange(from + text.length, from + text.length); look(); });
  }
  const pick = (name: string) => { const end = box.current!.selectionStart; put(`@${name} `, end - (query ?? '').length - 1, end); };
  const list = `mentions-${topic}`;
  return (
    <div className="combo">
      <textarea ref={box} rows={rows} role="combobox" aria-expanded={shown.length > 0} aria-controls={list} aria-autocomplete="list" aria-activedescendant={shown.length ? `${list}-${active}` : undefined}
        aria-label={label} placeholder={placeholder} maxLength={900} value={value}
        onChange={(event) => { onChange(event.target.value); look(); }} onClick={look} onBlur={() => setQuery(null)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && onEnter) { event.preventDefault(); onEnter(); return; }
          if (!shown.length) return;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setActive((active + (event.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length); }
          else if ((event.key === 'Enter' || event.key === 'Tab') && !event.nativeEvent.isComposing) { event.preventDefault(); pick(shown[active].name); }
          else if (event.key === 'Escape') { event.preventDefault(); setQuery(null); }
        }} />
      {shown.length > 0 && <ul ref={intoView} role="listbox" id={list} aria-label={t('People and teams')} onMouseDown={(event) => event.preventDefault()}>
        {shown.map((choice, index) => <li key={choice.key} id={`${list}-${index}`} role="option" aria-selected={index === active} onMouseEnter={() => setActive(index)} onClick={() => pick(choice.name)}><span>{choice.name}<span className="sub">{choice.sub}</span></span></li>)}</ul>}
    </div>
  );
}
const escaped = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const nameIn = (name: string) => new RegExp(`(^|[^\\p{L}\\p{N}._-])@${escaped(name)}(?![\\p{L}\\p{N}])`, 'iu');

/** One place for notes and mentions: write and save, read it once more, choose who gets it, and send. */
export function NoteForm({ topic, id }: { topic: Topic; id: number }) {
  const { people, teams } = useNames();
  const { data } = useApi(`/comments/draft?topic=${topic}&id=${id}`);
  const [note, setNote] = useState('');
  /** The saved text, waiting to be sent. */
  const [saved, setSaved] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [urgent, setUrgent] = useState(false);
  const me = session().user!.id;
  const able = people.filter((person) => person.id !== me && can(person.role, TOPICS[topic].needs)).map((person) => ({ name: person.name as string, role: person.role as Role }));
  const review = (text: string) => { setSaved(text); setNote(text); setUrgent(false); setChosen(able.filter(({ name }) => nameIn(name).test(text)).map(({ name }) => name)); };
  // A note that was saved earlier waits here, also on another computer.
  const kept = data?.note as string | undefined;
  const loaded = useRef<string | undefined>(undefined);
  useEffect(() => { if (kept !== undefined && people.length && loaded.current === undefined) { loaded.current = kept; if (kept) review(kept); } }, [kept, people.length]);
  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try { await work(); } catch (problem) { toast((problem as Error).message); } finally { setBusy(false); }
  }
  const told = [...teams.map((team) => team.name as string).filter((name) => nameIn(name).test(saved)), ...chosen];
  const save = (event?: FormEvent) => { event?.preventDefault(); if (note.trim()) run(async () => { await send('PUT', '/comments/draft', { topic, id, note }); review(note.trim()); }); };
  const empty = () => { setSaved(''); setNote(''); setChosen([]); setUrgent(false); };
  const pass = () => run(async () => {
    // A person added here is named in the note, so everybody can see who was asked.
    const missing = chosen.filter((name) => !nameIn(name).test(saved));
    const { missed } = await send('POST', '/comments', { topic, id, note: `${missing.map((name) => `@${name} `).join('')}${saved}`, urgent: urgent && told.length > 0 });
    toast(missed.length ? t('{names} cannot open this page, so they were not told', { names: missed.join(', ') }) : told.length ? t('Sent to {names}', { names: told.join(', ') }) : t('Note added'));
    empty();
  });
  if (saved) return (
    <div className="note-form note-review" role="group" aria-label={t('Saved note')}>
      <p className="small muted">{t('Saved. Nobody was told yet.')}</p>
      <NoteText>{saved}</NoteText>
      <div className="note-to"><span className="label">{t('Send to')}</span>
        <span className="quick">{able.map(({ name, role }) => { const named = nameIn(name).test(saved); const on = named || chosen.includes(name); return <button key={name} type="button" aria-pressed={on} disabled={named} title={named ? t('Named in the note') : undefined} onClick={() => setChosen(on ? chosen.filter((other) => other !== name) : [...chosen, name])}>{name} <span className="muted">{t(ROLES[role])}</span></button>; })}</span></div>
      <div className="actions"><Button kind="quiet" disabled={busy} onClick={() => { setSaved(''); }}>{t('Change')}</Button><Button kind="quiet" disabled={busy} onClick={() => run(async () => { await send('PUT', '/comments/draft', { topic, id, note: '' }); empty(); })}>{t('Delete')}</Button>
        {told.length > 0 && <label className="check urgent-check"><input type="checkbox" checked={urgent} onChange={(event) => setUrgent(event.target.checked)} />{t('Urgent')}</label>}
        <Button kind="primary" icon={told.length ? Send : Check} disabled={busy} onClick={pass}>{told.length ? t('Send to {names}', { names: told.join(', ') }) : t('Keep it as a note')}</Button></div>
    </div>
  );
  return (
    <form className="note-form" onSubmit={save}>
      <MentionBox topic={topic} label={t('Add a note')} placeholder={t('Write a note. Type @ to name someone, or choose who gets it after you save.')} value={note} onChange={setNote} onEnter={save} />
      <div className="actions"><span /><Button type="submit" icon={Save} disabled={busy || !note.trim()}>{t('Save')}</Button></div>
    </form>
  );
}

export function NoteList({ topic, id }: { topic: Exclude<Topic, 'job'>; id: number }) {
  const { data } = useApi(`/comments?topic=${topic}&id=${id}`);
  const { shown, more } = useFew<Row>(data?.rows ?? []);
  if (!data) return null;
  return data.rows.length ? <><ul className="timeline">{shown.map((row) => <li key={row.id}>{row.urgent ? <Urgent /> : null}<NoteText>{row.note}</NoteText><p className="small muted">{row.user_name} · {formatTime(row.created_at, lang())}</p></li>)}</ul>{more}</> : <Empty>{t('No notes yet')}</Empty>;
}
/** `write` is off while a price is being set: its own note is the one place to write. */
export function NotesPanel({ topic, id, write = true }: { topic: Exclude<Topic, 'job'>; id: number; write?: boolean }) {
  return <Panel title={t('Notes')} className="no-print">{write && <NoteForm topic={topic} id={id} />}<NoteList topic={topic} id={id} /></Panel>;
}
