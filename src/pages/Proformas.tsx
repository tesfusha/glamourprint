import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, Eye, EyeOff, Palette, Pencil, Phone, Plus, Save, Send, Telegram, Trash2 } from '../icons.ts';
import { addDays, amountInWords, billedQuantity, formatSpecs, depositNeeded, DESIGN_BY_LABEL, formatDate, formatTime, money, quantity, shownStatus, todayInAddis, type DesignBy, type LineItem } from '../../shared/domain.ts';
import { lang, t } from '../i18n.ts';
import { ApiError, downloadCsv, get, Link, may, navigate, params, send, settings, toast, useApi, useDebounced, useLocation, useUnsaved, type Row } from '../lib.tsx';
import { ActionButton, ActionMenu, Button, checkFields, Choice, DateField, Dialog, Empty, Field, Flow, FormDialog, Loading, MessageButtons, Page, Panel, ProformaTag, ReasonDialog, SearchBox, ShareLinkButton, Tabs, usePages } from '../ui.tsx';
import { ContactDialog, useCustomer, usePresetCustomer } from './Customers.tsx';
import { DocCustomer, DocDate, DocItems, PaperButtons, Sheet, Two } from './Document.tsx';
import { blankPricing, ItemsPanel, toDraft, toItems, TotalsPanel, type Pricing } from './Items.tsx';
import { StaffSelect } from './Jobs.tsx';
import { NotesPanel } from './Notes.tsx';
import { SendOnTelegram } from './Telegram.tsx';

export function ProformasPage() {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const { data, error } = useApi(`/proformas${params({ q: useDebounced(q), status })}`);
  const list = usePages<Row>(data?.rows ?? [], `${q}${status}`);
  const count = (key: string) => <> <span className="num">{data?.counts[key] || ''}</span></>;
  // One way in for sales: a proforma comes from an opportunity. Whoever sets prices may write one directly.
  // A proforma always comes out of an opportunity, so nobody starts one from nothing.
  const create = may('opportunities.edit') && <Button kind="primary" icon={Plus} onClick={() => navigate('/opportunities/new')}>{t('New opportunity')}</Button>;
  return (
    <Page title={t('Proformas')} actions={<><Button icon={Download} disabled={!data?.rows.length} onClick={() => downloadCsv('proformas', ['Number', 'Date', 'Customer', 'Subject', 'Status', 'Valid until', 'Total (birr)'], data!.rows.map((row: Row) => [row.number, row.issue_date, row.customer_name, row.subject, shownStatus(row as any), row.valid_until, row.total / 100]))}>{t('Export')}</Button>{create}</>}>
      <p className="lead">{t('Made from a priced opportunity. Becomes a job when accepted.')}</p>
      <div className="toolbar"><SearchBox value={q} onChange={setQ} placeholder={t('Number, customer or subject')} />
        <Tabs label={t('Status')} value={status} onChange={setStatus} options={[['', t('All')], ['draft', <>{t('Draft')}{count('draft')}</>], ['sent', <>{t('Sent')}{count('sent')}</>], ['expired', <>{t('Expired')}{count('expired')}</>], ['approval', <>{t('Needs approval')}{count('approval')}</>], ['accepted', t('Accepted')], ['declined', t('Declined')]]} /></div>
      {!data ? <Loading error={error} /> : <Panel>{data.rows.length ? (
        <table className="table stackable"><thead><tr><th>{t('Proforma')}</th><th>{t('Status')}</th><th>{t('Customer')}</th><th>{t('Date')}</th><th className="num">{t('Total')}</th></tr></thead>
          <tbody>{list.shown.map((row) => <tr key={row.id}><td><Link to={`/proformas/${row.id}`}>{row.subject}</Link><span className="sub">{row.number}</span></td><td><ProformaTag proforma={row} /></td><td>{row.customer_name}</td><td className="hide-small">{formatDate(row.issue_date, lang())}</td><td className="num" style={{ gridColumn: 2 }}>{money(row.total)}</td></tr>)}</tbody></table>
      ) : <Empty action={!q && !status && create}>{q || status ? t('No proforma matches') : t('No proformas yet. Create one to send a customer your price.')}</Empty>}
        {data.count > data.rows.length && <p className="more">{t('Showing {n} of {total}. Search to narrow the list.', { n: data.rows.length, total: data.count })}</p>}{list.pager}</Panel>}
    </Page>
  );
}

