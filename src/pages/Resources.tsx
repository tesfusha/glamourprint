import { useMemo, useRef, useState } from 'react';
import { Pencil, Save } from '../icons.ts';
import { formatDate, money } from '../../shared/domain.ts';
import { lang, t } from '../i18n.ts';
import { leave, Link, may, params, send, toast, useApi, useDebounced, useUnsaved, type Row } from '../lib.tsx';
import { ActionButton, Button, checkFields, Empty, Field, GroupRow, Loading, MoneyInput, Page, Panel, SearchBox, useGroups } from '../ui.tsx';

const changed = (row: Row) => row.last_price && row.last_price !== row.price;

/** What paper, mugs and flex cost today. The sales manager works out prices with these. */
export function ResourcesPage() {
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState(false);
  const { data, error } = useApi(`/materials${params({ q: useDebounced(q) })}`);
  const { groups, toggleAll } = useGroups('resources', data?.rows ?? [], Boolean(q));
  if (editing && data) return <EditPrices onDone={() => setEditing(false)} />;
  return (
    <Page title={t('Resource prices')} actions={may('admin') && <Button kind="primary" icon={Pencil} disabled={!data?.rows.length} onClick={() => setEditing(true)}>{t('Update prices')}</Button>}>
      <p className="lead">{t('What each material costs today. The sales manager uses these prices to work out what a customer pays. A purchase never changes them by itself.')}</p>
      <div className="toolbar"><SearchBox value={q} onChange={setQ} placeholder={t('Material or supplier')} />{toggleAll}</div>
      {!data ? <Loading error={error} /> : <Panel>{data.rows.length ? <table className="table stackable"><thead><tr><th>{t('Material')}</th><th className="num">{t('Price now')}</th><th className="num">{t('Last paid')}</th><th>{t('Changed on')}</th></tr></thead>
        {groups.map((group) => <tbody key={group.name}><GroupRow group={group} columns={4} />{group.open && group.rows.map((row) => <tr key={row.id}><td><Link to={`/stock/${row.id}`}>{row.name}</Link><span className="sub">{row.supplier}</span></td>
          <td className="num"><strong>{money(row.price)}</strong> / {t(row.unit)}</td><td className="num hide-small">{row.last_price ? <span className={changed(row) ? 'warn-text' : 'muted'}>{money(row.last_price)}</span> : <span className="muted">—</span>}</td><td className="hide-small">{row.priced_at ? formatDate(row.priced_at, lang()) : <span className="muted">—</span>}</td></tr>)}</tbody>)}</table>
        : <Empty>{q ? t('No material matches') : t('Materials you add in Stock show here')}</Empty>}</Panel>}
    </Page>
  );
}

function EditPrices({ onDone }: { onDone: () => void }) {
  const { data, error } = useApi('/materials');
  const rows: Row[] = data?.rows ?? [];
  const [prices, setPrices] = useState<Record<number, number | null>>({});
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState('');
  const fields = useRef<HTMLDivElement>(null);
  const edits = rows.filter((row) => prices[row.id] !== undefined && (prices[row.id] ?? 0) !== row.price);
  const unsaved = useUnsaved({ note, edits: edits.map((row) => [row.id, prices[row.id]]) });
  const categories = useMemo(() => [...new Set(rows.map((row) => row.category as string))], [data]);
  async function save() {
    setProblem('');
    if (!checkFields(fields.current)) return;
    if (!edits.length) return setProblem(t('Change at least one price'));
    try {
      const result = await send('POST', '/materials/prices', { note, prices: edits.map((row) => ({ id: row.id, price: prices[row.id] })) });
      unsaved.saved();
      toast(result.changed === 1 ? t('1 price updated') : t('{n} prices updated', { n: result.changed }));
      onDone();
    } catch (failure) { setProblem((failure as Error).message); window.scrollTo(0, 0); }
  }
  return (
    <Page title={t('Update resource prices')} back={<button type="button" className="link" onClick={() => leave(onDone)}>{t('Resource prices')}</button>} actions={<><Button onClick={() => leave(onDone)}>{t('Cancel')}</Button><ActionButton kind="primary" icon={Save} run={save}>{edits.length === 1 ? t('Save 1 price') : edits.length ? t('Save {n} prices', { n: edits.length }) : t('Save prices')}</ActionButton></>}>
      {problem && <div className="notice bad" role="alert">{problem}</div>}
      {!data ? <Loading error={error} /> : <div className="stack" ref={fields}>
        <Panel><div className="panel-body"><Field label={t('Why the prices changed')} hint={t('Kept in the price history of each material')}><input placeholder={t('For example: New price list from the supplier')} value={note} onChange={(event) => setNote(event.target.value)} /></Field></div></Panel>
        {categories.map((category) => <Panel key={category} title={t(category)}><div className="price-edit">{rows.filter((row) => row.category === category).map((row) => {
          const value = prices[row.id] === undefined ? row.price || null : prices[row.id];
          return (
            <div key={row.id} className={edits.includes(row) ? 'edited' : ''}><span><strong>{row.name}</strong><span className="sub">{t('Now {n} / {unit}', { n: money(row.price), unit: t(row.unit) })}</span></span>
              <Field className="cell" label={t('Price')} after={row.last_price && row.last_price !== value && <span className="quick"><button type="button" onClick={() => setPrices({ ...prices, [row.id]: row.last_price })}>{t('Last paid')}: {money(row.last_price)}</button></span>}>
                <MoneyInput required={row.price > 0} positive aria-label={t('Price of {name}', { name: row.name })} value={value} onChange={(price) => setPrices({ ...prices, [row.id]: price })} /></Field></div>
          );
        })}</div></Panel>)}
      </div>}
    </Page>
  );
}
