import { useEffect, useState } from 'react';
import { Download, FileText, Pencil, Plus, Upload } from '../icons.ts';
import { CONTACT_KINDS, formatDate, money, SOURCES, todayInAddis } from '../../shared/domain.ts';
import { lang, t } from '../i18n.ts';
import { ApiError, downloadCsv, get, Link, may, navigate, params, send, toast, useApi, useDebounced, type Row } from '../lib.tsx';
import { ActionButton, Button, Choice, DateField, Empty, Field, FormDialog, Loading, OpportunityTag, Page, Panel, Picked, Picker, ProformaTag, SearchBox, Select, StageTag, Tabs, usePages, Few } from '../ui.tsx';
import { ImportDialog } from './Import.tsx';
import { NotesPanel } from './Notes.tsx';
import { OpenChat } from './Telegram.tsx';

const BLANK = { name: '', contact_person: '', phone: '', alt_phone: '', email: '', tin: '', address: '', source: '', notes: '' };

export function CustomerDialog({ customer, name = '', onClose, onSaved }: { customer?: Row; name?: string; onClose: () => void; onSaved?: (id: number, form: typeof BLANK) => void }) {
  const [form, setForm] = useState(() => (customer ? (Object.fromEntries(Object.keys(BLANK).map((key) => [key, customer[key]])) as typeof BLANK) : { ...BLANK, name }));
  const [duplicate, setDuplicate] = useState<ApiError | null>(null);
  const field = (key: keyof typeof BLANK) => ({ value: form[key], onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => { setForm({ ...form, [key]: event.target.value }); if (key === 'phone') setDuplicate(null); } });
  async function save() {
    try {
      const { id } = await send(customer ? 'PUT' : 'POST', customer ? `/customers/${customer.id}` : '/customers', { ...form, allow_duplicate: Boolean(duplicate) });
      toast(t('Customer saved'));
      onSaved?.(id, form);
    } catch (error) {
      if (error instanceof ApiError && error.data.code === 'duplicate') { setDuplicate(error); return false; }
      throw error;
    }
  }
  return (
    <FormDialog wide title={customer ? t('Edit customer') : t('New customer')} submit={duplicate ? t('Save anyway') : t('Save customer')} onClose={onClose} onSubmit={save}>
      {duplicate && <div className="notice" role="alert">{duplicate.message} <button type="button" className="link" onClick={() => { onClose(); navigate(`/customers/${duplicate.data.id}`); }}>{t('Open that customer')}</button></div>}
      <div className="fields">
        <Field label={t('Company or customer name')}><input required autoFocus {...field('name')} /></Field>
        <Field label={t('Contact person')}><input {...field('contact_person')} /></Field>
        <Field label={t('Phone')}><input type="tel" {...field('phone')} /></Field>
        <Field label={t('Other phone')}><input type="tel" {...field('alt_phone')} /></Field>
        <Field label={t('Email')}><input type="email" {...field('email')} /></Field>
        <Field label={t('TIN')} hint={t('Printed on the proforma')}><input inputMode="numeric" {...field('tin')} /></Field>
        <Field label={t('Address')} className="full"><input {...field('address')} /></Field>
        <Field label={t('How they found us')}><Select value={form.source} options={SOURCES} empty={t('Not recorded')} onChange={(source) => setForm({ ...form, source })} /></Field>
        <Field label={t('Notes')} className="full"><textarea rows={3} {...field('notes')} /></Field>
      </div>
    </FormDialog>
  );
}

type NewCustomer = typeof BLANK;
export interface Chosen { id: number; name: string; phone?: string; fresh?: NewCustomer }
/** The customer on an opportunity, proforma or job. Type a name: a saved customer is picked, any other name opens the details of a new one,
 *  which is saved together with the form. `body` goes into the request; `refused` answers a phone number that is already in use. */
