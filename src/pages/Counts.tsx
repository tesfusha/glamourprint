import { useRef, useState } from 'react';
import { Check, Plus, Save, Send } from '../icons.ts';
import { clock, COUNT_LABEL, weekday, formatDate, formatTime, MATERIAL_CATEGORIES, money, quantity, type CountStatus } from '../../shared/domain.ts';
import { lang, t } from '../i18n.ts';
import { Link, may, navigate, send, session, settings, toast, useApi, useUnsaved, type Row } from '../lib.tsx';
import { ActionButton, Button, checkFields, Empty, Field, FormDialog, Loading, NumberInput, Page, Panel, ReasonDialog, Select, Tag, usePages } from '../ui.tsx';

const COLOR = { open: 'yellow', submitted: 'blue', approved: 'lime', cancelled: 'neutral' } as const;
const CountTag = ({ status }: { status: CountStatus }) => <Tag color={COLOR[status]}>{t(COUNT_LABEL[status])}</Tag>;

export function CountsPage() {
  const { data, error } = useApi('/counts');
  const list = usePages<Row>(data?.rows ?? [], undefined);
  const [starting, setStarting] = useState(false);
  const [category, setCategory] = useState('');
  const start = may('stock.count') && <Button kind="primary" icon={Plus} onClick={() => setStarting(true)}>{t('Start a count')}</Button>;
  return (
    <Page title={t('Stock counts')} back={<Link to="/stock">{t('Stock')}</Link>} actions={start}>
      {data?.due && <div className="notice">{data.every === 'week' ? t('This week’s count of the whole stock is not done yet.') : t('This month’s count of the whole stock is not done yet.')}</div>}
      {settings().count_every !== 'off' && <p className="muted" style={{ marginBottom: 12 }}>{t(settings().count_every === 'week' ? 'Every {day}, {from} to {to}' : 'First {day} of each month, {from} to {to}', { day: weekday(settings().count_day, lang()), from: clock(settings().count_from, lang()), to: clock(settings().count_to, lang()) })}</p>}
      {!data ? <Loading error={error} /> : <Panel>{data.rows.length ? <table className="table stackable"><thead><tr><th>{t('Count')}</th><th>{t('Status')}</th><th>{t('Counted by')}</th></tr></thead><tbody>
        {list.shown.map((row) => <tr key={row.id}><td><Link to={`/counts/${row.id}`}>{row.number}</Link><span className="sub">{row.category ? t(row.category) : t('Whole stock')} · {formatDate(row.created_at, lang())}</span></td><td><CountTag status={row.status} />{row.status === 'open' && <span className="sub">{t('{a} of {b}', { a: row.done, b: row.lines })}</span>}</td><td>{row.submitted_by_name ?? row.created_by_name}</td></tr>)}</tbody></table>
        : <Empty action={start}>{t('Nobody has counted yet. Start a count, write down what is on the shelf, and the manager checks the differences.')}</Empty>}{list.pager}</Panel>}
      {starting && <FormDialog title={t('Start a count')} submit={t('Start')} onClose={() => setStarting(false)} onSubmit={async () => { const { id } = await send('POST', '/counts', { category }); navigate(`/counts/${id}`); }}>
        <Field label={t('What to count')} hint={t('The weekly or monthly count is always the whole stock')}><Select value={category} empty={t('Whole stock')} options={MATERIAL_CATEGORIES} onChange={setCategory} /></Field></FormDialog>}
    </Page>
  );
}

export function CountPage({ id }: { id: number }) {
  const { data, error } = useApi(`/counts/${id}`);
  const back = <Link to="/counts">{t('Stock counts')}</Link>;
  if (!data) return <Page title={t('Stock count')} back={back}><Loading error={error} /></Page>;
  return data.count.status === 'open' && may('stock.count') ? <CountForm key={data.count.updated_at} count={data.count} lines={data.lines} back={back} /> : <CountResult count={data.count} lines={data.lines} back={back} />;
}

