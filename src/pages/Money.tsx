import { useState } from 'react';
import { Check, Download, Plus } from '../icons.ts';
import { amountInWords, EXPENSE_CATEGORIES, formatDate, money, PAYMENT_METHODS, STAGE_LABEL, todayInAddis, vatInside, type Stage } from '../../shared/domain.ts';
import { lang, t } from '../i18n.ts';
import { downloadCsv, Link, may, params, send, settings, toast, useApi, useDebounced, type Row } from '../lib.tsx';
import { Button, Choice, DateField, Empty, Field, FormDialog, Loading, MoneyInput, Page, Panel, ReasonDialog, ActionButton, SearchBox, Select, Tabs, Tag, usePages, Few } from '../ui.tsx';
import { CreditDialog } from './Jobs.tsx';
import { Due } from './Today.tsx';
import { DocCustomer, DocDate, PaperButtons, Sheet, Two } from './Document.tsx';

export function PaymentDialog({ job, refund = false, onClose }: { job: Row; refund?: boolean; onClose: () => void }) {
  // Before work starts the customer pays the advance, not the whole price.
  const advance = !refund && job.deposit_met === false ? Math.min(job.deposit_needed - job.paid, job.balance) : 0;
  const [form, setForm] = useState({ amount: (refund ? job.paid : advance > 0 ? advance : job.balance) as number | null, method: 'Cash', reference: '', paid_on: todayInAddis(), note: '' });
  const reference = form.method === 'Cash' ? undefined : form.method === 'Withholding tax' ? t('Withholding certificate number') : t('Transaction or slip number');
  return (
    <FormDialog title={refund ? t('Record refund') : t('Record payment')} submit={refund ? t('Save refund') : t('Save payment')} onClose={onClose} onSubmit={async () => {
      const saved = await send('POST', '/payments', { ...form, reference: reference ? form.reference : '', job_id: job.id, refund });
      toast(saved.confirmed ? t('Receipt {number} saved', { number: saved.number }) : t('Receipt {number} saved. Finance checks that the money arrived.', { number: saved.number }));
    }}>
      <p>{job.title} · {refund ? t('Paid so far: {amount} birr', { amount: money(job.paid) }) : t('Balance due: {amount} birr', { amount: money(job.balance) })}</p>
      <div className="fields"><Field label={t('Amount (birr)')} after={advance > 0 && advance < job.balance && <span className="quick">{([[advance, t('Advance: {amount}', { amount: money(advance) })], [job.balance, t('All of it: {amount}', { amount: money(job.balance) })]] as [number, string][]).map(([value, text]) => <button key={value} type="button" aria-pressed={form.amount === value} onClick={() => setForm({ ...form, amount: value })}>{text}</button>)}</span>}><MoneyInput required positive autoFocus value={form.amount} onChange={(amount) => setForm({ ...form, amount })} /></Field>
        <DateField label={t('Date')} required max={todayInAddis()} value={form.paid_on} onChange={(paid_on) => setForm({ ...form, paid_on })} />
        <Choice label={t('Paid by')} value={form.method} options={PAYMENT_METHODS} onChange={(method) => setForm({ ...form, method })} />
        {reference && <Field label={reference} hint={t('The same number cannot be used twice')}><input value={form.reference} onChange={(event) => setForm({ ...form, reference: event.target.value })} /></Field>}
        <Field label={t('Note')} className="full"><input value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} /></Field></div>
    </FormDialog>
  );
}
function ExpenseDialog({ onClose }: { onClose: () => void }) {
  const [vat, setVat] = useState('');
  const [form, setForm] = useState({ receipt_no: '', spent_on: todayInAddis(), category: 'Materials', description: '', amount: null as number | null, method: 'Cash' });
  return (
    <FormDialog title={t('Record expense')} submit={t('Save expense')} onClose={onClose} onSubmit={() => { if (!vat) throw new Error(t('Say whether this was bought with a VAT receipt')); return send('POST', '/expenses', { ...form, with_vat: vat === 'with' }); }}><div className="fields">
      <Field label={t('Description')} className="full"><input required autoFocus value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} /></Field>
      <Field label={t('Amount (birr)')}><MoneyInput required positive value={form.amount} onChange={(amount) => setForm({ ...form, amount })} /></Field>
      <DateField label={t('Date')} required max={todayInAddis()} value={form.spent_on} onChange={(spent_on) => setForm({ ...form, spent_on })} />
      <Field label={t('Category')}><Select value={form.category} options={EXPENSE_CATEGORIES} onChange={(category) => setForm({ ...form, category })} /></Field>
      <Choice label={t('Paid by')} value={form.method} options={PAYMENT_METHODS} onChange={(method) => setForm({ ...form, method })} />
      <Choice label={t('VAT')} value={vat} options={[['with', t('With a VAT receipt')], ['without', t('Without VAT')]]} onChange={setVat} />
      {vat && <Field label={t('Receipt number')} hint={vat === 'with' && form.amount ? t('VAT inside: {amount} birr', { amount: money(vatInside(form.amount, settings().vat_rate || 15)) }) : undefined}><input required={vat === 'with'} value={form.receipt_no} onChange={(event) => setForm({ ...form, receipt_no: event.target.value })} /></Field>}</div></FormDialog>
  );
}

