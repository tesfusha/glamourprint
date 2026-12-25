import { useEffect, useRef, useState } from 'react';
import { Check, Download, PackageCheck, Pencil, Plus, Printer, Save, Trash2, TriangleAlert } from '../icons.ts';
import { EXPENSE_CATEGORIES, formatDate, lineTotal, money, PAYMENT_METHODS, quantity, todayInAddis, totals, UNITS, type LineItem } from '../../shared/domain.ts';
import { lang, t } from '../i18n.ts';
import { downloadCsv, get, Link, may, navigate, params, send, session, settings, toast, useApi, useDebounced, useLocation, useUnsaved, type Row } from '../lib.tsx';
import { ActionButton, Button, checkFields, Choice, DateField, Empty, Field, FormDialog, Loading, MessageButtons, MoneyInput, NumberInput, Page, Panel, Picker, PurchaseTag, ReasonDialog, SearchBox, Select, Tabs, usePages, Few } from '../ui.tsx';
import { DocCustomer, DocDate, DocItems, PaperButtons, Sheet, Two } from './Document.tsx';
import { VatTag } from './Closing.tsx';
import { NotesPanel } from './Notes.tsx';
import { MaterialDialog } from './Stock.tsx';
import { SupplierPicker, type Chosen } from './Suppliers.tsx';
import { Due } from './Today.tsx';

export function PurchasesPage() {
  const [q, setQ] = useState('');
  const [show, setShow] = useState('');
  const { data, error } = useApi(`/purchases${params({ q: useDebounced(q), show })}`);
  const list = usePages<Row>(data?.rows ?? [], `${q}${show}`);
  const costs = may('costs');
  const edit = may('purchases.edit');
  return (
    <Page title={t('Purchases')} actions={<>
      <Button icon={Download} disabled={!data?.rows.length} onClick={() => downloadCsv('purchases', ['Number', 'Date', 'Supplier', 'Products', 'Status', 'Supplier invoice', ...(costs ? ['Before VAT (birr)', 'VAT (birr)', 'Total (birr)', 'Left to pay (birr)'] : [])], data!.rows.map((row: Row) => [row.number, row.ordered_on, row.supplier_name, row.products, row.status, row.invoice_no, ...(costs ? [row.subtotal / 100, row.vat / 100, row.total / 100, row.balance / 100] : [])]))}>{t('Export')}</Button>
      {edit && <Button icon={TriangleAlert} onClick={() => navigate('/purchases/new?low=1')}>{t('Order low stock')}</Button>}
      {edit && <Button kind="primary" icon={Plus} onClick={() => navigate('/purchases/new')}>{t('New purchase')}</Button>}</>}>
      {data && <dl className="figures">{data.waiting > 0 && <div><dt>{t('Waiting for approval')}</dt><dd><button type="button" className="link" onClick={() => setShow('approval')}>{data.waiting}</button></dd></div>}<div><dt>{t('On its way')}</dt><dd>{data.open.n}{data.open.late > 0 && <small className="bad-text"> · {t('{n} late', { n: data.open.late })}</small>}</dd></div>
        {costs && <><div><dt>{t('Left to pay suppliers')}</dt><dd>{money(data.to_pay)}</dd></div><div><dt>{t('Bought this month')}</dt><dd>{money(data.month)}</dd></div></>}</dl>}
      <div className="toolbar"><SearchBox value={q} onChange={setQ} placeholder={t('Number, supplier or product')} /><Tabs label={t('Show')} value={show} onChange={setShow} options={[['', t('All')], ['approval', t('Needs approval')], ['open', t('On its way')], ...(costs ? [['unpaid', t('To pay')] as [string, string], ['receipt', t('VAT receipt missing')] as [string, string]] : []), ['cancelled', t('Cancelled')]]} /></div>
      {!data ? <Loading error={error} /> : <Panel>{data.rows.length ? <table className="table stackable"><thead><tr><th>{t('Products')}</th><th>{t('Status')}</th><th>{t('Supplier')}</th>{costs && <><th className="num">{t('Total')}</th><th className="num">{t('Left to pay')}</th></>}</tr></thead>
        <tbody>{list.shown.map((row) => <tr key={row.id}><td><Link to={`/purchases/${row.id}`}>{row.products}{row.lines > 3 && ` +${row.lines - 3}`}</Link><span className="sub">{row.number} · {formatDate(row.ordered_on, lang())}</span></td>
          <td><PurchaseTag status={row.status} />{row.expected_on && ['ordered', 'part'].includes(row.status) && <span className="sub"><Due day={row.expected_on} /></span>}</td><td>{row.supplier_name}</td>{costs && <><td className="num hide-small">{money(row.total)}</td><td className="num" style={{ gridColumn: 2 }}>{row.balance ? <strong>{money(row.balance)}</strong> : <span className="muted">{['cancelled', 'waiting', 'rejected'].includes(row.status) ? '—' : t('Paid')}</span>}</td></>}</tr>)}</tbody></table>
        : <Empty action={!q && !show && edit && <Button kind="primary" icon={Plus} onClick={() => navigate('/purchases/new')}>{t('New purchase')}</Button>}>{q || show ? t('No purchase matches') : t('No purchases yet. Record what you order or buy, and stock goes up when it arrives.')}</Empty>}
        {data.count > data.rows.length && <p className="more">{t('Showing {n} of {total}. Search to narrow the list.', { n: data.rows.length, total: data.count })}</p>}{list.pager}</Panel>}
    </Page>
  );
}