export function ProformaEditor({ id }: { id: number }) {
  const { query } = useLocation();
  const today = todayInAddis();
  const [ready, setReady] = useState(!id);
  const [error, setError] = useState('');
  const { customer, setCustomer, ...chosen } = useCustomer();
  const [form, setForm] = useState({ subject: '', issue_date: today, valid_until: addDays(today, settings().valid_days), delivery_time: '', terms: settings().terms, updated_at: '' });
  const [pricing, setPricing] = useState<Pricing>(blankPricing);
  const fields = useRef<HTMLDivElement>(null);
  const unsaved = useUnsaved({ customer: customer?.fresh ?? customer?.id, form, pricing });
  usePresetCustomer(id ? 0 : Number(query.get('customer')), (preset) => { unsaved.expect(); setCustomer(preset); });
  useEffect(() => {
    if (!id) return;
    get(`/proformas/${id}`).then(({ proforma, items, customer: owner }) => {
      setCustomer({ id: owner.id, name: owner.name, phone: owner.phone });
      setForm({ subject: proforma.subject, issue_date: proforma.issue_date, valid_until: proforma.valid_until, delivery_time: proforma.delivery_time, terms: proforma.terms, updated_at: proforma.updated_at });
      setPricing({ items: items.map(toDraft), discount: proforma.discount || null, vat_rate: proforma.vat_rate });
      setReady(true);
      unsaved.expect();
    }, (problem: ApiError) => setError(problem.message));
  }, [id]);
  const field = (key: keyof typeof form) => ({ value: form[key], onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [key]: event.target.value }) });
  async function save() {
    setError('');
    if (!checkFields(fields.current) || !customer) return;
    try {
      const body = { ...form, ...chosen.body(), items: toItems(pricing.items), discount: pricing.discount ?? 0, vat_rate: pricing.vat_rate };
      const saved = await send(id ? 'PUT' : 'POST', id ? `/proformas/${id}` : '/proformas', body);
      unsaved.saved();
      navigate(`/proformas/${saved.id}`, true);
      toast(saved.approval === 'waiting' ? t('Saved. The sales manager was asked to approve the prices.') : t('Proforma saved'));
    } catch (problem) { if (!chosen.refused(problem)) setError((problem as Error).message); window.scrollTo(0, 0); }
  }
  const title = t('Edit proforma');
  const back = <Link to={id ? `/proformas/${id}` : '/proformas'}>{id ? t('Back to the proforma') : t('Proformas')}</Link>;
  if (!ready) return <Page title={title} back={back}>{error ? <div className="notice bad" role="alert">{error}</div> : <Loading />}</Page>;
  return (
    <Page title={title} back={back} actions={<ActionButton kind="primary" icon={Save} run={save}>{t('Save proforma')}</ActionButton>}>
      {error && <div className="notice bad" role="alert">{error}</div>}
      <div className="stack" ref={fields}>
        <Panel><div className="panel-body fields">
          {chosen.field}
          <Field label={t('Subject')} className="full"><input required placeholder={t('For example: Launch day banners')} {...field('subject')} /></Field>
          <DateField label={t('Date')} required value={form.issue_date} onChange={(issue_date) => setForm({ ...form, issue_date })} />
          <DateField label={t('Valid until')} required min={form.issue_date} value={form.valid_until} onChange={(valid_until) => setForm({ ...form, valid_until })} />
        </div></Panel>
        <ItemsPanel value={pricing} onChange={setPricing} approval />
        <div className="columns"><Panel><div className="panel-body stack">
          <Field label={t('Delivery time')}><input placeholder={t('For example: 5 working days after approval')} {...field('delivery_time')} /></Field>
          <Field label={t('Terms')}><textarea rows={4} {...field('terms')} /></Field></div></Panel>
          <TotalsPanel value={pricing} onChange={setPricing} /></div>
      </div>
    </Page>
  );
}