export function MoneyPage({ tab }: { tab: string }) {
  return tab === 'received' ? <Received /> : tab === 'expenses' && may('expenses') ? <Expenses /> : <Unpaid />;
}

function Unpaid() {
  const { data, error } = useApi('/unpaid');
  const list = usePages<Row>(data?.rows ?? [], undefined);
  const [paying, setPaying] = useState<Row | null>(null);
  const [asking, setAsking] = useState<Row | null>(null);
  const total = (data?.rows ?? []).reduce((sum: number, row: Row) => sum + row.balance, 0);
  return (
    <Page title={t('Unpaid jobs')} actions={<Button icon={Download} disabled={!data?.rows.length} onClick={() => downloadCsv('unpaid', ['Job', 'Title', 'Customer', 'Phone', 'Stage', 'Total', 'Paid', 'Balance', 'Payment day', 'Follow up on'], data!.rows.map((row: Row) => [row.number, row.title, row.customer_name, row.customer_phone, STAGE_LABEL[row.stage as Stage], row.total / 100, row.paid / 100, row.balance / 100, row.credit_due ?? '', row.credit_follow_on ?? '']))}>{t('Export')}</Button>}>
      <div className="toolbar">{data && <span className="muted">{t('Customers owe {amount} birr', { amount: money(total) })}</span>}</div>
      {!data ? <Loading error={error} /> : <>
        <Panel>{data.rows.length ? <table className="table stackable"><thead><tr><th>{t('Job')}</th><th>{t('Stage')}</th><th>{t('Customer')}</th><th>{t('Payment day')}</th><th className="num">{t('Paid')}</th><th className="num">{t('Balance due')}</th><th /></tr></thead>
          <tbody>{list.shown.map((row) => <tr key={row.id}><td><Link to={`/jobs/${row.id}`}>{row.title}</Link><span className="sub">{row.number}</span></td><td>{row.stage === 'delivered' ? <span className="bad-text">{t('Delivered {date}', { date: formatDate(row.delivered_at, lang()) })}</span> : t(STAGE_LABEL[row.stage as Stage])}</td><td>{row.customer_name}<span className="sub"><a href={`tel:${row.customer_phone}`}>{row.customer_phone}</a></span></td><td>{row.credit_due ? <><Due day={row.credit_due} />{row.credit_follow_on && <span className="sub">{t('Follow up on {date}', { date: formatDate(row.credit_follow_on, lang()) })}</span>}</> : <span className="muted hide-small">—</span>}</td><td className="num hide-small">{money(row.paid)}</td><td className="num" style={{ gridColumn: 2 }}><strong>{money(row.balance)}</strong></td><td style={{ gridColumn: '1 / -1' }}><div className="actions" style={{ justifyContent: 'flex-end' }}>{row.stage === 'delivered' && <Button kind="quiet" onClick={() => setAsking(row)}>{t('Follow up')}</Button>}<Button onClick={() => setPaying(row)}>{t('Record payment')}</Button></div></td></tr>)}</tbody></table>
          : <Empty>{t('Nobody owes you anything')}</Empty>}{list.pager}</Panel>
        {data.refunds.length > 0 && <Panel title={t('Paid on cancelled jobs')}><Few rows={data.refunds as Row[]}>{(shown) => <ul className="rows">{shown.map((row) => <li key={row.id}><div><Link to={`/jobs/${row.id}`}>{row.title}</Link><span className="sub">{row.customer_name} · {row.number}</span></div><div className="side num">{money(row.paid)}</div></li>)}</ul>}</Few></Panel>}</>}
      {asking && <CreditDialog job={asking} onClose={() => setAsking(null)} />}
      {paying && <PaymentDialog job={paying} onClose={() => setPaying(null)} />}
    </Page>
  );
}
function Received() {
  const [q, setQ] = useState('');
  const [show, setShow] = useState('');
  const { data, error } = useApi(`/payments${params({ q: useDebounced(q), show })}`);
  const list = usePages<Row>(data?.rows ?? [], `${q}${show}`);
  return (
    <Page title={t('Payments received')} actions={<Button icon={Download} disabled={!data?.rows.length} onClick={() => downloadCsv('payments', ['Receipt', 'Date', 'Customer', 'Job', 'Method', 'Reference', 'Amount (birr)', 'Voided'], data!.rows.map((row: Row) => [row.number, row.paid_on, row.customer_name, row.job_number, row.method, row.reference, row.amount / 100, row.voided_at ? row.void_reason : '']))}>{t('Export')}</Button>}>
      <div className="toolbar"><SearchBox value={q} onChange={setQ} placeholder={t('Receipt, reference or customer')} /><Tabs label={t('Show')} value={show} onChange={setShow} options={[['', t('All')], ['check', <>{t('To confirm')} <span className="num">{data?.waiting || ''}</span></>]]} /></div>
      {data?.today.length ? <dl className="figures">{data.today.map((row: Row) => <div key={row.method}><dt>{t('{method} today', { method: t(row.method) })}</dt><dd>{money(row.amount)}</dd></div>)}</dl> : null}
      {!data ? <Loading error={error} /> : <Panel>{data.rows.length ? <table className="table stackable"><thead><tr><th>{t('Receipt')}</th><th>{t('Date')}</th><th>{t('Customer')}</th><th>{t('Method')}</th><th className="num">{t('Amount')}</th></tr></thead>
        <tbody>{list.shown.map((row) => <tr key={row.id} className={row.voided_at ? 'voided' : ''}><td><Link to={`/payments/${row.id}`}>{row.number}</Link><span className="sub">{row.job_number}</span></td><td>{formatDate(row.paid_on, lang())}</td><td>{row.customer_name}</td><td>{t(row.method)}<span className="sub">{row.reference}</span></td><td className="num" style={{ gridColumn: 2 }}>{money(row.amount)}{!row.confirmed_at && !row.voided_at && <span className="sub"><Tag color="yellow">{t('Not confirmed yet')}</Tag></span>}</td></tr>)}</tbody></table> : <Empty>{show ? t('Every payment is confirmed') : q ? t('No payment matches') : t('No payments yet. Record one from a job.')}</Empty>}{list.pager}</Panel>}
    </Page>
  );
}
function Expenses() {
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [voiding, setVoiding] = useState<Row | null>(null);
  const { data, error } = useApi(`/expenses${params({ q: useDebounced(q) })}`);
  const list = usePages<Row>(data?.rows ?? [], q);
  return (
    <Page title={t('Expenses')} actions={<><Button icon={Download} disabled={!data?.rows.length} onClick={() => downloadCsv('expenses', ['Date', 'Category', 'Description', 'Method', 'Amount (birr)', 'Voided'], data!.rows.map((row: Row) => [row.spent_on, row.category, row.description, row.method, row.amount / 100, row.voided_at ? row.void_reason : '']))}>{t('Export')}</Button><Button kind="primary" icon={Plus} onClick={() => setAdding(true)}>{t('Record expense')}</Button></>}>
      <div className="toolbar"><SearchBox value={q} onChange={setQ} placeholder={t('Description or category')} /></div>
      {!data ? <Loading error={error} /> : <Panel>{data.rows.length ? <table className="table stackable"><thead><tr><th>{t('Description')}</th><th>{t('Date')}</th><th>{t('Category')}</th><th className="num">{t('Amount')}</th><th /></tr></thead>
        <tbody>{list.shown.map((row) => <tr key={row.id} className={row.voided_at ? 'voided' : ''}><td>{row.purchase_id ? <Link to={`/purchases/${row.purchase_id}`}>{row.description}</Link> : row.description}<span className="sub">{[t(row.method), row.reference, row.with_vat === 1 ? t('VAT {amount}', { amount: money(row.vat) }) : row.with_vat === 0 ? t('Without VAT') : '', row.receipt_no, row.user_name].filter(Boolean).join(' · ')}</span></td><td>{formatDate(row.spent_on, lang())}</td><td>{t(row.category)}</td><td className="num">{money(row.amount)}</td><td style={{ gridColumn: 2 }}>{!row.voided_at && <Button kind="quiet" onClick={() => setVoiding(row)}>{t('Void')}</Button>}</td></tr>)}</tbody></table> : <Empty>{q ? t('No expense matches') : t('No expenses yet. Record rent, salaries and materials to see what is left at the end of the month.')}</Empty>}{list.pager}</Panel>}
      {adding && <ExpenseDialog onClose={() => setAdding(false)} />}
      {voiding && <ReasonDialog title={t('Void this expense?')} submit={t('Void expense')} note={`${voiding.description}, ${money(voiding.amount)} ${t('birr')}`} onClose={() => setVoiding(null)} onSubmit={(reason) => send('POST', `/expenses/${voiding.id}/void`, { reason })} />}
    </Page>
  );
}

