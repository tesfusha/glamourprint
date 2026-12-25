import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Palette, Plus, Trash2 } from '../icons.ts';
import { weightFirst } from '../../shared/search.ts';
import { byWeight, nearest } from '../find.ts';
import { ASK_LATER, DESIGN_BY_LABEL, manyOf, NOTHING, lineTotal, listPrice as priceOf, money, quantity, totals, UNITS, type DesignBy, type LineItem, type Listed, type SpecGroup } from '../../shared/domain.ts';
import { t } from '../i18n.ts';
import { may, send, settings, toast, useApi, useDebounced, type Row } from '../lib.tsx';
import { Button, Combo, Field, MoneyInput, NumberInput, Panel, Select } from '../ui.tsx';

export interface DraftItem {
  key: number; service_id: number | null; description: string; width: number | null; height: number | null; qty: number | null; unit: string; unit_price: number | null;
  specs: Record<string, string>; design_by: DesignBy;
}
let nextKey = 1;
export const blankItem = (): DraftItem => ({ key: nextKey++, service_id: null, description: '', width: null, height: null, qty: 1, unit: 'pcs', unit_price: null, specs: {}, design_by: 'none' });
export const toDraft = (row: Row): DraftItem => ({
  ...blankItem(),
  ...Object.fromEntries(['service_id', 'description', 'width', 'height', 'qty', 'unit', 'unit_price'].map((key) => [key, row[key]])),
  specs: row.specs && typeof row.specs === 'object' ? { ...row.specs } : {},
  design_by: (row.design_by ?? 'none') as DesignBy,
});
const complete = ({ key: _key, ...item }: DraftItem): LineItem => ({ ...item, qty: item.qty ?? 0, unit_price: item.unit_price ?? 0 });
/** Untouched rows are left out, so an empty last line never blocks saving. */
export const toItems = (items: DraftItem[]) => items.filter((item) => item.description.trim() || item.unit_price).map(complete);

export interface Pricing { items: DraftItem[]; discount: number | null; vat_rate: number }
export const blankPricing = (): Pricing => ({ items: [blankItem()], discount: null, vat_rate: settings().vat_rate });

