import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, Bookmark, BookmarkFill, Check, Columns3, List, Package, Palette, Pencil, Plus, Printer, Save, Upload } from '../icons.ts';
import { mayMoveTo, usesMaterial, addDays, billedQuantity, daysBetween, DESIGN_BY_LABEL, DESIGN_FILE_MB, ethiopianDate, formatDate, formatTime, money, nextStage, OPEN_STAGES, quantity, REQUEST_LABEL, STAGE_LABEL, STAGES, todayInAddis, type DesignBy, type ExpectedMaterial, type LineItem, type Stage } from '../../shared/domain.ts';
import { am } from '../am.ts';
import { lang, t } from '../i18n.ts';
import { apiAddress, ApiError, get, Link, may, navigate, params, send, session, settings, toast, upload, useApi, useDebounced, useLocation, useUnsaved, type Row } from '../lib.tsx';
import { ActionButton, ActionMenu, Button, checkFields, Choice, DateField, Empty, Field, FileInput, FormDialog, Loading, MessageButtons, NumberInput, Page, Panel, Picked, Picker, ReasonDialog, remember, remembered, SearchBox, Select, ShareLinkButton, StageFill, Tabs, Tag, Person, Urgent, Few, usePages } from '../ui.tsx';
import { useCustomer, usePresetCustomer } from './Customers.tsx';
import { DocDate, DocItems, PaperButtons, Sheet, Two } from './Document.tsx';
import { blankPricing, ItemsPanel, ShortStock, Sum, toDraft, toItems, TotalsPanel, type Pricing } from './Items.tsx';
import { PaymentDialog } from './Money.tsx';
import { NoteForm, NoteText } from './Notes.tsx';
import { inStock, UseMaterialDialog } from './Stock.tsx';
import { Due } from './Today.tsx';

/** The next stage, when this person may move the job there. */
const movable = (stage: Stage) => { const next = nextStage(stage); return next && mayMoveTo(session().user!.role, stage, next) ? next : null; };

export function StaffSelect({ value, onChange, ...field }: { value: number | null; onChange: (value: number | null) => void; id?: string; 'aria-label'?: string; disabled?: boolean }) {
  const { data } = useApi('/people');
  const options = (data?.rows ?? []).map((person: Row) => [String(person.id), person.name] as [string, string]);
  return <Select {...field} value={value ? String(value) : ''} empty={t('Nobody yet')} options={options} onChange={(next) => onChange(next ? Number(next) : null)} />;
}

/** The finished design: the file itself, or a link to where it is kept. */
function DesignDialog({ job, finish, onClose, onDone }: { job: Row; finish?: boolean; onClose: () => void; onDone?: () => void }) {
  const [kind, setKind] = useState('file');
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState('');
  const [note, setNote] = useState('');
  return (
    <FormDialog title={finish ? t('Finish the design') : t('Add a design')} submit={finish ? t('Design finished') : t('Add design')} onClose={onClose} onSubmit={async () => {
      if (kind === 'file' && !file) throw new Error(t('Choose the design file'));
      if (kind === 'file' && file!.size > DESIGN_FILE_MB * 1024 * 1024) throw new Error(t('This file is bigger than {n} MB. Put it on Google Drive and paste the link here.', { n: DESIGN_FILE_MB }));
      if (kind === 'file') await upload(`/jobs/${job.id}/designs/file${params({ name: file!.name, note })}`, file!);
      else await send('POST', `/jobs/${job.id}/designs`, { url, note });
      if (!finish) toast(t('Design added'));
      onDone?.();
    }}>
      {finish && <p>{t('Add the design of {title}. Sales is told that it is finished and shows it to the customer.', { title: job.title })}</p>}
      <Choice label={t('Where is the design?')} value={kind} options={[['file', t('A file on this device')], ['link', t('A link, such as Google Drive')]]} onChange={setKind} />
      {kind === 'file' ? <Field label={t('Design file')} hint={t('PDF, picture or any design file, up to {n} MB', { n: DESIGN_FILE_MB })}><FileInput required onPick={(picked) => setFile(picked ?? null)} /></Field>
        : <Field label={t('Design link')}><input type="url" inputMode="url" required placeholder="https://" value={url} onChange={(event) => setUrl(event.target.value)} /></Field>}
      <Field label={t('Note')}><textarea rows={2} placeholder={t('For example: Two options, check the phone number')} value={note} onChange={(event) => setNote(event.target.value)} /></Field>
    </FormDialog>
  );
}
const isPicture = (name: string) => /\.(png|jpe?g|webp|gif)$/i.test(name);
const fileSize = (bytes: number) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
function DesignRow({ row }: { row: Row }) {
  const href = row.kind === 'link' ? row.url : apiAddress(`/designs/${row.id}/file`);
  return (
    <li className={row.retired ? 'old' : ''}><div><a href={href} target="_blank" rel="noreferrer">{row.name}</a>
      <span className="sub">{formatTime(row.created_at, lang())} · {row.user_name}{row.size ? ` · ${fileSize(row.size)}` : ''}</span>{row.note && <span className="sub">{row.note}</span>}
      {row.kind === 'file' && !row.retired && isPicture(row.name) && <a href={href} target="_blank" rel="noreferrer"><img src={href} alt={row.name} loading="lazy" /></a>}</div>
      {row.retired ? <div className="side"><Tag color="yellow">{t('Old design')}</Tag></div> : null}</li>
  );
}

const TAKEN: Record<string, string> = { use: 'Used', waste: 'Wasted', return: 'Returned' };
/** What really left the stock for this job: what, how much, what for, who and when. */
function UsedMaterial({ materials, taken, planned, side }: { materials: Row[]; taken: Row[]; planned: ExpectedMaterial[]; side: ReactNode }) {
  // Notes that the system wrote itself say less than the plan does.
  const why = (move: Row) => { const plan = planned.find((row) => row.move_id === move.id); return plan ? (plan.material_id ? t('As planned') : t('For {name}', { name: plan.name })) : move.note.replace(/^(Reprint|Extra material): /, ''); };
  const kind = (move: Row) => (move.note.startsWith('Reprint: ') ? 'Reprint' : move.note.startsWith('Extra material: ') ? 'Extra material' : TAKEN[move.type] ?? 'Used');
  return (
    <Panel title={t('Material used')} side={side}>
      <p className="panel-note">{t('What really left the stock for this job. The stock goes down by it, and the cost of the job comes from it.')}</p>
      {materials.length ? <Few rows={materials as Row[]}>{(shown) => <ul className="rows used">{shown.map((row) => <li key={row.material_id}><div><Link to={`/stock/${row.material_id}`}>{row.name}</Link>
        {taken.filter((move) => move.material_id === row.material_id).map((move) => <span className="sub" key={move.id} style={{ display: 'block' }}>{t(kind(move))} {quantity(Math.abs(move.qty))} {t(row.unit)}{why(move) && <> · {why(move)}</>} · {move.user_name}, {formatTime(move.created_at, lang())}</span>)}</div>
        <div className="side num"><strong>{quantity(row.used)} {t(row.unit)}</strong>{row.cost !== undefined && <span className="sub">{money(row.cost)}</span>}</div></li>)}</ul>}</Few>
        : <Empty>{t('Nothing is written down yet. Tick the list above, or press “Use material” when something is given for this job.')}</Empty>}
    </Panel>
  );
}