// ---------------------------------------------------------------- new and edit
interface Line { key: number; id?: number; material_id: number | null; description: string; unit: string; qty: number | null; unit_price: number | null; received_qty: number; hint?: string; source?: { id: number; name: string } }
let lineKey = 0;
const fromMaterial = (row: Row, qty: number | null = null): Line => ({
  key: ++lineKey, material_id: row.id, description: row.name, unit: row.unit, qty, unit_price: row.last_price ?? (row.unit_cost || null), received_qty: 0,
  source: row.supplier_id ? { id: row.supplier_id, name: row.supplier } : undefined,
  hint: [t('{n} in stock', { n: `${quantity(row.quantity)} ${t(row.unit)}` }), row.on_order > 0 && t('{n} on order', { n: quantity(row.on_order) })].filter(Boolean).join(' · '),
});
/** Enough to reach twice the reorder level, after what is already on its way. */
const suggested = (row: Row) => Math.max(Math.ceil(row.reorder_level * 2 - row.quantity - row.on_order), 1);
const needed = (row: Row) => row.quantity + row.on_order <= row.reorder_level;

export function PurchaseEditor({ id }: { id: number }) {
  const { query } = useLocation();
  const { data, error } = useApi(id ? `/purchases/${id}` : null);
  if (id && !data) return <Page title={t('Edit purchase')} back={<Link to={`/purchases/${id}`}>{t('Back')}</Link>}><Loading error={error} /></Page>;
  // The first version loaded stays in the form; the server refuses to save over a newer one.
  return <EditorForm id={id} saved={data} low={query.get('low') === '1'} supplierId={Number(query.get('supplier')) || 0} />;
}
function EditorForm({ id, saved, low, supplierId }: { id: number; saved: Row | null; low: boolean; supplierId: number }) {
  const [version] = useState(saved?.purchase.updated_at);
  const [supplier, setSupplier] = useState<Chosen | null>(saved ? { id: saved.supplier.id, name: saved.supplier.name, phone: saved.supplier.phone } : null);
  const [form, setForm] = useState({ ordered_on: saved?.purchase.ordered_on ?? todayInAddis(), expected_on: saved?.purchase.expected_on ?? '', invoice_no: saved?.purchase.invoice_no ?? '', notes: saved?.purchase.notes ?? '', vat_rate: (saved?.purchase.vat_rate ?? 0) as number | null });
  const [lines, setLines] = useState<Line[]>(() => (saved?.items ?? []).map((row: Row) => ({ ...row, key: ++lineKey })));
  const [here, setHere] = useState(false);
  const [paid, setPaid] = useState(false);
  const [payment, setPayment] = useState({ method: 'Cash', reference: '' });
  const [adding, setAdding] = useState<string | null>(null);
  const [problem, setProblem] = useState('');
  // Only the admin buys without asking somebody else.
  const approver = session().user!.role === 'owner';
  const [vat, setVat] = useState(saved ? (saved.purchase.vat_rate > 0 ? 'with' : 'without') : '');
  const rate = saved?.purchase.vat_rate || settings().vat_rate || 15;
  const chooseVat = (next: string) => { setVat(next); setForm((old) => ({ ...old, vat_rate: next === 'with' ? rate : 0 })); };
  const fields = useRef<HTMLDivElement>(null);
  const unsaved = useUnsaved({ supplier: supplier?.id, form, here, paid, payment, lines: lines.map(({ hint, source, key, ...line }) => line) });
  useEffect(() => { if (supplierId) get(`/suppliers/${supplierId}`).then(({ supplier: row }) => { unsaved.expect(); setSupplier({ id: row.id, name: row.name, phone: row.phone }); }, () => {}); }, [supplierId]);
  const change = (key: number, values: Partial<Line>) => setLines((old) => old.map((line) => (line.key === key ? { ...line, ...values } : line)));
  const add = (line: Line) => setLines((old) => (line.material_id && old.some((other) => other.material_id === line.material_id) ? old : [...old, line]));
  async function addLow(opening = false) {
    const { rows } = await get('/materials?show=low');
    // Leave out what another supplier usually sells once a supplier is chosen.
    const wanted = rows.filter((row: Row) => needed(row) && (!supplier || !row.supplier_id || row.supplier_id === supplier.id));
    if (opening && wanted.length) unsaved.expect();
    wanted.forEach((row: Row) => add(fromMaterial(row, suggested(row))));
    if (!wanted.length) toast(t('Nothing is low, or it is already on order'));
    if (!supplier && wanted.length && wanted.every((row: Row) => row.supplier_id && row.supplier_id === wanted[0].supplier_id)) setSupplier({ id: wanted[0].supplier_id, name: wanted[0].supplier });
  }
  useEffect(() => setProblem(''), [supplier, lines]);
  useEffect(() => { if (low && !id) addLow(true).catch((failure) => toast(failure.message)); }, []);
  const items = lines.map(({ hint, source, ...line }) => ({ ...line, qty: line.qty ?? 0, unit_price: line.unit_price ?? 0 }));
  // One purchase goes to one supplier, so low stock from several shops is ordered one shop at a time.
  const sources = supplier ? [] : [...new Map(lines.flatMap((line) => (line.source ? [[line.source.id, line.source] as const] : []))).values()];
  const orderFrom = (source: Chosen) => { setSupplier(source); setLines((old) => old.filter((line) => !line.source || line.source.id === source.id)); };
  const sum = totals(items, 0, form.vat_rate ?? 0);
  async function save() {
    setProblem('');
    if (!checkFields(fields.current) || !supplier) return;
    if (!vat) { setProblem(t('Say whether the supplier gives a VAT receipt')); window.scrollTo(0, 0); return; }
    try {
      const body = { ...form, vat_rate: form.vat_rate ?? 0, supplier_id: supplier.id, items, updated_at: version, received: here, payment: paid ? payment : null };
      const result = await send(id ? 'PUT' : 'POST', id ? `/purchases/${id}` : '/purchases', body);
      toast(result.approval === 'waiting' ? t('Saved. Finance and the admin were asked to approve it.') : t('Purchase saved'));
      unsaved.saved();
      navigate(`/purchases/${result.id}`, true);
    } catch (failure) { setProblem((failure as Error).message); window.scrollTo(0, 0); }
  }
  const arrived = lines.some((line) => line.received_qty > 0);
  return (
    <Page title={id ? t('Edit purchase') : t('New purchase')} back={<Link to={id ? `/purchases/${id}` : '/purchases'}>{id ? saved!.purchase.number : t('Purchases')}</Link>} actions={<ActionButton kind="primary" icon={Save} run={save}>{t('Save purchase')}</ActionButton>}>
      {problem && <div className="notice bad" role="alert">{problem}</div>}
      {sources.length > 1 && <div className="notice"><p>{t('These products usually come from different suppliers. Choose one for this purchase, then order the rest separately.')}</p><div className="actions">{sources.map((source) => <Button key={source.id} onClick={() => orderFrom(source)}>{source.name} ({lines.filter((line) => line.source?.id === source.id).length})</Button>)}</div></div>}
      <div className="stack" ref={fields}>
        <Panel><div className="panel-body fields">
          <Field className="full" label={t('Supplier')}><SupplierPicker value={supplier} onChange={arrived ? undefined : setSupplier} /></Field>
          <DateField label={t('Date')} required max={todayInAddis()} value={form.ordered_on} onChange={(ordered_on) => setForm({ ...form, ordered_on })} />
          {!here && <DateField label={t('Expected on')} hint={form.expected_on ? undefined : t('Late deliveries show on Today')} soon min={form.ordered_on} value={form.expected_on} onChange={(expected_on) => setForm({ ...form, expected_on })} />}
          <Choice label={t('VAT')} value={vat} options={[['with', t('With a VAT receipt'), t('{n}% is added, and you can claim it back', { n: rate })], ['without', t('Without VAT'), t('The price is all you pay')]]} onChange={chooseVat} />
          <Field label={vat === 'with' ? t('VAT receipt number') : t('Supplier invoice number')} hint={vat === 'with' && !here ? t('Fill it in when the receipt comes') : undefined}><input required={vat === 'with' && here} value={form.invoice_no} onChange={(event) => setForm({ ...form, invoice_no: event.target.value })} /></Field></div></Panel>
        <Panel title={t('Products')} side={<ActionButton kind="quiet" icon={TriangleAlert} run={() => addLow()}>{t('Add low stock')}</ActionButton>}>
          {lines.length > 0 && <div className="items"><div className="item buy head" aria-hidden><span>{t('Product')}</span><span className="number">{t('Quantity')}</span><span>{t('Unit')}</span><span className="number">{t('Price before VAT')}</span><span className="number">{t('Amount')}</span><span /></div>
            {lines.map((line) => <div key={line.key} className="item buy">
              <div className="wide-cell">{line.material_id ? <div className="product">{line.description}{line.hint && <span className="sub">{line.hint}</span>}</div> : <Field className="cell" label={t('Description')}><input required aria-label={t('Description')} value={line.description} disabled={line.received_qty > 0} onChange={(event) => change(line.key, { description: event.target.value })} /></Field>}{line.received_qty > 0 && <span className="hint">{t('{n} arrived', { n: `${quantity(line.received_qty)} ${t(line.unit)}` })}</span>}</div>
              <Field className="cell" label={t('Quantity')}><NumberInput required positive aria-label={t('Quantity of {name}', { name: line.description })} value={line.qty} onChange={(qty) => change(line.key, { qty })} /></Field>
              <Field className="cell" label={t('Unit')}>{line.material_id ? <div className="product">{t(line.unit)}</div> : <Select aria-label={t('Unit')} value={line.unit} options={UNITS} onChange={(unit) => change(line.key, { unit })} />}</Field>
              <Field className="cell" label={t('Price before VAT')}><MoneyInput required={here || paid} aria-label={t('Price of {name}', { name: line.description })} disabled={line.received_qty > 0} value={line.unit_price} onChange={(unit_price) => change(line.key, { unit_price })} /></Field>
              <div className="amount">{money(lineTotal({ ...line, qty: line.qty ?? 0, unit_price: line.unit_price ?? 0 } as LineItem))}</div>
              <button type="button" className="icon-button remove" disabled={line.received_qty > 0} aria-label={t('Remove {name}', { name: line.description })} onClick={() => setLines(lines.filter((other) => other.key !== line.key))}><Trash2 size={18} aria-hidden /></button></div>)}</div>}
          <div className="add-item"><div className="grow"><Field className="cell" label={t('Add a product')}><Picker path="/materials" aria-label={t('Add a product')} placeholder={t('Add a product')} problem={lines.length ? '' : t('Add at least one product')} sub={(row) => [`${quantity(row.quantity)} ${t(row.unit)}`, row.supplier].filter(Boolean).join(' · ')} onPick={(row) => add(fromMaterial(row))}
            extras={[...(may('stock.manage') ? [{ label: (q: string) => t('Add “{name}” as a new stock product', { name: q }), run: setAdding }] : []), { label: (q) => t('Buy “{name}” without keeping it in stock', { name: q }), run: (q) => add({ key: ++lineKey, material_id: null, description: q, unit: 'pcs', qty: null, unit_price: null, received_qty: 0 }) }]} /></Field></div></div></Panel>
        <div className="columns"><Panel><div className="panel-body stack">
          {!approver && <p className="muted">{id ? t('A bigger order, another supplier or a new product is approved again.') : t('Finance or the admin approves this purchase before goods are received or paid.')}</p>}
          {!id && approver && <><label className="check"><input type="checkbox" checked={here} onChange={(event) => setHere(event.target.checked)} /><span>{t('The goods are here: add them to stock now')}</span></label>
            <label className="check"><input type="checkbox" checked={paid} onChange={(event) => setPaid(event.target.checked)} /><span>{t('Paid in full: record it as an expense')}</span></label>
            {paid && <div className="fields"><Choice label={t('Paid by')} value={payment.method} options={PAYMENT_METHODS} onChange={(method) => setPayment({ ...payment, method })} />{payment.method !== 'Cash' && <Field label={t('Transaction or slip number')}><input value={payment.reference} onChange={(event) => setPayment({ ...payment, reference: event.target.value })} /></Field>}</div>}</>}
          <Field label={t('Notes')} hint={t('Printed on the purchase order')}><textarea rows={3} value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} /></Field></div></Panel>
          <Panel><div className="panel-body sum"><div><span>{t('Subtotal')}</span><span className="num">{money(sum.subtotal)}</span></div>
            <div><span>{t('VAT')}</span><span className="num">{money(sum.vat)}</span></div><div className="grand"><span>{t('Total (birr)')}</span><span className="num">{money(sum.total)}</span></div>{!vat && <p className="hint">{t('Choose with or without VAT above')}</p>}</div></Panel></div>
      </div>
      {adding !== null && <MaterialDialog name={adding} supplierId={supplier?.id} onClose={() => setAdding(null)} onSaved={(newId) => get(`/materials/${newId}`).then(({ material }) => add(fromMaterial(material)), (failure) => toast(failure.message))} />}
    </Page>
  );
}