function CountForm({ count, lines, back }: { count: Row; lines: Row[]; back: React.ReactNode }) {
  const [rows, setRows] = useState<Row[]>(() => lines.map((line) => ({ ...line, damaged: line.damaged || null })));
  const [note, setNote] = useState(count.note as string);
  const [error, setError] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const fields = useRef<HTMLDivElement>(null);
  const unsaved = useUnsaved({ rows, note });
  const set = (id: number, change: Row) => setRows((old) => old.map((row) => (row.id === id ? { ...row, ...change } : row)));
  const done = rows.filter((row) => row.counted != null).length;
  async function save(submit: boolean) {
    setError('');
    if (submit && !checkFields(fields.current)) return;
    try {
      await send('PUT', `/counts/${count.id}`, { updated_at: count.updated_at, note, submit, lines: rows.map(({ id, counted, damaged, note: text, at }) => ({ id, counted, damaged: damaged ?? 0, note: text, ...(at ? { ago: Date.now() - at } : {}) })) });
      unsaved.saved();
      toast(submit ? t('Sent. The manager checks the differences.') : t('Saved. You can go on later.'));
    } catch (problem) { setError((problem as Error).message); window.scrollTo(0, 0); }
  }
  return (
    <Page title={count.number} back={back} actions={<><ActionButton icon={Save} run={() => save(false)}>{t('Save for later')}</ActionButton><ActionButton kind="primary" icon={Send} run={() => save(true)}>{t('Finish the count')}</ActionButton></>}>
      {error && <div className="notice bad" role="alert">{error}</div>}
      {count.decision_note && <div className="notice bad"><strong>{t('Count again')}:</strong> {count.decision_note}</div>}
      <p className="muted" style={{ marginBottom: 12 }}>{t('Write what you can use, and what is damaged beside it. Enter 0 when there is none.')} <strong>{t('{a} of {b}', { a: done, b: rows.length })}</strong></p>
      <div className="stack" ref={fields}>
        {[...new Set(rows.map((row) => row.category as string))].map((category) => (
          <Panel key={category} title={t(category)}><div className="count-list">{rows.filter((row) => row.category === category).map((row) => (
            <div className="count-row" key={row.id}><div><strong>{row.name}</strong><span className="sub">{[row.location, t('Counted in')  + ' ' + t(row.unit)].filter(Boolean).join(' · ')}</span></div>
              <Field label={t('Good')}><NumberInput required aria-label={t('Good, {name}', { name: row.name })} value={row.counted} onChange={(counted) => set(row.id, { counted, at: Date.now() })} /></Field>
              <Field label={t('Damaged')}><NumberInput placeholder="0" aria-label={t('Damaged, {name}', { name: row.name })} value={row.damaged} onChange={(damaged) => set(row.id, { damaged, at: Date.now() })} /></Field>
              {row.damaged > 0 && <Field className="count-note" label={t('What happened')}><input required value={row.note} onChange={(event) => set(row.id, { note: event.target.value })} /></Field>}</div>))}</div></Panel>
        ))}
        <Panel><div className="panel-body stack"><Field label={t('Note')}><textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} /></Field>
          <div><Button kind="quiet" onClick={() => setCancelling(true)}>{t('Cancel this count')}</Button></div></div></Panel>
      </div>
      {cancelling && <ReasonDialog title={t('Cancel this count')} submit={t('Cancel this count')} note={t('The reason stays in the activity history.')} onClose={() => setCancelling(false)} onSubmit={async (reason) => { await send('POST', `/counts/${count.id}/cancel`, { reason }); unsaved.saved(); navigate('/counts', true); }} />}
    </Page>
  );
}