/** Typing anything is fine; choosing from the price list also fills in the unit and price. */
function ServiceInput({ services, value, onChange, ...field }: { services: Row[]; value: string; onChange: (value: string, specs?: Record<string, string>) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [open, setOpen] = useState(false);
  const typed = value.trim().toLowerCase();
  const exact = services.some((service) => service.name.toLowerCase() === typed);
  // "250" finds what can be made on a 250 g paper, with that paper chosen already.
  const papers = exact ? [] : byWeight(services, value).map(({ service, group, choice }) => ({ key: `${service.id}-${choice}`, text: service.name, sub: paperName(choice), pick: () => onChange(service.name, { [group]: choice }) }));
  // Closest first. Once a service is chosen the others stay in the list, so it can be swapped.
  const options = nearest(services, value).filter(({ far }) => exact || far < 4).map(({ service }) => ({ key: service.id, text: service.name, sub: [service.info?.size, service.price && service.pricing_mode !== 'manager' ? `${money(service.price)} / ${t(service.unit)}` : service.subcategory || t(service.category)].filter(Boolean).join(' · '), pick: () => onChange(service.name) }));
  return <Combo {...field} free placeholder={t('Service or description')} text={value} onText={(text) => onChange(text)} options={[...papers, ...options]} open={open} onOpen={setOpen} />;
}

const paperName = (choice: string) => { const paper = weightFirst(t(choice)); return paper ? `${paper.weight} · ${paper.name}` : t(choice); };
const paperChip = (choice: string) => { const paper = weightFirst(t(choice)); return paper ? <><strong>{paper.weight}</strong> {paper.name}</> : t(choice); };
/** One question for the customer, collapsing to a compact summary once chosen so the rest stay in view. */
function Question({ group, value, required, onChange, footer }: { group: SpecGroup; value: string; required?: boolean; onChange: (value: string) => void; footer?: React.ReactNode }) {
  const [missed, setMissed] = useState(false);
  const [collapsed, setCollapsed] = useState(Boolean(value));
  const first = useRef<HTMLButtonElement>(null);
  const open = group.kind === 'number' || group.kind === 'text';
  const typed = value === ASK_LATER ? '' : value;
  const picked = group.kind === 'many' ? manyOf(value) : [value];
  const state = value === ASK_LATER ? 'later' : value ? 'done' : required ? 'todo' : 'optional';
  const isCollapsed = collapsed && Boolean(value);
  const summary = value === ASK_LATER ? t(ASK_LATER) : group.kind === 'many' ? picked.map((name) => t(name)).join(' + ') : open ? value : paperName(value);
  const toggle = (choice: string) => {
    if (group.kind !== 'many') {
      const next = value === choice ? '' : choice;
      onChange(next);
      setCollapsed(Boolean(next));
      return;
    }
    if (choice === NOTHING) {
      const next = value === NOTHING ? '' : NOTHING;
      onChange(next);
      setCollapsed(Boolean(next));
      return;
    }
    const next = picked.includes(choice) ? picked.filter((name) => name !== choice) : [...picked.filter((name) => name !== NOTHING && name !== ASK_LATER), choice];
    onChange(group.choices.filter((name) => next.includes(name)).join(' + '));
  };
  const pickLater = () => {
    const next = value === ASK_LATER ? '' : ASK_LATER;
    onChange(next);
    setCollapsed(Boolean(next));
  };
  const chip = (choice: string, extra = '', ref?: React.Ref<HTMLButtonElement>) => <button key={choice} ref={ref} type="button" className={extra} aria-pressed={picked.includes(choice)} onClick={() => (choice === ASK_LATER ? pickLater() : toggle(choice))}>{paperChip(choice)}</button>;
  const others = open ? [] : picked.filter((name) => name && name !== ASK_LATER && name !== NOTHING && !group.choices.includes(name));
  const canDone = Boolean(value) && value !== ASK_LATER && (group.kind === 'many' || open);
  return (
    <div role="group" aria-label={t(group.name)} data-state={state} className={`question-box${isCollapsed ? ' is-collapsed' : ''}${missed && !value ? ' needs-answer' : ''}`} style={{ position: 'relative' }}>
      <button type="button" className="question-toggle" aria-expanded={!isCollapsed} disabled={!value} onClick={() => { if (value) setCollapsed((prev) => !prev); }}>
        <span className="question-head-main">
          <span className="label">{t(group.name)}{required && <span className="bad-text" aria-hidden> *</span>}{!isCollapsed && group.kind === 'many' && <span className="muted"> · {t('more than one is fine')}</span>}</span>
          {isCollapsed && <span className={`question-summary${value === ASK_LATER ? ' is-later' : ''}`}>{summary}</span>}
        </span>
        <span className="question-head-meta">
          {state === 'todo' && <span className="need-badge">{t('Need')}</span>}
          {state === 'later' && <span className="later-badge">{t('Later')}</span>}
          {state === 'done' && <span className="done-badge" aria-hidden>✓</span>}
          {value && <ChevronDown size={16} className={`question-chevron${isCollapsed ? '' : ' open'}`} aria-hidden />}
        </span>
      </button>
      <input type="text" className="sr-proxy" tabIndex={-1} aria-hidden value={value} required={required} onChange={() => undefined} onInvalid={() => { setMissed(true); setCollapsed(false); first.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }} />
      <div className="question-body" aria-hidden={isCollapsed || undefined}>
        <div>
          <div className="quick">
            {open ? <input className="answer" type="text" inputMode={group.kind === 'number' ? 'numeric' : undefined} maxLength={group.kind === 'number' ? 7 : 100} aria-label={t(group.name)} value={typed}
              onKeyDown={(event) => { if (event.key === 'Enter' && typed.trim()) { event.preventDefault(); setCollapsed(true); } }}
              onChange={(event) => onChange(group.kind === 'number' ? event.target.value.replace(/\D/g, '') : event.target.value.replace(/^\s+/, ''))} />
              : [...group.choices, ...others].map((choice, index) => chip(choice, '', index ? undefined : first))}
            {group.kind === 'many' && chip(NOTHING)}
            {chip(ASK_LATER, 'later', open ? first : undefined)}
            {canDone && <button type="button" className="done-chip" onClick={() => setCollapsed(true)}>{t('Done')}</button>}
          </div>
          {footer}
        </div>
      </div>
      {value === 'Other size' && <p className="hint">{t('Write the size in the details')}</p>}
      {missed && !value && <p className="hint bad-text" role="alert">{t('Pick one or “Not decided yet”')}</p>}
    </div>
  );
}

/** Lets sales pick suggested features for a product and add a new option value directly to the shared dropdown. */
function SpecEditor({ item, service, onChange, onAddFee, prices, mustAsk }: { mustAsk?: boolean; item: DraftItem; service?: Row; onChange: (change: Partial<DraftItem>) => void; onAddFee?: (fee: number, forName: string) => void; prices: boolean }) {
  const [adding, setAdding] = useState<{ group: string; value: string } | null>(null);
  const [newGroup, setNewGroup] = useState('');
  const [showNewGroup, setShowNewGroup] = useState(false);
  const options: SpecGroup[] = service?.options ?? [];
  const canAdd = may('prices.set') && Boolean(service?.id);
  const defaultFee = Number(service?.design_fee) || settings().design_fee || 0;
  const setSpec = (group: string, value: string) => {
    const next = { ...item.specs };
    if (value) next[group] = value; else delete next[group];
    onChange({ specs: next });
  };
  async function saveOption(group: string, value: string) {
    const clean = value.trim();
    if (!clean || !service?.id) return;
    try {
      await send('POST', `/services/${service.id}/option`, { group, value: clean });
      setSpec(group, clean);
      setAdding(null);
      setShowNewGroup(false);
      setNewGroup('');
      toast(t('Option added'));
    } catch (error) { toast((error as Error).message); }
  }
  const extraKeys = Object.keys(item.specs).filter((key) => !options.some((g) => g.name === key));
  const missingCount = mustAsk ? options.filter((g) => !item.specs[g.name]).length : 0;
  if (!service && !Object.keys(item.specs).length && item.design_by === 'none') return null;
  return (
    <div className="spec-editor" data-missing={missingCount || undefined}>
      {mustAsk && options.length > 0 && (
        <div className={`spec-progress${missingCount ? '' : ' ready'}`}>
          {missingCount ? t('{n} left to pick', { n: missingCount }) : t('All picked')}
        </div>
      )}
      {service?.info?.size && !options.some((group) => group.name === 'Size') && <p className="hint full">{[service.info.size, service.info.material, service.info.weight].filter(Boolean).join(' · ')}{!options.length && service.info.ask ? <><br />{t('Ask the customer about: {list}', { list: service.info.ask })}</> : null}</p>}
      {options.map((group) => (
        <div key={group.name} className="field question">
          <Question
            group={group}
            value={item.specs[group.name] ?? ''}
            required={mustAsk}
            onChange={(value) => setSpec(group.name, value)}
            footer={canAdd && group.kind !== 'number' && group.kind !== 'text' ? (adding?.group === group.name ? (
              <div className="add-opt">
                <input autoFocus placeholder={t('New option')} value={adding.value} onChange={(e) => setAdding({ group: group.name, value: e.target.value })}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); saveOption(group.name, adding.value); } }} />
                <Button onClick={() => saveOption(group.name, adding.value)}>{t('Add')}</Button>
              </div>
            ) : (
              <button type="button" className="hint link" onClick={() => setAdding({ group: group.name, value: '' })}>+ {t('Add option')}</button>
            )) : undefined}
          />
        </div>
      ))}
      {extraKeys.map((key) => (
        <div key={key} className="field">
          <span className="label">{key}</span>
          <input value={item.specs[key] ?? ''} onChange={(e) => setSpec(key, e.target.value)} />
        </div>
      ))}
      {canAdd && showNewGroup && (
        <div className="field">
          <span className="label">{t('New feature')}</span>
          <div className="add-opt">
            <input autoFocus placeholder={t('For example: Foil colour')} value={newGroup} onChange={(e) => setNewGroup(e.target.value)} />
            <Button onClick={() => { if (newGroup.trim()) { setSpec(newGroup.trim(), ''); setAdding({ group: newGroup.trim(), value: '' }); setShowNewGroup(false); setNewGroup(''); } }}>{t('Add')}</Button>
          </div>
        </div>
      )}
      <div className="design-row">
        <span className="small muted design-label"><Palette size={15} aria-hidden /> {t('Design')}:</span>
        <span className="quick design-options">
          {(['none', 'gp', 'client'] as DesignBy[]).map((mode) => (
            <button key={mode} type="button" aria-pressed={item.design_by === mode} onClick={() => onChange({ design_by: mode })}>{t(DESIGN_BY_LABEL[mode])}</button>
          ))}
        </span>
        {((prices && item.design_by === 'gp' && onAddFee) || (canAdd && !showNewGroup)) && (
          <div className="design-actions">
            {prices && item.design_by === 'gp' && onAddFee && (
              <Button kind="quiet" icon={Plus} onClick={() => onAddFee(defaultFee, item.description)}>{t('Add design fee')}{defaultFee > 0 ? ` (${money(defaultFee)})` : ''}</Button>
            )}
            {canAdd && !showNewGroup && <button type="button" className="hint link" onClick={() => setShowNewGroup(true)}>+ {t('Add feature')}</button>}
          </div>
        )}
      </div>
    </div>
  );
}

