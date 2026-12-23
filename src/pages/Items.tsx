import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { lineTotal, money, totals, UNITS, type LineItem } from '../../shared/domain.ts';
import { t } from '../i18n.ts';
import { may, settings, useApi, type Row } from '../lib.tsx';
import { Button, Combo, Field, MoneyInput, NumberInput, Panel, Select } from '../ui.tsx';

export interface DraftItem { key: number; service_id: number | null; description: string; width: number | null; height: number | null; qty: number | null; unit: string; unit_price: number | null }
let nextKey = 1;
export const blankItem = (): DraftItem => ({ key: nextKey++, service_id: null, description: '', width: null, height: null, qty: 1, unit: 'pcs', unit_price: null });
export const toDraft = (row: Row): DraftItem => ({ ...blankItem(), ...Object.fromEntries(['service_id', 'description', 'width', 'height', 'qty', 'unit', 'unit_price'].map((key) => [key, row[key]])) });
const complete = ({ key: _key, ...item }: DraftItem): LineItem => ({ ...item, qty: item.qty ?? 0, unit_price: item.unit_price ?? 0 });
/** Untouched rows are left out, so an empty last line never blocks saving. */
export const toItems = (items: DraftItem[]) => items.filter((item) => item.description.trim() || item.unit_price).map(complete);

export interface Pricing { items: DraftItem[]; discount: number | null; vat_rate: number }
export const blankPricing = (): Pricing => ({ items: [blankItem()], discount: null, vat_rate: settings().vat_rate });