export function useCustomer() {
  const [customer, setCustomer] = useState<Chosen | null>(null);
  const [taken, setTaken] = useState<{ id: number; name: string } | null>(null);
  const change = (next: Chosen | null) => { setTaken(null); setCustomer(next); };
  const start = (typed: string) => { const phone = /^[\d+\s()-]+$/.test(typed); change({ id: 0, name: '', fresh: { ...BLANK, name: phone ? '' : typed, phone: phone ? typed : '' } }); };
  async function left(typed: string) {
    const rows: Row[] = await get(`/customers${params({ q: typed })}`).then((data) => data.rows, () => []);
    const same = rows.filter((row) => row.name.toLowerCase() === typed.toLowerCase());
    if (same.length === 1) change({ id: same[0].id, name: same[0].name, phone: same[0].phone });
    else start(typed);
  }
  return {
    customer, setCustomer: change,
    body: () => (customer?.fresh ? { new_customer: { ...customer.fresh, allow_duplicate: Boolean(taken) } } : { customer_id: customer?.id }),
    refused: (problem: unknown) => {
      if (!(problem instanceof ApiError) || problem.data.code !== 'duplicate') return false;
      setTaken({ id: problem.data.id, name: problem.data.name });
      return true;
    },
    field: customer?.fresh ? <NewCustomerFields value={customer.fresh} taken={taken} onChange={(fresh) => change({ id: 0, name: '', fresh })} onPick={change} />
      : customer ? <Field label={t('Customer')} className="full"><Picked name={customer.name} detail={customer.phone} onChange={() => change(null)} /></Field>
      : <Field label={t('Customer')} className="full" hint={t('Type a new name to add a new customer')}><Picker path="/customers" required problem={t('Choose a customer, or type a new name')} placeholder={t('Name or phone')} sub={(row) => [row.contact_person, row.phone].filter(Boolean).join(' · ')}
        onPick={(row) => change({ id: row.id, name: row.name, phone: row.phone })} onLeave={left} extras={[{ label: (q) => t('Add “{name}” as a new customer', { name: q }), run: start }]} /></Field>,
  };
}
function NewCustomerFields({ value, taken, onChange, onPick }: { value: NewCustomer; taken: { id: number; name: string } | null; onChange: (value: NewCustomer) => void; onPick: (customer: Chosen | null) => void }) {
  const field = (key: keyof NewCustomer) => ({ value: value[key], onChange: (event: React.ChangeEvent<HTMLInputElement>) => onChange({ ...value, [key]: event.target.value }) });
  return (
    <section className="new-customer full" aria-label={t('New customer')}>
      <header><div><h3>{t('New customer')}</h3><span className="hint">{t('Saved in Customers together with this form')}</span></div><Button kind="quiet" onClick={() => onPick(null)}>{t('Choose a saved customer')}</Button></header>
      {taken && <div className="notice" role="alert"><p>{t('{name} already uses this phone number', { name: taken.name })}. {t('Save again to add a second customer with the same number.')}</p><div className="actions"><Button onClick={() => onPick({ id: taken.id, name: taken.name, phone: value.phone })}>{t('Use {name}', { name: taken.name })}</Button></div></div>}
      <div className="fields">
        <Field label={t('Company or customer name')}><input required autoFocus={!value.name} {...field('name')} /></Field>
        <Field label={t('Phone')}><input type="tel" autoFocus={Boolean(value.name)} {...field('phone')} /></Field>
        <Field label={t('Contact person')}><input {...field('contact_person')} /></Field>
        <Field label={t('TIN')} hint={t('Printed on the proforma')}><input inputMode="numeric" {...field('tin')} /></Field>
        <Field label={t('Address')}><input {...field('address')} /></Field>
        <Field label={t('Email')}><input type="email" {...field('email')} /></Field>
      </div>
    </section>
  );
}

export function CustomersPage() {
  const [q, setQ] = useState('');
  const [show, setShow] = useState('');
  const [dialog, setDialog] = useState<'new' | 'import' | null>(null);
  const { data, error } = useApi(`/customers${params({ q: useDebounced(q), show })}`);
  const list = usePages<Row>(data?.rows ?? [], `${q}${show}`);
  return (
    <Page title={t('Customers')} actions={<>
      {may('customers.edit') && <Button icon={Upload} onClick={() => setDialog('import')}>{t('Import')}</Button>}
      <Button icon={Download} disabled={!data?.rows.length} onClick={() => downloadCsv('customers', ['Name', 'Contact person', 'Phone', 'Other phone', 'Email', 'TIN', 'Address', 'Source', 'Balance (birr)'], data!.rows.map((row: Row) => [row.name, row.contact_person, row.phone, row.alt_phone, row.email, row.tin, row.address, row.source, row.balance / 100]))}>{t('Export')}</Button>
      {may('customers.edit') && <Button kind="primary" icon={Plus} onClick={() => setDialog('new')}>{t('New customer')}</Button>}
    </>}>
      <div className="toolbar"><SearchBox value={q} onChange={setQ} placeholder={t('Name, phone or TIN')} /><Tabs label={t('Show')} value={show} onChange={setShow} options={[['', t('All')], ['owing', t('Owing')], ['archived', t('Archived')]]} /></div>
      {!data ? <Loading error={error} /> : (
        <Panel>{data.rows.length ? (
          <table className="table stackable"><thead><tr><th>{t('Customer')}</th><th>{t('Phone')}</th><th className="num">{t('Open jobs')}</th><th className="num">{t('Balance due')}</th></tr></thead>
            <tbody>{list.shown.map((row) => <tr key={row.id}><td><Link to={`/customers/${row.id}`}>{row.name}</Link><span className="sub">{row.contact_person}</span></td><td className="num" style={{ textAlign: 'left' }}>{row.phone}</td><td className="num hide-small">{row.open_jobs || '—'}</td><td data-label={t('Balance due')} className="num">{row.balance ? money(row.balance) : '—'}</td></tr>)}</tbody></table>
        ) : <Empty action={!q && !show && may('customers.edit') && <Button kind="primary" icon={Plus} onClick={() => setDialog('new')}>{t('New customer')}</Button>}>{q || show ? t('No customer matches') : t('No customers yet. Add the first one, or import a list from Excel.')}</Empty>}
          {data.count > data.rows.length && <p className="more">{t('Showing {n} of {total}. Search to narrow the list.', { n: data.rows.length, total: data.count })}</p>}{list.pager}</Panel>
      )}
      {dialog === 'new' && <CustomerDialog onClose={() => setDialog(null)} onSaved={(id) => navigate(`/customers/${id}`)} />}
      {dialog === 'import' && <ImportDialog kind="customers" onClose={() => setDialog(null)} />}
    </Page>
  );
}

