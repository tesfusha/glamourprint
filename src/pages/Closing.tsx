import { useEffect, useRef, useState } from 'react';
import { Check, Download, Lock, Printer } from '../icons.ts';
import { addDays, formatDate, money, periodStart, quantity, STAGE_LABEL, todayInAddis, type Stage } from '../../shared/domain.ts';
import { lang, t } from '../i18n.ts';
import { downloadCsv, Link, navigate, send, toast, useApi, useLocation, useUnsaved, type Row } from '../lib.tsx';
import { ActionButton, Button, checkFields, DateInput, Empty, Field, Loading, MoneyInput, Page, Panel, ReasonDialog, Tag, Few } from '../ui.tsx';

const signed = (santim: number) => `${santim > 0 ? '+' : santim < 0 ? '−' : ''}${money(Math.abs(santim))}`;
const Difference = ({ value }: { value: number }) => (value ? <strong className="bad-text">{signed(value)}</strong> : <span className="muted">{t('None')}</span>);

/** The end of the day: what the records say, beside what was counted. */
export function ClosingPage() {
  const { query } = useLocation();
  const asked = query.get('day');
  const { data, error } = useApi(`/closings${asked ? `?day=${asked}` : ''}`);
  if (!data) return <Page title={t('Day closing')}><Loading error={error} /></Page>;
  const { day, today, closing, waiting, rows } = data;
  // Each week adds up its own days.
  const weeks = [...new Set<string>(rows.map((row: Row) => periodStart(row.day, 'week')))].map((week) => ({ week, rows: rows.filter((row: Row) => periodStart(row.day, 'week') === week) as Row[] }));
  const sum = (list: Row[], key: string) => list.reduce((total, row) => total + row.lines.reduce((part: number, line: Row) => part + line[key], 0), 0);
  return (
    <Page title={t('Day closing')} actions={<Button icon={Download} disabled={!rows.length} onClick={() => downloadCsv('day-closings', ['Day', 'Method', 'At the start', 'In', 'Out', 'Expected', 'Counted', 'Difference', 'Reason', 'Taken to the bank', 'Closed by'], rows.flatMap((row: Row) => row.lines.map((line: Row) => [row.day, line.method, line.opening / 100, line.in / 100, line.out / 100, line.expected / 100, line.counted / 100, line.difference / 100, line.reason, line.banked / 100, row.user_name])))}>{t('Export')}</Button>}>
      <div className="toolbar"><label className="check">{t('Day')} <DateInput value={day} max={today} aria-label={t('Day')} onChange={(value) => { if (value) navigate(`/closing?day=${value}`); }} /></label>
        <span className="muted">{t('Count the cash, open the bank and wallet statements, and compare them with what was recorded.')}</span></div>
      <div className="stack">
        {waiting.length > 0 && !closing && !data.blocked && <Panel title={t('Confirm these payments first')}><Few rows={waiting as Row[]}>{(shown) => <ul className="rows">{shown.map((row) => <li key={row.id}><div><Link to={`/payments/${row.id}`}>{row.number}</Link><span className="sub">{row.customer_name} · {t(row.method)}</span></div><div className="side actions"><span className="num">{money(row.amount)}</span><ActionButton icon={Check} run={async () => { await send('POST', `/payments/${row.id}/confirm`); toast(t('Payment confirmed')); }}>{t('It arrived')}</ActionButton></div></li>)}</ul>}</Few></Panel>}
        {closing ? <Closed closing={closing} redo={data.can_redo} /> : data.blocked ? <div className="notice">{t('A later day is already closed. Money written down late for this day is counted in the next closing.')}</div>
          : <CloseForm key={day} data={data} ready={!waiting.length} />}
        <Panel title={t('Closed days')}>{rows.length ? <table className="table stackable"><thead><tr><th>{t('Day')}</th><th className="num">{t('In')}</th><th className="num">{t('Out')}</th><th className="num">{t('Difference')}</th></tr></thead>
          {weeks.map(({ week, rows: list }) => <tbody key={week}>
            <tr className="week"><td><strong>{t('Week of {date}', { date: formatDate(week, lang()) })}</strong></td><td data-label={t('In')} className="num"><strong>{money(sum(list, 'in'))}</strong></td><td data-label={t('Out')} className="num"><strong>{money(sum(list, 'out'))}</strong></td><td data-label={t('Difference')} className="num"><Difference value={list.reduce((total, row) => total + row.difference, 0)} /></td></tr>
            {list.map((row) => <tr key={row.id}><td><Link to={`/closing?day=${row.day}`}>{formatDate(row.day, lang())}</Link><span className="sub">{row.user_name}</span></td><td data-label={t('In')} className="num">{money(sum([row], 'in'))}</td><td data-label={t('Out')} className="num">{money(sum([row], 'out'))}</td><td data-label={t('Difference')} className="num"><Difference value={row.difference} /></td></tr>)}</tbody>)}</table>
          : <Empty>{t('No day has been closed yet')}</Empty>}</Panel>
      </div>
    </Page>
  );
}