/** Asks again for what is owed on delivered work, and says when to ask next. The manager can also move the payment day. */
export function CreditDialog({ job, onClose }: { job: Row; onClose: () => void }) {
  const today = todayInAddis();
  const moves = may('prices.set');
  const [form, setForm] = useState({ note: '', credit_follow_on: addDays(today, 1), credit_due: (job.credit_due && job.credit_due >= today ? job.credit_due : '') as string });
  return (
    <FormDialog title={t('Follow up the payment')} submit={t('Save')} onClose={onClose} onSubmit={async () => { await send('POST', `/jobs/${job.id}/credit`, form); toast(t('Saved. It comes back on the follow-up day.')); }}>
      <p>{job.title} · {t('Balance due: {amount} birr', { amount: money(job.balance) })}{job.credit_due && <> · {t('Payment day')}: {formatDate(job.credit_due, lang())}</>}</p>
      <Field label={t('What the customer said')}><textarea rows={2} required placeholder={t('For example: Pays by bank transfer on Friday')} value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} /></Field>
      <DateField label={t('Follow up again on')} required soon min={today} value={form.credit_follow_on} onChange={(credit_follow_on) => setForm({ ...form, credit_follow_on })} />
      {moves && <DateField label={t('New payment day')} min={today} hint={t('Leave it as it is when the day does not change')} value={form.credit_due} onChange={(credit_due) => setForm({ ...form, credit_due })} />}
    </FormDialog>
  );
}

/** Moves a job, and asks before an unpaid job is handed over or before GP design moves without 50% advance. */
export function useMoveJob(): [(job: Row, to: Stage) => Promise<void>, ReactNode] {
  const [unpaid, setUnpaid] = useState<{ job: Row; message: string; credit: boolean } | null>(null);
  const [due, setDue] = useState('');
  const [follow, setFollow] = useState('');
  const [design, setDesign] = useState<{ job: Row; to: Stage } | null>(null);
  const [back, setBack] = useState<{ job: Row; to: Stage } | null>(null);
  const [deposit, setDeposit] = useState<{ job: Row; to: Stage; message: string } | null>(null);
  const [client, setClient] = useState<{ job: Row; to: Stage } | null>(null);
  const [how, setHow] = useState('');
  const [printer, setPrinter] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const canOverride = may('prices.set');
  async function move(job: Row, to: Stage) {
    if (job.stage === to) return;
    try {
      await send('POST', `/jobs/${job.id}/stage`, { stage: to, from: job.stage });
      toast(t('{number} moved to {stage}', { number: job.number, stage: t(STAGE_LABEL[to]) }));
    } catch (error) {
      if (error instanceof ApiError && error.data.code === 'unpaid') { setReason(''); setFollow(''); setDue(error.data.due && error.data.due >= todayInAddis() ? error.data.due : ''); return setUnpaid({ job, message: error.message, credit: Boolean(error.data.credit) }); }
      if (error instanceof ApiError && error.data.code === 'design') return setDesign({ job, to });
      if (error instanceof ApiError && error.data.code === 'reason') return setBack({ job, to });
      if (error instanceof ApiError && error.data.code === 'deposit') { setReason(''); return setDeposit({ job, to, message: error.message }); }
      if (error instanceof ApiError && error.data.code === 'client_approval') { setHow(''); setPrinter(job.assigned_to ?? null); return setClient({ job, to }); }
      window.dispatchEvent(new Event('data-changed'));
      throw error;
    }
  }
  const dialog = (
    <>
      {unpaid && (
        <FormDialog danger={canOverride} title={t('Hand over unpaid work?')} submit={!canOverride ? t('Ask the sales manager') : unpaid.credit ? t('Hand over on credit') : t('Hand over anyway')} onClose={() => setUnpaid(null)}
          onSubmit={async () => {
            if (canOverride) return send('POST', `/jobs/${unpaid.job.id}/stage`, { stage: 'delivered', from: unpaid.job.stage, allow_unpaid: true, unpaid_reason: reason, ...(unpaid.credit ? { credit_due: due, credit_follow_on: follow } : {}) });
            await send('POST', `/jobs/${unpaid.job.id}/handover`, { reason, ...(unpaid.credit ? { credit_due: due } : {}) });
            toast(t('Asked. You get a notification with the answer.'));
          }}
          extra={<Button onClick={() => { setUnpaid(null); navigate(`/jobs/${unpaid.job.id}?pay=1`); }}>{t('Record payment')}</Button>}>
          <p>{unpaid.message}</p><p>{canOverride ? t('The balance stays in the unpaid list until it is settled.') : t('Only the sales manager or the admin can allow this. Say why, and they answer.')}</p>
          {unpaid.credit && <DateField label={t('When will the customer pay?')} required soon min={todayInAddis()} value={due} onChange={setDue} />}
          {unpaid.credit && canOverride && <DateField label={t('Finance follows up on')} hint={t('Leave it empty to follow up on the payment day')} min={todayInAddis()} value={follow} onChange={setFollow} />}
          <Field label={t('Reason')}><textarea rows={2} required value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
        </FormDialog>
      )}
      {design && <DesignDialog finish job={design.job} onClose={() => setDesign(null)} onDone={() => { move(design.job, design.to).catch((problem) => toast(problem.message)); }} />}
      {back && <ReasonDialog title={back.to === 'design' ? t('What does the customer want changed?') : t('Move back to {stage}?', { stage: t(STAGE_LABEL[back.to]) })} submit={back.to === 'design' ? t('Send back to design') : t('Move back')}
        note={back.to === 'design' ? t('The designer sees this right away. The next design has to be a new one.') : t('The reason stays in the history of the job.')} onClose={() => setBack(null)}
        onSubmit={async (why) => { await send('POST', `/jobs/${back.job.id}/stage`, { stage: back.to, from: back.job.stage, reason: why }); toast(t('{number} moved to {stage}', { number: back.job.number, stage: t(STAGE_LABEL[back.to]) })); }} />}
      {client && (
        <FormDialog title={t('Has the customer approved it?')} submit={t('Yes, the customer approved')} onClose={() => setClient(null)}
          onSubmit={async () => {
            await send('POST', `/jobs/${client.job.id}/stage`, { stage: client.to, from: client.job.stage, client_approved: true, client_note: how, assigned_to: printer });
            toast(t('{number} moved to {stage}', { number: client.job.number, stage: t(STAGE_LABEL[client.to]) }));
          }}>
          <p>{t('Printing starts only after the customer has checked the names, numbers and design of {title}. Your name is saved with this answer.', { title: client.job.title })}</p>
          <Field label={t('How the customer approved')}><input required placeholder={t('For example: WhatsApp, today at 10:30')} value={how} onChange={(event) => setHow(event.target.value)} /></Field>
          <Field label={t('Who does the printing')}><StaffSelect value={printer} onChange={setPrinter} /></Field>
        </FormDialog>
      )}
      {deposit && (
        <FormDialog danger={canOverride} title={t('Advance payment needed')} submit={canOverride ? t('Proceed anyway') : t('OK')} onClose={() => setDeposit(null)}
          onSubmit={async () => {
            if (!canOverride) return;
            try {
              await send('POST', `/jobs/${deposit.job.id}/stage`, { stage: deposit.to, from: deposit.job.stage, deposit_override: true, deposit_reason: reason });
            } catch (error) {
              // Both questions apply when a job skips ahead: the answer about the customer comes first.
              if (error instanceof ApiError && error.data.code === 'client_approval') throw new Error(t('Move it to Client approval first'));
              throw error;
            }
            toast(t('{number} moved to {stage}', { number: deposit.job.number, stage: t(STAGE_LABEL[deposit.to]) }));
          }}
          extra={may('payments.record') && <Button kind="primary" onClick={() => { const jobId = deposit.job.id; setDeposit(null); navigate(`/jobs/${jobId}?pay=1`); }}>{t('Record payment')}</Button>}>
          <p>{deposit.message}</p>
          {canOverride && <Field label={t('Override reason (for trusted client)')}><textarea rows={2} required value={reason} onChange={(e) => setReason(e.target.value)} /></Field>}
        </FormDialog>
      )}
    </>
  );
  return [move, dialog];
}

