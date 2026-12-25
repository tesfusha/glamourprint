import { useState } from 'react';
import { Download, Pencil, Plus, Upload } from '../icons.ts';
import { formatDate, MATERIAL_CATEGORIES, money, quantity } from '../../shared/domain.ts';
import { lang, t } from '../i18n.ts';
import { downloadCsv, Link, may, navigate, params, send, toast, useApi, useDebounced, type Row } from '../lib.tsx';
import { ActionButton, Button, Choices, Empty, Field, FormDialog, Loading, Page, Panel, Picked, Picker, PurchaseTag, SearchBox, Select, Tabs, usePages, Few } from '../ui.tsx';
import { ImportDialog } from './Import.tsx';
import { Level } from './Stock.tsx';

const BLANK = { name: '', contact_person: '', phone: '', alt_phone: '', email: '', tin: '', address: '', bank_details: '', notes: '' };

export function SupplierDialog({ supplier, name = '', onClose, onSaved }: { supplier?: Row; name?: string; onClose: () => void; onSaved?: (id: number, name: string) => void }) {
  const [form, setForm] = useState(() => (supplier ? (Object.fromEntries(Object.keys(BLANK).map((key) => [key, supplier[key] ?? ''])) as typeof BLANK) : { ...BLANK, name }));
  const [supplies, setSupplies] = useState<string[]>(supplier?.supplies ?? []);
  const field = (key: keyof typeof BLANK) => ({ value: form[key], onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [key]: event.target.value }) });
  const save = async () => { const { id } = await send(supplier ? 'PUT' : 'POST', supplier ? `/suppliers/${supplier.id}` : '/suppliers', { ...form, supplies }); toast(t('Supplier saved')); onSaved?.(id, form.name.trim()); };
  return (
    <FormDialog wide title={supplier ? t('Edit supplier') : t('New supplier')} submit={t('Save supplier')} onClose={onClose} onSubmit={save}>
      <div className="fields">
        <Field label={t('Supplier name')}><input required autoFocus {...field('name')} /></Field><Field label={t('Contact person')}><input {...field('contact_person')} /></Field>
        <Field label={t('Phone')}><input type="tel" {...field('phone')} /></Field><Field label={t('Other phone')}><input type="tel" {...field('alt_phone')} /></Field>
        <Choices label={t('What they sell')} value={supplies} options={MATERIAL_CATEGORIES} onChange={setSupplies} />
        <Field label={t('Address')} className="full"><input placeholder={t('For example: Merkato, near the bus station')} {...field('address')} /></Field>
        <Field label={t('TIN')}><input inputMode="numeric" {...field('tin')} /></Field><Field label={t('Email')}><input type="email" {...field('email')} /></Field>
        <Field label={t('Bank account to pay into')} className="full"><input {...field('bank_details')} /></Field>
        <Field label={t('Notes')} className="full"><textarea rows={3} placeholder={t('Prices, delivery, opening hours')} {...field('notes')} /></Field>
      </div>
    </FormDialog>
  );
}
export type Chosen = { id: number; name: string; phone?: string };
export function SupplierPicker({ value, onChange, ...field }: { value: Chosen | null; onChange?: (supplier: Chosen | null) => void }) {
  const [adding, setAdding] = useState<string | null>(null);
  if (value) return <Picked name={value.name} detail={value.phone} onChange={onChange && (() => onChange(null))} />;
  return <>
    <Picker {...field} path="/suppliers" required problem={t('Choose a supplier from the list')} placeholder={t('Supplier or phone')} sub={(row) => [row.supplies.map(t).join(', '), row.phone].filter(Boolean).join(' · ')}
      onPick={(row) => onChange?.({ id: row.id, name: row.name, phone: row.phone })} extras={may('purchases.edit') ? [{ label: (q) => t('Add “{name}” as a new supplier', { name: q }), run: setAdding }] : []} />
    {adding !== null && <SupplierDialog name={adding} onClose={() => setAdding(null)} onSaved={(id, name) => onChange?.({ id, name })} />}
  </>;
}