export function ContactDialog({ id, link = '', onClose }: { id: number; link?: string; onClose: () => void }) {
  const [form, setForm] = useState({ kind: 'Call', note: '', follow_up_on: '' });
  return (
    <FormDialog title={t('Record a contact')} submit={t('Save')} onClose={onClose} onSubmit={async () => { await send('POST', `/customers/${id}/contacts`, { ...form, link }); toast(t('Saved with the customer')); }}>
      <Choice label={t('Type')} value={form.kind} options={CONTACT_KINDS} onChange={(kind) => setForm({ ...form, kind })} />
      <Field label={t('What was said')}><textarea rows={4} required autoFocus value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} /></Field>
      <DateField label={t('Contact again on')} hint={form.follow_up_on ? undefined : t('Leave empty if nothing is needed')} soon min={todayInAddis()} value={form.follow_up_on} onChange={(follow_up_on) => setForm({ ...form, follow_up_on })} />
    </FormDialog>
  );
}

export function CustomerPage({ id }: { id: number }) {
  const { data, error } = useApi(`/customers/${id}`);
  const [dialog, setDialog] = useState<'edit' | 'contact' | null>(null);
  const back = <Link to="/customers">{t('Customers')}</Link>;
  if (!data) return <Page title={t('Customer')} back={back}><Loading error={error} /></Page>;
  const { customer, contacts, opportunities, proformas, jobs, payments } = data;
  const balance = jobs.reduce((sum: number, job: Row) => sum + job.balance, 0);
  const active = jobs.filter((job: Row) => !job.cancelled_at);
  const edit = may('customers.edit');
  return (
    <Page title={customer.name} back={back} actions={edit && (customer.archived ? <ActionButton run={() => send('POST', `/customers/${id}/archive`, { archived: false })}>{t('Restore')}</ActionButton> : <>
      {may('telegram') && <OpenChat customer={id} />}
      <Button icon={Pencil} onClick={() => setDialog('edit')}>{t('Edit')}</Button>
      <ActionButton run={async () => { await send('POST', `/customers/${id}/archive`, { archived: true }); toast(t('Customer archived')); }}>{t('Archive')}</ActionButton>
      <Button icon={Plus} onClick={() => navigate(`/jobs/new?customer=${id}`)}>{t('New job')}</Button>
      <Button kind="primary" icon={FileText} onClick={() => navigate(`/opportunities/new?customer=${id}`)}>{t('New opportunity')}</Button></>)}>
      {customer.archived ? <div className="notice">{t('This customer is archived and hidden from lists')}</div> : null}
      <div className="columns">
        <div className="stack">
          <Panel title={t('Jobs')}>{jobs.length ? <Few rows={jobs as Row[]}>{(shown) => <table className="table stackable"><thead><tr><th>{t('Job')}</th><th>{t('Stage')}</th><th className="num">{t('Total')}</th><th className="num">{t('Balance due')}</th></tr></thead><tbody>
            {shown.map((job) => <tr key={job.id}><td><Link to={`/jobs/${job.id}`}>{job.title}</Link><span className="sub">{job.number}</span></td><td><StageTag job={job} /></td><td className="num hide-small">{money(job.total)}</td><td data-label={t('Balance due')} className="num">{job.balance ? money(job.balance) : '—'}</td></tr>)}</tbody></table>}</Few> : <Empty>{t('No jobs yet')}</Empty>}</Panel>
          {opportunities.length > 0 && <Panel title={t('Opportunities')}><Few rows={opportunities as Row[]}>{(shown) => <table className="table stackable"><thead><tr><th>{t('Opportunity')}</th><th>{t('Status')}</th></tr></thead><tbody>
            {shown.map((row) => <tr key={row.id}><td><Link to={`/opportunities/${row.id}`}>{row.title}</Link><span className="sub">{row.number}</span></td><td><OpportunityTag status={row.status} /></td></tr>)}</tbody></table>}</Few></Panel>}
          <Panel title={t('Proformas')}>{proformas.length ? <Few rows={proformas as Row[]}>{(shown) => <table className="table stackable"><thead><tr><th>{t('Proforma')}</th><th>{t('Status')}</th><th className="num">{t('Total')}</th></tr></thead><tbody>
            {shown.map((row) => <tr key={row.id}><td><Link to={`/proformas/${row.id}`}>{row.subject}</Link><span className="sub">{row.number} · {formatDate(row.issue_date, lang())}</span></td><td><ProformaTag proforma={row} /></td><td className="num">{money(row.total)}</td></tr>)}</tbody></table>}</Few> : <Empty>{t('No proformas yet')}</Empty>}</Panel>
          <Panel title={t('Payments')}>{payments.length ? <Few rows={payments as Row[]}>{(shown) => <table className="table stackable"><thead><tr><th>{t('Receipt')}</th><th>{t('Date')}</th><th>{t('Method')}</th><th className="num">{t('Amount')}</th></tr></thead><tbody>
            {shown.map((row) => <tr key={row.id}><td><Link to={`/payments/${row.id}`}>{row.number}</Link><span className="sub">{row.job_number}</span></td><td>{formatDate(row.paid_on, lang())}</td><td>{t(row.method)}</td><td className="num">{money(row.amount)}</td></tr>)}</tbody></table>}</Few> : <Empty>{t('No payments yet')}</Empty>}</Panel>
          <NotesPanel topic="customer" id={id} />
        </div>
        <div className="stack">
          <Panel><div className="panel-body sum">
            <div><span className="muted">{t('Jobs ordered')}</span><span className="num">{active.length}</span></div>
            <div><span className="muted">{t('Total ordered')}</span><span className="num">{money(active.reduce((sum: number, job: Row) => sum + job.total, 0))}</span></div>
            <div className="grand"><span>{t('Balance due')}</span><span className="num">{money(balance)}</span></div></div></Panel>
          <Panel title={t('Details')}><dl className="facts panel-body">
            {([['Contact person', customer.contact_person], ['Phone', customer.phone && <a href={`tel:${customer.phone}`}>{customer.phone}</a>], ['Other phone', customer.alt_phone && <a href={`tel:${customer.alt_phone}`}>{customer.alt_phone}</a>], ['Email', customer.email && <a href={`mailto:${customer.email}`}>{customer.email}</a>], ['TIN', customer.tin], ['Address', customer.address], ['Source', customer.source && t(customer.source)], ['Notes', customer.notes && <span className="prose">{customer.notes}</span>]] as [string, React.ReactNode][]).filter(([, value]) => value).map(([label, value]) => <div key={label} style={{ display: 'contents' }}><dt>{t(label)}</dt><dd>{value}</dd></div>)}</dl></Panel>
          <Panel title={t('Communication')} side={edit && <Button kind="quiet" icon={Plus} onClick={() => setDialog('contact')}>{t('Add')}</Button>}>{contacts.length ? <Few rows={contacts as Row[]}>{(shown) => <ul className="timeline">{shown.map((row) => <li key={row.id}><p className="prose">{row.link && (!row.link.startsWith('/opportunities') || may('opportunities.view')) ? <Link to={row.link}>{row.note}</Link> : row.note}</p><p className="small muted">{t(row.kind)} · {formatDate(row.created_at, lang())} · {row.user_name}</p>
            {row.follow_up_on && <p className="small">{row.done_at ? t('Followed up') : <>{t('Contact again on {date}', { date: formatDate(row.follow_up_on, lang()) })} {edit && <ActionButton kind="quiet" run={() => send('POST', `/contacts/${row.id}/done`)}>{t('Done')}</ActionButton>}</>}</p>}</li>)}</ul>}</Few> : <Empty>{t('Record calls, messages and complaints here')}</Empty>}</Panel>
        </div>
      </div>
      {dialog === 'edit' && <CustomerDialog customer={customer} onClose={() => setDialog(null)} />}
      {dialog === 'contact' && <ContactDialog id={id} onClose={() => setDialog(null)} />}
    </Page>
  );
}
/** Loads the customer named in ?customer=12 for a new proforma or job. */
export function usePresetCustomer(id: number, onLoad: (customer: { id: number; name: string; phone: string }) => void) {
  useEffect(() => { if (id) get(`/customers/${id}`).then(({ customer }) => onLoad({ id: customer.id, name: customer.name, phone: customer.phone }), () => {}); }, [id]);
}