/** Typing anything is fine; choosing from the price list also fills in the unit and price. */
function ServiceInput({ services, value, onChange, ...field }: { services: Row[]; value: string; onChange: (value: string) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [open, setOpen] = useState(false);
  const typed = value.trim().toLowerCase();
  const exact = services.some((service) => service.name.toLowerCase() === typed);
  // Closest first. Once a service is chosen the others stay in the list, so it can be swapped.
  const distance = (name: string) => (name === typed ? 0 : name.startsWith(typed) ? 1 : name.includes(typed) ? 2 : 3);
  const options = services.map((service) => ({ service, far: distance(service.name.toLowerCase()) })).filter(({ far }) => exact || far < 3).sort((a, b) => a.far - b.far).map(({ service }) => ({ key: service.id, text: service.name, sub: service.price ? `${money(service.price)} / ${t(service.unit)}` : t(service.category), pick: () => onChange(service.name) }));
  return <Combo {...field} free placeholder={t('Service or description')} text={value} onText={onChange} options={options} open={open} onOpen={setOpen} />;
}

/** With `prices` off, only what is wanted is asked. With `approval` on, prices off the list say what happens next. */
export function ItemsPanel({ value, onChange, prices = true, approval }: { value: Pricing; onChange: (value: Pricing) => void; prices?: boolean; approval?: boolean }) {
  const { data } = useApi('/services');
  const services: Row[] = (data?.rows ?? []).filter((row: Row) => row.active);
  const listPrice = (item: DraftItem) => { const service = services.find((row) => row.id === item.service_id); return service && service.price > 0 && service.unit === item.unit ? (service.price as number) : null; };
  const special = value.items.some((item) => (item.description.trim() || item.unit_price) && listPrice(item) !== (item.unit_price ?? 0)) || Boolean(value.discount);
  const columns = prices ? 'item' : 'item plain';
  const set = (key: number, change: Partial<DraftItem>) => onChange({ ...value, items: value.items.map((item) => (item.key === key ? { ...item, ...change } : item)) });
  // Choosing a name from the price list fills in its unit and price; typing anything else keeps what is there.
  const describe = (item: DraftItem, description: string) => {
    const service = services.find((row) => row.name === description);
    set(item.key, service ? { description, service_id: service.id, unit: service.unit, unit_price: service.price || item.unit_price } : { description });
  };
  return (
    <Panel title={t('Items')}>
      <div className="items">
        <div className={`${columns} head`} aria-hidden><span>{t('Description')}</span><span>{t('Size in metres (W × H)')}</span><span className="num">{t('Quantity')}</span><span>{t('Unit')}</span>{prices && <><span className="num">{t('Unit price')}</span><span className="num">{t('Amount')}</span></>}<span /></div>
        {value.items.map((item, index) => {
          // Untouched extra lines are left out on save, so only lines in use are checked.
          const needed = value.items.length === 1 || Boolean(item.description.trim() || item.unit_price);
          const listed = listPrice(item);
          const label = (name: string) => `${t(name)}, ${t('item {n}', { n: index + 1 })}`;
          return (
            <div className={columns} key={item.key}>
              <Field className="cell wide-cell" label={t('Description')}><ServiceInput aria-label={label('Description')} required={needed} services={services} value={item.description} onChange={(description) => describe(item, description)} /></Field>
              <Field className="cell" label={t('Size in metres (W × H)')}>{item.unit === 'm²' ? <div className="size"><NumberInput aria-label={label('Width')} required={needed} positive value={item.width} onChange={(width) => set(item.key, { width })} /><span aria-hidden>×</span><NumberInput aria-label={label('Height')} required={needed} positive value={item.height} onChange={(height) => set(item.key, { height })} /></div> : <div className="muted none">—</div>}</Field>
              <Field className="cell" label={t('Quantity')}><NumberInput aria-label={label('Quantity')} required={needed} positive value={item.qty} onChange={(qty) => set(item.key, { qty })} /></Field>
              <Field className="cell" label={t('Unit')}><Select aria-label={label('Unit')} value={item.unit} options={UNITS} onChange={(unit) => set(item.key, { unit })} /></Field>
              {prices && <><Field className="cell" label={t('Unit price')} hint={listed !== null && listed !== item.unit_price ? t('List price {n}', { n: money(listed) }) : undefined}><MoneyInput aria-label={label('Unit price')} placeholder="0.00" value={item.unit_price} onChange={(unit_price) => set(item.key, { unit_price })} /></Field>
                <div className="amount">{money(lineTotal(complete(item)))}</div></>}
              <button type="button" className="icon-button remove" aria-label={t('Remove item {n}', { n: index + 1 })} disabled={value.items.length === 1} onClick={() => onChange({ ...value, items: value.items.filter((other) => other.key !== item.key) })}><Trash2 size={18} aria-hidden /></button>
            </div>
          );
        })}
      </div>
      <div className="add-item"><Button icon={Plus} onClick={() => onChange({ ...value, items: [...value.items, blankItem()] })}>{t('Add item')}</Button></div>
      {approval && prices && data && special && !may('prices.set') && <p className="panel-note">{t('These prices or the discount differ from the price list. The sales manager approves them before you can send the proforma.')}</p>}
    </Panel>
  );
}

export function TotalsPanel({ value, onChange, children }: { value: Pricing; onChange: (value: Pricing) => void; children?: React.ReactNode }) {
  const sum = totals(value.items.map(complete), value.discount ?? 0, value.vat_rate);
  const rate = settings().vat_rate || 15;
  return (
    <Panel title={t('Total')}><div className="panel-body stack">
      <Field label={t('Discount (birr)')}><MoneyInput placeholder="0.00" value={value.discount} onChange={(discount) => onChange({ ...value, discount })} /></Field>
      <label className="check"><input type="checkbox" checked={value.vat_rate > 0} onChange={(event) => onChange({ ...value, vat_rate: event.target.checked ? rate : 0 })} />{t('Add {n}% VAT', { n: value.vat_rate || rate })}</label>
      <Sum sum={{ ...sum, vat_rate: value.vat_rate }}>{children}</Sum>
    </div></Panel>
  );
}
export function Sum({ sum, children }: { sum: Row; children?: React.ReactNode }) {
  return (
    <div className="sum">
      <div><span className="muted">{t('Subtotal')}</span><span className="num">{money(sum.subtotal)}</span></div>
      {sum.discount > 0 && <div><span className="muted">{t('Discount')}</span><span className="num">−{money(sum.discount)}</span></div>}
      {sum.vat_rate > 0 && <div><span className="muted">{t('VAT')} {sum.vat_rate}%</span><span className="num">{money(sum.vat)}</span></div>}
      <div className="grand"><span>{t('Total')} ({t('birr')})</span><span className="num">{money(sum.total)}</span></div>
      {children}
    </div>
  );
}