export function SuppliersPage() {
  const [q, setQ] = useState('');
  const [show, setShow] = useState('');
  const [category, setCategory] = useState('');
  const [dialog, setDialog] = useState<'new' | 'import' | null>(null);
  const { data, error } = useApi(`/suppliers${params({ q: useDebounced(q), show })}`);
  const costs = may('costs');
  const edit = may('purchases.edit');
  const rows: Row[] = (data?.rows ?? []).filter((row: Row) => !category || row.supplies.includes(category));
  const list = usePages<Row>(rows, `${q}${show}${category}`);
  return (
    <Page title={t('Suppliers')} actions={<>
      {edit && <Button icon={Upload} onClick={() => setDialog('import')}>{t('Import')}</Button>}
      <Button icon={Download} disabled={!rows.length} onClick={() => downloadCsv('suppliers', ['Name', 'Contact person', 'Phone', 'Sells', 'TIN', 'Address', ...(costs ? ['Bank account', 'Left to pay (birr)'] : []), 'Notes'], rows.map((row) => [row.name, row.contact_person, row.phone, row.supplies.join(', '), row.tin, row.address, ...(costs ? [row.bank_details, row.balance / 100] : []), row.notes]))}>{t('Export')}</Button>
      {edit && <Button kind="primary" icon={Plus} onClick={() => setDialog('new')}>{t('New supplier')}</Button>}</>}>
      <div className="toolbar"><SearchBox value={q} onChange={setQ} placeholder={t('Supplier or phone')} />
        <Select className="auto" aria-label={t('What they sell')} value={category} empty={t('Everything they sell')} options={MATERIAL_CATEGORIES} onChange={setCategory} />
        <Tabs label={t('Show')} value={show} onChange={setShow} options={[['', t('All')], ['archived', t('Archived')]]} /></div>
      {!data ? <Loading error={error} /> : <Panel>{rows.length ? <table className="table stackable"><thead><tr><th>{t('Supplier')}</th><th>{t('Phone')}</th><th>{t('Last purchase')}</th>{costs && <th className="num">{t('Left to pay')}</th>}</tr></thead>
        <tbody>{list.shown.map((row) => <tr key={row.id}><td><Link to={`/suppliers/${row.id}`}>{row.name}</Link><span className="sub">{row.supplies.map(t).join(', ')}</span></td><td>{row.phone && <a href={`tel:${row.phone}`}>{row.phone}</a>}<span className="sub">{row.contact_person}</span></td>
          <td>{row.last_on ? formatDate(row.last_on, lang()) : <span className="muted">{t('Nothing bought yet')}</span>}{row.open > 0 && <span className="sub">{row.open === 1 ? t('1 on its way') : t('{n} on their way', { n: row.open })}</span>}</td>{costs && <td data-label={t('Left to pay')} className="num">{row.balance ? <strong>{money(row.balance)}</strong> : '—'}</td>}</tr>)}</tbody></table>
        : <Empty action={!q && !show && !category && edit && <Button kind="primary" icon={Plus} onClick={() => setDialog('new')}>{t('New supplier')}</Button>}>{q || show || category ? t('No supplier matches') : t('No suppliers yet. Add the shops and importers you buy paper, flex and ink from.')}</Empty>}{list.pager}</Panel>}
      {dialog === 'new' && <SupplierDialog onClose={() => setDialog(null)} onSaved={(id) => navigate(`/suppliers/${id}`)} />}
      {dialog === 'import' && <ImportDialog kind="suppliers" onClose={() => setDialog(null)} />}
    </Page>
  );
}