function AcceptDialog({ proforma, items, urgent, needed, onClose }: { urgent: boolean; needed?: string | null; proforma: Row; items: Row[]; onClose: () => void }) {
  const inferred: DesignBy = items.some((i) => i.design_by === 'gp') ? 'gp' : items.some((i) => i.design_by === 'client') ? 'client' : 'none';
  const [form, setForm] = useState({ due_date: needed && needed >= todayInAddis() ? needed : addDays(todayInAddis(), 5), urgent, assigned_to: null as number | null, design_by: inferred, artwork_received: false, instructions: '' });
  const pct = settings().deposit_percent;
  const advance = depositNeeded(proforma.total, pct);
  return (
    <FormDialog title={t('Open the job')} submit={t('Accept and open job')} onClose={onClose} onSubmit={async () => { const job = await send('POST', `/proformas/${proforma.id}/accept`, form); navigate(`/jobs/${job.id}`); toast(t('Job {number} is open', { number: job.number })); }}>
      <p>{t('The items and price are copied to a new job. The proforma is locked.')}</p>
      {pct > 0 && (settings().deposit_for === 'all' || form.design_by === 'gp') && <div className="notice">{t('Advance payment ({pct}%): {amount} birr is required before work starts.', { pct, amount: money(advance) })}</div>}
      <div className="fields">
        <DateField label={t('Due date')} required soon value={form.due_date} onChange={(due_date) => setForm({ ...form, due_date })} hint={needed ? t('The customer needs it by {date}', { date: formatDate(needed, lang()) }) : undefined} />
        <Field label={t('Send to designer / staff')}><StaffSelect value={form.assigned_to} onChange={(assigned_to) => setForm({ ...form, assigned_to })} /></Field>
        <Choice label={t('Design')} value={form.design_by} options={(['gp', 'client', 'none'] as DesignBy[]).map((key) => [key, t(DESIGN_BY_LABEL[key])] as [string, string])} onChange={(design_by) => setForm({ ...form, design_by: design_by as DesignBy })} />
        <Field label={t('Instructions for the workshop')} className="full"><textarea rows={3} value={form.instructions} onChange={(event) => setForm({ ...form, instructions: event.target.value })} /></Field>
      </div>
      {form.design_by === 'client' && <label className="check"><input type="checkbox" checked={form.artwork_received} onChange={(event) => setForm({ ...form, artwork_received: event.target.checked })} />{t('Client artwork received')}</label>}
      <label className="check"><input type="checkbox" checked={form.urgent} onChange={(event) => setForm({ ...form, urgent: event.target.checked })} />{t('Urgent')}</label>
    </FormDialog>
  );
}