function JobCard({ job, move, drag }: { job: Row; move: (job: Row, to: Stage) => Promise<void>; drag: (job: Row | null) => void }) {
  const next = movable(job.stage);
  const days = daysBetween(todayInAddis(new Date(job.stage_since)), todayInAddis());
  const needsDeposit = job.stage === 'design' && job.deposit_met === false;
  return (
    <article className="job-card" draggable={may('jobs.move')} onDragStart={(event) => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', job.number); drag(job); }} onDragEnd={() => drag(null)}>
      <Link to={`/jobs/${job.id}`} draggable={false}>{job.title}</Link>
      <div className="small">{job.customer_name}</div>
      <div className="line"><Due day={job.due_date} />{job.urgent ? <Urgent /> : job.assignee && <Person name={job.assignee} />}</div>
      {job.approval !== 'ok' && <div className="line"><span className="warn-text">{t('Price not approved')}</span></div>}
      {needsDeposit && <div className="line"><span className="warn-text">{t('Needs the advance')}</span></div>}
      {job.balance > 0 && job.stage === 'ready' && <div className="line"><span className="bad-text">{t('Owes {amount}', { amount: money(job.balance) })}</span></div>}
      <div className="line">{days > 0 && <span className="muted">{days === 1 ? t('1 day here') : t('{n} days here', { n: days })}</span>}{next && may('jobs.move') && <ActionButton kind="quiet" icon={ArrowRight} run={() => move(job, next)}>{t(STAGE_LABEL[next])}</ActionButton>}</div>
    </article>
  );
}

const patch = (job: Row) => ({ '--patch': job.cancelled_at ? 'var(--line)' : job.stage === 'delivered' ? 'var(--ready)' : `var(--${job.stage})` }) as React.CSSProperties;
/** One line per job, each carrying the colour of its stage. */
function JobTable({ rows, show, move }: { rows: Row[]; show: string; move: (job: Row, to: Stage) => Promise<void> }) {
  const open = show === 'open';
  const day = (job: Row) => (open || (show === 'unpaid' && !job.delivered_at) ? <Due day={job.due_date} /> : formatDate(show === 'cancelled' ? job.cancelled_at : job.delivered_at, lang()));
  return (
    <table className="table stackable job-list"><thead><tr><th>{t('Job')}</th><th>{t('Stage')}</th><th>{t('Customer')}</th><th>{open ? t('Due date') : show === 'cancelled' ? t('Cancelled') : t('Delivered')}</th><th>{t('Assigned to')}</th>{may('money.view') && <th className="num">{t('Balance due')}</th>}{open && may('jobs.move') && <th />}</tr></thead>
      <tbody>{rows.map((job) => {
        const next = movable(job.stage);
        return (
          <tr key={job.id} style={patch(job)}><td><Link to={`/jobs/${job.id}`}>{job.title}</Link> {job.urgent ? <Urgent /> : null}<span className="sub">{job.number}{job.approval !== 'ok' ? ` · ${t('Price not approved')}` : ''}{job.stage === 'design' && job.deposit_met === false ? ` · ${t('Needs the advance')}` : ''}</span></td><td><StageFill job={job} /></td><td>{job.customer_name}</td><td>{day(job)}</td>
            <td>{job.assignee ? <Person name={job.assignee} /> : <span className="muted">{t('Nobody yet')}</span>}</td>{may('money.view') && <td className="num">{job.balance ? money(job.balance) : <span className="muted">{job.cancelled_at ? '—' : t('Paid')}</span>}</td>}
            {open && may('jobs.move') && <td style={{ gridColumn: '1 / -1' }}><div className="actions" style={{ justifyContent: 'flex-end' }}>{next && <ActionButton kind="quiet" icon={ArrowRight} run={() => move(job, next)}>{t(STAGE_LABEL[next])}</ActionButton>}</div></td>}</tr>
        );
      })}</tbody></table>
  );
}

export function JobsPage() {
  const [view, setView] = useState<string>(() => remembered('glamour-jobs-view', 'board'));
  const [stage, setStage] = useState<Stage | null>(null);
  const [q, setQ] = useState('');
  const [show, setShow] = useState('open');
  const [mine, setMine] = useState(false);
  const [dragged, setDragged] = useState<Row | null>(null);
  const [over, setOver] = useState<Stage | null>(null);
  const [move, dialog] = useMoveJob();
  const { data, error } = useApi(`/jobs${params({ q: useDebounced(q), show, mine: mine && '1' })}`);
  const rows: Row[] = data?.rows ?? [];
  const listed = stage && show === 'open' ? rows.filter((job) => job.stage === stage) : rows;
  const board = show === 'open' && view === 'board';
  const list = usePages<Row>(listed, `${q}${show}${mine}${stage}`);
  const choose = (next: string) => { setView(next); remember('glamour-jobs-view', next); };
  const create = may('jobs.edit') && <Button kind="primary" icon={Plus} onClick={() => navigate('/jobs/new')}>{t('New job')}</Button>;
  return (
    <Page wide title={t('Jobs')} actions={<><span className="live-dot">{t('Live')}</span>{create}</>}>
      <div className="toolbar"><SearchBox value={q} onChange={setQ} placeholder={t('Number, customer or job')} /><Tabs label={t('Show')} value={show} onChange={setShow} options={[['open', t('In progress')], ['delivered', t('Delivered')], ...(may('money.view') ? [['unpaid', t('Not paid yet')] as [string, string]] : []), ['cancelled', t('Cancelled')]]} />
        <label className="check"><input type="checkbox" checked={mine} onChange={(event) => setMine(event.target.checked)} />{t('Only my jobs')}</label>
        {show === 'open' && <div className="view"><Tabs label={t('View')} value={view} onChange={choose} options={[['board', t('Board'), Columns3], ['list', t('List'), List]]} /></div>}</div>
      {data && show === 'open' && view === 'list' && rows.length > 0 && <div className="stage-filter" role="group" aria-label={t('Stage')}>{OPEN_STAGES.map((name) => <button key={name} type="button" className={`fill-${name}`} aria-pressed={stage === name} onClick={() => setStage(stage === name ? null : name)}>{t(STAGE_LABEL[name])} <span className="num">{rows.filter((job) => job.stage === name).length}</span></button>)}{stage && <Button kind="quiet" onClick={() => setStage(null)}>{t('Show all stages')}</Button>}</div>}
      {!data ? <Loading error={error} /> : show === 'open' && !rows.length && !q && !mine ? (
        <Panel><Empty action={create}>{t('No open jobs. Accept a proforma, or open a job for a walk-in customer.')}</Empty></Panel>
      ) : board ? (
        <div className="board">{OPEN_STAGES.map((stage) => {
          const jobs = rows.filter((job) => job.stage === stage);
          return (
            <section key={stage} className={`lane ${over === stage && dragged?.stage !== stage ? 'over' : ''}`} aria-label={t(STAGE_LABEL[stage])}
              onDragOver={(event) => { if (dragged) { event.preventDefault(); setOver(stage); } }} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setOver(null); }}
              onDrop={(event) => { event.preventDefault(); setOver(null); if (dragged) move(dragged, stage).catch((problem) => toast(problem.message)); setDragged(null); }}>
              <header><h2 className={`stage-fill fill-${stage}`}>{t(STAGE_LABEL[stage])}</h2><span className="num">{jobs.length}</span></header>
              <Few rows={jobs} first={4} size={60}>{(shown) => shown.map((job) => <JobCard key={job.id} job={job} move={move} drag={setDragged} />)}</Few>
            </section>
          );
        })}</div>
      ) : (
        <Panel>{listed.length ? <><JobTable rows={list.shown} show={show} move={move} />{list.pager}</> : <Empty>{t('No jobs here')}</Empty>}
          {data.count > rows.length && <p className="more">{t('Showing {n} of {total}. Search to narrow the list.', { n: rows.length, total: data.count })}</p>}</Panel>
      )}
      {dialog}
    </Page>
  );
}

