import { useEffect, useRef, useState } from 'react';
import { Copy, FileText, Pencil, Phone, Plus, Save, Send, Trash2 } from '../icons.ts';
import { undecided, billedQuantity, costOf, formatDate, formatSpecs, formatTime, lineTotal, money, opportunityTitle, quantity, ROLES, SOURCES, totals, type CostLine, type LineItem, type Role } from '../../shared/domain.ts';
import { am } from '../am.ts';
import { lang, t } from '../i18n.ts';
import { get, leave, Link, may, navigate, params, send, session, toast, useApi, useDebounced, useLocation, useUnsaved, type ApiError, type Row } from '../lib.tsx';
import { ActionButton, Button, checkFields, DateField, Empty, Field, Flow, Loading, MoneyInput, NumberInput, OpportunityTag, Page, Panel, Picker, ProformaTag, ReasonDialog, SearchBox, Select, ShareLinkButton, Tabs, Urgent, usePages } from '../ui.tsx';
import { ContactDialog, useCustomer, usePresetCustomer } from './Customers.tsx';
import { blankPricing, ItemsPanel, ShortStock, Sum, toDraft, toItems, TotalsPanel, type Pricing } from './Items.tsx';
import { MentionBox, NotesPanel, NoteText } from './Notes.tsx';
import { Due } from './Today.tsx';

export function OpportunitiesPage() {
  const [q, setQ] = useState('');
  const [show, setShow] = useState('open');
  const { data, error } = useApi(`/opportunities${params({ q: useDebounced(q), show })}`);
  const list = usePages<Row>(data?.rows ?? [], `${q}${show}`);
  const count = (key: string) => <> <span className="num">{data?.counts[key] || ''}</span></>;
  const create = may('opportunities.edit') && <Button kind="primary" icon={Plus} onClick={() => navigate('/opportunities/new')}>{t('New opportunity')}</Button>;
  return (
    <Page title={t('Opportunities')} actions={create}>
      <p className="lead">{t('Write the request → manager prices it → make proforma.')}</p>
      <div className="toolbar"><SearchBox value={q} onChange={setQ} placeholder={t('Number, customer or title')} />
        <Tabs label={t('Status')} value={show} onChange={setShow} options={[['open', <>{t('Open')}{count('open')}</>], ['new', <>{t('Waiting for price')}{count('new')}</>], ['priced', <>{t('Price ready')}{count('priced')}</>], ['quoted', t('Proforma made')], ['lost', t('Lost')]]} /></div>
      {!data ? <Loading error={error} /> : <Panel>{data.rows.length ? (
        <table className="table stackable"><thead><tr><th>{t('Opportunity')}</th><th>{t('Status')}</th><th>{t('Customer')}</th><th>{t('Needed by')}</th><th className="num">{t('Total')}</th></tr></thead>
          <tbody>{list.shown.map((row) => <tr key={row.id}><td><Link to={`/opportunities/${row.id}`}>{row.title}</Link> {row.urgent ? <Urgent /> : null}<span className="sub">{row.number} · {row.items}</span></td>
            <td>{row.status === 'quoted' && row.proforma_status ? <ProformaTag proforma={{ status: row.proforma_status, valid_until: row.valid_until }} /> : <OpportunityTag status={row.status} />}</td><td>{row.customer_name}</td>
            <td>{row.needed_on ? <Due day={row.needed_on} done={row.status === 'quoted' || row.status === 'lost'} /> : <span className="muted hide-small">—</span>}</td><td className="num" style={{ gridColumn: 2 }}>{row.total && row.status !== 'new' ? money(row.total) : <span className="muted hide-small">—</span>}</td></tr>)}</tbody></table>
      ) : <Empty action={!q && show === 'open' && create}>{q || show !== 'open' ? t('No opportunity matches') : t('No open opportunities. Write down what a customer asks for, and the sales manager sets the price.')}</Empty>}
        {data.count > data.rows.length && <p className="more">{t('Showing {n} of {total}. Search to narrow the list.', { n: data.rows.length, total: data.count })}</p>}{list.pager}</Panel>}
    </Page>
  );
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const box = document.createElement('textarea');
    box.value = text;
    box.style.position = 'fixed';
    box.style.opacity = '0';
    document.body.appendChild(box);
    box.select();
    document.execCommand('copy');
    box.remove();
  }
  toast(t('Copied'));
}

