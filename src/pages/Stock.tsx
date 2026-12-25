import { useState } from 'react';
import { ClipboardCheck, Download, Minus, Pencil, Plus, Upload } from '../icons.ts';
import { formatDate, MATERIAL_CATEGORIES, money, MOVE_LABEL, PAYMENT_METHODS, quantity, UNITS, type MoveType } from '../../shared/domain.ts';
import { lang, t } from '../i18n.ts';
import { downloadCsv, Link, may, navigate, params, send, toast, useApi, useDebounced, type Row } from '../lib.tsx';
import { Button, Choice, Empty, Field, FormDialog, Loading, MoneyInput, NumberInput, Page, Panel, Picked, Picker, SearchBox, Select, Tabs, Tag, useGroups, Few, Paged, GroupBody } from '../ui.tsx';
import { ImportDialog } from './Import.tsx';

/** While the stock keeper counts, the server sends no number. */
export const inStock = (row: Row) => (row.quantity == null ? t('Hidden until the count is sent') : t('{n} in stock', { n: `${quantity(row.quantity)} ${t(row.unit)}` }));

export function MaterialDialog({ material, name = '', supplierId, onClose, onSaved }: { material?: Row; name?: string; supplierId?: number; onClose: () => void; onSaved?: (id: number) => void }) {
  const suppliers = useApi('/suppliers').data?.rows ?? [];
  const [form, setForm] = useState({ name: material?.name ?? name, category: material?.category ?? 'Paper', unit: material?.unit ?? 'sheet', reorder_level: (material?.reorder_level ?? 0) as number | null, supplier_id: (material?.supplier_id ?? supplierId ?? null) as number | null, location: material?.location ?? '', opening: 0 as number | null, unit_cost: null as number | null });
  const save = async () => { const { id } = await send(material ? 'PUT' : 'POST', material ? `/materials/${material.id}` : '/materials', { ...form, reorder_level: form.reorder_level ?? 0, opening: form.opening ?? 0, unit_cost: form.unit_cost ?? 0 }); toast(t('Material saved')); onSaved?.(id); };
  return (
    <FormDialog wide title={material ? t('Edit material') : t('New material')} submit={t('Save material')} onClose={onClose} onSubmit={save}><div className="fields">
      <Field label={t('Material name')} className="full"><input required autoFocus placeholder={t('For example: Banner flex 440 g')} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></Field>
      <Field label={t('Category')}><Select value={form.category} options={MATERIAL_CATEGORIES} onChange={(category) => setForm({ ...form, category })} /></Field>
      <Field label={t('Counted in')}><Select value={form.unit} options={UNITS} onChange={(unit) => setForm({ ...form, unit })} /></Field>
      {!material && <><Field label={t('In stock now')}><NumberInput value={form.opening} onChange={(opening) => setForm({ ...form, opening })} /></Field><Field label={t('Cost per {unit} (birr)', { unit: t(form.unit) })}><MoneyInput value={form.unit_cost} onChange={(unit_cost) => setForm({ ...form, unit_cost })} /></Field></>}
      <Field label={t('Reorder level')} hint={t('You see a warning at or below this')}><NumberInput value={form.reorder_level} onChange={(reorder_level) => setForm({ ...form, reorder_level })} /></Field>
      <Field label={t('Location')}><input value={form.location} onChange={(event) => setForm({ ...form, location: event.target.value })} /></Field>
      <Field label={t('Supplier')} className="full"><Select value={form.supplier_id ? String(form.supplier_id) : ''} empty={t('Not chosen')} options={suppliers.map((row: Row) => [String(row.id), row.name])} onChange={(value) => setForm({ ...form, supplier_id: value ? Number(value) : null })} /></Field></div></FormDialog>
  );
}
function ReceiveDialog({ material, onClose }: { material: Row; onClose: () => void }) {
  const [form, setForm] = useState({ qty: null as number | null, total_cost: null as number | null, note: '', record_expense: false, method: 'Cash' });
  return (
    <FormDialog title={t('Receive {name}', { name: material.name })} submit={t('Add to stock')} onClose={onClose} onSubmit={async () => { await send('POST', `/materials/${material.id}/receive`, form); toast(t('Stock updated')); }}>
      {material.on_order > 0 && <div className="notice">{t('{n} is on order. If this is that delivery, receive it from the purchase so it is not counted twice.', { n: `${quantity(material.on_order)} ${t(material.unit)}` })} <Link to="/purchases">{t('Open purchases')}</Link></div>}
      <div className="fields"><Field label={`${t('Quantity')} (${t(material.unit)})`}><NumberInput required positive autoFocus value={form.qty} onChange={(qty) => setForm({ ...form, qty })} /></Field><Field label={t('Total paid (birr)')} hint={t('Updates the average cost')}><MoneyInput value={form.total_cost} onChange={(total_cost) => setForm({ ...form, total_cost })} /></Field></div>
      <Field label={t('Note')}><input placeholder={t('Supplier or invoice number')} value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} /></Field>
      {may('expenses') && Boolean(form.total_cost) && <><label className="check"><input type="checkbox" checked={form.record_expense} onChange={(event) => setForm({ ...form, record_expense: event.target.checked })} />{t('Also record this as an expense')}</label>{form.record_expense && <Choice label={t('Paid by')} value={form.method} options={PAYMENT_METHODS} onChange={(method) => setForm({ ...form, method })} />}</>}
    </FormDialog>
  );
}
const TYPES: [string, string][] = [['use', 'Used on a job'], ['waste', 'Wasted or damaged'], ['return', 'Returned from a job']];
/** Opened from a job (choose the material) or from a material (choose the job). */
export function UseMaterialDialog({ job, material, planned, onClose }: { job?: Row; material?: Row; planned?: { index: number; name: string; qty: number; unit: string; material_id: number | null }; onClose: () => void }) {
  const [form, setForm] = useState({ type: 'use', qty: null as number | null, note: '' });
  const [chosen, setChosen] = useState<Row | undefined>(material ?? (planned?.material_id ? { id: planned.material_id, name: planned.name, unit: planned.unit } : undefined));
  const [forJob, setForJob] = useState<Row | undefined>(job);
  return (
    <FormDialog title={t('Use material')} submit={t('Save')} onClose={onClose} onSubmit={async () => { await (planned ? send('POST', `/jobs/${job!.id}/materials/check`, { index: planned.index, done: true, ...(planned.material_id ? {} : { material_id: chosen!.id }), taken: form.qty }) : send('POST', `/materials/${chosen!.id}/use`, { type: form.type, qty: form.qty, note: form.note, job_id: forJob?.id ?? null })); toast(t('Stock updated')); }}>
      {planned?.material_id ? <p>{t('Write how much was really given, so the stock goes down.')}</p> : planned ? <p>{t('“{name}” is not in the stock list. Choose what was really given, so the stock goes down.', { name: planned.name })} {t('Planned: {n}', { n: `${quantity(planned.qty)} ${t(planned.unit)}` })}</p> : <Choice label={t('What happened')} value={form.type} options={TYPES.filter(([key]) => key !== 'waste' || !forJob || may('extra.approve')).map(([key, label]) => [key, t(label)] as const)} onChange={(type) => setForm({ ...form, type })} />}
      {!material && <Field label={t('Material')}>{chosen ? <Picked name={chosen.name} detail={chosen.quantity === undefined ? undefined : inStock(chosen)} onChange={() => setChosen(undefined)} />
        : <Picker path="/materials" required problem={t('Choose a material from the list')} placeholder={t('Material')} sub={inStock} onPick={setChosen} />}</Field>}
      {!job && <Field label={t('Job')} hint={!forJob && form.type !== 'return' ? t('Leave empty if it was not for a job') : undefined}>{forJob ? <Picked name={forJob.title} detail={forJob.number} onChange={() => setForJob(undefined)} />
        : <Picker path="/jobs" required={form.type === 'return'} problem={form.type === 'return' ? t('Choose the job it came back from') : ''} placeholder={t('Job, number or customer')} title={(row) => row.title} sub={(row) => [row.number, row.customer_name].filter(Boolean).join(' · ')} onPick={setForJob} />}</Field>}
      <Field label={`${t('Quantity')}${chosen ? ` (${t(chosen.unit)})` : ''}`} hint={material && inStock(material)}><NumberInput required positive value={form.qty} onChange={(qty) => setForm({ ...form, qty })} /></Field>
      {!planned && <Field label={form.type === 'waste' ? t('What happened') : form.type === 'use' && forJob ? t('What it was for') : t('Note')}><input required={form.type === 'waste' || (form.type === 'use' && Boolean(forJob))} placeholder={form.type === 'use' && forJob ? t('For example: The cover, two sides') : undefined} value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} /></Field>}
    </FormDialog>
  );
}
function CountDialog({ material, onClose }: { material: Row; onClose: () => void }) {
  const [counted, setCounted] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const change = counted == null ? null : Math.round((counted - material.quantity) * 1000) / 1000;
  return (
    <FormDialog title={t('Correct the count')} submit={t('Save count')} onClose={onClose} onSubmit={async () => { await send('POST', `/materials/${material.id}/count`, { counted, note }); toast(t('Stock updated')); }}>
      <p>{t('The system says {n}. Enter what you counted on the shelf.', { n: `${quantity(material.quantity)} ${t(material.unit)}` })}</p>
      <Field label={`${t('Counted quantity')} (${t(material.unit)})`} hint={change ? t('Difference: {n}', { n: `${change > 0 ? '+' : ''}${quantity(change)}` }) : undefined}><NumberInput required autoFocus value={counted} onChange={setCounted} /></Field>
      <Field label={t('Reason')}><input required value={note} onChange={(event) => setNote(event.target.value)} /></Field>
    </FormDialog>
  );
}
export const Level = ({ row }: { row: Row }) => row.quantity != null && row.quantity <= row.reorder_level ? <Tag color="yellow">{row.quantity === 0 ? t('Out of stock') : t('Low')}</Tag> : null;