function CountResult({ count, lines, back }: { count: Row; lines: Row[]; back: React.ReactNode }) {
  const [returning, setReturning] = useState(false);
  const user = session().user!;
  // While it is still being counted there is nothing to compare.
  const manage = may('costs') && count.status !== 'open';
  const waits = count.status === 'submitted';
  const own = count.submitted_by === user.id && user.role !== 'owner';
  const decide = may('counts.accept') && waits && !own;
  const changed = lines.filter((line) => line.difference || line.damaged);
  const loss = changed.reduce((sum, line) => sum + (line.loss ?? 0), 0);
  return (
    <Page title={count.number} back={back} actions={decide && <><Button onClick={() => setReturning(true)}>{t('Count again')}</Button><ActionButton kind="primary" icon={Check} run={async () => { await send('POST', `/counts/${count.id}/decide`, { approved: true }); toast(t('Stock updated')); }}>{t('Accept and correct the stock')}</ActionButton></>}>
      <div className="toolbar"><CountTag status={count.status} /><span className="muted">{count.category ? t(count.category) : t('Whole stock')}</span>{count.submitted_at && <span className="muted">{t('Counted by {name}, {date}', { name: count.submitted_by_name, date: formatTime(count.submitted_at, lang()) })}</span>}{count.decided_by_name && <span className="muted">{t('Accepted by {name}', { name: count.decided_by_name })}</span>}</div>
      {waits && !decide && <div className="notice">{own ? t('Somebody else checks a count you made') : t('The manager or the admin checks the differences. The stock changes after that.')}</div>}
      {count.status === 'cancelled' && count.decision_note && <div className="notice"><strong>{t('Reason')}:</strong> {count.decision_note}</div>}
      {count.note && <p className="prose" style={{ marginBottom: 12 }}>{count.note}</p>}
      {manage && count.status !== 'cancelled' && <Panel title={t('What differs')} side={may('costs') && changed.length > 0 && <span className="num">{loss > 0 ? t('Loss: {amount} birr', { amount: money(loss) }) : t('Gain: {amount} birr', { amount: money(-loss) })}</span>}>{changed.length ? <table className="table stackable"><thead><tr><th>{t('Material')}</th><th className="num">{t('System')}</th><th className="num">{t('Good')}</th><th className="num">{t('Damaged')}</th><th className="num">{t('Difference')}</th></tr></thead><tbody>
        {changed.map((line) => <tr key={line.id}><td><Link to={`/stock/${line.material_id}`}>{line.name}</Link><span className="sub">{line.note}</span></td><td data-label={t('System')} className="num">{quantity(line.system_qty)} {t(line.unit)}</td><td data-label={t('Good')} className="num">{quantity(line.counted)}</td><td data-label={t('Damaged')} className="num">{line.damaged ? <span className="bad-text">{quantity(line.damaged)}</span> : '—'}</td><td data-label={t('Difference')} className="num"><strong className={line.difference < 0 ? 'bad-text' : ''}>{line.difference > 0 ? '+' : ''}{quantity(line.difference)}</strong></td></tr>)}</tbody></table> : <Empty>{t('Everything matches the system')}</Empty>}</Panel>}
      {(!manage || count.status === 'cancelled') && <Panel title={t('Counted')}><table className="table"><thead><tr><th>{t('Material')}</th><th className="num">{t('Good')}</th><th className="num">{t('Damaged')}</th></tr></thead><tbody>{lines.map((line) => <tr key={line.id}><td>{line.name}<span className="sub">{line.note}</span></td><td className="num">{line.counted == null ? '—' : quantity(line.counted)} {t(line.unit)}</td><td className="num">{line.damaged ? quantity(line.damaged) : '—'}</td></tr>)}</tbody></table></Panel>}
      {returning && <ReasonDialog title={t('Ask for another count?')} submit={t('Count again')} note={t('{name} sees this and corrects the numbers.', { name: count.submitted_by_name })} onClose={() => setReturning(false)} onSubmit={(reason) => send('POST', `/counts/${count.id}/decide`, { approved: false, reason })} />}
    </Page>
  );
}
