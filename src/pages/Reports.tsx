import { useState } from 'react';
import { Download } from '../icons.ts';
import { addDays, money, quantity, todayInAddis } from '../../shared/domain.ts';
import { lang, t } from '../i18n.ts';
import { downloadCsv, Link, useApi, type Row } from '../lib.tsx';
import { Button, DateInput, Empty, Loading, Page, Panel, Tabs } from '../ui.tsx';

const compact = (santim: number) => { const birr = santim / 100; return birr >= 1e6 ? `${+(birr / 1e6).toFixed(1)}M` : birr >= 1000 ? `${+(birr / 1000).toFixed(1)}K` : String(Math.round(birr)); };
const monthName = (day: string, month: 'short' | 'long') => new Intl.DateTimeFormat(lang() === 'am' ? 'am-ET-u-ca-gregory' : 'en-GB', { month, ...(month === 'long' ? { year: 'numeric' } : {}), timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));
function niceTop(value: number) { const base = 10 ** Math.floor(Math.log10(Math.max(value, 1))); return [1, 2, 2.5, 4, 5, 10].map((step) => step * base).find((step) => step >= value) ?? value; }

// Gold and blue pass the colour-blind separation check, with their own steps for dark mode.
const IN = 'var(--chart-in)';
const OUT = 'var(--chart-out)';
function MonthChart({ months }: { months: Row[] }) {
  const [active, setActive] = useState(months.length - 1);
  const [table, setTable] = useState(false);
  const W = innerWidth < 560 ? 340 : 720, H = 236, // narrower on a phone, so the labels keep their size
    left = 48, bottom = 26, top = 12;
  const max = niceTop(Math.max(...months.flatMap((row) => [row.collected, row.spent]), 100));
  const y = (value: number) => top + (H - top - bottom) * (1 - Math.max(value, 0) / max);
  const band = (W - left) / months.length;
  const bar = (x: number, value: number, fill: string) => { const h = y(0) - y(value); const r = Math.min(4, h); return h > 0 && <path d={`M${x} ${y(0)}V${y(value) + r}q0 ${-r} ${r} ${-r}h${22 - 2 * r}q${r} 0 ${r} ${r}V${y(0)}z`} fill={fill} />; };
  const row = months[active];
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((part) => part * max);
  return (
    <Panel title={t('Money in and out, last six months')} side={<Button kind="quiet" onClick={() => setTable(!table)}>{table ? t('Show chart') : t('Show table')}</Button>}>
      {table ? <table className="table"><thead><tr><th>{t('Month')}</th><th className="num">{t('Received')}</th><th className="num">{t('Spent')}</th><th className="num">{t('Difference')}</th></tr></thead><tbody>{months.map((item) => <tr key={item.month}><td>{monthName(item.month, 'long')}</td><td className="num">{money(item.collected)}</td><td className="num">{money(item.spent)}</td><td className="num">{money(item.collected - item.spent)}</td></tr>)}</tbody></table> : (
        <div className="chart"><div className="legend"><span style={{ '--key': IN } as React.CSSProperties}>{t('Received')}</span><span style={{ '--key': OUT } as React.CSSProperties}>{t('Spent')}</span></div>
          <svg viewBox={`0 0 ${W} ${H}`} role="group" aria-label={t('Money in and out, last six months')}>
            {ticks.map((tick) => <g key={tick}><line className="grid" x1={left} x2={W} y1={y(tick)} y2={y(tick)} /><text x={left - 8} y={y(tick) + 4} textAnchor="end">{compact(tick)}</text></g>)}
            {months.map((item, index) => { const x = left + band * index + band / 2; return <g key={item.month}>{bar(x - 23, item.collected, IN)}{bar(x + 1, item.spent, OUT)}<text x={x} y={H - 6} textAnchor="middle">{monthName(item.month, 'short')}</text>
              <rect className="hit" x={left + band * index} y={0} width={band} height={H} tabIndex={0} role="img" aria-label={`${monthName(item.month, 'long')}: ${t('Received')} ${money(item.collected)}, ${t('Spent')} ${money(item.spent)}`} onMouseEnter={() => setActive(index)} onFocus={() => setActive(index)} onClick={() => setActive(index)} /></g>; })}
          </svg>
          <p className="tip"><strong>{monthName(row.month, 'long')}</strong>: {t('Received')} {money(row.collected)}, {t('Spent').toLowerCase()} {money(row.spent)}, {t('Difference').toLowerCase()} {money(row.collected - row.spent)}</p></div>
      )}
    </Panel>
  );
}
function Bars({ title, rows, detail, link }: { title: string; rows: Row[]; detail?: (row: Row) => string; link?: (row: Row) => string }) {
  const max = Math.max(...rows.map((row) => row.amount), 1);
  return (
    <Panel title={title}>{rows.length ? <ul className="bars">{rows.map((row) => <li key={row.name}><div className="top"><span>{link ? <Link to={link(row)}>{row.name}</Link> : t(row.name)}{detail && <span className="muted"> · {detail(row)}</span>}</span><span className="num">{money(row.amount)}</span></div><div className="track" aria-hidden><i style={{ width: `${Math.max(0, row.amount / max) * 100}%` }} /></div></li>)}</ul> : <Empty>{t('Nothing in this period')}</Empty>}</Panel>
  );
}