export function StockPage() {
  const [q, setQ] = useState('');
  const [show, setShow] = useState('');
  const [dialog, setDialog] = useState<'new' | 'import' | null>(null);
  const [target, setTarget] = useState<{ kind: 'receive' | 'use'; row: Row } | null>(null);
  const { data, error } = useApi(`/materials${params({ q: useDebounced(q), show })}`);
  const costs = may('costs');
  const { groups, toggleAll } = useGroups('stock', data?.rows ?? [], Boolean(q));
  const columns = costs ? 5 : 4;
  return (
    <Page title={t('Stock')} actions={<>
      {may('counts.view') && <Button icon={ClipboardCheck} onClick={() => navigate('/counts')}>{t('Stock counts')}</Button>}
      {may('stock.manage') && <Button icon={Upload} onClick={() => setDialog('import')}>{t('Import')}</Button>}
      <Button icon={Download} disabled={!data?.rows.length} onClick={() => downloadCsv('stock', ['Name', 'Category', 'Unit', 'Quantity', 'Reorder level', ...(costs ? ['Unit cost (birr)'] : []), 'Supplier', 'Location'], data!.rows.map((row: Row) => [row.name, row.category, row.unit, row.quantity ?? '', row.reorder_level, ...(costs ? [row.unit_cost / 100] : []), row.supplier, row.location]))}>{t('Export')}</Button>
      {may('stock.manage') && <Button kind="primary" icon={Plus} onClick={() => setDialog('new')}>{t('New material')}</Button>}</>}>
      <div className="toolbar"><SearchBox value={q} onChange={setQ} placeholder={t('Material or supplier')} /><Tabs label={t('Show')} value={show} onChange={setShow} options={[['', t('All')], ['low', <>{t('Low')} <span className="num">{data?.low || ''}</span></>], ['archived', t('Archived')]]} />{data?.value != null && <span className="muted">{t('Stock value: {amount} birr', { amount: money(data.value) })}</span>}{toggleAll}</div>
      {!data ? <Loading error={error} /> : <Panel>{data.rows.length ? <table className="table stackable"><thead><tr><th>{t('Material')}</th><th className="num">{t('In stock')}</th><th className="num">{t('Reorder level')}</th>{costs && <th className="num">{t('Unit cost')}</th>}<th /></tr></thead>
        {groups.map((group) => <GroupBody key={group.name} group={group} columns={columns} few={!q} note={!group.open && group.rows.some((row) => row.active && row.quantity != null && row.quantity <= row.reorder_level) && <Tag color="yellow">{t('Low')}</Tag>}>{(row) => <tr key={row.id}><td><Link to={`/stock/${row.id}`}>{row.name}</Link><span className="sub">{[row.location, row.supplier].filter(Boolean).join(' · ')}</span></td><td className="num">{row.quantity == null ? <span className="muted">{t('Hidden until the count is sent')}</span> : <><strong>{quantity(row.quantity)}</strong> {t(row.unit)}</>} <Level row={row} />{row.on_order > 0 && <span className="sub">{t('{n} on order', { n: quantity(row.on_order) })}</span>}</td><td className="num hide-small">{quantity(row.reorder_level)}</td>{costs && <td className="num hide-small">{money(row.unit_cost)}</td>}
          <td style={{ gridColumn: '1 / -1' }}>{row.active ? <div className="actions" style={{ justifyContent: 'flex-end' }}>{may('stock.use') && <Button icon={Minus} onClick={() => setTarget({ kind: 'use', row })}>{t('Use')}</Button>}{may('stock.receive') && <Button icon={Plus} onClick={() => setTarget({ kind: 'receive', row })}>{t('Receive')}</Button>}</div> : null}</td></tr>}</GroupBody>)}</table>
        : <Empty action={!q && !show && may('stock.manage') && <Button kind="primary" icon={Plus} onClick={() => setDialog('new')}>{t('New material')}</Button>}>{show === 'low' ? t('Every material is above its reorder level') : q || show ? t('No material matches') : t('No materials yet. Add paper, flex, ink and other supplies, or import a list from Excel.')}</Empty>}</Panel>}
      {dialog === 'new' && <MaterialDialog onClose={() => setDialog(null)} onSaved={(id) => navigate(`/stock/${id}`)} />}
      {dialog === 'import' && <ImportDialog kind="materials" onClose={() => setDialog(null)} />}
      {target?.kind === 'receive' && <ReceiveDialog material={target.row} onClose={() => setTarget(null)} />}
      {target?.kind === 'use' && <UseMaterialDialog material={target.row} onClose={() => setTarget(null)} />}
    </Page>
  );
}