// ---------------------------------------------------------------- one purchase
function ReceiveDialog({ purchase, items, onClose }: { purchase: Row; items: Row[]; onClose: () => void }) {
  const open = items.filter((item) => item.qty > item.received_qty);
  const left = (item: Row) => Math.round((item.qty - item.received_qty) * 1000) / 1000;
  const [amounts, setAmounts] = useState<Record<number, number | null>>(() => Object.fromEntries(open.map((item) => [item.id, left(item)])));
  const [invoice_no, setInvoice] = useState('');
  return (
    <FormDialog title={t('Receive goods')} submit={t('Add to stock')} onClose={onClose} onSubmit={async () => { await send('POST', `/purchases/${purchase.id}/receive`, { invoice_no, items: open.map((item) => ({ id: item.id, qty: amounts[item.id] ?? 0 })) }); toast(t('Stock updated')); }}>
      <p>{t('Count what arrived. Leave out anything still missing and receive it later.')}</p>
      <div className="receive">{open.map((item) => <label key={item.id}><span><strong>{item.description}</strong><span className="sub">{t('{n} expected', { n: `${quantity(left(item))} ${t(item.unit)}` })}</span></span><NumberInput aria-label={`${item.description} (${t(item.unit)})`} value={amounts[item.id]} onChange={(qty) => setAmounts({ ...amounts, [item.id]: qty })} /></label>)}</div>
      {!purchase.invoice_no && <Field label={purchase.vat_rate > 0 ? t('VAT receipt number') : t('Supplier invoice number')}><input value={invoice_no} onChange={(event) => setInvoice(event.target.value)} /></Field>}
    </FormDialog>
  );
}
function ReceiptDialog({ id, onClose }: { id: number; onClose: () => void }) {
  const [invoice_no, setInvoice] = useState('');
  return <FormDialog title={t('Add the receipt number')} submit={t('Save')} onClose={onClose} onSubmit={() => send('POST', `/purchases/${id}/receipt`, { invoice_no })}><Field label={t('VAT receipt number')}><input required autoFocus value={invoice_no} onChange={(event) => setInvoice(event.target.value)} /></Field></FormDialog>;
}
function PayDialog({ purchase, supplier, onClose }: { purchase: Row; supplier: Row; onClose: () => void }) {
  const [form, setForm] = useState({ amount: purchase.balance as number | null, method: 'Cash', reference: '', spent_on: todayInAddis(), category: 'Materials' });
  return (
    <FormDialog title={t('Pay the supplier')} submit={t('Save payment')} onClose={onClose} onSubmit={async () => { await send('POST', `/purchases/${purchase.id}/pay`, { ...form, reference: form.method === 'Cash' ? '' : form.reference }); toast(t('Payment saved in Expenses')); }}>
      <p>{t('Left to pay: {amount} birr', { amount: money(purchase.balance) })}{supplier.bank_details && <span className="sub muted"><br />{t('Bank account')}: {supplier.bank_details}</span>}</p>
      <div className="fields"><Field label={t('Amount (birr)')}><MoneyInput required positive autoFocus value={form.amount} onChange={(amount) => setForm({ ...form, amount })} /></Field><DateField label={t('Date')} required max={todayInAddis()} value={form.spent_on} onChange={(spent_on) => setForm({ ...form, spent_on })} />
        <Choice label={t('Paid by')} value={form.method} options={PAYMENT_METHODS} onChange={(method) => setForm({ ...form, method })} />{form.method !== 'Cash' && <Field label={t('Transaction or slip number')} hint={t('The same number cannot be used twice')}><input value={form.reference} onChange={(event) => setForm({ ...form, reference: event.target.value })} /></Field>}
        <Field label={t('Category')}><Select value={form.category} options={EXPENSE_CATEGORIES} onChange={(category) => setForm({ ...form, category })} /></Field></div>
    </FormDialog>
  );
}
function ReturnDialog({ purchase, item, onClose }: { purchase: Row; item: Row; onClose: () => void }) {
  const [qty, setQty] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  return (
    <FormDialog danger title={t('Send back {name}', { name: item.description })} submit={t('Take out of stock')} onClose={onClose} onSubmit={async () => { await send('POST', `/purchases/${purchase.id}/return`, { item_id: item.id, qty, reason }); toast(t('Stock updated')); }}>
      <p>{t('Use this for damaged goods, or to undo a mistake. The purchase waits for the replacement; edit the quantity if none is coming.')}</p>
      <Field label={`${t('Quantity')} (${t(item.unit)})`} hint={t('{n} arrived', { n: `${quantity(item.received_qty)} ${t(item.unit)}` })}><NumberInput required positive value={qty} onChange={setQty} /></Field>
      <Field label={t('Reason')}><input required value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
    </FormDialog>
  );
}