/** The request in a few lines, ready to copy. It is written in the language of whoever fills it in. */
function summaryOf(mentions: string[], customer: { name: string; phone?: string } | null, needed_on: string, items: Pricing['items'], language = lang()): string {
  const word = (text: string) => (language === 'am' ? am[text] ?? text : text);
  const lines: string[] = [];
  if (mentions.length) lines.push(mentions.map((name) => `@${name}`).join(' '));
  if (customer?.name) lines.push(`${word('Customer')}: ${customer.name}${customer.phone ? ` (${customer.phone})` : ''}`);
  if (needed_on) lines.push(`${word('Needed by')}: ${formatDate(needed_on, language)}`);
  for (const item of items) {
    const desc = item.description.trim();
    if (!desc) continue;
    const qtyText = item.unit === 'm²' && item.width && item.height
      ? `${quantity(item.width)}×${quantity(item.height)}m${item.qty && item.qty > 1 ? ` ×${quantity(item.qty)}` : ''}`
      : `${quantity(item.qty ?? 0)} ${word(item.unit)}`;
    const specText = formatSpecs(item.specs, item.design_by);
    lines.push(`• ${desc} — ${qtyText}${specText ? ` (${specText})` : ''}`);
  }
  return lines.join('\n').slice(0, 4000);
}