export function JobEditor({ id }: { id: number }) {
  const { query } = useLocation();
  const [ready, setReady] = useState(!id);
  const [error, setError] = useState('');
  const { customer, setCustomer, ...chosen } = useCustomer();
  const [form, setForm] = useState({ title: '', due_date: addDays(todayInAddis(), 3), urgent: false, assigned_to: null as number | null, design_by: 'none' as DesignBy, artwork_received: false, instructions: '', artwork: '', updated_at: '' });
  const [pricing, setPricing] = useState<Pricing>(blankPricing);
  const fields = useRef<HTMLDivElement>(null);
  const unsaved = useUnsaved({ customer: customer?.fresh ?? customer?.id, form, pricing });
  usePresetCustomer(id ? 0 : Number(query.get('customer')), (preset) => { unsaved.expect(); setCustomer(preset); });
  useEffect(() => {
    if (!id) return;
    get(`/jobs/${id}`).then(({ job, items }) => {
      setCustomer({ id: job.customer_id, name: job.customer_name, phone: job.customer_phone });
      setForm({ title: job.title, due_date: job.due_date, urgent: Boolean(job.urgent), assigned_to: job.assigned_to, design_by: (job.design_by ?? 'none') as DesignBy, artwork_received: Boolean(job.artwork_received), instructions: job.instructions, artwork: job.artwork, updated_at: job.updated_at });
      setPricing({ items: items.map(toDraft), discount: job.discount || null, vat_rate: job.vat_rate });
      setReady(true);
      unsaved.expect();
    }, (problem: ApiError) => setError(problem.message));
  }, [id]);
  async function save() {
    setError('');
    if (!checkFields(fields.current) || !customer) return;
    try {
      const saved = await send(id ? 'PUT' : 'POST', id ? `/jobs/${id}` : '/jobs', { ...form, ...chosen.body(), items: toItems(pricing.items), discount: pricing.discount ?? 0, vat_rate: pricing.vat_rate });
      unsaved.saved();
      navigate(`/jobs/${saved.id}`, true);
      toast(saved.approval === 'waiting' ? t('Saved. The sales manager was asked to approve the prices.') : t('Job saved'));
    } catch (problem) { if (!chosen.refused(problem)) setError((problem as Error).message); window.scrollTo(0, 0); }
  }
  const title = id ? t('Edit job') : t('New job');
  const back = <Link to={id ? `/jobs/${id}` : '/jobs'}>{id ? t('Back to the job') : t('Jobs')}</Link>;
  if (!ready) return <Page title={title} back={back}>{error ? <div className="notice bad" role="alert">{error}</div> : <Loading />}</Page>;
  return (
    <Page title={title} back={back} actions={<ActionButton kind="primary" icon={Save} run={save}>{t('Save job')}</ActionButton>}>
      {error && <div className="notice bad" role="alert">{error}</div>}
      <div className="stack" ref={fields}>
        <Panel><div className="panel-body fields">
          {id ? <Field label={t('Customer')} className="full"><div className="picked"><strong>{customer?.name}</strong></div></Field> : chosen.field}
          <Field label={t('Job title')}><input required placeholder={t('For example: Launch day banners')} value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} /></Field>
          <DateField label={t('Due date')} required soon value={form.due_date} onChange={(due_date) => setForm({ ...form, due_date })} />
          <Field label={t('Assigned to')}><StaffSelect value={form.assigned_to} onChange={(assigned_to) => setForm({ ...form, assigned_to })} /></Field>
          <Choice label={t('Design')} value={form.design_by} options={(['gp', 'client', 'none'] as DesignBy[]).map((k) => [k, t(DESIGN_BY_LABEL[k])] as [string, string])} onChange={(design_by) => setForm({ ...form, design_by: design_by as DesignBy })} />
          <label className="check"><input type="checkbox" checked={form.urgent} onChange={(event) => setForm({ ...form, urgent: event.target.checked })} />{t('Urgent')}</label>
          {form.design_by === 'client' && <label className="check"><input type="checkbox" checked={form.artwork_received} onChange={(event) => setForm({ ...form, artwork_received: event.target.checked })} />{t('Client artwork received')}</label>}
        </div></Panel>
        <ItemsPanel value={pricing} onChange={setPricing} approval mustAsk={!id} />
        <div className="columns"><Panel><div className="panel-body stack">
          <Field label={t('Instructions for the workshop')}><textarea rows={4} placeholder={t('Paper, colours, finishing, delivery')} value={form.instructions} onChange={(event) => setForm({ ...form, instructions: event.target.value })} /></Field>
          <Field label={t('Where the artwork is')}><input placeholder={t('Folder name or link')} value={form.artwork} onChange={(event) => setForm({ ...form, artwork: event.target.value })} /></Field></div></Panel>
          <TotalsPanel value={pricing} onChange={setPricing} /></div>
      </div>
    </Page>
  );
}

function SendDesignDialog({ job, onClose }: { job: Row; onClose: () => void }) {
  const [assigned, setAssigned] = useState<number | null>(job.assigned_to ?? null);
  const [override, setOverride] = useState(false);
  const [reason, setReason] = useState('');
  const [why, setWhy] = useState('');
  const needsDeposit = job.deposit_met === false;
  const canOverride = may('prices.set');
  return (
    <FormDialog title={t('Send to designers')} submit={t('Send to design')} onClose={onClose}
      onSubmit={async () => {
        await send('POST', `/jobs/${job.id}/send-design`, { assigned_to: assigned, deposit_override: override, deposit_reason: reason, reason: why });
        toast(t('Sent to designers'));
      }}>
      {needsDeposit && (
        <div className="notice bad">
          {may('money.view')
            ? t('Advance payment ({pct}%): {amount} birr is required before work starts.', { pct: job.deposit_percent, amount: money(job.deposit_needed) })
            : t('Waiting for the advance payment before work starts.')}
        </div>
      )}
      <Field label={t('Designer / staff')}><StaffSelect value={assigned} onChange={setAssigned} /></Field>
      {job.stage !== 'design' && <Field label={t('What does the customer want changed?')}><textarea required rows={2} value={why} onChange={(event) => setWhy(event.target.value)} /></Field>}
      {needsDeposit && canOverride && (
        <>
          <label className="check"><input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} />{t('Allow starting without the advance (trusted client)')}</label>
          {override && <Field label={t('Reason')}><textarea required rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>}
        </>
      )}
    </FormDialog>
  );
}