/** What the stock does not have for this work. It warns and does not stop anybody: the material can still be bought. */
export function ShortStock({ rows }: { rows?: Row[] }) {
  if (!rows?.length) return null;
  const amount = (value: number, row: Row) => `${quantity(value)} ${t(row.unit)}`;
  return (
    <div className="notice bad" role="status"><p><strong>{t('The stock does not have enough for this')}</strong></p>
      <ul className="short-stock">{rows.map((row) => <li key={row.material_id ?? row.name}><strong>{row.name}</strong> · {[row.material_id === null ? t('Not in the stock list') : row.left <= 0 ? t('Out of stock') : t('Not enough'), row.need > 0 && t('{n} is needed', { n: amount(row.need, row) }), row.material_id !== null && row.left > 0 && t('{n} is in stock', { n: amount(row.left, row) }), row.promised > 0 && t('{n} is for other jobs', { n: amount(row.promised, row) }), row.coming > 0 && t('{n} on order', { n: amount(row.coming, row) })].filter(Boolean).join(' · ')}</li>)}</ul></div>
  );
}
/** The same, asked while the order is typed. */
function LiveShortStock({ items }: { items: DraftItem[] }) {
  const asked = useDebounced(JSON.stringify(items.filter((item) => item.service_id && item.qty).map(({ service_id, qty, unit, width, height, specs }) => ({ service_id, qty, unit, width, height, specs }))), 400);
  const [rows, setRows] = useState<Row[]>([]);
  useEffect(() => {
    if (asked === '[]') { setRows([]); return; }
    let current = true;
    // Only a hint: when it cannot be asked, the order is still saved.
    send('POST', '/stock-check', { items: JSON.parse(asked) }).then((answer) => { if (current) setRows(answer.rows); }).catch(() => {});
    return () => { current = false; };
  }, [asked]);
  return rows.length ? <div className="panel-body"><ShortStock rows={rows} /></div> : null;
}