export function OpportunityEditor({ id }: { id: number }) {
  const { query } = useLocation();
  const [ready, setReady] = useState(!id);
  const [error, setError] = useState('');
  const { customer, setCustomer, ...chosen } = useCustomer();
  const { data: staffData } = useApi('/people');
  const people = ((staffData?.rows ?? []) as Row[]).filter((person) => person.role === 'owner' || person.role === 'manager' || person.role === 'sales');
  const defaultMentions = people.filter((person) => person.role === 'manager' || person.role === 'owner').map((person) => person.name as string);
  const [form, setForm] = useState({ title: '', details: '', source: '', needed_on: '', urgent: false, updated_at: '' });
  const [titleAuto, setTitleAuto] = useState(!id);
  const [detailsAuto, setDetailsAuto] = useState(!id);
  const [mentioned, setMentioned] = useState<string[] | null>(null);
  const [pricing, setPricing] = useState<Pricing>(blankPricing);
  const [priced, setPriced] = useState(false);
  const fields = useRef<HTMLDivElement>(null);
  const autoTitle = opportunityTitle(pricing.items, customer?.fresh?.name || customer?.name);
  const titleValue = titleAuto ? autoTitle : form.title;
  const activeMentions = mentioned ?? defaultMentions;
  const autoDetails = summaryOf(activeMentions, customer, form.needed_on, pricing.items);
  const detailsValue = detailsAuto ? autoDetails : form.details;
  const isRegistered = Boolean(customer && !customer.fresh);
  const unsaved = useUnsaved({ customer: customer?.fresh ?? customer?.id, form: { ...form, title: titleAuto ? null : form.title, details: detailsAuto ? null : form.details }, mentioned, pricing });
  const toggleMention = (name: string) => {
    const current = mentioned ?? defaultMentions;
    const next = current.includes(name) ? current.filter((n) => n !== name) : [...current, name];
    setMentioned(next);
    if (!detailsAuto) {
      const hasTag = form.details.includes(`@${name}`);
      if (!current.includes(name) && !hasTag) setForm({ ...form, details: `@${name} ${form.details}`.trim() });
    }
  };
  usePresetCustomer(id ? 0 : Number(query.get('customer')), (preset) => { unsaved.expect(); setCustomer(preset); });
  useEffect(() => {
    const tgId = !id ? Number(query.get('tg')) : 0;
    if (!tgId) return;
    const msgId = Number(query.get('msg'));
    const hasPresetCustomer = Boolean(Number(query.get('customer')));
    get(`/telegram/${tgId}`).then(({ chat, customer: linked, messages }) => {
      const incoming = (messages as Row[]).filter((row) => !row.outgoing && row.text?.trim());
      const picked = msgId ? incoming.filter((row) => row.id === msgId) : incoming.slice(-3);
      const body = picked.map((row) => String(row.text).trim()).join('\n\n').slice(0, 4000);
      if (!hasPresetCustomer) {
        if (linked) setCustomer({ id: linked.id, name: linked.name, phone: linked.phone });
        else if (chat.kind === 'user') setCustomer({ id: 0, name: '', fresh: { name: chat.name, contact_person: chat.name, phone: chat.phone ? `+${chat.phone}` : '', alt_phone: '', email: '', tin: '', address: '', source: 'Telegram', notes: '' } });
      }
      if (body) {
        setDetailsAuto(false);
        setForm((old) => ({ ...old, source: old.source || 'Telegram', details: old.details || body }));
      } else {
        setForm((old) => ({ ...old, source: old.source || 'Telegram' }));
      }
      unsaved.expect();
    }, () => {});
  }, [id]);
  useEffect(() => {
    if (!id) return;
    get(`/opportunities/${id}`).then(({ opportunity: row, items }) => {
      setCustomer({ id: row.customer_id, name: row.customer_name, phone: row.customer_phone });
      setForm({ title: row.title, details: row.details, source: row.source, needed_on: row.needed_on ?? '', urgent: Boolean(row.urgent), updated_at: row.updated_at });
      // Text that was filled in by itself keeps following the items, so it never tells another quantity than they do.
      const drafts: Pricing['items'] = items.map(toDraft);
      const owner = { name: row.customer_name, phone: row.customer_phone };
      const tagged = row.details.startsWith('@') ? row.details.split('\n')[0].slice(1).split(' @') : [];
      setTitleAuto(row.title === opportunityTitle(drafts, owner.name));
      setDetailsAuto((['en', 'am'] as const).some((language) => row.details === summaryOf(tagged, owner, row.needed_on ?? '', drafts, language)));
      setMentioned(tagged);
      setPricing({ ...blankPricing(), items: drafts });
      setPriced(row.status === 'priced');
      setReady(true);
      unsaved.expect();
    }, (problem: ApiError) => setError(problem.message));
  }, [id]);
  async function save() {
    setError('');
    if (!checkFields(fields.current) || !customer) return;
    try {
      const saved = await send(id ? 'PUT' : 'POST', id ? `/opportunities/${id}` : '/opportunities', {
        ...form, title: titleValue, details: detailsValue, source: !id && isRegistered ? '' : form.source, ...chosen.body(), items: toItems(pricing.items),
      });
      unsaved.saved();
      navigate(`/opportunities/${saved.id}`, true);
      toast(id ? t('Opportunity saved') : t('Saved. The sales manager was asked for a price.'));
    } catch (problem) { if (!chosen.refused(problem)) setError((problem as Error).message); window.scrollTo(0, 0); }
  }
  const title = id ? t('Edit opportunity') : t('New opportunity');
  const back = <Link to={id ? `/opportunities/${id}` : '/opportunities'}>{id ? t('Back to the opportunity') : t('Opportunities')}</Link>;
  if (!ready) return <Page title={title} back={back}>{error ? <div className="notice bad" role="alert">{error}</div> : <Loading />}</Page>;
  return (
    <Page title={title} back={back} actions={<ActionButton kind="primary" icon={Save} run={save}>{t('Save opportunity')}</ActionButton>}>
      {error && <div className="notice bad" role="alert">{error}</div>}
      {priced && <div className="notice">{t('This one already has a price. Changing the items sends it back to the sales manager for a new price.')}</div>}
      <div className="stack" ref={fields}>
        <Panel><div className="panel-body fields">
          {chosen.field}
          <Field label={t('Title')} className="full"
            hint={titleAuto ? t('Auto-filled · tap to edit') : undefined}
            after={!titleAuto && autoTitle ? <button type="button" className="hint link" onClick={() => setTitleAuto(true)}>{t('Use auto title')}</button> : undefined}>
            <input required placeholder={t('For example: Magazine 100pcs - Awra Events')} value={titleValue}
              onChange={(event) => { setTitleAuto(false); setForm({ ...form, title: event.target.value }); }} />
          </Field>
          <DateField label={t('Needed by')} soon value={form.needed_on} onChange={(needed_on) => setForm({ ...form, needed_on })} />
          {!isRegistered && <Field label={t('How the request came in')}><Select value={form.source} options={SOURCES} empty={t('Not recorded')} onChange={(source) => setForm({ ...form, source })} /></Field>}
          <label className="check full"><input type="checkbox" checked={form.urgent} onChange={(event) => setForm({ ...form, urgent: event.target.checked })} />{t('Urgent, the price is needed first')}</label>
        </div></Panel>
        <ItemsPanel value={pricing} onChange={setPricing} prices={false} mustAsk />
        <Panel title={t('What the customer wants')} side={<Button kind="quiet" icon={Copy} disabled={!detailsValue.trim()} onClick={() => copyText(detailsValue)}>{t('Copy')}</Button>}>
          <div className="panel-body">
            {people.length > 0 && (
              <div className="mention-bar">
                <span className="small muted">{t('Mention')}:</span>
                <span className="quick">
                  {people.map((person) => {
                    const name = person.name as string;
                    const on = activeMentions.includes(name);
                    return <button key={person.id} type="button" aria-pressed={on} title={t(ROLES[person.role as Role])} onClick={() => toggleMention(name)}>@{name}</button>;
                  })}
                </span>
              </div>
            )}
            <Field label={t('What the customer wants')} className="sr-label"
              hint={detailsAuto ? t('Auto-filled · tap to edit') : t('Size, paper, colours, delivery.')}
              after={!detailsAuto && autoDetails ? <button type="button" className="hint link" onClick={() => setDetailsAuto(true)}>{t('Use auto summary')}</button> : undefined}>
              <textarea rows={5} value={detailsValue} onChange={(event) => { setDetailsAuto(false); setForm({ ...form, details: event.target.value }); }} />
            </Field>
          </div>
        </Panel>
      </div>
    </Page>
  );
}

