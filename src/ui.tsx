import { cloneElement, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Bell, Calendar, Check, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, Copy, Eye, EyeOff, FileUp, MessageCircle, MoreVertical, Plus, Search, Share2, X, type Icon } from './icons.ts';
import { Avatar } from '@/components/base/avatar/avatar';
import { Chip, type ChipColor } from '@/components/base/badges/chip';
import { Button as BoardButton, ButtonLink } from '@/components/base/buttons/button';
import { PillTab, PillTabList } from '@/components/base/tabs/pill-tab';
import { addDays, APPROVAL_LABEL, ethiopianDate, formatDate, money, OPEN_STAGES, OPPORTUNITY_LABEL, phoneDigits, PROFORMA_LABEL, PURCHASE_LABEL, shownStatus, STAGE_LABEL, STAGES, todayInAddis, type Approval, type OpportunityStatus, type PurchaseStatus, type Stage } from '../shared/domain.ts';
import { lang, t } from './i18n.ts';
import { params, toast, useApi, useDebounced, type ApiError, type Row, type ToastPayload, Link } from './lib.tsx';

// ---------------------------------------------------------------- page parts
export function Page({ title, back, actions, children, wide }: { title: ReactNode; back?: ReactNode; actions?: ReactNode; children: ReactNode; wide?: boolean }) {
  useEffect(() => { if (typeof title === 'string') document.title = `${title} · Glamour ERP`; }, [title]);
  return (
    <div className={wide ? 'page wide' : 'page'}>
      <header className="page-head no-print">
        <div>{back && <div className="back">{back}</div>}<h1>{title}</h1></div>
        {actions && <div className="actions">{actions}</div>}
      </header>
      {children}
    </div>
  );
}
export function Panel({ title, side, children, className = '' }: { title?: ReactNode; side?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`panel ${className}`}>
      {title && <header className="panel-head"><h2>{title}</h2>{side}</header>}
      {children}
    </section>
  );
}
export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return <div className="empty"><p>{children}</p>{action}</div>;
}
export function Loading({ error }: { error?: ApiError | null }) {
  return error ? <div className="notice bad" role="alert">{error.message}</div> : <div className="loading" role="status">{t('Loading…')}</div>;
}
// How each kind of button looks in BoardUI. Ink reads better than white on the company gold.
const BUTTON = {
  primary: ['primary', 'text-on-accent'], plain: ['secondary', ''], danger: ['danger', ''],
  quiet: ['secondary', 'border-transparent bg-transparent text-text-secondary shadow-none hover:border-transparent hover:bg-background-secondary-hover hover:text-text-primary'],
} as const;
export function Button({ icon, kind = 'plain', children, className = '', ...rest }: { icon?: Icon; kind?: keyof typeof BUTTON; ref?: React.Ref<HTMLButtonElement> } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const [variant, look] = BUTTON[kind];
  return <BoardButton {...rest} variant={variant} leadingIcon={icon} className={`button ${kind} gap-1 ${look} ${className}`}>{children}</BoardButton>;
}
/** A button that runs a request, blocks double clicks and reports a failure. */
export function ActionButton({ run, children, className = '', ...rest }: { run: () => Promise<unknown> } & Omit<Parameters<typeof Button>[0], 'onClick'>) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  return (
    <Button {...rest} className={`${className}${done ? ' is-done' : ''}`} disabled={busy || rest.disabled} aria-busy={busy} onClick={async () => {
      setBusy(true); setDone(false);
      try {
        await run();
        if (mounted.current) {
          setDone(true);
          window.setTimeout(() => { if (mounted.current) setDone(false); }, 320);
        }
      } catch (error) { toast((error as Error).message); } finally { if (mounted.current) setBusy(false); }
    }}>{busy && <span className="button-spinner" aria-hidden />}{children}</Button>
  );
}
export function Tabs({ value, options, onChange, label }: { value: string; options: [key: string, text: ReactNode, icon?: Icon][]; onChange: (value: string) => void; label: string }) {
  return (
    <PillTabList className="tabs" aria-label={label}>
      {options.map(([key, text, icon]) => <PillTab key={key} variant="gray" icon={icon} isSelected={value === key} onSelect={() => onChange(key)}>{text}</PillTab>)}
    </PillTabList>
  );
}
export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) {
  return (
    <label className="search"><Search size={16} aria-hidden />
      <input type="search" value={value} placeholder={placeholder} aria-label={`${t('Search')}: ${placeholder}`} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

// ---------------------------------------------------------------- status
export const Tag = ({ color = 'neutral', children }: { color?: ChipColor; children: ReactNode }) => <Chip className="tag" color={color}>{children}</Chip>;
export const Urgent = () => <Tag color="rose">{t('Urgent')}</Tag>;
export const Person = ({ name }: { name: string }) => <span className="person"><Avatar size="sm" initials={[...name.trim()][0]?.toUpperCase()} aria-hidden /> {name}</span>;
/** The printer's colour bar: one patch per stage, inked as the job moves forward. */
export function ColourBar({ stage, cancelled }: { stage: Stage; cancelled?: boolean }) {
  const reached = cancelled ? -1 : STAGES.indexOf(stage);
  return <span className="colour-bar" aria-hidden>{OPEN_STAGES.map((name, index) => <i key={name} className={index <= reached ? `ink-${name}` : ''} />)}</span>;
}
export function StageTag({ job }: { job: Row }) {
  return <span className="stage-tag"><ColourBar stage={job.stage} cancelled={Boolean(job.cancelled_at)} />{job.cancelled_at ? t('Cancelled') : t(STAGE_LABEL[job.stage as Stage])}</span>;
}
/** The stage as a filled patch in its own ink. */
export function StageFill({ job }: { job: Row }) {
  return job.cancelled_at ? <span className="stage-fill fill-cancelled">{t('Cancelled')}</span> : <span className={`stage-fill fill-${job.stage}`}>{t(STAGE_LABEL[job.stage as Stage])}</span>;
}
const PROFORMA_TAG: Record<ReturnType<typeof shownStatus>, ChipColor> = { draft: 'neutral', sent: 'blue', accepted: 'lime', declined: 'rose', expired: 'yellow' };
/** A proforma whose price nobody agreed to yet says so before anything else. */
export function ProformaTag({ proforma }: { proforma: Row }) {
  const status = shownStatus(proforma as { status: 'sent'; valid_until: string });
  const approval = (proforma.approval ?? 'ok') as Approval;
  const waits = approval !== 'ok' && (status === 'draft' || status === 'sent' || status === 'expired');
  if (waits && status === 'draft') return <ApprovalTag approval={approval} />;
  return <><Tag color={PROFORMA_TAG[status]}>{t(PROFORMA_LABEL[status])}</Tag>{waits && <> <ApprovalTag approval={approval} /></>}</>;
}
const ApprovalTag = ({ approval }: { approval: Exclude<Approval, 'ok'> }) => <Tag color={approval === 'returned' ? 'rose' : 'yellow'}>{t(APPROVAL_LABEL[approval])}</Tag>;
const OPPORTUNITY_TAG: Record<OpportunityStatus, ChipColor> = { new: 'yellow', priced: 'lime', quoted: 'blue', lost: 'neutral' };
export const OpportunityTag = ({ status }: { status: OpportunityStatus }) => <Tag color={OPPORTUNITY_TAG[status]}>{t(OPPORTUNITY_LABEL[status])}</Tag>;
const PURCHASE_TAG: Record<PurchaseStatus, ChipColor> = { waiting: 'yellow', rejected: 'rose', ordered: 'blue', part: 'orange', received: 'lime', cancelled: 'neutral' };
export const PurchaseTag = ({ status }: { status: PurchaseStatus }) => <Tag color={PURCHASE_TAG[status]}>{t(PURCHASE_LABEL[status])}</Tag>;

/** Where a piece of work is on its way from a question to a job, with a link to each step that exists. */
export function Flow({ now, links = {} }: { now: 'opportunity' | 'price' | 'proforma' | 'job'; links?: Partial<Record<'opportunity' | 'proforma' | 'job', string>> }) {
  const steps = [['opportunity', t('What the customer wants')], ['price', t('Price approved')], ['proforma', t('Proforma to the customer')], ['job', t('Job')]] as const;
  const at = steps.findIndex(([key]) => key === now);
  return (
    <ol className="flow no-print" aria-label={t('Steps')}>{steps.map(([key, label], index) => {
      const to = key === 'price' ? undefined : links[key];
      return <li key={key} className={index < at ? 'past' : index === at ? 'now' : ''} aria-current={index === at ? 'step' : undefined}><i aria-hidden>{index < at ? '✓' : index + 1}</i>{to && index !== at ? <Link to={to}>{label}</Link> : <span>{label}</span>}</li>;
    })}</ol>
  );
}

// ---------------------------------------------------------------- groups that open and close
/** Reads and saves a small choice in this browser. */
export function remembered<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(key) ?? '') as T; } catch { return fallback; }
}
export function remember(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage is off: the choice lasts until the page closes */ }
}
/** Rows split by category, each group closing on its own. A search opens everything, so no match stays hidden. */
export function useGroups(name: string, rows: Row[], searching = false) {
  const key = `glamour-closed-${name}`;
  const [closed, setClosed] = useState<string[]>(() => remembered(key, []));
  const save = (next: string[]) => { setClosed(next); remember(key, next); };
  const names = [...new Set(rows.map((row) => row.category as string))];
  const allClosed = names.length > 0 && names.every((group) => closed.includes(group));
  return {
    groups: names.map((group) => ({ name: group, rows: rows.filter((row) => row.category === group), open: searching || !closed.includes(group), toggle: () => save(closed.includes(group) ? closed.filter((other) => other !== group) : [...closed, group]) })),
    toggleAll: names.length > 1 && !searching && <Button kind="quiet" onClick={() => save(allClosed ? [] : names)}>{allClosed ? t('Expand all') : t('Collapse all')}</Button>,
  };
}
export function GroupRow({ group, columns, note }: { group: { name: string; rows: Row[]; open: boolean; toggle: () => void }; columns: number; note?: ReactNode }) {
  return <tr className="group-row"><td colSpan={columns}><button type="button" aria-expanded={group.open} onClick={group.toggle}><ChevronDown size={16} aria-hidden /> {t(group.name)} <span className="muted num">{group.rows.length}</span>{note}</button></td></tr>;
}