/** More paper than planned, because of a mistake or because the plan was short. The reason protects whoever keeps the stock. */
function ExtraDialog({ job, planned, onClose }: { job: Row; planned: ExpectedMaterial[]; onClose: () => void }) {
  const known = planned.filter((row) => row.material_id);
  const [form, setForm] = useState({ kind: 'reprint', qty: null as number | null, reason: '' });
  const [chosen, setChosen] = useState<Row | undefined>(known.length === 1 ? { id: known[0].material_id, name: known[0].name, unit: known[0].unit } : undefined);
  const free = may('extra.approve') || settings().extra_material === 'take';
  return (
    <FormDialog title={t('Reprint or extra')} submit={free ? t('Take from stock') : t('Ask for approval')} onClose={onClose} onSubmit={async () => {
      const saved = await send('POST', `/jobs/${job.id}/extra`, { ...form, material_id: chosen!.id });
      toast(saved.status === 'approved' ? t('Stock updated') : t('Asked. You get a notification with the answer.'));
    }}>
      <p>{free ? t('It leaves the stock now, and your reason is kept with it.') : t('The manager or finance answers, and the material leaves the stock when they approve.')}</p>
      <Choice label={t('Why')} value={form.kind} options={[['reprint', t('Reprint after a mistake')], ['extra', t('The planned amount is not enough')]]} onChange={(kind) => setForm({ ...form, kind })} />
      <Field label={t('Material')}>{chosen ? <Picked name={chosen.name} onChange={() => setChosen(undefined)} /> : <Picker path="/materials" required problem={t('Choose a material from the list')} placeholder={t('Material')} sub={inStock} onPick={setChosen} />}</Field>
      <Field label={`${t('Quantity')}${chosen ? ` (${t(chosen.unit)})` : ''}`}><NumberInput required positive value={form.qty} onChange={(qty) => setForm({ ...form, qty })} /></Field>
      <Field label={t('What happened')}><textarea required rows={2} placeholder={t('For example: The colour was wrong on two sheets')} value={form.reason} onChange={(event) => setForm({ ...form, reason: event.target.value })} /></Field>
    </FormDialog>
  );
}
function ExtraRow({ row }: { row: Row }) {
  const [refusing, setRefusing] = useState(false);
  const decide = row.status === 'waiting' && may('extra.approve');
  return (
    <li><div><strong>{quantity(row.qty)} {t(row.unit)} {row.name}</strong><span className="sub">{row.kind === 'reprint' ? t('Reprint') : t('Extra material')} · {row.reason} · {row.user_name}</span>{row.decision_note && <span className="sub bad-text">{row.decision_note}</span>}</div>
      <div className="side">{decide ? <span className="actions"><Button onClick={() => setRefusing(true)}>{t('Do not approve')}</Button><ActionButton kind="primary" icon={Check} run={async () => { await send('POST', `/material-requests/${row.id}/decide`, { approved: true }); toast(t('Approved. The stock is updated.')); }}>{t('Approve')}</ActionButton></span>
        : <Tag color={row.status === 'approved' ? 'lime' : row.status === 'refused' ? 'rose' : 'yellow'}>{t(REQUEST_LABEL[row.status as keyof typeof REQUEST_LABEL])}</Tag>}</div>
      {refusing && <ReasonDialog title={t('Do not approve this?')} submit={t('Do not approve')} note={t('Say what to change. {name} is told right away.', { name: row.user_name })} onClose={() => setRefusing(false)} onSubmit={(reason) => send('POST', `/material-requests/${row.id}/decide`, { approved: false, reason })} />}</li>
  );
}