function CloseForm({ data, ready }: { data: Row; ready: boolean }) {
  const [opening, setOpening] = useState<number | null>(data.first ? null : data.opening);
  const [answers, setAnswers] = useState<Record<string, { counted: number | null; out: number | null; reason: string }>>({});
  const [banked, setBanked] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const fields = useRef<HTMLDivElement>(null);
  const unsaved = useUnsaved({ opening, answers, banked, note });
  const answer = (method: string) => answers[method] ?? { counted: null, out: null, reason: '' };
  const set = (method: string, change: Partial<{ counted: number | null; out: number | null; reason: string }>) => setAnswers((old) => ({ ...old, [method]: { ...(old[method] ?? { counted: null, out: null, reason: '' }), ...change } }));
  /** The drawer is one number. A statement shows what came in and what went out. */
  const found = (method: string) => { const { counted, out } = answer(method); return method === 'Cash' ? counted : counted === null || out === null ? null : counted - out; };
  const lines: Row[] = data.lines.map((line: Row) => ({ ...line, ...(data.first && line.method === 'Cash' ? { opening: opening ?? 0, expected: line.expected + (opening ?? 0) } : {}) }));
  async function close() {
    setError('');
    if (!checkFields(fields.current)) return;
    try {
      await send('POST', '/closings', { day: data.day, opening: opening ?? 0, note, lines: lines.map((line) => ({ method: line.method, reason: answer(line.method).reason, counted: found(line.method), ...(line.method === 'Cash' ? { banked: banked ?? 0 } : {}) })) });
      unsaved.saved();
      toast(t('The day is closed'));
    } catch (problem) { setError((problem as Error).message); window.scrollTo(0, 0); }
  }
  return (
    <div className="stack" ref={fields}>
      {error && <div className="notice bad" role="alert">{error}</div>}
      <Panel title={formatDate(data.day, lang())}><div className="panel-body stack">
        {data.first && <Field label={t('Cash in the drawer before these records (birr)')} hint={t('Asked only once. After this, each day starts with what the day before left.')}><MoneyInput required value={opening} onChange={setOpening} /></Field>}
        {lines.map((line) => {
          const { counted, out, reason } = answer(line.method);
          const result = found(line.method);
          const difference = result === null ? null : result - line.expected;
          const cash = line.method === 'Cash';
          const verdict = difference !== null && <span className="hint">{difference ? <>{t('Difference')}: <Difference value={difference} /></> : t('It matches')}</span>;
          return (
            <section className="close-line" key={line.method} aria-label={t(line.method)}>
              <h3>{t(line.method)}</h3>
              <dl>{line.method === 'Cash' && <div><dt>{t('At the start')}</dt><dd>{money(line.opening)}</dd></div>}<div><dt>{t('In')}</dt><dd>{money(line.in)}</dd></div><div><dt>{t('Out')}</dt><dd>{money(line.out)}</dd></div>{line.moved > 0 && <div><dt>{t('Cash brought to the bank')}</dt><dd>{money(line.moved)}</dd></div>}<div><dt>{t('Should be')}</dt><dd><strong>{money(line.expected)}</strong></dd></div></dl>
              {cash ? <Field label={t('Cash counted in the drawer (birr)')} after={verdict}><MoneyInput required value={counted} onChange={(value) => set(line.method, { counted: value })} /></Field>
                : <div className="fields"><Field label={line.method === 'Withholding tax' ? t('On the certificates you received (birr)') : t('Came in on the statement (birr)')} after={verdict}><MoneyInput required value={counted} onChange={(value) => set(line.method, { counted: value })} /></Field><Field label={line.method === 'Withholding tax' ? t('On the certificates you gave (birr)') : t('Went out on the statement (birr)')}><MoneyInput required value={out} onChange={(value) => set(line.method, { out: value })} /></Field></div>}
              {line.method === 'Cash' && <Field label={t('Taken to the bank after counting (birr)')} hint={t('Tomorrow starts with the rest')}><MoneyInput placeholder="0.00" value={banked} onChange={setBanked} /></Field>}
              {Boolean(difference) && <Field label={t('Reason for the difference')}><input required value={reason} onChange={(event) => set(line.method, { reason: event.target.value })} /></Field>}
            </section>
          );
        })}
        <Field label={t('Note')}><input value={note} onChange={(event) => setNote(event.target.value)} /></Field>
        {!ready && <p className="hint">{t('The day can be closed once every payment is confirmed or voided.')}</p>}
        <div><ActionButton kind="primary" icon={Lock} disabled={!ready} run={close}>{t('Close the day')}</ActionButton></div>
      </div></Panel>
    </div>
  );
}
function Closed({ closing, redo }: { closing: Row; redo: boolean }) {
  const [asking, setAsking] = useState(false);
  return (
    <Panel title={t('{day} is closed', { day: formatDate(closing.day, lang()) })} side={redo && <Button kind="quiet" onClick={() => setAsking(true)}>{t('Correct this closing')}</Button>}>
      <table className="table stackable"><thead><tr><th>{t('Method')}</th><th className="num">{t('Should be')}</th><th className="num">{t('Counted')}</th><th className="num">{t('Difference')}</th></tr></thead><tbody>
        {closing.lines.map((line: Row) => <tr key={line.method}><td>{t(line.method)}<span className="sub">{[line.reason, line.banked ? t('{amount} birr taken to the bank', { amount: money(line.banked) }) : ''].filter(Boolean).join(' · ')}</span></td><td data-label={t('Should be')} className="num">{money(line.expected)}</td><td data-label={t('Counted')} className="num">{money(line.counted)}</td><td data-label={t('Difference')} className="num"><Difference value={line.difference} /></td></tr>)}</tbody></table>
      <p className="panel-note">{t('Closed by {name}', { name: closing.user_name })}{closing.note && `. ${closing.note}`}</p>
      {asking && <ReasonDialog title={t('Correct this closing')} submit={t('Open the day again')} note={t('The reason stays in the activity history.')} onClose={() => setAsking(false)} onSubmit={async (reason) => { await send('POST', `/closings/${closing.id}/redo`, { reason }); toast(t('Count again and close it')); }} />}
    </Panel>
  );
}