// ---------------------------------------------------------------- forms
type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
const CONTROLS = 'input, select, textarea';
/** Says what is wrong in the language on screen. The browser's own messages follow the browser's language. */
function problemWith(control: Control): string {
  const { validity } = control;
  if (validity.valid) return '';
  if (validity.customError) return control.validationMessage;
  if (validity.badInput) return t('Choose a full date');
  if (validity.valueMissing) return control instanceof HTMLSelectElement || control.closest('.ui-select') ? t('Choose one') : control.type === 'date' || control.closest('.ui-date') ? t('Choose a date') : t('Fill this in');
  if (validity.typeMismatch) return t('Enter an email address like name@example.com');
  if (validity.tooShort) return t('Use at least {n} characters', { n: (control as HTMLInputElement).minLength });
  if (validity.rangeOverflow) return t('Choose {date} or earlier', { date: formatDate((control as HTMLInputElement).max, lang()) });
  if (validity.rangeUnderflow) return t('Choose {date} or later', { date: formatDate((control as HTMLInputElement).min, lang()) });
  return control.validationMessage;
}
/** Shows each problem under its own field and moves to the first one. */
export function checkFields(root: HTMLElement | null) {
  const wrong = [...(root?.querySelectorAll<Control>(CONTROLS) ?? [])].filter((control) => !control.checkValidity());
  const first = wrong[0];
  if (first) {
    const shaken = new Set<HTMLElement>();
    for (const control of wrong) {
      const box = control.closest<HTMLElement>('.question-box, .field');
      if (box && !shaken.has(box)) {
        shaken.add(box);
        box.classList.remove('field-shake');
        void box.offsetWidth;
        box.classList.add('field-shake');
        window.setTimeout(() => box.classList.remove('field-shake'), 300);
      }
    }
    const proxy = first.closest('.ui-select, .ui-date')?.querySelector<HTMLElement>('button');
    const target = proxy ?? first;
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    target.focus({ preventScroll: true });
    toast(wrong.length === 1 ? t('Fill 1 required field') : t('Fill {n} required fields', { n: wrong.length }));
  }
  return wrong.length === 0;
}
/** A label, one control, its hint and its problem. A problem shows after typing and leaving, or on save, and goes once it is fixed. */
export function Field({ label, hint, after, children, className = '' }: { label: string; hint?: ReactNode; after?: ReactNode; children: ReactNode; className?: string }) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const edited = useRef(false);
  const [problem, setProblem] = useState('');
  // A picker can open a whole form inside this field; its controls belong to their own fields.
  const own = (target: EventTarget | Element): target is Control => target instanceof Element && target.matches(CONTROLS) && target.closest('.field') === box.current;
  useEffect(() => {
    if (!problem) return;
    const now = ([...box.current!.querySelectorAll(CONTROLS)].filter(own) as Control[]).map(problemWith).find(Boolean) ?? '';
    if (now !== problem) setProblem(now);
  });
  const notes = [problem && `${id}-problem`, hint && `${id}-hint`].filter(Boolean).join(' ') || undefined;
  // A plain box, such as width and height side by side, labels its own controls.
  const control = isValidElement<Row>(children) && children.type !== 'div' ? cloneElement(children, { id: children.props.id ?? id, 'aria-describedby': notes, 'aria-invalid': problem ? true : undefined }) : children;
  return (
    <div ref={box} className={`field ${className}`} onInvalidCapture={(event) => { event.preventDefault(); if (own(event.target)) setProblem(problemWith(event.target)); }}
      onInput={(event) => { if (own(event.target)) edited.current = true; }} onBlur={(event) => { if (edited.current && own(event.target)) setProblem(problemWith(event.target)); }}>
      <label className="label" htmlFor={id}>{label}</label>{control}{after}
      {problem && <span className="problem" id={`${id}-problem`}><CircleAlert size={16} aria-hidden /> {problem}</span>}
      {hint && <span className="hint" id={`${id}-hint`}>{hint}</span>}
    </div>
  );
}
const parse = (text: string) => {
  const clean = text.replace(/[,\s]/g, '');
  if (!clean) return null;
  const value = Number(clean);
  return Number.isFinite(value) ? value : null;
};
/** Number typed as text, so "1,500" and half-finished input both work. It is written out with commas on leaving. */
export function NumberInput({ value, onChange, scale = 1, positive, ...rest }: { value: number | null; onChange: (value: number | null) => void; scale?: number; positive?: boolean } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const show = (n: number | null) => (n == null ? '' : scale === 100 ? money(n) : (n / scale).toLocaleString('en-US', { maximumFractionDigits: 3 }));
  const [text, setText] = useState(() => show(value));
  const input = useRef<HTMLInputElement>(null);
  const toValue = (typed: string) => { const n = parse(typed); return n == null ? null : scale === 1 ? n : Math.round(n * scale); };
  useEffect(() => { if (toValue(text) !== value) setText(show(value)); }, [value]);
  useEffect(() => input.current!.setCustomValidity(positive && value != null && value <= 0 ? t('Enter a number above 0') : ''));
  return <input {...rest} ref={input} className={`number ${rest.className ?? ''}`} inputMode="decimal" autoComplete="off" value={text}
    onChange={(event) => { if (!/^[\d.,\s]*$/.test(event.target.value)) return; setText(event.target.value); onChange(toValue(event.target.value)); }}
    onBlur={() => setText(show(toValue(text)))} />;
}
export const MoneyInput = (props: Parameters<typeof NumberInput>[0]) => <NumberInput {...props} scale={100} />;
/** Positions a floating popover near its trigger on wide screens; mobile uses a bottom sheet via CSS. */
function FloatingSheet({ anchor, onClose, title, children, className = '' }: { anchor: React.RefObject<HTMLElement | null>; onClose: () => void; title?: string; children: ReactNode; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<React.CSSProperties>({});
  const host = anchor.current?.closest('dialog') ?? document.body;
  useLayoutEffect(() => {
    const place = () => {
      if (window.innerWidth <= 820 || !anchor.current || !box.current) { setStyle({}); return; }
      const rect = anchor.current.getBoundingClientRect();
      if (className.includes('cal-sheet')) {
        // A calendar is shown whole: it moves up in a short window instead of hiding its last weeks.
        const height = Math.min(box.current.scrollHeight + 2, window.innerHeight - 24);
        setStyle({ position: 'fixed', top: Math.max(12, Math.min(rect.bottom + 6, window.innerHeight - height - 12)), left: Math.max(12, Math.min(rect.left, window.innerWidth - 334)), width: 322, maxHeight: window.innerHeight - 24 });
        return;
      }
      const width = Math.max(rect.width, 220);
      const maxH = Math.min(380, window.innerHeight - 24);
      const below = window.innerHeight - rect.bottom - 8;
      const under = below >= 240 || below >= rect.top;
      // It never runs past the edge of the window; the list inside scrolls instead.
      const height = Math.max(160, Math.min(maxH, (under ? below : rect.top) - 12));
      const top = under ? rect.bottom + 6 : Math.max(12, rect.top - Math.min(box.current.scrollHeight || height, height) - 6);
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
      setStyle({ position: 'fixed', top, left, maxHeight: height, minWidth: width, maxWidth: Math.min(420, window.innerWidth - 24) });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [anchor, className]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [onClose]);
  return createPortal(
    <>
      <div className="sheet-scrim" onClick={onClose} aria-hidden />
      <div ref={box} className={`float-sheet ${className}`} style={style} role="dialog" aria-modal="true" aria-label={title}>
        {title && <div className="sheet-head"><span>{title}</span><button type="button" className="icon-button" aria-label={t('Close')} onClick={onClose}><X size={18} aria-hidden /></button></div>}
        {children}
      </div>
    </>,
    host,
  );
}

/** Modern BoardUI dropdown: popover on desktop, bottom sheet on phones, searchable for long lists. */
export function Select({ value, options, onChange, empty, id, disabled, required, className = '', autoFocus: _auto, 'aria-label': ariaLabel, 'aria-describedby': describedBy, 'aria-invalid': invalid }: {
  value: string; options: readonly (string | [string, string] | [string, string, string])[]; onChange: (value: string) => void; empty?: string;
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'value' | 'onChange'> & { required?: boolean; 'aria-invalid'?: boolean }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const items = [
    ...(empty !== undefined ? [['', empty, ''] as [string, string, string]] : []),
    ...options.map((option) => (typeof option === 'string' ? [option, t(option), ''] : [option[0], option[1], option[2] ?? '']) as [string, string, string]),
  ];
  const current = items.find(([key]) => key === value);
  const search = items.length >= 7;
  const term = q.trim().toLowerCase();
  const shown = term ? items.filter(([, label, sub]) => label.toLowerCase().includes(term) || sub.toLowerCase().includes(term)) : items;
  const pick = (next: string) => {
    onChange(next);
    setOpen(false);
    setQ('');
    requestAnimationFrame(() => trigger.current?.focus());
  };
  return (
    <span className={`ui-select ${className}`}>
      <input type="text" className="sr-proxy" tabIndex={-1} aria-hidden value={value} required={required} onChange={() => undefined}
        onInvalid={() => trigger.current?.focus()} />
      <button ref={trigger} id={id} type="button" disabled={disabled} className="select-trigger" aria-haspopup="listbox" aria-expanded={open} aria-label={ariaLabel} aria-describedby={describedBy} aria-invalid={invalid || undefined}
        onClick={() => setOpen((was) => !was)}>
        <span className={current && (current[0] !== '' || empty === undefined) ? '' : 'placeholder'}>{current ? current[1] : empty ?? t('Choose one')}</span>
        <ChevronDown size={18} aria-hidden />
      </button>
      {open && (
        <FloatingSheet anchor={trigger} onClose={() => { setOpen(false); setQ(''); }} title={ariaLabel || t('Choose one')}>
          {search && <div className="sheet-search"><Search size={16} aria-hidden /><input type="search" autoFocus value={q} placeholder={t('Search')} onChange={(event) => setQ(event.target.value)} /></div>}
          <ul className="select-list" role="listbox" aria-label={ariaLabel}>
            {shown.map(([key, label, sub]) => (
              <li key={key || '__empty'} role="option" aria-selected={key === value}>
                <button type="button" className={key === value ? 'active' : ''} onClick={() => pick(key)}>
                  <span><strong>{label}</strong>{sub && <span className="sub">{sub}</span>}</span>
                  {key === value && <Check size={16} aria-hidden />}
                </button>
              </li>
            ))}
            {!shown.length && <li className="note">{t('No match')}</li>}
          </ul>
        </FloatingSheet>
      )}
    </span>
  );
}
type Answer = string | [key: string, label: string, help?: string];
function Answers({ type, label, options, chosen, onPick }: { type: 'radio' | 'checkbox'; label: string; options: readonly Answer[]; chosen: (key: string) => boolean; onPick: (key: string) => void }) {
  const name = useId();
  const detailed = options.some((option) => typeof option !== 'string' && option[2]);
  return (
    <fieldset className={detailed ? 'choice detailed full' : 'choice full'}><legend className="label">{label}</legend>
      <div>{options.map((option) => { const [key, text, help] = typeof option === 'string' ? [option, t(option)] : option; return <label key={key}><input type={type} name={name} checked={chosen(key)} onChange={() => onPick(key)} /><span>{text}{help && <span className="sub">{help}</span>}</span></label>; })}</div>
    </fieldset>
  );
}
/** One answer out of a few, all visible. */
export const Choice = ({ label, value, options, onChange }: { label: string; value: string; options: readonly Answer[]; onChange: (value: string) => void }) =>
  <Answers type="radio" label={label} options={options} chosen={(key) => key === value} onPick={onChange} />;
/** Any number of answers. */
export const Choices = ({ label, value, options, onChange }: { label: string; value: string[]; options: readonly Answer[]; onChange: (value: string[]) => void }) =>
  <Answers type="checkbox" label={label} options={options} chosen={(key) => value.includes(key)} onPick={(key) => onChange(value.includes(key) ? value.filter((other) => other !== key) : [...value, key])} />;

const ethPart = (day: string, part: 'day' | 'month' | 'year', language: 'en' | 'am') => {
  const found = new Intl.DateTimeFormat(`${language === 'am' ? 'am-ET' : 'en'}-u-ca-ethiopic`, { [part]: part === 'month' ? 'short' : 'numeric', timeZone: 'UTC' })
    .formatToParts(new Date(`${day}T00:00:00Z`)).find((entry) => entry.type === part);
  return found?.value ?? '';
};
const WEEKDAYS = { en: ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'], am: ['እሑ', 'ሰኞ', 'ማክ', 'ረቡ', 'ሐሙ', 'ዓር', 'ቅዳ'] };
function shiftMonth(ym: string, delta: number) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
function monthCells(ym: string) {
  const [y, m] = ym.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const lead = first.getUTCDay();
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells: (string | null)[] = Array(lead).fill(null);
  for (let d = 1; d <= count; d++) cells.push(`${ym}-${String(d).padStart(2, '0')}`);
  return cells;
}

/** Dual Gregorian + Ethiopian calendar input. Popover on desktop, bottom sheet on mobile. */
export function DateInput({ value, onChange, min, max, id, required, disabled, className = '', placeholder, 'aria-label': ariaLabel, 'aria-describedby': describedBy, 'aria-invalid': invalid }: {
  value: string; onChange: (value: string) => void; min?: string; max?: string; placeholder?: string;
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'value' | 'onChange'> & { required?: boolean; 'aria-invalid'?: boolean }) {
  const [open, setOpen] = useState(false);
  const today = todayInAddis();
  const [month, setMonth] = useState(() => (value && /^\d{4}-\d{2}/.test(value) ? value.slice(0, 7) : today.slice(0, 7)));
  const trigger = useRef<HTMLButtonElement>(null);
  const language = lang();
  useEffect(() => { if (open) setMonth(value && /^\d{4}-\d{2}/.test(value) ? value.slice(0, 7) : today.slice(0, 7)); }, [open]);
  const cells = monthCells(month);
  const monthLabel = new Intl.DateTimeFormat(language === 'am' ? 'am-ET-u-ca-gregory' : 'en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));
  const ethStart = `${ethPart(`${month}-01`, 'month', language)} ${ethPart(`${month}-01`, 'year', language)}`;
  const lastDay = cells[cells.length - 1]!;
  const ethEnd = `${ethPart(lastDay, 'month', language)} ${ethPart(lastDay, 'year', language)}`;
  const ethHeader = ethStart === ethEnd ? ethStart : `${ethPart(`${month}-01`, 'month', language)}–${ethEnd}`;
  const blocked = (day: string) => Boolean((min && day < min) || (max && day > max));
  const choose = (day: string) => { onChange(day); setOpen(false); requestAnimationFrame(() => trigger.current?.focus()); };
  const display = /^(19|20)\d\d-/.test(value) ? formatDate(value, language) : '';
  return (
    <span className={`ui-date ${className}`}>
      <input type="text" className="sr-proxy" tabIndex={-1} aria-hidden value={value} required={required} onChange={() => undefined} onInvalid={() => trigger.current?.focus()} />
      <button ref={trigger} id={id} type="button" disabled={disabled} className="select-trigger date-trigger" aria-haspopup="dialog" aria-expanded={open} aria-label={ariaLabel} aria-describedby={describedBy} aria-invalid={invalid || undefined}
        onClick={() => setOpen((was) => !was)}>
        <span className={display ? '' : 'placeholder'}>{display || placeholder || t('Choose a date')}</span>
        <Calendar size={17} aria-hidden />
      </button>
      {open && (
        <FloatingSheet anchor={trigger} onClose={() => setOpen(false)} title={ariaLabel || t('Choose a date')} className="cal-sheet">
          <div className="cal">
            <div className="cal-nav">
              <button type="button" className="icon-button" aria-label={t('Previous month')} onClick={() => setMonth(shiftMonth(month, -1))}><ChevronLeft size={18} aria-hidden /></button>
              <div className="cal-title"><strong>{monthLabel}</strong><span>{ethHeader} {language === 'am' ? 'ዓ.ም.' : 'E.C.'}</span></div>
              <button type="button" className="icon-button" aria-label={t('Next month')} onClick={() => setMonth(shiftMonth(month, 1))}><ChevronRight size={18} aria-hidden /></button>
            </div>
            <div className="cal-days" aria-hidden>{WEEKDAYS[language].map((d) => <span key={d}>{d}</span>)}</div>
            <div className="cal-grid">
              {cells.map((day, idx) => day ? (
                <button key={day} type="button" disabled={blocked(day)} className={`${day === value ? 'picked' : ''} ${day === today ? 'today' : ''}`} aria-pressed={day === value} aria-label={`${formatDate(day, language)}, ${ethiopianDate(day, language)}`} onClick={() => choose(day)}>
                  <strong>{Number(day.slice(8))}</strong>
                  <small>{ethPart(day, 'day', language)}</small>
                </button>
              ) : <span key={`e-${idx}`} />)}
            </div>
            <div className="cal-foot">
              {!required && <Button kind="quiet" onClick={() => choose('')}>{t('Clear')}</Button>}
              <Button kind="quiet" disabled={blocked(today)} onClick={() => choose(today)}>{t('Today')}</Button>
            </div>
          </div>
        </FloatingSheet>
      )}
    </span>
  );
}

/** The browser may write 12/23/2026, so the date is repeated in words and in the Ethiopian calendar. */
export function DateField({ label, value, onChange, hint, soon, className, min, max, required, disabled }: {
  label: string; value: string; onChange: (value: string) => void; hint?: string; soon?: boolean; className?: string; min?: string; max?: string; required?: boolean; disabled?: boolean;
}) {
  const words = /^(19|20)\d\d-/.test(value) ? `${formatDate(value, lang())} · ${ethiopianDate(value, lang())}` : '';
  const quick: [number, string][] = [[1, t('Tomorrow')], [3, t('In 3 days')], [7, t('In a week')]];
  return (
    <Field label={label} className={className} hint={words || hint ? <>{words}{words && hint && <br />}{hint}</> : undefined}
      after={soon && <span className="quick">{quick.map(([days, text]) => { const day = addDays(todayInAddis(), days); return <button key={days} type="button" aria-pressed={value === day} onClick={() => onChange(day)}>{text}</button>; })}</span>}>
      <DateInput value={value} onChange={onChange} min={min} max={max} required={required} disabled={disabled} aria-label={label} />
    </Field>
  );
}
export function PasswordInput(props: Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [shown, setShown] = useState(false);
  const Icon = shown ? EyeOff : Eye;
  return <span className="reveal"><input {...props} type={shown ? 'text' : 'password'} autoCapitalize="none" spellCheck={false} /><button type="button" className="icon-button" aria-label={shown ? t('Hide password') : t('Show password')} onClick={() => setShown(!shown)}><Icon size={18} aria-hidden /></button></span>;
}
export function FileInput({ onPick, id, ...rest }: { onPick: (file: File | undefined) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'onChange'>) {
  const [name, setName] = useState('');
  const own = useId();
  return (
    <span className="file"><input {...rest} id={id ?? own} type="file" onChange={(event) => { const file = event.target.files?.[0]; setName(file?.name ?? ''); onPick(file); }} />
      <label className="file-button" htmlFor={id ?? own}><FileUp size={16} aria-hidden /> <span>{t('Choose a file')}</span></label><span className="muted">{name || t('No file chosen')}</span></span>
  );
}

interface Suggestion { key: string | number; text: string; sub?: string; add?: boolean; pick: () => void }
/** A text box with a list under it. Click, type or press the down arrow to open it. With `free`, whatever is typed also counts. */
export function Combo({ text, onText, options, open, onOpen, free, busy, note, problem = '', ...rest }: {
  text: string; onText: (text: string) => void; options: Suggestion[]; open: boolean; onOpen: (open: boolean) => void; free?: boolean; busy?: boolean; note?: string; problem?: string;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const first = free ? -1 : 0;
  const [active, setActive] = useState(first);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  useEffect(() => setActive(first), [text, options.length]);
  useEffect(() => input.current!.setCustomValidity(problem));
  const shown = open && (options.length > 0 || Boolean(note));
  const choose = (option: Suggestion | undefined) => { if (option) { option.pick(); onOpen(false); } };
  const step = (to: number) => { setActive(to); requestAnimationFrame(() => document.getElementById(`${id}-${to}`)?.scrollIntoView({ block: 'nearest' })); };
  return (
    <div className="combo">
      <input {...rest} ref={input} role="combobox" aria-expanded={shown} aria-controls={id} aria-autocomplete="list" aria-activedescendant={shown && active >= 0 ? `${id}-${active}` : undefined} autoComplete="off" value={text}
        onChange={(event) => { onText(event.target.value); onOpen(true); }} onClick={() => onOpen(true)} onBlur={(event) => { onOpen(false); rest.onBlur?.(event); }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') { event.preventDefault(); if (shown) step(Math.min(active + 1, options.length - 1)); else onOpen(true); }
          else if (event.key === 'ArrowUp' && shown) { event.preventDefault(); step(Math.max(active - 1, first)); }
          else if (event.key === 'Escape' && shown) { event.preventDefault(); onOpen(false); }
          // While the list is still loading, Enter waits instead of picking an older result.
          else if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); if (shown && !busy) choose(options[active]); }
        }} />
      <ChevronDown className="arrow" size={16} aria-hidden />
      {shown && <ul ref={intoView} role="listbox" id={id} onMouseDown={(event) => event.preventDefault()}>
        {options.map((option, index) => <li key={option.key} id={`${id}-${index}`} role="option" aria-selected={index === active} onMouseEnter={() => setActive(index)} onClick={() => choose(option)}>{option.add && <Plus size={16} aria-hidden />}<span>{option.text}{option.sub && <span className="sub">{option.sub}</span>}</span></li>)}
        {note && <li className="note" role="presentation">{note}</li>}
      </ul>}
    </div>
  );
}
/** A list that opens near the bottom of the window is brought into view. */
export const intoView = (list: HTMLElement | null) => list?.scrollIntoView({ block: 'nearest' });
/** Finds a saved record. The first ones show straight away; typing narrows them down. */
export function Picker({ path, title = (row) => row.name, sub, onPick, onLeave, extras = [], ...rest }: {
  /** Called when something was typed but nothing was picked. */
  onLeave?: (typed: string) => void;
  path: string; title?: (row: Row) => string; sub: (row: Row) => string; onPick: (row: Row) => void; extras?: { label: (q: string) => string; run: (q: string) => void }[]; problem?: string;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'title'>) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const typed = q.trim();
  const settled = useDebounced(typed);
  const { data } = useApi(open ? `${path}${params({ q: settled })}` : null);
  const rows: Row[] = data?.rows ?? [];
  const options: Suggestion[] = [
    ...rows.slice(0, 8).map((row) => ({ key: row.id, text: title(row), sub: sub(row), pick: () => { onPick(row); setQ(''); } })),
    ...(settled ? extras.map((extra, index) => ({ key: `extra-${index}`, text: extra.label(typed), add: true, pick: () => { extra.run(typed); setQ(''); } })) : []),
  ];
  return <Combo {...rest} onBlur={() => { if (typed) onLeave?.(typed); }} text={q} onText={setQ} options={options} open={open} onOpen={setOpen} busy={!data || settled !== typed} note={!data ? t('Loading…') : !rows.length ? t('No match') : rows.length > 8 ? t('Type to find more') : undefined} />;
}
export function Picked({ name, detail, onChange }: { name: string; detail?: string; onChange?: () => void }) {
  return <div className="picked"><span><strong>{name}</strong>{detail && <span className="muted"> · {detail}</span>}</span>{onChange && <Button kind="quiet" onClick={onChange}>{t('Change')}</Button>}</div>;
}

export function Dialog({ title, onClose, children, wide, className = '', onBackdrop }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; className?: string; onBackdrop?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
    // showModal() focuses the close button; people want to start typing.
    dialog.querySelector<HTMLElement>('.dialog-body input:not([type=checkbox], [type=radio], [type=file]), .dialog-body textarea, .dialog-body select')?.focus();
  }, []);
  return (
    <dialog ref={ref} className={`dialog${wide ? ' wide' : ''}${className ? ` ${className}` : ''}`} aria-labelledby={id}
      onClick={(event) => { if (onBackdrop && event.target === ref.current) onClose(); }}
      // Escape is answered here: left to the browser, a second press closes the box without asking.
      onKeyDown={(event) => { if (event.key !== 'Escape' || event.defaultPrevented) return; event.preventDefault(); onClose(); }}
      onCancel={(event) => { if (event.target !== ref.current) return; event.preventDefault(); onClose(); }} onClose={(event) => { if (event.target === ref.current && ref.current?.isConnected) ref.current.showModal(); }}>
      <header><h2 id={id}>{title}</h2><button type="button" className="icon-button" onClick={onClose} aria-label={t('Close')}><X size={18} aria-hidden /></button></header>
      {children}
    </dialog>
  );
}
export function FormDialog({ title, onClose, onSubmit, submit, danger, children, extra, wide }: {
  title: string; onClose: () => void; onSubmit: () => Promise<unknown>; submit: string; danger?: boolean; children: ReactNode; extra?: ReactNode; wide?: boolean;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const edited = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const before = useRef<HTMLElement | null>(null);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (busy || !checkFields(event.currentTarget)) return;
    setBusy(true);
    setError('');
    try { if ((await onSubmit()) !== false) onClose(); } catch (problem) { setError((problem as Error).message); } finally { setBusy(false); }
  }
  // Escape, the cross and Cancel ask first when something was typed. Escape once more goes back to the form.
  const resume = () => { setAsking(false); requestAnimationFrame(() => (before.current?.isConnected ? before.current : form.current?.querySelector<HTMLElement>(CONTROLS))?.focus()); };
  const close = () => {
    if (!edited.current) return onClose();
    if (asking) return resume();
    before.current = document.activeElement as HTMLElement;
    setAsking(true);
  };
  return (
    <Dialog title={title} onClose={close} wide={wide}>
      <form ref={form} noValidate onSubmit={save} onInput={() => { edited.current = true; }} onClick={(event) => { if ((event.target as Element).closest('.quick button, [role=option]')) edited.current = true; }}>
        <div className="dialog-body">{error && <div className="notice bad" role="alert">{error}</div>}{children}</div>
        {asking ? <footer key="ask"><span className="ask" role="alert">{t('Close without saving?')}</span><Button autoFocus onClick={resume}>{t('Keep editing')}</Button><Button kind="danger" onClick={onClose}>{t('Discard')}</Button></footer>
          : <footer>{extra}<Button onClick={close}>{t('Cancel')}</Button><Button type="submit" kind={danger ? 'danger' : 'primary'} disabled={busy}>{busy ? t('Saving…') : submit}</Button></footer>}
      </form>
    </Dialog>
  );
}
/** Asks before a page with unsaved work is left. */
export function LeaveDialog() {
  const [leave, setLeave] = useState<{ run: () => void } | null>(null);
  useEffect(() => {
    const ask = (event: Event) => setLeave({ run: (event as CustomEvent<() => void>).detail });
    window.addEventListener('leave', ask);
    return () => window.removeEventListener('leave', ask);
  }, []);
  if (!leave) return null;
  const stay = () => setLeave(null);
  return (
    <Dialog title={t('Leave without saving?')} onClose={stay}>
      <div className="dialog-body"><p>{t('What you changed on this page will be lost')}</p></div>
      <footer><Button autoFocus onClick={stay}>{t('Keep editing')}</Button><Button kind="danger" onClick={() => { stay(); leave.run(); }}>{t('Leave the page')}</Button></footer>
    </Dialog>
  );
}
/** Asks for the reason that will appear in the history. */
export function ReasonDialog({ title, note, submit, onClose, onSubmit, required = true }: { title: string; note?: string; submit: string; onClose: () => void; onSubmit: (reason: string) => Promise<unknown>; required?: boolean }) {
  const [reason, setReason] = useState('');
  return (
    <FormDialog title={title} submit={submit} danger onClose={onClose} onSubmit={() => onSubmit(reason)}>
      {note && <p>{note}</p>}
      <Field label={t('Reason')}><textarea rows={3} required={required} value={reason} onChange={(event) => setReason(event.target.value)} autoFocus /></Field>
    </FormDialog>
  );
}

/** Opens WhatsApp with the text filled in, or copies it for Telegram and SMS. Staff press send themselves. */
export function MessageButtons({ phone, text, altText }: { phone: string; text: string; altText?: { label: string; text: string } }) {
  const [useAlt, setUseAlt] = useState(false);
  const digits = phoneDigits(phone ?? '');
  const active = useAlt && altText ? altText.text : text;
  return (
    <>
      {altText && <Button kind="quiet" onClick={() => setUseAlt(!useAlt)}>{useAlt ? 'English' : altText.label}</Button>}
      {digits.length >= 9 && <ButtonLink variant="secondary" className="button gap-1" leadingIcon={MessageCircle} href={`https://wa.me/${digits}?text=${encodeURIComponent(active)}`} target="_blank" rel="noreferrer">WhatsApp</ButtonLink>}
      <ActionButton icon={Copy} run={async () => { await navigator.clipboard.writeText(active); toast(t('Message copied')); }}>{t('Copy message')}</ActionButton>
    </>
  );
}

/** Shares or copies a clean deep link to a job/proforma/opportunity without prices (safe for team groups). */
export function ShareLinkButton({ path, summary, label }: { path: string; summary: string; label?: string }) {
  const url = `${location.origin}${path}`;
  const shareText = `${summary}\n${url}`;
  async function share() {
    try {
      if (navigator.share && window.innerWidth <= 820) {
        await navigator.share({ title: summary, text: summary, url });
        return;
      }
    } catch { /* cancelled or blocked: fall back to copy */ }
    await navigator.clipboard.writeText(shareText);
    toast(t('Link copied'));
  }
  return <ActionButton icon={Share2} run={share}>{label ?? t('Share link')}</ActionButton>;
}

/** Compact overflow menu for secondary actions (bottom sheet on phones). */
export function ActionMenu({ label, items }: { label?: string; items: { key: string; label: string; icon?: Icon; danger?: boolean; run: () => void | Promise<unknown> }[] }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  if (!items.length) return null;
  return (
    <>
      <Button ref={trigger} icon={MoreVertical} type="button" aria-haspopup="menu" aria-expanded={open} aria-label={label ?? t('More options')} onClick={() => setOpen((was) => !was)}>{label ?? t('More')}</Button>
      {open && (
        <FloatingSheet anchor={trigger} onClose={() => setOpen(false)} title={label ?? t('More options')}>
          <ul className="select-list" role="menu">
            {items.map((item) => (
              <li key={item.key} role="menuitem">
                <button type="button" className={item.danger ? 'danger-item' : ''} onClick={async () => {
                  setOpen(false);
                  try { await item.run(); } catch (error) { toast((error as Error).message); }
                }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>{item.icon && <item.icon size={16} aria-hidden />}<strong>{item.label}</strong></span>
                </button>
              </li>
            ))}
          </ul>
        </FloatingSheet>
      )}
    </>
  );
}
/** Page 1, 2, 3 under a short list. */
export function Pager({ page, pages, onPage }: { page: number; pages: number; onPage: (page: number) => void }) {
  if (pages < 2) return null;
  const start = Math.max(1, Math.min(page - 1, pages - 3));
  return (
    <nav className="pager" aria-label={t('Pages')}>
      <button type="button" className="pager-btn" disabled={page <= 1} onClick={() => onPage(page - 1)}>{t('Back')}</button>
      <div className="pager-nums">{Array.from({ length: Math.min(4, pages) }, (_, index) => start + index).map((number) => (
        <button key={number} type="button" className={`pager-num${number === page ? ' active' : ''}`} aria-current={number === page ? 'page' : undefined} aria-label={t('Page {n}', { n: number })} onClick={() => onPage(number)}>{number}</button>))}</div>
      <button type="button" className="pager-btn" disabled={page >= pages} onClick={() => onPage(page + 1)}>{t('Next')}</button>
    </nav>
  );
}
/** Three rows and “View more”. After that the rest comes a page at a time, so no list runs down the screen. */
export function useFew<T>(rows: T[], first = 3, size = 6): { shown: T[]; more: ReactNode } {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const pages = Math.ceil(rows.length / size);
  const at = Math.min(page, Math.max(pages, 1));
  if (rows.length <= first) return { shown: rows, more: null };
  if (!open) return { shown: rows.slice(0, first), more: <button type="button" className="view-more" aria-expanded={false} onClick={() => setOpen(true)}>{t('View more')} <span className="num">{rows.length - first}</span></button> };
  return { shown: rows.slice((at - 1) * size, at * size), more: <><Pager page={at} pages={pages} onPage={setPage} /><button type="button" className="view-more" aria-expanded onClick={() => { setOpen(false); setPage(1); }}>{t('Show less')}</button></> };
}
/** The same for a list whose rows are drawn elsewhere. */
export function Few<T>({ rows, children, first, size }: { rows: T[]; children: (shown: T[]) => ReactNode; first?: number; size?: number }) {
  const { shown, more } = useFew(rows, first, size);
  return <>{children(shown)}{more}</>;
}
/** A long list in pages of ten. `about` is what was asked for: when it changes, the list starts from the beginning. */
export function usePages<T>(rows: T[], about = '', size = 10): { shown: T[]; pager: ReactNode } {
  const [page, setPage] = useState(1);
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => setPage(1), [about]);
  const pages = Math.ceil(rows.length / size);
  const at = Math.min(page, Math.max(pages, 1));
  const turn = (next: number) => { setPage(next); requestAnimationFrame(() => { const list = top.current?.parentElement; if (list && list.getBoundingClientRect().top < 0) list.scrollIntoView({ block: 'start' }); }); };
  return { shown: rows.slice((at - 1) * size, at * size), pager: <div ref={top}><Pager page={at} pages={pages} onPage={turn} /></div> };
}
export function Paged<T>({ rows, about, size, children }: { rows: T[]; about?: string; size?: number; children: (shown: T[]) => ReactNode }) {
  const { shown, pager } = usePages(rows, about, size);
  return <>{children(shown)}{pager}</>;
}
/** One group of a table: its heading, its first rows, and “View more”. */
export function GroupBody({ group, columns, note, few = true, children }: { group: Parameters<typeof GroupRow>[0]['group']; columns: number; note?: ReactNode; few?: boolean; children: (row: Row) => ReactNode }) {
  const { shown, more } = useFew(group.rows, few ? 3 : group.rows.length, 10);
  return <tbody><GroupRow group={group} columns={columns} note={note} />{group.open && shown.map(children)}{group.open && more && <tr className="more-row"><td colSpan={columns}>{more}</td></tr>}</tbody>;
}
export function Toasts() {
  const [items, setItems] = useState<(ToastPayload & { id: number })[]>([]);
  useEffect(() => {
    let id = 0;
    const show = (event: Event) => {
      const detail = (event as CustomEvent<ToastPayload | string>).detail;
      const payload: ToastPayload = typeof detail === 'string' ? { message: detail } : detail;
      const item = { id: ++id, ...payload };
      setItems((old) => [...old.slice(-2), item]);
      window.setTimeout(() => setItems((old) => old.filter((other) => other.id !== item.id)), 5000);
    };
    window.addEventListener('toast', show);
    return () => window.removeEventListener('toast', show);
  }, []);
  const dismiss = (id: number) => setItems((old) => old.filter((other) => other.id !== id));
  return (
    <div className="toasts no-print" role="status" aria-live="polite" lang={lang()}>
      {items.map((item) => (
        <div key={item.id} className={`toast-card${item.kind === 'notice' ? ' is-notice' : ''}`}>
          <span className="toast-icon" aria-hidden><Bell size={16} /></span>
          <span className="toast-text">{item.message}</span>
          {item.link && <Link to={item.link} className="toast-link" onClick={() => dismiss(item.id)}>{t('View')}</Link>}
          <button type="button" className="toast-close" aria-label={t('Dismiss')} onClick={() => dismiss(item.id)}><X size={15} aria-hidden /></button>
          <span className="toast-timer" aria-hidden />
        </div>
      ))}
    </div>
  );
}