export function ReportsPage() {
  const today = todayInAddis();
  const month = `${today.slice(0, 7)}-01`;
  const lastMonthEnd = addDays(month, -1);
  const presets: Record<string, [string, string]> = { month: [month, today], last: [`${lastMonthEnd.slice(0, 7)}-01`, lastMonthEnd], quarter: [addDays(today, -89), today], year: [`${today.slice(0, 4)}-01-01`, today] };
  const [preset, setPreset] = useState('month');
  const [[from, to], setRange] = useState(presets.month);
  const { data, error } = useApi(from && to ? `/reports?from=${from}&to=${to}` : null);
  const jobs = (row: Row) => (row.jobs === 1 ? t('1 job') : t('{n} jobs', { n: row.jobs }));
  const percent = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : '—');
  const facts: [string, string, string?][] = data ? [
    [t('Work booked, before VAT'), money(data.booked.net), jobs(data.booked)],
    [t('VAT on that work'), money(data.booked.vat), t('Compare with your fiscal receipts')],
    [t('Bought from suppliers, before VAT'), money(data.purchased.net), data.purchased.orders === 1 ? t('1 purchase') : t('{n} purchases', { n: data.purchased.orders })],
    [t('VAT on those purchases'), money(data.purchased.vat)],
    [t('VAT on other expenses'), money(data.expense_vat)],
    [t('VAT left to pay'), money(data.booked.vat - data.purchased.vat - data.expense_vat), t('VAT on sales minus VAT you paid. Check it with your accountant.')],
    [t('Bought without VAT'), money(data.no_vat)],
    [t('Material used, at cost'), money(data.material_cost)],
    [t('Proformas accepted'), percent(data.proformas.accepted, data.proformas.issued), t('{a} of {b}', { a: data.proformas.accepted, b: data.proformas.issued })],
    [t('Delivered on time'), percent(data.delivered.on_time, data.delivered.jobs), t('{a} of {b}', { a: data.delivered.on_time, b: data.delivered.jobs })],
  ] : [];
  return (
    <Page title={t('Reports')} actions={<Button icon={Download} disabled={!data} onClick={() => downloadCsv(`report-${from}-${to}`, ['Section', 'Name', 'Birr'], [['Totals', 'Received', data!.collected / 100], ['Totals', 'Spent', data!.spent / 100], ['Totals', 'Booked before VAT', data!.booked.net / 100], ['Totals', 'VAT', data!.booked.vat / 100], ['Totals', 'Bought before VAT', data!.purchased.net / 100], ['Totals', 'VAT on purchases', data!.purchased.vat / 100], ['Totals', 'Owed to suppliers', data!.to_suppliers / 100], ['Totals', 'Material cost', data!.material_cost / 100], ...(['by_method', 'by_expense', 'by_service', 'by_customer', 'by_material', 'by_supplier'] as const).flatMap((key) => data![key].map((row: Row) => [key.slice(3), row.name, row.amount / 100]))])}>{t('Export')}</Button>}>
      <div className="toolbar"><Tabs label={t('Period')} value={preset} options={[['month', t('This month')], ['last', t('Last month')], ['quarter', t('90 days')], ['year', t('This year')]]} onChange={(key) => { setPreset(key); setRange(presets[key]); }} />
        <label className="check">{t('From')} <DateInput value={from} max={to} aria-label={t('From')} onChange={(value) => { if (value) { setPreset(''); setRange([value, to]); } }} /></label><label className="check">{t('To')} <DateInput value={to} min={from} aria-label={t('To')} onChange={(value) => { if (value) { setPreset(''); setRange([from, value]); } }} /></label></div>
      {!data ? <Loading error={error} /> : <div className="stack">
        <dl className="figures" style={{ margin: 0 }}><div><dt>{t('Received')}</dt><dd>{money(data.collected)}</dd></div><div><dt>{t('Spent')}</dt><dd>{money(data.spent)}</dd></div><div><dt>{t('Difference')}</dt><dd>{money(data.collected - data.spent)}</dd></div><div><dt>{t('Customers owe us')}</dt><dd><Link to="/money/unpaid">{money(data.unpaid)}</Link></dd></div><div><dt>{t('We owe suppliers')}</dt><dd><Link to="/purchases">{money(data.to_suppliers)}</Link></dd></div></dl>
        <div className="columns"><MonthChart months={data.months} /><Panel title={t('In this period')}><ul className="rows">{facts.map(([label, value, note]) => <li key={label}><div>{label}{note && <span className="sub">{note}</span>}</div><strong className="num">{value}</strong></li>)}</ul></Panel></div>
        <div className="columns even"><Bars title={t('Best-selling work, before VAT')} rows={data.by_service} detail={jobs} /><Bars title={t('Biggest customers')} rows={data.by_customer} detail={jobs} link={(row) => `/customers/${row.id}`} /></div>
        <div className="columns even"><Bars title={t('Received by method')} rows={data.by_method} /><Bars title={t('Spent on')} rows={data.by_expense} /></div>
        <div className="columns even"><Bars title={t('Material used')} rows={data.by_material} detail={(row) => `${quantity(row.used)} ${t(row.unit)}`} /><Bars title={t('Biggest suppliers')} rows={data.by_supplier} detail={(row) => (row.orders === 1 ? t('1 purchase') : t('{n} purchases', { n: row.orders }))} link={(row) => `/suppliers/${row.id}`} /></div>
      </div>}
    </Page>
  );
}