export function JobPage({ id }: { id: number }) {
  const { query } = useLocation();
  const { data, error } = useApi(`/jobs/${id}`);
  const [taking, setTaking] = useState<{ index: number; name: string; qty: number; unit: string; material_id: number | null } | null>(null);
  const [dialog, setDialog] = useState<'pay' | 'refund' | 'use' | 'cancel' | 'design' | 'return' | 'extra' | 'add' | 'refuse' | 'credit' | null>(null);
  const [move, unpaid] = useMoveJob();
  const pay = query.get('pay');
  useEffect(() => { if (pay) setDialog('pay'); }, [pay]);
  const back = <Link to="/jobs">{t('Jobs')}</Link>;
  if (!data) return <Page title={t('Job')} back={back}><Loading error={error} /></Page>;
  const { job, items, events, payments, materials, expected_materials = [], changes = [], watching, watchers = [], requests = [], designs = [] } = data;
  const reached = STAGES.indexOf(job.stage);
  const working = usesMaterial(job.stage);
  const next = movable(job.stage);
  const open = !job.cancelled_at;
  const waiting = job.paid - job.confirmed;
  const designing = open && ['design', 'approval'].includes(job.stage);
  const shown = designs.find((row: Row) => !row.retired && row.kind === 'link')?.url;
  const waits = open && job.approval !== 'ok';
  const cost = materials.reduce((sum: number, row: Row) => sum + (row.cost ?? 0), 0);
  const company = settings();
  const customerName = job.contact_person || job.customer_name;
  const itemSummary = items.map((i: Row) => `• ${i.description} (${quantity(i.qty)} ${t(i.unit)})`).join('\n');
  const greeting = `${t('Hello')} ${customerName},`;
  const signature = `${company.company_name}${company.address ? `\n${company.address}` : ''}${company.pickup_hours ? `\n${company.pickup_hours}` : ''}\n${company.phone}`;
  const owes = job.balance > 0 ? `\n${t('The balance is {amount} birr.', { amount: money(job.balance) })}` : '';
  const message = job.stage === 'ready'
    ? `${greeting}\n${t('Your order {title} is ready for pickup.', { title: job.title })}\n${itemSummary}${owes}\n\n${signature}`
    : job.stage === 'delivered' && job.balance > 0
      ? `${greeting}\n${t('This is a reminder about {title} ({number}).', { title: job.title, number: job.number })}${owes}\n${signature}`
      : job.stage === 'approval'
        ? `${greeting}\n${t('The design for {title} is ready. Please check it and send your approval so we can print.', { title: job.title })}${shown ? `\n${shown}` : ''}\n${signature}` : '';
  const amMessage = job.stage === 'ready'
    ? `ሰላም ${customerName}፣\nትዕዛዝዎ "${job.title}" (${job.number}) ተዘጋጅቶ ለመረከብ ዝግጁ ነው።\n${itemSummary}${job.balance > 0 ? `\nቀሪ ክፍያ: ${money(job.balance)} ብር።` : ''}\n\n${company.company_name}${company.address ? `\n${company.address}` : ''}${company.pickup_hours ? `\n${company.pickup_hours}` : ''}\n${company.phone}`
    : job.stage === 'approval'
      ? `ሰላም ${customerName}፣\nለ"${job.title}" የተዘጋጀው ዲዛይን ዝግጁ ነው። እባክዎ አይተው ማጽደቂያዎን ይላኩልን።${shown ? `\n${shown}` : ''}\n${company.company_name}፣ ${company.phone}`
      : job.stage === 'delivered' && job.balance > 0
        ? `ሰላም ${customerName}፣\nስለ "${job.title}" (${job.number}) ቀሪ ክፍያ (${money(job.balance)} ብር) ለማስታወስ ነው።\n${company.company_name}፣ ${company.phone}` : '';
  const shareSummary = `${job.number} — ${job.title} (${t(STAGE_LABEL[job.stage as Stage])}) · ${t('Due')}: ${formatDate(job.due_date, lang())} / ${ethiopianDate(job.due_date, lang())}`;
  const moreItems = [
    ...(designing && !waits && may('jobs.assign') ? [{ key: 'design', label: t('Send to designers'), icon: Palette, run: () => setDialog('design') }] : []),
    { key: 'ticket', label: t('Job ticket'), icon: Printer, run: () => navigate(`/jobs/${id}/ticket`) },
    ...(open && job.stage !== 'delivered' && may('jobs.edit') ? [{ key: 'cancel', label: t('Cancel this job'), danger: true, run: () => setDialog('cancel') }] : []),
  ];
  const needsDeposit = job.deposit_met === false;
  return (
    <Page title={job.title} back={back} actions={<>
      <ShareLinkButton path={`/jobs/${id}`} summary={shareSummary} />
      <ActionButton icon={watching ? BookmarkFill : Bookmark} run={async () => { await send('POST', `/jobs/${id}/watch`, { watching: !watching }); toast(watching ? t('Stopped following job') : t('Following job updates')); }}>
        {watching ? t('Following') : t('Follow')}
      </ActionButton>
      {open && may('jobs.edit') && <Button icon={Pencil} onClick={() => navigate(`/jobs/${id}/edit`)}>{t('Edit')}</Button>}
      {waits && may('prices.set') && <><Button onClick={() => setDialog('return')}>{t('Send back')}</Button><ActionButton kind="primary" icon={Check} run={async () => { await send('POST', `/jobs/${id}/approve`, { approved: true, updated_at: job.updated_at }); toast(t('Prices approved')); }}>{t('Approve prices')}</ActionButton></>}
      {open && !waits && job.stage === 'approval' && mayMoveTo(session().user!.role, 'approval', 'design') && <Button icon={Pencil} onClick={() => { move(job, 'design').catch((problem) => toast(problem.message)); }}>{t('Customer wants changes')}</Button>}
      {open && !waits && next && may('jobs.move') && <ActionButton kind="primary" icon={ArrowRight} run={() => move(job, next)}>{next === 'approval' && job.design_by === 'gp' ? t('Design finished') : next === 'printing' && job.stage === 'approval' ? t('Customer approved') : t('Move to {stage}', { stage: t(STAGE_LABEL[next]) })}</ActionButton>}
      <ActionMenu items={moreItems} />
    </>}>
      {!open && <div className="notice bad">{t('Cancelled on {date}.', { date: formatDate(job.cancelled_at, lang()) })} {job.cancel_reason} {may('jobs.edit') && <ActionButton run={() => send('POST', `/jobs/${id}/cancel`, { cancelled: false })}>{t('Restore job')}</ActionButton>}</div>}
      {open && job.stage === 'design' && job.design_feedback && <div className="notice"><strong>{t('The customer wants changes')}:</strong> {job.design_feedback}</div>}
      {open && job.stage === 'ready' && job.handover_at && <div className="notice"><p><strong>{t('{name} asks to hand this over before it is paid', { name: job.handover_name })}:</strong> {job.handover_reason}{job.handover_due && <> · {t('Payment day')}: {formatDate(job.handover_due, lang())}</>}</p>
        {may('prices.set') && <div className="actions" style={{ marginTop: 8 }}><Button onClick={() => setDialog('refuse')}>{t('Do not allow')}</Button><ActionButton kind="primary" run={() => move(job, 'delivered')}>{t('Hand over')}</ActionButton></div>}</div>}
      {open && job.stage === 'delivered' && job.balance > 0 && may('money.view') && <div className={job.credit_due && job.credit_due < todayInAddis() ? 'notice bad' : 'notice'}>
        <p><strong>{job.credit_due ? t('On credit until {date}', { date: formatDate(job.credit_due, lang()) }) : t('Delivered and not paid')}</strong> · {t('Balance due: {amount} birr', { amount: money(job.balance) })}{job.credit_name && <> · {t('Allowed by {name}', { name: job.credit_name })}</>}{job.credit_follow_on && <> · {t('Follow up on {date}', { date: formatDate(job.credit_follow_on, lang()) })}</>}</p>
        {(may('money.all') || may('prices.set')) && <div className="actions" style={{ marginTop: 8 }}><Button onClick={() => setDialog('credit')}>{t('Follow up the payment')}</Button></div>}</div>}
      {waits && <section className="panel approval" aria-label={t('Price approval')}>
        <header className="panel-head"><h2>{job.approval === 'returned' ? t('The prices were sent back') : may('prices.set') ? t('{name} asks you to approve these prices', { name: job.created_by_name }) : t('Waiting for the sales manager to approve these prices')}</h2></header>
        {job.approval === 'returned' && <p className="panel-body"><strong>{job.approved_by_name}:</strong> {job.approval_note}</p>}
        {changes.length > 0 && <table className="table"><thead><tr><th>{t('What differs from the price list')}</th><th className="num">{t('List price')}</th><th className="num">{t('This job')}</th></tr></thead><tbody>
          {changes.map((row: Row, index: number) => <tr key={index}><td>{row.description}</td><td className="num">{row.listed === null ? <span className="muted">{t('Not on the list')}</span> : money(row.listed)}</td><td className="num"><strong>{money(row.price)}</strong> / {t(row.unit)}</td></tr>)}</tbody></table>}
        <p className="panel-note">{job.approval === 'returned' ? t('Change the prices and save the job to ask again') : t('Work does not go on and no payment is taken until then')}</p></section>}
      {open && !waits && job.deposit_applies && (job.stage === 'design' || job.design_by === 'gp') && (
        <div className={`deposit-bar ${job.deposit_met ? 'ok' : needsDeposit ? 'blocked' : ''}`}>
          <span>
            <strong>{job.deposit_met ? t('Advance paid / cleared') : waiting > 0 && job.paid >= job.deposit_needed ? t('Finance has not confirmed the advance yet') : t('Needs the advance before work starts')}</strong>
            {may('money.view') && <> · {money(job.confirmed)} / {money(job.deposit_needed)} ETB</>}
            {job.deposit_override_name && <> · {t('Cleared by {name}', { name: job.deposit_override_name })}</>}
          </span>
          <div className="actions">
            {needsDeposit && job.paid < job.deposit_needed && may('payments.record') && <Button kind="primary" onClick={() => setDialog('pay')}>{t('Record payment')}</Button>}
            {open && job.stage === 'design' && may('jobs.assign') && <Button icon={Palette} onClick={() => setDialog('design')}>{t('Send to designers')}</Button>}
          </div>
        </div>
      )}
      <ShortStock rows={data.shortages} />
      <section className="job-head" style={patch(job)} aria-label={t('At a glance')}><div><span className="muted">{t('Stage')}</span><StageFill job={job} /></div>
        <div><span className="muted">{t('Due date')}</span><strong><Due day={job.due_date} done={!open || job.stage === 'delivered'} /></strong></div><div><span className="muted">{t('Assigned to')}</span><strong>{job.assignee ?? t('Nobody yet')}</strong></div>
        <div><span className="muted">{t('Design')}</span><strong>{t(DESIGN_BY_LABEL[(job.design_by ?? 'none') as DesignBy])}</strong></div>
        {job.client_approved_at && <div><span className="muted">{t('Customer approved')}</span><strong>{formatDate(job.client_approved_at, lang())}</strong></div>}
        {may('money.view') && open && <div><span className="muted">{t('Balance due')}</span><strong className={`num ${job.balance > 0 ? 'bad-text' : ''}`}>{job.balance > 0 ? money(job.balance) : t('Paid')}</strong></div>}{job.urgent && open ? <div><Urgent /></div> : null}</section>
      <div className="stepper" role="group" aria-label={t('Stage')}>{STAGES.map((stage, index) => <button key={stage} type="button" className={`${open && index <= reached ? 'reached' : ''} ${index === reached ? `now ${open ? `fill-${stage}` : ''}` : ''}`} aria-current={index === reached ? 'step' : undefined} disabled={!open || index === reached || !mayMoveTo(session().user!.role, job.stage, stage)} style={{ '--patch': stage === 'delivered' ? 'var(--ready)' : `var(--${stage})` } as React.CSSProperties} onClick={() => move(job, stage).catch((problem) => toast(problem.message))}>{t(STAGE_LABEL[stage])}</button>)}</div>
      <div className="columns">
        <div className="stack">
          <Panel title={t('Work to do')}><table className="table"><tbody>{items.map((item: Row, index: number) => {
            const chips = [...Object.entries(item.specs ?? {}).filter(([, v]) => Boolean(v)).map(([k, v]) => `${k}: ${v}`), ...(item.design_by === 'gp' ? [t('Designed by GP')] : item.design_by === 'client' ? [t('Client artwork')] : [])];
            return <tr key={index}><td><strong>{item.description}</strong>{item.width && item.height && <span className="sub">{quantity(item.width)} × {quantity(item.height)} m × {quantity(item.qty)}</span>}{chips.length > 0 && <div className="spec-chips">{chips.map((chip, ci) => <span key={ci} className={`spec-chip ${chip === t('Designed by GP') ? 'gp' : ''}`}>{chip}</span>)}</div>}</td><td className="num">{quantity(item.width && item.height ? billedQuantity(item as LineItem) : item.qty)} {t(item.unit)}</td>{item.line_total !== undefined && <td className="num">{money(item.line_total)}</td>}</tr>;
          })}</tbody></table>
            {(job.instructions || job.artwork || job.design_by === 'client') && <div className="panel-body stack">
              {job.design_by === 'client' && <div className="actions" style={{ alignItems: 'center' }}><span className="spec-chip">{job.artwork_received ? t('Client artwork received') : t('Waiting for client artwork')}</span>{open && may('jobs.move') && <ActionButton kind="quiet" run={() => send('POST', `/jobs/${id}/artwork`, { received: !job.artwork_received })}>{job.artwork_received ? t('Mark waiting') : t('Mark received')}</ActionButton>}</div>}
              {job.instructions && <div><h3>{t('Instructions for the workshop')}</h3><p className="prose">{job.instructions}</p></div>}
              {job.artwork && <div><h3>{t('Where the artwork is')}</h3><p className="prose">{/^https?:\/\/\S+$/.test(job.artwork) ? <a href={job.artwork} target="_blank" rel="noreferrer">{job.artwork}</a> : job.artwork}</p></div>}
            </div>}</Panel>
          {(designs.length > 0 || (designing && job.design_by !== 'none')) && <Panel title={t('Designs')} side={designing && !waits && may('jobs.move') && <Button kind="quiet" icon={Upload} onClick={() => setDialog('add')}>{t('Add design')}</Button>}>
            {designs.length ? <Few rows={designs as Row[]}>{(shown) => <ul className="rows design-list">{shown.map((row) => <DesignRow key={row.id} row={row} />)}</ul>}</Few> : <Empty>{t('No design yet. The designer adds a file or a link when it is finished.')}</Empty>}</Panel>}
          {/* Only those who take material from the store tick it. Sales see on top when something is missing. */}
          {expected_materials.length > 0 && may('stock.use') && (
            <Panel title={t('Materials checklist')} side={<span className="muted small">{expected_materials.filter((m: ExpectedMaterial) => m.done).length} / {expected_materials.length}</span>}>
              {!working && <p className="panel-note">{t('Production ticks these once the job is in printing.')}</p>}
              <div className="expected-list">
                {expected_materials.map((row: ExpectedMaterial, index: number) => (
                  <div key={index} className={`expected-row ${row.done ? 'done' : ''}`}>
                    <input type="checkbox" checked={row.done} disabled={!open || !working || Boolean(row.move_id)} aria-label={row.name}
                      onChange={() => !row.done && (!row.material_id || !row.qty) ? setTaking({ index, name: row.name, qty: row.qty, unit: row.unit, material_id: row.material_id }) : send('POST', `/jobs/${id}/materials/check`, { index, done: !row.done }).then(() => toast(row.done ? t('Updated') : t('Material checked off'))).catch((e) => toast(e.message))} />
                    <div><strong>{row.name}</strong>{!row.material_id && <span className="sub" style={{ display: 'block' }}>{t('Not in the stock list')}</span>}</div>
                    <span className={row.qty ? 'num' : 'muted small'}>{row.qty ? `${quantity(row.qty)} ${t(row.unit)}` : t('Write how much when it is given')}</span>
                    {row.done && <span className="spec-chip gp"><Check size={12} aria-hidden /> {t('Used')}</span>}
                  </div>
                ))}
              </div>
            </Panel>
          )}
          {requests.length > 0 && (may('stock.use') || may('extra.approve')) && <Panel title={t('Reprints and extra material')}><Few rows={requests as Row[]}>{(shown) => <ul className="rows">{shown.map((row) => <ExtraRow key={row.id} row={row} />)}</ul>}</Few></Panel>}
          {(working || materials.length > 0) && (may('stock.use') || may('costs')) && <UsedMaterial materials={materials} taken={data.taken} planned={expected_materials} side={open && working && may('stock.use') && <span className="actions"><Button kind="quiet" onClick={() => setDialog('extra')}>{t('Reprint or extra')}</Button><Button kind="quiet" icon={Package} onClick={() => setDialog('use')}>{t('Use material')}</Button></span>} />}
          <Panel title={t('Notes and history')} side={watchers.length > 0 && <span className="small muted">{watchers.map((w: Row) => w.name).join(', ')}</span>}>
            <NoteForm topic="job" id={id} />
            <Few rows={events as Row[]}>{(shown) => <ul className="timeline">{shown.map((event) => <li key={event.id}>{event.to_stage && <strong className="moved" style={patch({ stage: event.to_stage })}>{event.from_stage ? t('Moved to {stage}', { stage: t(STAGE_LABEL[event.to_stage as Stage]) }) : t('Job opened')}</strong>}{event.urgent ? <Urgent /> : null}{event.note && <NoteText>{event.note}</NoteText>}<p className="small muted">{formatTime(event.created_at, lang())} · {event.user_name}</p></li>)}</ul>}</Few></Panel>
        </div>
        <div className="stack">
          {may('money.view') && <Panel title={t('Payment')}><div className="panel-body stack"><Sum sum={job}><div><span className="muted">{t('Paid')}</span><span className="num">{money(job.paid)}</span></div><div style={{ fontWeight: 600 }}><span>{t('Balance due')}</span><span className={`num ${job.balance > 0 ? 'bad-text' : ''}`}>{money(job.balance)}</span></div></Sum>
            {open && !waits && job.balance > 0 && may('payments.record') && <Button kind={next ? 'plain' : 'primary'} onClick={() => setDialog('pay')}>{t('Record payment')}</Button>}
            {!open && job.paid > 0 && may('payments.void') && <Button onClick={() => setDialog('refund')}>{t('Record refund')}</Button>}</div>
            {payments.length > 0 && <Few rows={payments as Row[]}>{(shown) => <ul className="rows">{shown.map((row) => <li key={row.id}><div><Link to={`/payments/${row.id}`}>{row.number}</Link><span className="sub">{formatDate(row.paid_on, lang())} · {t(row.method)}{!row.confirmed_at && !row.voided_at && ` · ${t('Not confirmed yet')}`}</span></div><div className="side num" style={row.voided_at ? { textDecoration: 'line-through' } : undefined}>{money(row.amount)}</div></li>)}</ul>}</Few>}</Panel>}
          <Panel title={t('Details')}><dl className="facts panel-body">
            <dt>{t('Customer')}</dt><dd>{may('customers.view') ? <Link to={`/customers/${job.customer_id}`}>{job.customer_name}</Link> : job.customer_name}</dd>
            {job.customer_phone && <><dt>{t('Phone')}</dt><dd><a href={`tel:${job.customer_phone}`}>{job.customer_phone}</a></dd></>}
            <dt>{t('Due date')}</dt><dd><Due day={job.due_date} done={!open || job.stage === 'delivered'} /> {job.urgent ? <Urgent /> : null}</dd>
            <dt>{t('Number')}</dt><dd>{job.number}</dd>
            {job.proforma_number && may('proformas.view') && <><dt>{t('Proforma')}</dt><dd><Link to={`/proformas/${job.proforma_id}`}>{job.proforma_number}</Link></dd></>}
            {may('costs') && cost > 0 && <><dt>{t('Material cost')}</dt><dd className="num" style={{ textAlign: 'left' }}>{money(cost)}</dd><dt>{t('Left after material')}</dt><dd className="num" style={{ textAlign: 'left' }}>{money(job.subtotal - job.discount - cost)}</dd></>}</dl>
            <div className="panel-body"><Field label={t('Assigned to')}>{open && may('jobs.assign') ? <StaffSelect value={job.assigned_to} onChange={(assigned_to) => send('POST', `/jobs/${id}/assign`, { assigned_to }).catch((problem) => toast(problem.message))} /> : <span>{job.assignee ?? t('Nobody yet')}</span>}</Field></div></Panel>
          {open && message && may('customers.view') && <Panel title={t('Tell the customer')}><div className="panel-body stack"><p className="prose muted">{message}</p><div className="actions"><MessageButtons phone={job.customer_phone} text={message} altText={amMessage ? { label: 'አማርኛ', text: amMessage } : undefined} /></div></div></Panel>}
        </div>
      </div>
      {unpaid}
      {dialog === 'return' && <ReasonDialog title={t('Send the prices back?')} submit={t('Send back')} note={t('Say what to change. {name} is told right away.', { name: job.created_by_name })} onClose={() => setDialog(null)} onSubmit={(reason) => send('POST', `/jobs/${id}/approve`, { approved: false, reason, updated_at: job.updated_at })} />}
      {taking && <UseMaterialDialog job={job} planned={taking} onClose={() => setTaking(null)} />}
      {dialog === 'credit' && <CreditDialog job={job} onClose={() => setDialog(null)} />}
      {dialog === 'add' && <DesignDialog job={job} onClose={() => setDialog(null)} />}
      {dialog === 'refuse' && <ReasonDialog title={t('Do not allow the handover?')} submit={t('Do not allow')} note={t('Say what to change. {name} is told right away.', { name: job.handover_name })} onClose={() => setDialog(null)} onSubmit={(why) => send('POST', `/jobs/${id}/handover/refuse`, { reason: why })} />}
      {dialog === 'design' && <SendDesignDialog job={job} onClose={() => setDialog(null)} />}
      {(dialog === 'pay' || dialog === 'refund') && <PaymentDialog job={job} refund={dialog === 'refund'} onClose={() => { setDialog(null); if (pay) navigate(`/jobs/${id}`, true); }} />}
      {dialog === 'extra' && <ExtraDialog job={job} planned={expected_materials} onClose={() => setDialog(null)} />}
      {dialog === 'use' && <UseMaterialDialog job={job} onClose={() => setDialog(null)} />}
      {dialog === 'cancel' && <ReasonDialog title={t('Cancel this job?')} submit={t('Cancel the job')} note={job.paid > 0 ? t('The customer has paid {amount} birr. It will show under refunds until you return it.', { amount: money(job.paid) }) : undefined} onClose={() => setDialog(null)} onSubmit={(reason) => send('POST', `/jobs/${id}/cancel`, { reason })} />}
    </Page>
  );
}