// ---------------------------------------------------------------- setting the price
interface PriceLine { row: Row; unit_price: number | null; materials: (Omit<CostLine, 'qty'> & { qty: number | null })[]; other: number | null }
const costing = (line: PriceLine) => costOf({ materials: line.materials.map((item) => ({ ...item, qty: item.qty ?? 0 })), other: line.other ?? 0 });
const size = (item: Row) => (item.width && item.height ? `${quantity(item.width)} × ${quantity(item.height)} m × ${quantity(item.qty)} = ${quantity(billedQuantity(item as LineItem))} m²` : `${quantity(item.qty)} ${t(item.unit)}`);
const percent = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : '—');

/** Resource costs on one side, the customer's price on the other. */
function PriceForm({ opportunity, items, draft, onDone, onSaved }: { opportunity: Row; items: Row[]; draft: Row | null; onDone: () => void; onSaved: () => void }) {
  const kept = (id: number) => draft?.items.find((line: Row) => line.id === id);
  // The first version loaded stays in the form; the server refuses to save over a newer one.
  const [version] = useState(opportunity.updated_at);
  const [lines, setLines] = useState<PriceLine[]>(() => items.map((row) => ({
    row,
    unit_price: kept(row.id)?.unit_price ?? (row.unit_price || row.listed || null),
    materials: kept(row.id)?.costing.materials ?? (row.costing?.materials?.length ? row.costing.materials : (row.suggested_materials ?? [])),
    other: (kept(row.id) ? kept(row.id).costing.other : row.costing?.other) || null,
  })));
  const [sum, setSum] = useState({ discount: ((draft ? draft.discount : opportunity.discount) || null) as number | null, vat_rate: (draft ? draft.vat_rate : opportunity.vat_rate) as number });
  const [price_note, setNote] = useState((draft ? draft.price_note : opportunity.price_note) as string);
  const [error, setError] = useState('');
  const fields = useRef<HTMLDivElement>(null);
  const unsaved = useUnsaved({ lines, sum, price_note });
  const set = (id: number, change: Partial<PriceLine>) => setLines((old) => old.map((line) => (line.row.id === id ? { ...line, ...change } : line)));
  const priced = lines.map((line) => ({ ...line.row, unit_price: line.unit_price ?? 0 }) as unknown as LineItem);
  const cost = lines.reduce((total, line) => total + costing(line), 0);
  const { subtotal, discount } = totals(priced, sum.discount ?? 0, sum.vat_rate);
  const left = subtotal - discount - cost;
  async function save() {
    setError('');
    if (!checkFields(fields.current)) return;
    try {
      await send('POST', `/opportunities/${opportunity.id}/price`, {
        draft: true, updated_at: version, discount: sum.discount ?? 0, vat_rate: sum.vat_rate, price_note,
        items: lines.map((line) => ({ id: line.row.id, unit_price: line.unit_price, costing: { materials: line.materials.map(({ material_id, qty }) => ({ material_id, qty })), other: line.other ?? 0 } })),
      });
      unsaved.saved();
      onSaved();
      window.scrollTo(0, 0);
    } catch (problem) { setError((problem as Error).message); window.scrollTo(0, 0); }
  }
  return (
    <div className="stack" ref={fields}>
      {error && <div className="notice bad" role="alert">{error}</div>}
      {undecided(items as { description: string }[]).map(({ item, names }) => <div className="notice" key={item}>{t('Ask the customer first about {name}: {list}. Then press Edit and fill it in.', { name: item, list: names.map((name) => t(name)).join(', ') })}</div>)}
      {lines.map((line) => {
        const own = costing(line);
        const billed = billedQuantity(line.row as LineItem);
        const total = lineTotal({ ...(line.row as LineItem), unit_price: line.unit_price ?? 0 });
        // Rounded up to 10 santim, so the suggestion never falls below the margin it names.
        const plus = (margin: number) => Math.ceil((own * (1 + margin / 100)) / billed / 10) * 10;
        const quick: [string, number][] = [...(line.row.listed ? [[t('Price list'), line.row.listed] as [string, number]] : []), ...(own ? [30, 50, 100].map((margin) => [t('Cost + {n}%', { n: margin }), plus(margin)] as [string, number]) : [])];
        const change = (index: number, qty: number | null) => set(line.row.id, { materials: line.materials.map((item, at) => (at === index ? { ...item, qty } : item)) });
        return (
          <Panel key={line.row.id} title={<>{line.row.description}{formatSpecs(line.row.specs, line.row.design_by) && <span className="sub">{formatSpecs(line.row.specs, line.row.design_by)}</span>}</>} side={<span className="muted">{size(line.row)}</span>}>
            <div className="pricing">
              <div className="costs">
                <h3>{t('What it costs us')}</h3>
                {line.materials.map((item, index) => (
                  <div className="cost" key={item.material_id}><span>{item.name}<span className="sub">{money(item.price)} / {t(item.unit)}</span></span>
                    <Field className="cell" label={t('Quantity')}><NumberInput required positive aria-label={t('Quantity of {name}', { name: item.name })} value={item.qty} onChange={(qty) => change(index, qty)} /></Field>
                    <span className="amount">{money(Math.round((item.qty ?? 0) * item.price))}</span>
                    <button type="button" className="icon-button" aria-label={t('Remove {name}', { name: item.name })} onClick={() => set(line.row.id, { materials: line.materials.filter((_, at) => at !== index) })}><Trash2 size={18} aria-hidden /></button></div>
                ))}
                <Field label={t('Add a resource')}><Picker path="/materials" placeholder={t('Paper, mug, flex…')} sub={(row) => `${money(row.price)} / ${t(row.unit)} · ${t('{n} in stock', { n: quantity(row.quantity) })}`}
                  onPick={(row) => { if (!line.materials.some((item) => item.material_id === row.id)) set(line.row.id, { materials: [...line.materials, { material_id: row.id, name: row.name, unit: row.unit, price: row.price, qty: row.unit === 'm²' && line.row.unit === 'm²' ? billed : null }] }); }} /></Field>
                <Field label={t('Other costs (birr)')} hint={t('Design time, labour, outsourced work')}><MoneyInput placeholder="0.00" value={line.other} onChange={(other) => set(line.row.id, { other })} /></Field>
              </div>
              <div className="price">
                <h3>{t('What the customer pays')}</h3>
                <Field label={t('Price per {unit}, before VAT (birr)', { unit: t(line.row.unit) })}
                  after={quick.length > 0 && <span className="quick">{quick.map(([text, value]) => <button key={text} type="button" aria-pressed={line.unit_price === value} onClick={() => set(line.row.id, { unit_price: value })}>{text}: {money(value)}</button>)}</span>}>
                  <MoneyInput required positive value={line.unit_price} onChange={(unit_price) => set(line.row.id, { unit_price })} /></Field>
                <div className="sum"><div><span className="muted">{t('Costs')}</span><span className="num">{money(own)}</span></div><div><span className="muted">{t('Price')}</span><span className="num">{money(total)}</span></div>
                  <div><strong>{t('Left after costs')}</strong><strong className={`num ${total < own ? 'bad-text' : ''}`}>{own ? `${money(total - own)} (${percent(total - own, total)})` : '—'}</strong></div></div>
              </div>
            </div>
          </Panel>
        );
      })}
      <div className="columns totals-first">
        <Panel><div className="panel-body stack"><div className="field"><span className="label">{t('Note')}</span><MentionBox topic="opportunity" rows={4} label={t('Note')} value={price_note} onChange={setNote} /><p className="hint">{t('It goes with the price. Type @ to tell somebody else too. The customer does not see it.')}</p></div>
          <div className="actions"><ActionButton kind="primary" icon={Save} run={save}>{t('Save the price')}</ActionButton>{(opportunity.status === 'priced' || draft) && <Button onClick={() => leave(onDone)}>{t('Cancel')}</Button>}</div></div></Panel>
        <TotalsPanel value={{ items: priced.map((item) => toDraft(item as Row)), ...sum }} onChange={(value) => setSum({ discount: value.discount, vat_rate: value.vat_rate })}>
          <div><span className="muted">{t('Costs')}</span><span className="num">{money(cost)}</span></div>
          <div><strong>{t('Left after costs')}</strong><strong className={`num ${left < 0 ? 'bad-text' : ''}`}>{cost ? `${money(left)} (${percent(left, subtotal - discount)})` : '—'}</strong></div>
        </TotalsPanel>
      </div>
    </div>
  );
}