export function PurchasePage({ id }: { id: number }) {
  const { data, error } = useApi(`/purchases/${id}`);
  const [dialog, setDialog] = useState<'receive' | 'pay' | 'cancel' | 'reject' | 'receipt' | Row | null>(null);
  const [voiding, setVoiding] = useState<Row | null>(null);
  const back = <Link to="/purchases">{t('Purchases')}</Link>;
  if (!data) return <Page title={t('Purchase')} back={back}><Loading error={error} /></Page>;
  const { purchase, supplier, items, moves, payments } = data;
  const costs = may('costs');
  const edit = may('purchases.edit') && !purchase.cancelled_at;
  const agreed = purchase.approval === 'ok' || Boolean(purchase.cancelled_at);
  const open = agreed && ['ordered', 'part'].includes(purchase.status);
  const me = session().user!;
  const decide = may('purchases.approve') && !agreed && (me.role === 'owner' || purchase.created_by !== me.id);
  const approve = async () => { await send('POST', `/purchases/${id}/approve`, { approved: true, updated_at: purchase.updated_at }); toast(t('Purchase approved')); };
  const order = `${t('Hello')} ${supplier.contact_person || supplier.name},\n${t('We would like to order ({number}):', { number: purchase.number })}\n${items.filter((item: Row) => item.qty > item.received_qty).map((item: Row) => `• ${item.description}: ${quantity(item.qty - item.received_qty)} ${t(item.unit)}`).join('\n')}\n${settings().company_name}, ${settings().phone}`;
  return (
    <Page title={purchase.number} back={back} actions={<>
      {edit && <Button icon={Pencil} onClick={() => navigate(`/purchases/${id}/edit`)}>{t('Edit')}</Button>}
      {costs && agreed && <Button icon={Printer} onClick={() => navigate(`/purchases/${id}/print`)}>{t('Print order')}</Button>}
      {decide && <>{purchase.approval === 'waiting' && <Button onClick={() => setDialog('reject')}>{t('Do not approve')}</Button>}<ActionButton kind="primary" icon={Check} run={approve}>{t('Approve purchase')}</ActionButton></>}
      {open && may('stock.receive') && <Button kind="primary" icon={PackageCheck} onClick={() => setDialog('receive')}>{t('Receive goods')}</Button>}</>}>
      {purchase.cancelled_at && <div className="notice bad">{t('Cancelled on {date}.', { date: formatDate(purchase.cancelled_at, lang()) })} {purchase.cancel_reason}</div>}
      {!agreed && (purchase.approval === 'waiting' ? <div className="notice">{decide ? t('{name} asks you to approve this purchase. Goods cannot be received or paid before that.', { name: purchase.created_by_name }) : t('Waiting for finance or the admin to approve this purchase. Goods cannot be received or paid before that.')}</div>
        : <div className="notice bad"><strong>{t('Not approved by {name}', { name: purchase.approved_by_name })}:</strong> {purchase.approval_note} {may('purchases.edit') && !decide && t('Edit the purchase to ask again, or cancel it.')}</div>)}
      <div className="columns"><div className="stack">
        <Panel title={t('Products')} side={<PurchaseTag status={purchase.status} />}><table className="table stackable"><thead><tr><th>{t('Product')}</th><th className="num">{t('Arrived')}</th>{costs && <><th className="num">{t('Price before VAT')}</th><th className="num">{t('Amount')}</th></>}<th /></tr></thead>
          <tbody>{items.map((item: Row) => <tr key={item.id}><td>{item.material_id ? <Link to={`/stock/${item.material_id}`}>{item.description}</Link> : item.description}<span className="sub">{item.material_id && item.in_stock == null ? t('Hidden until the count is sent') : item.material_id ? t('{n} in stock', { n: `${quantity(item.in_stock)} ${t(item.unit)}` }) : t('Not kept in stock')}</span></td>
            <td className="num"><strong>{quantity(item.received_qty)}</strong> / {quantity(item.qty)} {t(item.unit)}</td>{costs && <><td className="num hide-small">{money(item.unit_price)}</td><td className="num" style={{ gridColumn: 2 }}>{money(item.line_total)}</td></>}
            <td style={{ gridColumn: '1 / -1' }}>{edit && item.received_qty > 0 && may('stock.manage') ? <div className="actions" style={{ justifyContent: 'flex-end' }}><Button kind="quiet" onClick={() => setDialog(item)}>{t('Send back')}</Button></div> : null}</td></tr>)}</tbody></table></Panel>
        {moves.length > 0 && <Panel title={t('Goods received')}><Few rows={moves as Row[]}>{(shown) => <ul className="rows">{shown.map((row) => <li key={row.id}><div><Link to={`/stock/${row.material_id}`}>{row.name}</Link><span className="sub">{formatDate(row.created_at, lang())} · {row.user_name}{row.qty < 0 && ` · ${row.note}`}</span></div><div className="side num">{row.qty < 0 && <span className="muted">{t('Sent back')} </span>}{row.qty > 0 ? '+' : '−'}{quantity(Math.abs(row.qty))} {t(row.unit)}</div></li>)}</ul>}</Few></Panel>}
        {purchase.notes && <Panel title={t('Notes')}><p className="panel-body prose">{purchase.notes}</p></Panel>}
        <NotesPanel topic="purchase" id={id} />
      </div><div className="stack">
        {costs && <Panel title={t('Payment')}><div className="panel-body sum"><div><span className="muted">{t('Subtotal')}</span><span className="num">{money(purchase.subtotal)}</span></div>{purchase.vat > 0 && <div><span className="muted">{t('VAT')} {purchase.vat_rate}%</span><span className="num">{money(purchase.vat)}</span></div>}
          <div className="grand"><span>{t('Total (birr)')}</span><span className="num">{money(purchase.total)}</span></div>{agreed && <><div><span className="muted">{t('Paid')}</span><span className="num">{money(purchase.paid)}</span></div><div><strong>{t('Left to pay')}</strong><strong className={`num ${purchase.balance ? 'bad-text' : ''}`}>{money(purchase.balance)}</strong></div></>}
          {purchase.balance > 0 && agreed && may('expenses') && <Button kind={open ? 'plain' : 'primary'} onClick={() => setDialog('pay')}>{t('Pay the supplier')}</Button>}</div>
          {payments.length > 0 && <Few rows={payments as Row[]}>{(shown) => <ul className="rows">{shown.map((row) => <li key={row.id}><div style={row.voided_at ? { textDecoration: 'line-through' } : undefined}>{money(row.amount)}<span className="sub">{formatDate(row.spent_on, lang())} · {t(row.method)}{row.reference && ` · ${row.reference}`}</span></div>{!row.voided_at && may('expenses') && <Button kind="quiet" onClick={() => setVoiding(row)}>{t('Void')}</Button>}</li>)}</ul>}</Few>}</Panel>}
        <Panel title={t('Details')}><dl className="facts panel-body"><dt>{t('Supplier')}</dt><dd><Link to={`/suppliers/${supplier.id}`}>{supplier.name}</Link></dd>{supplier.phone && <><dt>{t('Phone')}</dt><dd><a href={`tel:${supplier.phone}`}>{supplier.phone}</a></dd></>}<dt>{t('Date')}</dt><dd>{formatDate(purchase.ordered_on, lang())}</dd>{costs && <><dt>{t('VAT')}</dt><dd><VatTag row={purchase} />{purchase.vat_rate > 0 && !purchase.invoice_no && !purchase.cancelled_at && may('purchases.edit') && <> <Button kind="quiet" onClick={() => setDialog('receipt')}>{t('Add the receipt number')}</Button></>}</dd></>}
          {purchase.expected_on && <><dt>{t('Expected on')}</dt><dd><Due day={purchase.expected_on} done={!open} /></dd></>}{purchase.invoice_no && <><dt>{t('Supplier invoice')}</dt><dd>{purchase.invoice_no}</dd></>}{purchase.created_by_name && <><dt>{t('Asked by')}</dt><dd>{purchase.created_by_name}</dd></>}{purchase.approval === 'ok' && purchase.approved_by_name && <><dt>{t('Approved by')}</dt><dd>{purchase.approved_by_name}</dd></>}</dl></Panel>
        {open && <Panel title={t('Send the order')}><div className="panel-body actions"><MessageButtons phone={supplier.phone} text={order} /></div></Panel>}
        {edit && ['waiting', 'rejected', 'ordered'].includes(purchase.status) && <div><Button kind="quiet" onClick={() => setDialog('cancel')}>{t('Cancel this purchase')}</Button></div>}
      </div></div>
      {dialog === 'receive' && <ReceiveDialog purchase={purchase} items={items} onClose={() => setDialog(null)} />}
      {dialog === 'receipt' && <ReceiptDialog id={id} onClose={() => setDialog(null)} />}
      {dialog === 'pay' && <PayDialog purchase={purchase} supplier={supplier} onClose={() => setDialog(null)} />}
      {dialog === 'reject' && <ReasonDialog title={t('Do not approve this purchase?')} submit={t('Do not approve')} note={t('Say what to change. {name} is told right away.', { name: purchase.created_by_name })} onClose={() => setDialog(null)} onSubmit={(reason) => send('POST', `/purchases/${id}/approve`, { approved: false, reason, updated_at: purchase.updated_at })} />}
      {dialog === 'cancel' && <ReasonDialog title={t('Cancel this purchase?')} submit={t('Cancel the purchase')} onClose={() => setDialog(null)} onSubmit={(reason) => send('POST', `/purchases/${id}/cancel`, { reason })} />}
      {dialog && typeof dialog === 'object' && <ReturnDialog purchase={purchase} item={dialog} onClose={() => setDialog(null)} />}
      {voiding && <ReasonDialog title={t('Void this expense?')} submit={t('Void expense')} note={`${voiding.description}, ${money(voiding.amount)} ${t('birr')}`} onClose={() => setVoiding(null)} onSubmit={(reason) => send('POST', `/expenses/${voiding.id}/void`, { reason })} />}
    </Page>
  );
}