export function JobTicket({ id }: { id: number }) {
  const { data, error } = useApi(`/jobs/${id}`);
  const back = <Link to={`/jobs/${id}`}>{t('Back to the job')}</Link>;
  if (!data) return <Page title={t('Job ticket')} back={back}><Loading error={error} /></Page>;
  const { job, items, expected_materials = [] } = data;
  return (
    <Page title={t('Job ticket')} back={back} actions={<PaperButtons main name={`${job.number} ${t('Job ticket')}`} />}>
      <Sheet title="Job ticket" am="የሥራ ትዕዛዝ" number={job.number} sign={[<Two en="Checked by" am="ያረጋገጠው" />, <Two en="Received by" am="የተረከበው" />]}>
        <div className="doc-meta"><div><h3><Two en="Customer" am="ደንበኛ" /></h3><div className="to">{job.customer_name}</div><div>{job.title}</div></div>
          <dl className="facts"><dt><Two en="Due" am="ማስረከቢያ" /></dt><dd><DocDate day={job.due_date} /></dd><dt><Two en="Assigned to" am="የተመደበው" /></dt><dd>{job.assignee ?? '—'}</dd><dt><Two en="Design" am="ዲዛይን" /></dt><dd>{DESIGN_BY_LABEL[(job.design_by ?? 'none') as DesignBy]}</dd>{job.urgent ? <><dt /><dd><strong><Two en="URGENT" am="አስቸኳይ" /></strong></dd></> : null}</dl></div>
        <DocItems items={items} prices={false} />
        {expected_materials.length > 0 && (
          <div style={{ paddingTop: 16 }}>
            <h3><Two en="Materials checklist" am="የዕቃ ዝርዝር" /></h3>
            <table className="doc-table"><thead><tr><th>✓</th><th><Two en="Material" am="ዕቃ" /></th><th className="num"><Two en="Qty" am="ብዛት" /></th><th><Two en="Unit" am="መለኪያ" /></th></tr></thead>
              <tbody>{expected_materials.map((row: ExpectedMaterial, idx: number) => <tr key={idx}><td>{row.done ? '☑' : '☐'}</td><td>{row.name}</td><td className="num">{row.qty ? quantity(row.qty) : ''}</td><td>{row.unit}</td></tr>)}</tbody></table>
          </div>
        )}
        <div style={{ padding: '20px 0' }}><h3><Two en="Instructions" am="መመሪያ" /></h3><p className="prose">{job.instructions || '—'}</p>{job.artwork && <p className="prose" style={{ marginTop: 12 }}><strong><Two en="Artwork" am="ዲዛይን ፋይል" />:</strong> {job.artwork}</p>}</div>
        <table className="doc-table"><thead><tr><th><Two en="Stage" am="ደረጃ" /></th><th><Two en="Done by" am="የሠራው" /></th><th><Two en="Date" am="ቀን" /></th><th><Two en="Material used" am="የተጠቀመው ዕቃ" /></th></tr></thead><tbody>{STAGES.slice(0, 4).map((stage) => <tr key={stage} style={{ height: 40 }}><td><Two en={STAGE_LABEL[stage]} am={am[STAGE_LABEL[stage]]} /></td><td /><td /><td /></tr>)}</tbody></table>
      </Sheet>
      {!may('money.view') && <p className="muted small no-print" style={{ marginTop: 12 }}>{t('Prices are not printed on job tickets')}</p>}
    </Page>
  );
}