export function MaterialPage({ id }: { id: number }) {
  const { data, error } = useApi(`/materials/${id}`);
  const [dialog, setDialog] = useState<'edit' | 'receive' | 'use' | 'count' | null>(null);
  const back = <Link to="/stock">{t('Stock')}</Link>;
  if (!data) return <Page title={t('Material')} back={back}><Loading error={error} /></Page>;
  const { material, moves, prices } = data;
  const manage = may('stock.manage');
  const toggle = async () => { await send('PUT', `/materials/${id}`, { ...material, active: !material.active }); toast(material.active ? t('Material archived') : t('Material restored')); };
  return (
    <Page title={material.name} back={back} actions={material.active ? <>
      {manage && <Button icon={Pencil} onClick={() => setDialog('edit')}>{t('Edit')}</Button>}{manage && <Button icon={ClipboardCheck} onClick={() => setDialog('count')}>{t('Correct the count')}</Button>}
      {may('stock.use') && <Button icon={Minus} onClick={() => setDialog('use')}>{t('Use')}</Button>}{may('stock.receive') && <Button kind="primary" icon={Plus} onClick={() => setDialog('receive')}>{t('Receive')}</Button>}</> : manage && <Button onClick={() => toggle().catch((problem) => toast(problem.message))}>{t('Restore')}</Button>}>
      <div className="columns"><Panel title={t('Movements')}>{moves.length ? <Paged rows={moves as Row[]}>{(shown) => <div className="scroll"><table className="table"><thead><tr><th>{t('Date')}</th><th>{t('What happened')}</th><th className="num">{t('Change')}</th><th className="num">{t('Balance')}</th></tr></thead>
        <tbody>{shown.map((row) => <tr key={row.id}><td>{formatDate(row.created_at, lang())}<span className="sub">{row.user_name}</span></td><td>{row.purchase_id && row.qty < 0 ? t('Sent back') : t(MOVE_LABEL[row.type as MoveType])}{row.purchase_number && <> · {may('purchases.view') ? <Link to={`/purchases/${row.purchase_id}`}>{row.purchase_number}</Link> : row.purchase_number}</>}{row.job_number && <> · <Link to={`/jobs/${row.job_id}`}>{row.job_number}</Link></>}<span className="sub">{row.note}</span></td><td className="num">{row.qty > 0 ? '+' : '−'}{quantity(Math.abs(row.qty))}</td><td className="num">{quantity(row.balance)}</td></tr>)}</tbody></table></div>}</Paged> : <Empty>{material.quantity == null ? t('Hidden until the count is sent') : t('Nothing has moved yet')}</Empty>}</Panel>
        <div className="stack"><Panel><div className="panel-body"><div className="muted">{t('In stock')}</div><div style={{ fontSize: '1.75rem', lineHeight: '2.25rem', fontWeight: 500 }} className="num"><div style={{ textAlign: 'left' }}>{material.quantity == null ? '—' : `${quantity(material.quantity)} ${t(material.unit)}`}</div></div><Level row={material} /></div></Panel>
          <Panel title={t('Details')}><dl className="facts panel-body"><dt>{t('Category')}</dt><dd>{t(material.category)}</dd><dt>{t('Reorder level')}</dt><dd>{quantity(material.reorder_level)} {t(material.unit)}</dd>{material.on_order > 0 && <><dt>{t('On order')}</dt><dd>{quantity(material.on_order)} {t(material.unit)}</dd></>}{material.unit_cost !== undefined && <><dt>{t('Price now')}</dt><dd>{money(material.price)}</dd>{material.last_price && <><dt>{t('Last paid')}</dt><dd>{money(material.last_price)}</dd></>}<dt>{t('Average cost')}</dt><dd>{money(material.unit_cost)}</dd></>}{material.supplier && <><dt>{t('Supplier')}</dt><dd>{may('purchases.view') ? <Link to={`/suppliers/${material.supplier_id}`}>{material.supplier}</Link> : material.supplier}</dd></>}{material.location && <><dt>{t('Location')}</dt><dd>{material.location}</dd></>}</dl>
            {manage && material.active ? <div className="panel-body"><Button kind="quiet" onClick={() => toggle().catch((problem) => toast(problem.message))}>{t('Archive')}</Button></div> : null}</Panel>
          {may('costs') && <Panel title={t('Price history')} side={may('admin') && <Link to="/resources" className="small">{t('Update prices')}</Link>}>{prices.length ? <Few rows={prices as Row[]}>{(shown) => <ul className="rows">{shown.map((row) => <li key={row.id}><div>{money(row.old_price)} → <strong>{money(row.price)}</strong><span className="sub">{[row.note, row.user_name].filter(Boolean).join(' · ')}</span></div><span className="side muted small">{formatDate(row.created_at, lang())}</span></li>)}</ul>}</Few> : <Empty>{t('The price has not changed yet')}</Empty>}</Panel>}</div></div>
      {dialog === 'edit' && <MaterialDialog material={material} onClose={() => setDialog(null)} />}
      {dialog === 'receive' && <ReceiveDialog material={material} onClose={() => setDialog(null)} />}
      {dialog === 'use' && <UseMaterialDialog material={material} onClose={() => setDialog(null)} />}
      {dialog === 'count' && <CountDialog material={material} onClose={() => setDialog(null)} />}
    </Page>
  );
}