/** With `prices` off, only what is wanted is asked. With `approval` on, prices off the list say what happens next. */
export function ItemsPanel({ value, onChange, prices = true, approval, mustAsk }: { value: Pricing; onChange: (value: Pricing) => void; mustAsk?: boolean; prices?: boolean; approval?: boolean }) {
  const { data } = useApi('/services');
  const services: Row[] = (data?.rows ?? []).filter((row: Row) => row.active);
  const listPrice = (item: DraftItem) => priceOf(services.find((row) => row.id === item.service_id) as Listed | undefined, item);
  const columns = prices ? 'item' : 'item plain';
  // A price that came from the list follows the choices; one typed by hand stays.
  const set = (key: number, change: Partial<DraftItem>) => onChange({ ...value, items: value.items.map((item) => {
    if (item.key !== key) return item;
    const next = { ...item, ...change };
    if ('unit_price' in change || !prices) return next;
    const before = listPrice(item);
    const after = listPrice(next);
    return after !== null && (item.unit_price === null || item.unit_price === before) ? { ...next, unit_price: after } : before !== null && item.unit_price === before && after !== before ? { ...next, unit_price: null } : next;
  }) });
  // Choosing a name from the price list fills in its unit and price; typing anything else keeps what is there.
  const describe = (item: DraftItem, description: string, specs?: Record<string, string>) => {
    const service = services.find((row) => row.name === description);
    set(item.key, service ? { description, service_id: service.id, unit: service.unit, ...(item.service_id === service.id ? (specs ? { specs: { ...item.specs, ...specs } } : {}) : { specs: specs ?? {} }) } : { description });
  };
  const addDesignFee = (fee: number, forName: string) => {
    const desc = forName ? `GP Design fee — ${forName}` : 'GP Design fee';
    if (value.items.some((item) => item.description.toLowerCase() === desc.toLowerCase())) { toast(t('Design fee is already added')); return; }
    onChange({ ...value, items: [...value.items, { ...blankItem(), description: desc, unit: 'job', qty: 1, unit_price: fee || null }] });
    toast(t('Design fee added'));
  };
  return (
    <Panel title={t('Items')}>
      <div className="items">
        <div className={`${columns} head`} aria-hidden><span>{t('Description')}</span><span>{t('Size in metres (W × H)')}</span><span className="num">{t('Quantity')}</span><span>{t('Unit')}</span>{prices && <><span className="num">{t('Unit price')}</span><span className="num">{t('Amount')}</span></>}<span /></div>
        {value.items.map((item, index) => {
          // Untouched extra lines are left out on save, so only lines in use are checked.
          const needed = value.items.length === 1 || Boolean(item.description.trim() || item.unit_price);
          const listed = listPrice(item);
          const service = services.find((row) => row.id === item.service_id);
          const label = (name: string) => `${t(name)}, ${t('item {n}', { n: index + 1 })}`;
          return (
            <div className={columns} key={item.key}>
              <Field className="cell wide-cell" label={t('Description')}><ServiceInput aria-label={label('Description')} required={needed} services={services} value={item.description} onChange={(description, specs) => describe(item, description, specs)} /></Field>
              <Field className={`cell size-cell${item.unit === 'm²' ? '' : ' empty-size'}`} label={t('Size in metres (W × H)')}
                hint={item.unit === 'm²' && item.width && item.height ? t('Area: {n} m²', { n: quantity(Math.round(item.width * item.height * 10000) / 10000) }) : undefined}>
                {item.unit === 'm²' ? <div className="size"><NumberInput aria-label={label('Width')} required={needed} positive value={item.width} onChange={(width) => set(item.key, { width })} /><span aria-hidden>×</span><NumberInput aria-label={label('Height')} required={needed} positive value={item.height} onChange={(height) => set(item.key, { height })} /></div> : <div className="muted none">—</div>}
              </Field>
              <Field className="cell" label={t('Quantity')}><NumberInput aria-label={label('Quantity')} required={needed} positive value={item.qty} onChange={(qty) => set(item.key, { qty })} /></Field>
              <Field className="cell" label={t('Unit')}><Select aria-label={label('Unit')} value={item.unit} options={UNITS} onChange={(unit) => set(item.key, { unit })} /></Field>
              {prices && <><Field className="cell" label={t('Unit price')} hint={listed !== null && listed !== item.unit_price ? t('List price {n}', { n: money(listed) }) : undefined}><MoneyInput aria-label={label('Unit price')} placeholder="0.00" value={item.unit_price} onChange={(unit_price) => set(item.key, { unit_price })} /></Field>
                <div className="amount">{money(lineTotal(complete(item)))}</div></>}
              <button type="button" className="icon-button remove" aria-label={t('Remove item {n}', { n: index + 1 })} disabled={value.items.length === 1} onClick={() => onChange({ ...value, items: value.items.filter((other) => other.key !== item.key) })}><Trash2 size={18} aria-hidden /></button>
              {!prices && service && <p className="hint calculated">{listed !== null ? t('Calculated price: {amount} birr before VAT. Not approved yet, so do not tell the customer.', { amount: money(lineTotal({ ...complete(item), unit_price: listed })) }) : t('No calculated price for this. The sales manager sets it.')}</p>}
              {!service && item.description.trim().length > 1 && !item.unit_price && (() => {
                const near = nearest(services, item.description).filter(({ far }) => far < 4).slice(0, 8);
                return near.length > 0 ? <div className="spec-editor"><div className="field question"><span className="label">{t('Which one is it? Choose it to see what to ask.')}</span><div className="quick">{near.map(({ service: row }) => <button key={row.id} type="button" onClick={() => describe(item, row.name)}>{row.name}</button>)}</div></div></div>
                  : <p className="hint calculated">{t('This is not on the price list. Write the size, paper and finish in the details.')}</p>;
              })()}
              <SpecEditor item={item} service={service} mustAsk={mustAsk} prices={prices} onChange={(change) => set(item.key, change)} onAddFee={addDesignFee} />
            </div>
          );
        })}
      </div>
      <LiveShortStock items={value.items} />
      <div className="add-item"><Button icon={Plus} onClick={() => onChange({ ...value, items: [...value.items, blankItem()] })}>{t('Add item')}</Button></div>
      {approval && prices && !may('prices.set') && <p className="panel-note">{t('The sales manager approves every price before the customer hears it.')}</p>}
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
