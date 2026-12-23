import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, Columns3, List, Package, Pencil, Plus, Printer, Save } from 'lucide-react';
import { addDays, billedQuantity, daysBetween, formatDate, formatTime, money, nextStage, OPEN_STAGES, quantity, STAGE_LABEL, STAGES, todayInAddis, type LineItem, type Stage } from '../../shared/domain.ts';
import { am } from '../am.ts';
import { lang, t } from '../i18n.ts';
import { ApiError, get, Link, may, navigate, params, send, session, settings, toast, useApi, useDebounced, useLocation, useUnsaved, type Row } from '../lib.tsx';
import { ActionButton, Button, checkFields, DateField, Empty, Field, FormDialog, Loading, MessageButtons, Page, Panel, ReasonDialog, remember, remembered, SearchBox, StageFill, Tabs } from '../ui.tsx';
import { useCustomer, usePresetCustomer } from './Customers.tsx';
import { DocDate, DocItems, printSheet, Sheet, Two } from './Document.tsx';
import { blankPricing, ItemsPanel, Sum, toDraft, toItems, TotalsPanel, type Pricing } from './Items.tsx';
import { PaymentDialog } from './Money.tsx';
import { NoteForm, NoteText } from './Notes.tsx';
import { UseMaterialDialog } from './Stock.tsx';
import { Due } from './Today.tsx';

export function StaffSelect({ value, onChange, ...field }: { value: number | null; onChange: (value: number | null) => void }) {
  const { data } = useApi('/people');
  return <select {...field} value={value ?? ''} onChange={(event) => onChange(event.target.value ? Number(event.target.value) : null)}><option value="">{t('Nobody yet')}</option>{(data?.rows ?? []).map((person: Row) => <option key={person.id} value={person.id}>{person.name}</option>)}</select>;
}

/** Moves a job, and asks before an unpaid job is handed over. */
export function useMoveJob(): [(job: Row, to: Stage) => Promise<void>, ReactNode] {
  const [unpaid, setUnpaid] = useState<{ job: Row; message: string } | null>(null);
  async function move(job: Row, to: Stage) {
    if (job.stage === to) return;
    try {
      await send('POST', `/jobs/${job.id}/stage`, { stage: to, from: job.stage });
      toast(t('{number} moved to {stage}', { number: job.number, stage: t(STAGE_LABEL[to]) }));
    } catch (error) {
      if (error instanceof ApiError && error.data.code === 'unpaid') return setUnpaid({ job, message: error.message });
      window.dispatchEvent(new Event('data-changed'));
      throw error;
    }
  }
  const dialog = unpaid && (
    <FormDialog danger title={t('Hand over unpaid work?')} submit={t('Hand over anyway')} onClose={() => setUnpaid(null)} onSubmit={() => send('POST', `/jobs/${unpaid.job.id}/stage`, { stage: 'delivered', from: unpaid.job.stage, allow_unpaid: true })}
      extra={<Button onClick={() => { setUnpaid(null); navigate(`/jobs/${unpaid.job.id}?pay=1`); }}>{t('Record payment')}</Button>}>
      <p>{unpaid.message}</p><p>{t('The balance stays in the unpaid list until it is settled.')}</p></FormDialog>
  );
  return [move, dialog];
}