export function ReceiptPage({ id }: { id: number }) {
  const { data, error } = useApi(`/payments/${id}`);
  const [voiding, setVoiding] = useState(false);
  const back = may('money.all') ? <Link to="/money/received">{t('Payments received')}</Link> : <Link to="/jobs">{t('Jobs')}</Link>;
  if (!data) return <Page title={t('Receipt')} back={back}><Loading error={error} /></Page>;
  const { payment, job, customer } = data;
  const refund = payment.amount < 0;
  const value = Math.abs(payment.amount);
  return (
    <Page title={payment.number} back={back} actions={<>{may('payments.confirm') && !payment.confirmed_at && !payment.voided_at && <ActionButton kind="primary" icon={Check} run={async () => { await send('POST', `/payments/${id}/confirm`); toast(t('Payment confirmed')); }}>{t('It arrived')}</ActionButton>}{may('payments.void') && !payment.voided_at && <Button onClick={() => setVoiding(true)}>{t('Void')}</Button>}<PaperButtons name={`${payment.number} ${customer.name}`} disabled={Boolean(payment.voided_at) || !payment.confirmed_at} /></>}>
      {!payment.voided_at && !payment.confirmed_at && <div className="notice">{may('payments.confirm') ? t('Check the bank, the wallet or the drawer. Press “It arrived” if the money is there, or void it if not.') : t('Finance checks that the money arrived. The voucher can be printed after that.')}</div>}
      {payment.confirmed_by_name && !payment.voided_at && <p className="muted no-print" style={{ marginBottom: 12 }}>{t('Confirmed by {name}', { name: payment.confirmed_by_name })}</p>}
      {payment.voided_at && <div className="notice bad">{t('Voided on {date}.', { date: formatDate(payment.voided_at, lang()) })} {payment.void_reason}</div>}
      <Sheet short title={refund ? 'Refund voucher' : 'Payment voucher'} am={refund ? 'የተመላሽ ሰነድ' : 'የክፍያ ማረጋገጫ'} number={payment.number} sign={[<Two en="Received by" am="የተቀበለው" />, <Two en="Customer" am="ደንበኛ" />]}>
        <div className="doc-meta"><DocCustomer customer={customer} label={refund ? <Two en="Refunded to" am="ተመላሽ የተደረገለት" /> : <Two en="Received from" am="ከ" />} /><dl className="facts"><dt><Two en="Date" am="ቀን" /></dt><dd><DocDate day={payment.paid_on} /></dd><dt><Two en="Method" am="የክፍያ መንገድ" /></dt><dd>{payment.method}</dd>{payment.reference && <><dt><Two en="Reference" am="ማጣቀሻ" /></dt><dd>{payment.reference}</dd></>}<dt><Two en="Job" am="ሥራ" /></dt><dd>{job.number}, {job.title}</dd></dl></div>
        <div className="doc-totals"><div><strong><Two en="In words" am="በፊደል" /></strong><p>{amountInWords(value)}</p>{payment.note && <p style={{ marginTop: 8 }}>{payment.note}</p>}</div>
          <div className="sum"><div className="grand" style={{ borderTop: 0 }}><span><Two en={refund ? 'Refunded ETB' : 'Received ETB'} am={refund ? 'ተመላሽ' : 'የተከፈለ'} /></span><span className="num">{money(value)}</span></div><div><span><Two en="Job total" am="ጠቅላላ ዋጋ" /></span><span className="num">{money(job.total)}</span></div><div><span><Two en="Balance today" am="ቀሪ" /></span><span className="num">{money(job.balance)}</span></div></div></div>
        <p className="muted">This voucher confirms the payment. It does not replace the fiscal (VAT) receipt. <span className="am" lang="am">ይህ ሰነድ የፊስካል (የቫት) ደረሰኝን አይተካም።</span></p>
      </Sheet>
      {voiding && <ReasonDialog title={t('Void {number}?', { number: payment.number })} submit={t('Void receipt')} note={t('The amount goes back to the balance of the job. The receipt stays in the list, crossed out.')} onClose={() => setVoiding(false)} onSubmit={(reason) => send('POST', `/payments/${id}/void`, { reason })} />}
    </Page>
  );
}