export function PurchaseOrder({ id }: { id: number }) {
  const { data, error } = useApi(`/purchases/${id}`);
  const back = <Link to={`/purchases/${id}`}>{t('Back to the purchase')}</Link>;
  if (!data) return <Page title={t('Purchase order')} back={back}><Loading error={error} /></Page>;
  const { purchase, supplier, items } = data;
  return (
    <Page title={t('Purchase order')} back={back} actions={<PaperButtons main name={`${purchase.number} ${supplier.name}`} />}>
      <Sheet title="Purchase order" am="የግዢ ትዕዛዝ" number={purchase.number} sign={[<Two en="Ordered by" am="ያዘዘው" />, <Two en="Supplier" am="አቅራቢ" />]}>
        <div className="doc-meta"><DocCustomer customer={supplier} label={<Two en="Supplier" am="አቅራቢ" />} /><dl className="facts"><dt><Two en="Date" am="ቀን" /></dt><dd><DocDate day={purchase.ordered_on} /></dd>{purchase.expected_on && <><dt><Two en="Deliver by" am="ማስረከቢያ" /></dt><dd><DocDate day={purchase.expected_on} /></dd></>}</dl></div>
        <DocItems items={items} />
        <div className="doc-totals"><div>{purchase.notes && <p className="prose">{purchase.notes}</p>}</div><div className="sum"><div><span><Two en="Subtotal" am="ንዑስ ድምር" /></span><span className="num">{money(purchase.subtotal)}</span></div>
          {purchase.vat > 0 && <div><span><Two en={`VAT ${purchase.vat_rate}%`} am="ቫት" /></span><span className="num">{money(purchase.vat)}</span></div>}<div className="grand"><span><Two en="Total ETB" am="ጠቅላላ" /></span><span className="num">{money(purchase.total)}</span></div></div></div>
      </Sheet>
    </Page>
  );
}