function JobCard({ job, move, drag }: { job: Row; move: (job: Row, to: Stage) => Promise<void>; drag: (job: Row | null) => void }) {
  const next = nextStage(job.stage);
  const days = daysBetween(todayInAddis(new Date(job.stage_since)), todayInAddis());
  return (
    <article className="job-card" draggable={may('jobs.move')} onDragStart={(event) => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', job.number); drag(job); }} onDragEnd={() => drag(null)}>
      <Link to={`/jobs/${job.id}`} draggable={false}>{job.title}</Link>
      <div className="small">{job.customer_name}</div>
      <div className="line"><Due day={job.due_date} />{job.urgent ? <span className="tag tag-urgent">{t('Urgent')}</span> : <span className="muted">{job.assignee}</span>}</div>
      {job.balance > 0 && job.stage === 'ready' && <div className="line"><span className="bad-text">{t('Owes {amount}', { amount: money(job.balance) })}</span></div>}
      <div className="line">{days > 0 && <span className="muted">{days === 1 ? t('1 day here') : t('{n} days here', { n: days })}</span>}{next && may('jobs.move') && <ActionButton kind="quiet" icon={ArrowRight} run={() => move(job, next)}>{t(STAGE_LABEL[next])}</ActionButton>}</div>
    </article>
  );
}

const patch = (job: Row) => ({ '--patch': job.cancelled_at ? 'var(--line)' : job.stage === 'delivered' ? 'var(--ready)' : `var(--${job.stage})` }) as React.CSSProperties;
/** One line per job, each carrying the colour of its stage. */
function JobTable({ rows, show, move }: { rows: Row[]; show: string; move: (job: Row, to: Stage) => Promise<void> }) {
  const open = show === 'open';
  const day = (job: Row) => (open ? <Due day={job.due_date} /> : formatDate(show === 'delivered' ? job.delivered_at : job.cancelled_at, lang()));
  return (
    <table className="table stackable job-list"><thead><tr><th>{t('Job')}</th><th>{t('Stage')}</th><th>{t('Customer')}</th><th>{open ? t('Due date') : show === 'delivered' ? t('Delivered') : t('Cancelled')}</th><th>{t('Assigned to')}</th>{may('money.view') && <th className="num">{t('Balance due')}</th>}{open && may('jobs.move') && <th />}</tr></thead>
      <tbody>{rows.map((job) => {
        const next = nextStage(job.stage);
        return (
          <tr key={job.id} style={patch(job)}><td><Link to={`/jobs/${job.id}`}>{job.title}</Link> {job.urgent ? <span className="tag tag-urgent">{t('Urgent')}</span> : null}<span className="sub">{job.number}</span></td><td><StageFill job={job} /></td><td>{job.customer_name}</td><td>{day(job)}</td>
            <td>{job.assignee ?? <span className="muted">{t('Nobody yet')}</span>}</td>{may('money.view') && <td className="num">{job.balance ? money(job.balance) : <span className="muted">{job.cancelled_at ? '—' : t('Paid')}</span>}</td>}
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
  const choose = (next: string) => { setView(next); remember('glamour-jobs-view', next); };
  const create = may('jobs.edit') && <Button kind="primary" icon={Plus} onClick={() => navigate('/jobs/new')}>{t('New job')}</Button>;
  return (
    <Page wide title={t('Jobs')} actions={create}>
      <div className="toolbar"><SearchBox value={q} onChange={setQ} placeholder={t('Number, customer or job')} /><Tabs label={t('Show')} value={show} onChange={setShow} options={[['open', t('In progress')], ['delivered', t('Delivered')], ['cancelled', t('Cancelled')]]} />
        <label className="check"><input type="checkbox" checked={mine} onChange={(event) => setMine(event.target.checked)} />{t('Only my jobs')}</label>
        {show === 'open' && <div className="tabs view" role="group" aria-label={t('View')}><button type="button" aria-pressed={view === 'board'} onClick={() => choose('board')}><Columns3 size={16} aria-hidden /> {t('Board')}</button><button type="button" aria-pressed={view === 'list'} onClick={() => choose('list')}><List size={16} aria-hidden /> {t('List')}</button></div>}</div>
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
              <div className={`patch ink-${stage}`} /><header><h2>{t(STAGE_LABEL[stage])}</h2><span className="num">{jobs.length}</span></header>
              {jobs.map((job) => <JobCard key={job.id} job={job} move={move} drag={setDragged} />)}
            </section>
          );
        })}</div>
      ) : (
        <Panel>{listed.length ? <JobTable rows={listed} show={show} move={move} /> : <Empty>{t('No jobs here')}</Empty>}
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
  const [form, setForm] = useState({ title: '', due_date: addDays(todayInAddis(), 3), urgent: false, assigned_to: null as number | null, instructions: '', artwork: '', updated_at: '' });
  const [pricing, setPricing] = useState<Pricing>(blankPricing);
  const fields = useRef<HTMLDivElement>(null);
  const unsaved = useUnsaved({ customer: customer?.fresh ?? customer?.id, form, pricing });
  usePresetCustomer(id ? 0 : Number(query.get('customer')), (preset) => { unsaved.expect(); setCustomer(preset); });
  useEffect(() => {
    if (!id) return;
    get(`/jobs/${id}`).then(({ job, items }) => {
      setCustomer({ id: job.customer_id, name: job.customer_name, phone: job.customer_phone });
      setForm({ title: job.title, due_date: job.due_date, urgent: Boolean(job.urgent), assigned_to: job.assigned_to, instructions: job.instructions, artwork: job.artwork, updated_at: job.updated_at });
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
      toast(t('Job saved'));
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
          <label className="check"><input type="checkbox" checked={form.urgent} onChange={(event) => setForm({ ...form, urgent: event.target.checked })} />{t('Urgent')}</label>
        </div></Panel>
        <ItemsPanel value={pricing} onChange={setPricing} />
        <div className="columns"><Panel><div className="panel-body stack">
          <Field label={t('Instructions for the workshop')}><textarea rows={4} placeholder={t('Paper, colours, finishing, delivery')} value={form.instructions} onChange={(event) => setForm({ ...form, instructions: event.target.value })} /></Field>
          <Field label={t('Where the artwork is')}><input placeholder={t('Folder name or link')} value={form.artwork} onChange={(event) => setForm({ ...form, artwork: event.target.value })} /></Field></div></Panel>
          <TotalsPanel value={pricing} onChange={setPricing} /></div>
      </div>
    </Page>
  );
}

export function JobPage({ id }: { id: number }) {
  const { query } = useLocation();
  const { data, error } = useApi(`/jobs/${id}`);
  const [dialog, setDialog] = useState<'pay' | 'refund' | 'use' | 'cancel' | null>(null);
  const [move, unpaid] = useMoveJob();
  const pay = query.get('pay');
  useEffect(() => { if (pay) setDialog('pay'); }, [pay]);
  const back = <Link to="/jobs">{t('Jobs')}</Link>;
  if (!data) return <Page title={t('Job')} back={back}><Loading error={error} /></Page>;
  const { job, items, events, payments, materials } = data;
  const reached = STAGES.indexOf(job.stage);
  const next = nextStage(job.stage);
  const open = !job.cancelled_at;
  const cost = materials.reduce((sum: number, row: Row) => sum + (row.cost ?? 0), 0);
  const greeting = `${t('Hello')} ${job.contact_person || job.customer_name},`;
  const signature = `${settings().company_name}, ${settings().phone}`;
  const owes = job.balance > 0 ? ` ${t('The balance is {amount} birr.', { amount: money(job.balance) })}` : '';
  const message = job.stage === 'ready' ? `${greeting}\n${t('Your order {title} is ready for pickup.', { title: job.title })}${owes}\n${signature}`
    : job.stage === 'delivered' && job.balance > 0 ? `${greeting}\n${t('This is a reminder about {title} ({number}).', { title: job.title, number: job.number })}${owes}\n${signature}`
    : job.stage === 'approval' ? `${greeting}\n${t('The design for {title} is ready. Please check it and send your approval so we can print.', { title: job.title })}\n${signature}` : '';
  return (
    <Page title={job.title} back={back} actions={<>
      {open && may('jobs.edit') && <Button icon={Pencil} onClick={() => navigate(`/jobs/${id}/edit`)}>{t('Edit')}</Button>}
      <Button icon={Printer} onClick={() => navigate(`/jobs/${id}/ticket`)}>{t('Job ticket')}</Button>
      {open && next && may('jobs.move') && <ActionButton kind="primary" icon={ArrowRight} run={() => move(job, next)}>{t('Move to {stage}', { stage: t(STAGE_LABEL[next]) })}</ActionButton>}
    </>}>
      {!open && <div className="notice bad">{t('Cancelled on {date}.', { date: formatDate(job.cancelled_at, lang()) })} {job.cancel_reason} {may('jobs.edit') && <ActionButton run={() => send('POST', `/jobs/${id}/cancel`, { cancelled: false })}>{t('Restore job')}</ActionButton>}</div>}
      <section className="job-head" style={patch(job)} aria-label={t('At a glance')}><div><span className="muted">{t('Stage')}</span><StageFill job={job} /></div>
        <div><span className="muted">{t('Due date')}</span><strong><Due day={job.due_date} done={!open || job.stage === 'delivered'} /></strong></div><div><span className="muted">{t('Assigned to')}</span><strong>{job.assignee ?? t('Nobody yet')}</strong></div>
        {may('money.view') && open && <div><span className="muted">{t('Balance due')}</span><strong className={`num ${job.balance > 0 ? 'bad-text' : ''}`}>{job.balance > 0 ? money(job.balance) : t('Paid')}</strong></div>}{job.urgent && open ? <div><span className="tag tag-urgent">{t('Urgent')}</span></div> : null}</section>
      <div className="stepper" role="group" aria-label={t('Stage')}>{STAGES.map((stage, index) => <button key={stage} type="button" className={`${open && index <= reached ? 'reached' : ''} ${index === reached ? `now ${open ? `fill-${stage}` : ''}` : ''}`} aria-current={index === reached ? 'step' : undefined} disabled={!open || index === reached || !may('jobs.move')} style={{ '--patch': stage === 'delivered' ? 'var(--ready)' : `var(--${stage})` } as React.CSSProperties} onClick={() => move(job, stage).catch((problem) => toast(problem.message))}>{t(STAGE_LABEL[stage])}</button>)}</div>
      <div className="columns">
        <div className="stack">
          <Panel title={t('Work to do')}><table className="table"><tbody>{items.map((item: Row, index: number) => <tr key={index}><td><strong>{item.description}</strong>{item.width && item.height && <span className="sub">{quantity(item.width)} × {quantity(item.height)} m × {quantity(item.qty)}</span>}</td><td className="num">{quantity(item.width && item.height ? billedQuantity(item as LineItem) : item.qty)} {t(item.unit)}</td>{item.line_total !== undefined && <td className="num">{money(item.line_total)}</td>}</tr>)}</tbody></table>
            {(job.instructions || job.artwork) && <div className="panel-body stack" style={{ borderTop: '1px solid var(--line)' }}>{job.instructions && <div><h3>{t('Instructions for the workshop')}</h3><p className="prose">{job.instructions}</p></div>}{job.artwork && <div><h3>{t('Where the artwork is')}</h3><p className="prose">{/^https?:\/\/\S+$/.test(job.artwork) ? <a href={job.artwork} target="_blank" rel="noreferrer">{job.artwork}</a> : job.artwork}</p></div>}</div>}</Panel>
          <Panel title={t('Material used')} side={open && may('stock.use') && <Button kind="quiet" icon={Package} onClick={() => setDialog('use')}>{t('Use material')}</Button>}>{materials.length ? <table className="table"><tbody>{materials.map((row: Row) => <tr key={row.material_id}><td><Link to={`/stock/${row.material_id}`}>{row.name}</Link>{row.wasted > 0 && <span className="sub">{t('{n} wasted', { n: `${quantity(row.wasted)} ${t(row.unit)}` })}</span>}</td><td className="num">{quantity(row.used)} {t(row.unit)}</td>{row.cost !== undefined && <td className="num">{money(row.cost)}</td>}</tr>)}</tbody></table> : <Empty>{t('Record paper, flex and ink here, and stock goes down by the same amount')}</Empty>}</Panel>
          <Panel title={t('History')}>
            <NoteForm topic="job" id={id} />
            <ul className="timeline" style={{ borderTop: '1px solid var(--line)' }}>{events.map((event: Row) => <li key={event.id}>{event.to_stage && <strong className="moved" style={patch({ stage: event.to_stage })}>{event.from_stage ? t('Moved to {stage}', { stage: t(STAGE_LABEL[event.to_stage as Stage]) }) : t('Job opened')}</strong>}{event.note && <NoteText>{event.note}</NoteText>}<p className="small muted">{formatTime(event.created_at, lang())} · {event.user_name}</p></li>)}</ul></Panel>
        </div>
        <div className="stack">
          {may('money.view') && <Panel title={t('Payment')}><div className="panel-body stack"><Sum sum={job}><div><span className="muted">{t('Paid')}</span><span className="num">{money(job.paid)}</span></div><div style={{ fontWeight: 600 }}><span>{t('Balance due')}</span><span className={`num ${job.balance > 0 ? 'bad-text' : ''}`}>{money(job.balance)}</span></div></Sum>
            {open && job.balance > 0 && may('payments.record') && <Button kind={next ? 'plain' : 'primary'} onClick={() => setDialog('pay')}>{t('Record payment')}</Button>}
            {!open && job.paid > 0 && may('payments.void') && <Button onClick={() => setDialog('refund')}>{t('Record refund')}</Button>}</div>
            {payments.length > 0 && <ul className="rows" style={{ borderTop: '1px solid var(--line)' }}>{payments.map((row: Row) => <li key={row.id}><div><Link to={`/payments/${row.id}`}>{row.number}</Link><span className="sub">{formatDate(row.paid_on, lang())} · {t(row.method)}</span></div><div className="side num" style={row.voided_at ? { textDecoration: 'line-through' } : undefined}>{money(row.amount)}</div></li>)}</ul>}</Panel>}
          <Panel title={t('Details')}><dl className="facts panel-body">
            <dt>{t('Customer')}</dt><dd>{may('customers.view') ? <Link to={`/customers/${job.customer_id}`}>{job.customer_name}</Link> : job.customer_name}</dd>
            {job.customer_phone && <><dt>{t('Phone')}</dt><dd><a href={`tel:${job.customer_phone}`}>{job.customer_phone}</a></dd></>}
            <dt>{t('Due date')}</dt><dd><Due day={job.due_date} done={!open || job.stage === 'delivered'} /> {job.urgent ? <span className="tag tag-urgent">{t('Urgent')}</span> : null}</dd>
            <dt>{t('Number')}</dt><dd>{job.number}</dd>
            {job.proforma_number && may('proformas.view') && <><dt>{t('Proforma')}</dt><dd><Link to={`/proformas/${job.proforma_id}`}>{job.proforma_number}</Link></dd></>}
            {may('costs') && cost > 0 && <><dt>{t('Material cost')}</dt><dd className="num" style={{ textAlign: 'left' }}>{money(cost)}</dd><dt>{t('Left after material')}</dt><dd className="num" style={{ textAlign: 'left' }}>{money(job.subtotal - job.discount - cost)}</dd></>}</dl>
            <div className="panel-body" style={{ paddingTop: 0 }}><Field label={t('Assigned to')}>{open && may('jobs.move') ? <StaffSelect value={job.assigned_to} onChange={(assigned_to) => send('POST', `/jobs/${id}/assign`, { assigned_to }).catch((problem) => toast(problem.message))} /> : <span>{job.assignee ?? t('Nobody yet')}</span>}</Field></div></Panel>
          {open && message && may('customers.view') && <Panel title={t('Tell the customer')}><div className="panel-body stack"><p className="prose muted">{message}</p><div className="actions"><MessageButtons phone={job.customer_phone} text={message} /></div></div></Panel>}
          {open && job.stage !== 'delivered' && may('jobs.edit') && <Button kind="quiet" onClick={() => setDialog('cancel')}>{t('Cancel this job')}</Button>}
        </div>
      </div>
      {unpaid}
      {(dialog === 'pay' || dialog === 'refund') && <PaymentDialog job={job} refund={dialog === 'refund'} onClose={() => { setDialog(null); if (pay) navigate(`/jobs/${id}`, true); }} />}
      {dialog === 'use' && <UseMaterialDialog job={job} onClose={() => setDialog(null)} />}
      {dialog === 'cancel' && <ReasonDialog title={t('Cancel this job?')} submit={t('Cancel the job')} note={job.paid > 0 ? t('The customer has paid {amount} birr. It will show under refunds until you return it.', { amount: money(job.paid) }) : undefined} onClose={() => setDialog(null)} onSubmit={(reason) => send('POST', `/jobs/${id}/cancel`, { reason })} />}
    </Page>
  );
}

export function JobTicket({ id }: { id: number }) {
  const { data, error } = useApi(`/jobs/${id}`);
  const back = <Link to={`/jobs/${id}`}>{t('Back to the job')}</Link>;
  if (!data) return <Page title={t('Job ticket')} back={back}><Loading error={error} /></Page>;
  const { job, items } = data;
  return (
    <Page title={t('Job ticket')} back={back} actions={<Button kind="primary" icon={Printer} onClick={() => printSheet(`${job.number} ${t('Job ticket')}`)}>{t('Print or save PDF')}</Button>}>
      <Sheet title="Job ticket" am="የሥራ ትዕዛዝ" number={job.number} sign={[<Two en="Checked by" am="ያረጋገጠው" />, <Two en="Received by" am="የተረከበው" />]}>
        <div className="doc-meta"><div><h3><Two en="Customer" am="ደንበኛ" /></h3><div className="to">{job.customer_name}</div><div>{job.title}</div></div>
          <dl className="facts"><dt><Two en="Due" am="ማስረከቢያ" /></dt><dd><DocDate day={job.due_date} /></dd><dt><Two en="Assigned to" am="የተመደበው" /></dt><dd>{job.assignee ?? '—'}</dd>{job.urgent ? <><dt /><dd><strong><Two en="URGENT" am="አስቸኳይ" /></strong></dd></> : null}</dl></div>
        <DocItems items={items} prices={false} />
        <div style={{ padding: '20px 0' }}><h3><Two en="Instructions" am="መመሪያ" /></h3><p className="prose">{job.instructions || '—'}</p>{job.artwork && <p className="prose" style={{ marginTop: 12 }}><strong><Two en="Artwork" am="ዲዛይን ፋይል" />:</strong> {job.artwork}</p>}</div>
        <table className="doc-table"><thead><tr><th><Two en="Stage" am="ደረጃ" /></th><th><Two en="Done by" am="የሠራው" /></th><th><Two en="Date" am="ቀን" /></th><th><Two en="Material used" am="የተጠቀመው ዕቃ" /></th></tr></thead><tbody>{STAGES.slice(0, 4).map((stage) => <tr key={stage} style={{ height: 40 }}><td><Two en={STAGE_LABEL[stage]} am={am[STAGE_LABEL[stage]]} /></td><td /><td /><td /></tr>)}</tbody></table>
      </Sheet>
      {session().user!.role === 'production' && <p className="muted small no-print" style={{ marginTop: 12 }}>{t('Prices are not printed on job tickets')}</p>}
    </Page>
  );
}