export function SupplierPage({ id }: { id: number }) {
  const { data, error } = useApi(`/suppliers/${id}`);
  const [editing, setEditing] = useState(false);
  const back = <Link to="/suppliers">{t('Suppliers')}</Link>;
  if (!data) return <Page title={t('Supplier')} back={back}><Loading error={error} /></Page>;
  const { supplier, purchases, materials } = data;
  const costs = may('costs');
  const live = purchases.filter((row: Row) => row.status !== 'cancelled');
  const sum = (key: string) => live.reduce((total: number, row: Row) => total + row[key], 0);
  const facts: [string, React.ReactNode][] = [
    ['Contact person', supplier.contact_person], ['Phone', supplier.phone && <a href={`tel:${supplier.phone}`}>{supplier.phone}</a>], ['Other phone', supplier.alt_phone && <a href={`tel:${supplier.alt_phone}`}>{supplier.alt_phone}</a>],
    ['Email', supplier.email && <a href={`mailto:${supplier.email}`}>{supplier.email}</a>], ['Address', supplier.address], ['TIN', supplier.tin], ['Bank account', supplier.bank_details], ['What they sell', supplier.supplies.map(t).join(', ')], ['Notes', supplier.notes && <span className="prose">{supplier.notes}</span>],
  ];
  return (
    <Page title={supplier.name} back={back} actions={may('purchases.edit') && (supplier.archived ? <ActionButton run={() => send('POST', `/suppliers/${id}/archive`, { archived: false })}>{t('Restore')}</ActionButton> : <>
      <Button icon={Pencil} onClick={() => setEditing(true)}>{t('Edit')}</Button>
      <ActionButton run={async () => { await send('POST', `/suppliers/${id}/archive`, { archived: true }); toast(t('Supplier archived')); }}>{t('Archive')}</ActionButton>
      <Button kind="primary" icon={Plus} onClick={() => navigate(`/purchases/new?supplier=${id}`)}>{t('New purchase')}</Button></>)}>
      {supplier.archived ? <div className="notice">{t('This supplier is archived and hidden from lists')}</div> : null}
      <div className="columns"><div className="stack">
        <Panel title={t('Purchases')}>{purchases.length ? <Few rows={purchases as Row[]}>{(shown) => <table className="table stackable"><thead><tr><th>{t('Purchase')}</th><th>{t('Status')}</th>{costs && <><th className="num">{t('Total')}</th><th className="num">{t('Left to pay')}</th></>}</tr></thead>
          <tbody>{shown.map((row) => <tr key={row.id}><td><Link to={`/purchases/${row.id}`}>{row.products}</Link><span className="sub">{row.number} · {formatDate(row.ordered_on, lang())}</span></td><td><PurchaseTag status={row.status} /></td>{costs && <><td className="num hide-small">{money(row.total)}</td><td data-label={t('Left to pay')} className="num">{row.balance ? money(row.balance) : '—'}</td></>}</tr>)}</tbody></table>}</Few> : <Empty>{t('Nothing bought yet')}</Empty>}</Panel>
        <Panel title={t('Products bought here')}>{materials.length ? <Few rows={materials as Row[]}>{(shown) => <ul className="rows">{shown.map((row) => <li key={row.id}><Link to={`/stock/${row.id}`}>{row.name}</Link><div className="side num">{row.quantity == null ? <span className="muted">{t('Hidden until the count is sent')}</span> : <>{quantity(row.quantity)} {t(row.unit)}</>} <Level row={row} /></div></li>)}</ul>}</Few> : <Empty>{t('Choose this supplier on a material in Stock to list it here')}</Empty>}</Panel>
      </div><div className="stack">
        {costs && <Panel><div className="panel-body sum"><div><span className="muted">{t('Purchases')}</span><span className="num">{live.length}</span></div><div><span className="muted">{t('Total bought')}</span><span className="num">{money(sum('total'))}</span></div><div className="grand"><span>{t('Left to pay')}</span><span className="num">{money(sum('balance'))}</span></div></div></Panel>}
        <Panel title={t('Details')}><dl className="facts panel-body">{facts.filter(([, value]) => value).map(([label, value]) => <div key={label} style={{ display: 'contents' }}><dt>{t(label)}</dt><dd>{value}</dd></div>)}</dl></Panel>
      </div></div>
      {editing && <SupplierDialog supplier={supplier} onClose={() => setEditing(false)} />}
    </Page>
  );
}