/** The saved price, read once more before sales hears it. */
function PriceReview({ opportunity, items, draft, onChange, onDone }: { opportunity: Row; items: Row[]; draft: Row; onChange: () => void; onDone: () => void }) {
  const lines = items.map((item) => { const line = draft.items.find((row: Row) => row.id === item.id) ?? { unit_price: 0, costing: { materials: [], other: 0 } }; return { ...item, unit_price: line.unit_price, costing: line.costing } as Row; });
  const sum = totals(lines as unknown as LineItem[], draft.discount, draft.vat_rate);
  const cost = lines.reduce((total, line) => total + costOf(line.costing), 0);
  const left = sum.subtotal - sum.discount - cost;
  const own = opportunity.created_by === session().user!.id;
  const pass = async () => {
    await send('POST', `/opportunities/${opportunity.id}/price`, { updated_at: opportunity.updated_at, discount: draft.discount, vat_rate: draft.vat_rate, price_note: draft.price_note, items: draft.items });
    toast(own ? t('The price is ready') : t('{name} was told that the price is ready', { name: opportunity.created_by_name }));
    onDone();
  };
  return (
    <Panel title={t('Read it once more')} className="review" side={<span className="muted small">{t('Saved by {name}', { name: draft.by })}, {formatTime(draft.at, lang())}</span>}>
      <p className="panel-note">{t('The price is saved. Sales does not see it until you send it.')}</p>
      <table className="table"><thead><tr><th>{t('Description')}</th><th className="num">{t('Unit price')}</th><th className="num">{t('Amount')}</th></tr></thead>
        <tbody>{lines.map((line) => <tr key={line.id}><td><strong>{line.description}</strong><span className="sub">{size(line)}</span></td><td className="num">{money(line.unit_price)}</td><td className="num">{money(lineTotal(line as unknown as LineItem))}</td></tr>)}</tbody></table>
      <div className="panel-body price-sum"><Sum sum={{ ...sum, vat_rate: draft.vat_rate }}>{cost > 0 && <><div><span className="muted">{t('Costs')}</span><span className="num">{money(cost)}</span></div><div><strong>{t('Left after costs')}</strong><strong className={`num ${left < 0 ? 'bad-text' : ''}`}>{money(left)} ({percent(left, sum.subtotal - sum.discount)})</strong></div></>}</Sum></div>
      {draft.price_note && <div className="panel-body"><h3>{t('Note')}</h3><NoteText>{draft.price_note}</NoteText></div>}
      <div className="panel-body actions"><Button icon={Pencil} onClick={onChange}>{t('Change')}</Button><ActionButton kind="primary" icon={Send} run={pass}>{own ? t('Send the price') : t('Send to {names}', { names: opportunity.created_by_name })}</ActionButton></div>
    </Panel>
  );
}