export function ProformaPage({ id }: { id: number }) {
  const { data, error } = useApi(`/proformas/${id}`);
  // The paper stays closed until somebody wants to see it. On a phone it would fill the whole screen.
  const [viewing, setViewing] = useState(false);
  const { query } = useLocation();
  // The chat page opens this page with the dialog already up.
  const [dialog, setDialog] = useState<'accept' | 'send' | 'telegram' | 'decline' | 'delete' | 'return' | 'contact' | null>(() => (query.get('telegram') && may('telegram') ? 'telegram' : null));
  const back = <Link to="/proformas">{t('Proformas')}</Link>;
  if (!data) return <Page title={t('Proforma')} back={back}><Loading error={error} /></Page>;
  const { proforma, items, customer, job, changes, opportunity } = data;
  const company = settings();
  const status = shownStatus(proforma);
  const open = proforma.status === 'draft' || proforma.status === 'sent';
  const edit = may('proformas.edit');
  const agreed = proforma.approval === 'ok' || !open;
  const decide = may('prices.set') && !agreed;
  const vatDiffers = proforma.vat_rate !== company.vat_rate;
  const setStatus = (next: string) => send('POST', `/proformas/${id}/status`, { status: next });
  const advance = depositNeeded(proforma.total, company.deposit_percent);
  const message = `${t('Hello')} ${customer.contact_person || customer.name},\n${t('Your proforma {number} for {subject} comes to {total} birr. It is valid until {date}.', { number: proforma.number, subject: proforma.subject, total: money(proforma.total), date: formatDate(proforma.valid_until, lang()) })}${company.deposit_percent > 0 ? `\n${t('Advance to start')}: ${money(advance)} ETB (${company.deposit_percent}%).` : ''}\n${company.company_name}, ${company.phone}`;
  const amMessage = `ሰላም ${customer.contact_person || customer.name}፣\nለ${proforma.subject} የተዘጋጀው ፕሮፎርማ (${proforma.number}) ጠቅላላ ዋጋ ${money(proforma.total)} ብር ነው። እስከ ${formatDate(proforma.valid_until, 'am')} ያገለግላል።${company.deposit_percent > 0 ? `\nለመጀመር ቅድመ ክፍያ (${company.deposit_percent}%): ${money(advance)} ብር።` : ''}\n${company.company_name}፣ ${company.phone}`;
  const moreItems = [
    ...(may('customers.edit') ? [{ key: 'contact', label: t('Record a contact'), icon: Phone, run: () => setDialog('contact') }] : []),
    ...(edit ? [{ key: 'dup', label: t('Duplicate'), icon: Copy, run: async () => { const copy = await send('POST', `/proformas/${id}/duplicate`); navigate(`/proformas/${copy.id}/edit`); } }] : []),
    ...(edit && proforma.status === 'sent' ? [{ key: 'decline', label: t('Customer declined'), danger: true, run: () => setDialog('decline') }] : []),
    ...(edit && proforma.status === 'declined' ? [{ key: 'reopen', label: t('Reopen'), run: () => setStatus('sent') }] : []),
    ...(edit && proforma.status === 'draft' ? [{ key: 'delete', label: t('Delete draft'), icon: Trash2, danger: true, run: () => setDialog('delete') }] : []),
  ];
  return (
    <Page title={proforma.subject} back={back} actions={<>
      <ShareLinkButton path={`/proformas/${id}`} summary={`${proforma.number} — ${proforma.subject}`} />
      {edit && open && <Button icon={Pencil} onClick={() => navigate(`/proformas/${id}/edit`)}>{t('Edit')}</Button>}
      {decide && <><Button onClick={() => setDialog('return')}>{t('Send back')}</Button><ActionButton kind="primary" icon={Check} run={async () => { await send('POST', `/proformas/${id}/approve`, { approved: true, updated_at: proforma.updated_at }); toast(t('Prices approved')); }}>{t('Approve prices')}</ActionButton></>}
      {edit && agreed && proforma.status === 'draft' && <Button kind="primary" icon={Send} onClick={() => setDialog('send')}>{t('Send to customer')}</Button>}
      {edit && agreed && status === 'sent' && <Button kind="primary" icon={Check} onClick={() => setDialog('accept')}>{t('Customer approved')}</Button>}
      {job && <Button kind="primary" icon={Palette} onClick={() => navigate(`/jobs/${job.id}`)}>{t('Open job {number}', { number: job.number })}</Button>}
      <ActionMenu items={moreItems} />
    </>}>
      <Flow now={job ? 'job' : agreed ? 'proforma' : 'price'} links={{ opportunity: opportunity && may('opportunities.view') ? `/opportunities/${opportunity.id}` : undefined, job: job ? `/jobs/${job.id}` : undefined }} />
      <div className="toolbar no-print"><ProformaTag proforma={proforma} /><span className="muted">{proforma.number}</span>
        {proforma.sent_at && <span className="muted">{t('Sent to customer')}: {formatTime(proforma.sent_at, lang())}{proforma.sent_by_name ? ` · ${proforma.sent_by_name}` : ''}</span>}
        {status === 'expired' && <span>{t('Its last valid day was {date}. Edit the date before accepting it at this price.', { date: formatDate(proforma.valid_until, lang()) })}</span>}
        {proforma.status === 'declined' && proforma.decline_reason && <span>{t('Reason')}: {proforma.decline_reason}</span>}
        <span style={{ flex: 1 }} />
        {opportunity && may('opportunities.view') && <Link to={`/opportunities/${opportunity.id}`}>{t('From opportunity {number}', { number: opportunity.number })}</Link>}
        {open && agreed && status !== 'expired' && may('telegram') && <Button icon={Telegram} onClick={() => setDialog('telegram')}>{t('Send on Telegram')}</Button>}
        {open && agreed && <MessageButtons phone={customer.phone} text={message} altText={{ label: 'አማርኛ', text: amMessage }} />}
      </div>
      {!agreed && <section className="panel approval no-print" aria-label={t('Price approval')}>
        <header className="panel-head"><h2>{decide && proforma.approval === 'waiting' ? t('{name} asks you to approve these prices', { name: proforma.created_by_name }) : proforma.approval === 'waiting' ? t('Waiting for the sales manager to approve these prices') : proforma.approval === 'returned' ? t('The prices were sent back') : t('These prices need approval')}</h2>
          {edit && proforma.approval !== 'waiting' && !decide && <ActionButton run={async () => { await send('POST', `/proformas/${id}/ask`); toast(t('The sales manager was asked')); }}>{proforma.approval === 'returned' ? t('Ask again') : t('Ask for approval')}</ActionButton>}</header>
        {proforma.approval === 'returned' && <p className="panel-body"><strong>{proforma.approved_by_name}:</strong> {proforma.approval_note}</p>}
        {!changes.length && !proforma.discount && !vatDiffers ? <p className="panel-body">{t('Every price is the one on the price list')}</p> : <table className="table"><thead><tr><th>{t('What differs from the price list')}</th><th className="num">{t('List price')}</th><th className="num">{t('This proforma')}</th></tr></thead><tbody>
          {changes.map((row: Row, index: number) => <tr key={index}><td>{row.description}</td><td className="num">{row.listed === null ? <span className="muted">{t('Not on the list')}</span> : money(row.listed)}</td><td className="num"><strong>{money(row.price)}</strong> / {t(row.unit)}</td></tr>)}
          {proforma.discount > 0 && <tr><td>{t('Discount')}</td><td className="num">—</td><td className="num"><strong>−{money(proforma.discount)}</strong></td></tr>}
          {vatDiffers && <tr><td>{t('VAT')}</td><td className="num">{company.vat_rate}%</td><td className="num"><strong>{proforma.vat_rate}%</strong></td></tr>}</tbody></table>}
        <p className="panel-note">{t('It cannot be printed, sent or accepted until then')}</p></section>}
      <Panel title={t('Proforma')} className="no-print" side={<div className="actions">
        <Button icon={viewing ? EyeOff : Eye} aria-expanded={viewing} onClick={() => setViewing(!viewing)}>{viewing ? t('Close the paper') : t('View the paper')}</Button>
        {agreed && <PaperButtons name={`${proforma.number} ${customer.name}`} />}</div>}>
        {!viewing && <><dl className="facts panel-body"><dt>{t('Customer')}</dt><dd>{customer.name}</dd><dt>{t('Date')}</dt><dd>{formatDate(proforma.issue_date, lang())}</dd><dt>{t('Valid until')}</dt><dd>{formatDate(proforma.valid_until, lang())}</dd>{proforma.delivery_time && <><dt>{t('Delivery')}</dt><dd>{proforma.delivery_time}</dd></>}</dl>
          <table className="table stackable"><thead><tr><th>{t('Item')}</th><th className="num">{t('Amount')}</th></tr></thead><tbody>
            {items.map((item: Row) => <tr key={item.id}><td><strong>{item.description}</strong><span className="sub">{quantity(billedQuantity(item as LineItem))} {t(item.unit)} × {money(item.unit_price)}</span>{formatSpecs(item.specs, item.design_by) && <span className="sub">{formatSpecs(item.specs, item.design_by)}</span>}</td><td className="num">{money(item.line_total)}</td></tr>)}
            {proforma.discount > 0 && <tr><td>{t('Discount')}</td><td className="num">−{money(proforma.discount)}</td></tr>}
            {proforma.vat_rate > 0 && <tr><td>{t('VAT')} {proforma.vat_rate}%</td><td className="num">{money(proforma.vat)}</td></tr>}
            <tr><td><strong>{t('Total')}</strong></td><td className="num"><strong>{money(proforma.total)}</strong></td></tr></tbody></table></>}
      </Panel>
      <Sheet closed={!viewing} stamp={agreed ? undefined : <Two en="NOT APPROVED YET" am="ገና አልጸደቀም" />} title="Proforma invoice" am="ፕሮፎርማ ኢንቮይስ" number={proforma.number} sign={[<><Two en="Authorised signature and stamp" am="ፊርማ እና ማህተም" /></>, <><Two en="Customer acceptance" am="የደንበኛ ስምምነት" /></>]}>
        <div className="doc-meta"><DocCustomer customer={customer} />
          <dl className="facts"><dt><Two en="Date" am="ቀን" /></dt><dd><DocDate day={proforma.issue_date} /></dd><dt><Two en="Valid until" am="የሚያበቃው" /></dt><dd><DocDate day={proforma.valid_until} /></dd>
            {proforma.delivery_time && <><dt><Two en="Delivery" am="ማስረከቢያ" /></dt><dd>{proforma.delivery_time}</dd></>}{proforma.created_by_name && <><dt><Two en="Prepared by" am="ያዘጋጀው" /></dt><dd>{proforma.created_by_name}</dd></>}</dl></div>
        <div className="doc-subject">{proforma.subject}</div>
        <DocItems items={items} />
        <div className="doc-totals"><div><strong><Two en="In words" am="በፊደል" /></strong><p>{amountInWords(proforma.total)}</p>
          {company.deposit_percent > 0 && <p style={{ marginTop: 10 }}><Two en="Advance to start" am="ቅድመ ክፍያ" /> ({company.deposit_percent}%): <strong>{money(advance)} ETB</strong></p>}</div>
          <div className="sum"><div><span><Two en="Subtotal" am="ንዑስ ድምር" /></span><span className="num">{money(proforma.subtotal)}</span></div>
            {proforma.discount > 0 && <div><span><Two en="Discount" am="ቅናሽ" /></span><span className="num">−{money(proforma.discount)}</span></div>}
            {proforma.vat_rate > 0 && <div><span><Two en={`VAT ${proforma.vat_rate}%`} am="ቫት" /></span><span className="num">{money(proforma.vat)}</span></div>}
            <div className="grand"><span><Two en="Total ETB" am="ጠቅላላ" /></span><span className="num">{money(proforma.total)}</span></div></div></div>
        <div className="doc-notes">
          <div>{proforma.terms && <><h3><Two en="Terms" am="ውሎች" /></h3><p className="prose">{proforma.terms}</p></>}</div>
          <div>{company.bank_accounts.length > 0 && <><h3><Two en="Pay to" am="የክፍያ ሂሳብ" /></h3>{company.bank_accounts.map((account) => <div key={account.bank + account.number}>{account.bank}: <strong className="num">{account.number}</strong>{account.holder && `, ${account.holder}`}</div>)}</>}</div>
        </div>
      </Sheet>
      <div style={{ marginTop: 16 }}><NotesPanel topic="proforma" id={id} /></div>
      {dialog === 'send' && (
        <Dialog title={t('Send to customer')} onClose={() => setDialog(null)}>
          <div className="dialog-body">
            {may('telegram') && <div><Button kind="primary" icon={Telegram} onClick={() => setDialog('telegram')}>{t('Send on Telegram')}</Button><p className="hint">{t('The PDF goes with it, and the proforma is marked as sent by itself')}</p></div>}
            <p>{t('Or send the message below on WhatsApp, then mark it as sent.')}</p>
            <div className="notice prose">{message}</div>
            <div className="actions"><MessageButtons phone={customer.phone} text={message} altText={{ label: 'አማርኛ', text: amMessage }} /></div>
          </div>
          <footer>
            <Button onClick={() => setDialog(null)}>{t('Close')}</Button>
            <ActionButton kind="primary" icon={Check} run={async () => { await setStatus('sent'); setDialog(null); toast(t('Sent to customer')); }}>{t('Mark as sent to customer')}</ActionButton>
          </footer>
        </Dialog>
      )}
      {dialog === 'telegram' && open && agreed && status !== 'expired' && <SendOnTelegram proforma={proforma} customer={customer} texts={{ en: message, am: amMessage }} onClose={() => setDialog(null)} />}
      {dialog === 'return' && <ReasonDialog title={t('Send the prices back?')} submit={t('Send back')} note={t('Say what to change. {name} is told right away.', { name: proforma.created_by_name })} onClose={() => setDialog(null)} onSubmit={(reason) => send('POST', `/proformas/${id}/approve`, { approved: false, reason, updated_at: proforma.updated_at })} />}
      {dialog === 'contact' && <ContactDialog id={proforma.customer_id} link={`/proformas/${id}`} onClose={() => setDialog(null)} />}
      {dialog === 'accept' && <AcceptDialog needed={data.opportunity?.needed_on} urgent={Boolean(data.opportunity?.urgent)} proforma={proforma} items={items} onClose={() => setDialog(null)} />}
      {dialog === 'decline' && <ReasonDialog title={t('Customer declined')} submit={t('Mark as declined')} note={t('The reason helps you see why offers are lost')} onClose={() => setDialog(null)} onSubmit={(reason) => send('POST', `/proformas/${id}/status`, { status: 'declined', reason })} />}
      {dialog === 'delete' && <FormDialog danger title={t('Delete this draft?')} submit={t('Delete draft')} onClose={() => setDialog(null)} onSubmit={async () => { await send('DELETE', `/proformas/${id}`); navigate('/proformas', true); }}><p>{t('{number} will be removed for good', { number: proforma.number })}</p></FormDialog>}
    </Page>
  );
}