/** Everything that happened on one day, to read in a minute or print. */
export function DayPage() {
  const { query } = useLocation();
  const today = todayInAddis();
  const day = query.get('day') || today;
  const { data, error } = useApi(`/day?day=${day}`);
  useEffect(() => { document.title = `${t('Daily report')} ${day}`; }, [day]);
  const go = (next: string) => navigate(`/day?day=${next}`);
  const total = (rows: Row[], key = 'amount') => rows.reduce((sum, row) => sum + row[key], 0);
  const bar = <div className="toolbar day-bar no-print"><Button onClick={() => go(addDays(day, -1))}>{t('Day before')}</Button><DateInput value={day} max={today} aria-label={t('Day')} onChange={(value) => value && go(value)} /><Button disabled={day >= today} onClick={() => go(addDays(day, 1))}>{t('Day after')}</Button></div>;
  if (!data) return <Page title={t('Daily report')}>{bar}<Loading error={error} /></Page>;
  const buys = data.expenses.filter((row: Row) => !row.purchase_id);
  const waste = total(data.material.map((row: Row) => ({ amount: row.used + row.wasted ? (row.cost * row.wasted) / (row.used + row.wasted) : 0 })));
  return (
    <Page title={`${t('Daily report')}, ${formatDate(day, lang())}`} actions={<Button icon={Printer} onClick={() => window.print()}>{t('Print or save PDF')}</Button>}>
      {bar}
      <div className="stack">
        <dl className="figures" style={{ margin: 0 }}><div><dt>{t('Received')}</dt><dd>{money(total(data.received))}</dd></div><div><dt>{t('Spent')}</dt><dd>{money(total(data.expenses))}</dd></div><div><dt>{t('New jobs')}</dt><dd>{data.opened.length} <small>{money(total(data.opened, 'total'))}</small></dd></div><div><dt>{t('Delivered')}</dt><dd>{data.delivered.length}</dd></div><div><dt>{t('Wasted material')}</dt><dd>{money(Math.round(waste))}</dd></div></dl>
        {data.closing ? <div className={data.closing.difference ? 'notice bad' : 'notice'}>{t('Closed by {name}', { name: data.closing.user_name })}. {data.closing.difference ? t('Difference: {n}', { n: signed(data.closing.difference) }) : t('It matches')}</div>
          : <div className="notice">{t('The money of this day is not checked yet.')} <Link to={`/closing?day=${day}`}>{t('Day closing')}</Link></div>}
        <div className="columns even">
          <Panel title={t('Sales')}><ul className="rows">{([['New opportunities', data.opportunities], ['Proformas sent', data.proformas.sent], ['Proformas accepted', data.proformas.accepted], ['Proformas declined', data.proformas.declined]] as [string, number][]).map(([label, value]) => <li key={label}><span>{t(label)}</span><strong className="num">{value}</strong></li>)}</ul></Panel>
          <Panel title={t('Work moved to')}><Few rows={data.moved as Row[]}>{(shown) => <ul className="rows">{shown.map((row) => <li key={row.stage}><span>{t(STAGE_LABEL[row.stage as Stage])}</span><strong className="num">{row.n}</strong></li>)}</ul>}</Few></Panel>
        </div>
        <div className="columns even">
          <Panel title={t('New jobs')}>{data.opened.length ? <Few rows={data.opened as Row[]}>{(shown) => <ul className="rows">{shown.map((row) => <li key={row.id}><div><Link to={`/jobs/${row.id}`}>{row.title}</Link><span className="sub">{row.customer_name} · {row.number}</span></div><span className="side num">{money(row.total)}</span></li>)}</ul>}</Few> : <Empty>{t('Nothing on this day')}</Empty>}</Panel>
          <Panel title={t('Delivered')}>{data.delivered.length ? <Few rows={data.delivered as Row[]}>{(shown) => <ul className="rows">{shown.map((row) => <li key={row.id}><div><Link to={`/jobs/${row.id}`}>{row.title}</Link><span className="sub">{row.customer_name} · {row.number}</span></div><span className="side num">{row.balance ? <span className="bad-text">{t('Owes {amount}', { amount: money(row.balance) })}</span> : t('Paid')}</span></li>)}</ul>}</Few> : <Empty>{t('Nothing on this day')}</Empty>}</Panel>
        </div>
        <div className="columns even">
          <Panel title={t('Received by method')}>{data.received.length ? <Few rows={data.received as Row[]}>{(shown) => <ul className="rows">{shown.map((row) => <li key={row.name}><div>{t(row.name)}{row.waiting > 0 && <span className="sub">{t('{n} not confirmed yet', { n: row.waiting })}</span>}</div><strong className="num">{money(row.amount)}</strong></li>)}</ul>}</Few> : <Empty>{t('Nothing on this day')}</Empty>}</Panel>
          <Panel title={t('Expenses')}>{data.expenses.length ? <Few rows={data.expenses as Row[]}>{(shown) => <ul className="rows">{shown.map((row) => <li key={row.id}><div>{row.description}<span className="sub">{[t(row.category), t(row.method), !row.purchase_id && row.with_vat === 1 ? t('VAT {amount}', { amount: money(row.vat) }) : !row.purchase_id && row.with_vat === 0 ? t('Without VAT') : ''].filter(Boolean).join(' · ')}</span></div><span className="side num">{money(row.amount)}</span></li>)}</ul>}</Few> : <Empty>{t('Nothing on this day')}</Empty>}</Panel>
        </div>
        <Panel title={t('Bought from suppliers')}>{data.purchases.length ? <table className="table stackable"><thead><tr><th>{t('Purchase')}</th><th>{t('VAT')}</th><th className="num">{t('Total')}</th></tr></thead><tbody>{data.purchases.map((row: Row) => <tr key={row.id}><td><Link to={`/purchases/${row.id}`}>{row.supplier_name}</Link><span className="sub">{row.number}</span></td><td><VatTag row={row} /></td><td className="num">{money(row.total)}</td></tr>)}</tbody></table> : <Empty>{t('Nothing on this day')}</Empty>}
          {(data.purchases.length > 0 || buys.length > 0) && <p className="panel-note">{t('VAT paid on this day: {amount} birr', { amount: money(total(data.purchases, 'vat') + total(buys, 'vat')) })}</p>}</Panel>
        <div className="columns even">
          <Panel title={t('Material used')}>{data.material.length ? <Few rows={data.material as Row[]}>{(shown) => <ul className="rows">{shown.map((row) => <li key={row.id}><div><Link to={`/stock/${row.id}`}>{row.name}</Link>{row.wasted > 0 && <span className="sub bad-text">{t('{n} wasted', { n: `${quantity(row.wasted)} ${t(row.unit)}` })}</span>}</div><div className="side num">{quantity(row.used)} {t(row.unit)}<span className="sub">{money(row.cost)}</span></div></li>)}</ul>}</Few> : <Empty>{t('Nothing on this day')}</Empty>}</Panel>
          <Panel title={t('Reprints and extra material')}>{data.reprints.length ? <Few rows={data.reprints as Row[]}>{(shown) => <ul className="rows">{shown.map((row) => <li key={row.id}><div><Link to={`/jobs/${row.job_id}`}>{row.number}</Link><span className="sub">{row.kind === 'reprint' ? t('Reprint') : t('Extra material')} · {row.reason} · {row.user_name}</span></div><span className="side num">{quantity(row.qty)} {t(row.unit)}</span></li>)}</ul>}</Few> : <Empty>{t('Nothing on this day')}</Empty>}</Panel>
        </div>
      </div>
    </Page>
  );
}
/** Whether a purchase came with VAT, and whether its receipt is on file. */
export const VatTag = ({ row }: { row: Row }) => (!row.vat_rate ? <Tag>{t('Without VAT')}</Tag> : row.invoice_no ? <Tag color="lime">{t('With VAT')}</Tag> : <Tag color="yellow">{t('VAT receipt missing')}</Tag>);