export function OpportunityPage({ id }: { id: number }) {
  const { data, error } = useApi(`/opportunities/${id}`);
  const [repricing, setRepricing] = useState(false);
  /** The saved price is open to be changed again. */
  const [changing, setChanging] = useState(false);
  const [losing, setLosing] = useState(false);
  const [talking, setTalking] = useState(false);
  const back = <Link to="/opportunities">{t('Opportunities')}</Link>;
  if (!data) return <Page title={t('Opportunity')} back={back}><Loading error={error} /></Page>;
  const { opportunity: row, items, proforma, draft } = data;
  const open = row.status === 'new' || row.status === 'priced';
  const edit = may('opportunities.edit') && open;
  const pricing = may('prices.set') && open && (row.status === 'new' || repricing || Boolean(draft));
  const cost = items.reduce((sum: number, item: Row) => sum + (item.costing ? costOf(item.costing) : 0), 0);
  const makeProforma = async () => { const made = await send('POST', `/opportunities/${id}/proforma`); navigate(`/proformas/${made.id}`); toast(t('Proforma {number} is ready to send', { number: made.number })); };
  return (
    <Page title={row.title} back={back} actions={<>
      <ShareLinkButton path={`/opportunities/${id}`} summary={`${row.number} — ${row.title}`} />
      {may('customers.edit') && <Button icon={Phone} onClick={() => setTalking(true)}>{t('Record a contact')}</Button>}
      {edit && <Button icon={Pencil} onClick={() => navigate(`/opportunities/${id}/edit`)}>{t('Edit')}</Button>}
      {may('prices.set') && row.status === 'priced' && !pricing && <Button onClick={() => setRepricing(true)}>{t('Change the price')}</Button>}
      {row.status === 'priced' && !pricing && may('proformas.edit') && <ActionButton kind="primary" icon={FileText} run={makeProforma}>{t('Make the proforma')}</ActionButton>}
    </>}>
      <Flow now={row.status === 'quoted' ? 'proforma' : row.status === 'priced' ? 'proforma' : 'price'} links={{ proforma: proforma ? `/proformas/${proforma.id}` : undefined }} />
      <div className="toolbar"><OpportunityTag status={row.status} />{row.urgent ? <Urgent /> : null}<span className="muted">{row.number}</span>
        <span>{t('Added by {name} on {date}', { name: row.created_by_name, date: formatDate(row.created_at, lang()) })}</span>
        {proforma && <span><Link to={`/proformas/${proforma.id}`}>{proforma.number}</Link> <ProformaTag proforma={proforma} /></span>}
        {row.status === 'lost' && row.lost_reason && <span>{t('Reason')}: {row.lost_reason}</span>}</div>
      {row.status === 'new' && !pricing && <div className="notice">{t('The sales manager was asked for a price. You get a notification when it is ready.')}</div>}
      <ShortStock rows={data.shortages} />
      <div className={pricing ? 'stack' : 'columns'}>
        {pricing && <Request row={row} />}
        {pricing ? (draft && !changing ? <PriceReview opportunity={row} items={items} draft={draft} onChange={() => setChanging(true)} onDone={() => { setRepricing(false); setChanging(false); }} />
          : <PriceForm key={`${row.id}-${draft?.at ?? ''}`} opportunity={row} items={items} draft={draft} onDone={() => { setRepricing(false); setChanging(false); }} onSaved={() => setChanging(false)} />) : (
          <div className="stack">
            <Panel title={t('Items')}><table className="table"><thead><tr><th>{t('Description')}</th><th className="num">{t('Quantity')}</th>{row.status !== 'new' && <><th className="num hide-small">{t('Unit price')}</th><th className="num">{t('Amount')}</th></>}</tr></thead>
              <tbody>{items.map((item: Row) => { const chips = [...Object.values(item.specs ?? {}).filter(Boolean), ...(item.design_by === 'gp' ? [t('Designed by GP')] : item.design_by === 'client' ? [t('Client artwork')] : [])]; return <tr key={item.id}><td><strong>{item.description}</strong>{item.width && item.height && <span className="sub">{quantity(item.width)} × {quantity(item.height)} m × {quantity(item.qty)}</span>}{chips.length > 0 && <div className="spec-chips">{chips.map((chip, idx) => <span key={idx} className={`spec-chip ${chip === t('Designed by GP') ? 'gp' : ''}`}>{String(chip)}</span>)}</div>}</td><td className="num">{quantity(billedQuantity(item as LineItem))} {t(item.unit)}</td>{row.status !== 'new' && <><td className="num hide-small">{money(item.unit_price)}</td><td className="num">{money(item.line_total)}</td></>}</tr>; })}</tbody></table>
              {row.priced_at && <div className="panel-body price-sum"><Sum sum={row}>{may('costs') && cost > 0 && <><div><span className="muted">{t('Costs')}</span><span className="num">{money(cost)}</span></div><div><span className="muted">{t('Left after costs')}</span><span className="num">{money(row.subtotal - row.discount - cost)} ({percent(row.subtotal - row.discount - cost, row.subtotal - row.discount)})</span></div></>}</Sum></div>}</Panel>
            {row.price_note && <Panel title={t('Note from {name}', { name: row.priced_by_name })}><p className="panel-body prose">{row.price_note}</p></Panel>}
            <NotesPanel topic="opportunity" id={id} />
          </div>)}
        {!pricing && <div className="stack"><Request row={row} />
          {edit && <div><Button onClick={() => setLosing(true)}>{t('Mark as lost')}</Button></div>}
          {row.status === 'lost' && may('opportunities.edit') && <div><ActionButton run={() => send('POST', `/opportunities/${id}/lost`, { lost: false })}>{t('Reopen')}</ActionButton></div>}</div>}
        {pricing && <><NotesPanel topic="opportunity" id={id} write={false} /><div><Button onClick={() => setLosing(true)}>{t('Mark as lost')}</Button></div></>}
      </div>
      {talking && <ContactDialog id={row.customer_id} link={`/opportunities/${id}`} onClose={() => setTalking(false)} />}
      {losing && <ReasonDialog title={t('Mark as lost?')} submit={t('Mark as lost')} note={t('The reason helps you see why offers are lost')} onClose={() => setLosing(false)} onSubmit={(reason) => send('POST', `/opportunities/${id}/lost`, { reason })} />}
    </Page>
  );
}

/** What was asked, by whom and for when. */
function Request({ row }: { row: Row }) {
  return (
    <Panel title={t('The request')} side={row.details ? <Button kind="quiet" icon={Copy} onClick={() => copyText(row.details)}>{t('Copy')}</Button> : undefined}><div className="panel-body stack">{row.details && <NoteText>{row.details}</NoteText>}
      <dl className="facts"><dt>{t('Customer')}</dt><dd><Link to={`/customers/${row.customer_id}`}>{row.customer_name}</Link></dd>
        {row.customer_phone && <><dt>{t('Phone')}</dt><dd><a href={`tel:${row.customer_phone}`}>{row.customer_phone}</a></dd></>}
        {row.needed_on && <><dt>{t('Needed by')}</dt><dd><Due day={row.needed_on} done={row.status === 'quoted' || row.status === 'lost'} /></dd></>}
        {row.source && <><dt>{t('Came in by')}</dt><dd>{t(row.source)}</dd></>}
        {row.priced_at && <><dt>{t('Price set')}</dt><dd>{row.priced_by_name}, {formatTime(row.priced_at, lang())}</dd></>}</dl></div></Panel>
  );
}
