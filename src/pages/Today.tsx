import { useState } from 'react';
import { Bell, CheckCircle2, Circle, Phone, Telegram } from '../icons.ts';
import { daysBetween, ethiopianDate, formatDate, money, OPEN_STAGES, quantity, ROLES, STAGE_LABEL, todayInAddis } from '../../shared/domain.ts';
import { lang, t } from '../i18n.ts';
import { Link, may, send, session, toast, useApi, type Row } from '../lib.tsx';
import { ActionButton, ColourBar, Empty, Loading, Page, Panel, ProformaTag, PurchaseTag, Tag, Urgent, Few, useFew } from '../ui.tsx';
import { NoticeRow } from './Notifications.tsx';
import { PracticeButton } from '../practice.tsx';

function greetingFor(name: string): string {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: 'Africa/Addis_Ababa' }).format(new Date()));
  if (hour >= 5 && hour < 12) return t('Good morning, {name}', { name });
  if (hour >= 12 && hour < 18) return t('Good afternoon, {name}', { name });
  if (hour >= 18 && hour < 22) return t('Good evening, {name}', { name });
  return t('Welcome back, {name}', { name });
}

function NewsFeed() {
  const { data } = useApi('/notifications?show=me');
  const rows: Row[] = data?.rows ?? [];
  const { shown, more } = useFew(rows);
  const unread = Number(data?.direct ?? 0);
  if (!data) return null;
  return (
    <Panel
      className="feed-panel"
      title={<span className="feed-title"><Bell size={18} aria-hidden /> {t('Latest updates')}{unread > 0 && <span className="badge">{unread > 99 ? '99+' : unread}</span>}</span>}
      side={<Link to="/notifications" className="small">{t('See all')}</Link>}
    >
      {shown.length ? (
        <>
          <ul className="rows feed-list">{shown.map((row) => <NoticeRow key={row.id} row={row} />)}</ul>
          {more}
        </>
      ) : (
        <Empty>{t('No updates yet.')}</Empty>
      )}
    </Panel>
  );
}

function TelegramCard({ data }: { data: Row }) {
  const rows: Row[] = data.rows ?? [];
  const unread = Number(data.unread ?? 0);
  const waiting = Number(data.waiting ?? 0);
  const unlinked = Number(data.unlinked ?? 0);
  const failed = Number(data.failed ?? 0);
  return (
    <Panel
      className="tg-card"
      title={<span className="feed-title"><Telegram size={18} aria-hidden /> {t('Telegram')}{unread > 0 && <span className="badge">{unread > 99 ? '99+' : unread}</span>}</span>}
      side={<Link to="/telegram" className="small">{t('Open Telegram')}</Link>}
    >
      <div className="tg-summary-chips">
        <Link to="/telegram?show=waiting" className={`tg-chip${waiting > 0 ? ' active' : ''}`}><span>{t('Waiting for an answer')}</span><strong className="num">{waiting}</strong></Link>
        <Link to="/telegram?show=unlinked" className={`tg-chip${unlinked > 0 ? ' warn' : ''}`}><span>{t('Unlinked')}</span><strong className="num">{unlinked}</strong></Link>
        {failed > 0 && <Link to="/telegram?show=failed" className="tg-chip bad"><span>{t('Failed')}</span><strong className="num">{failed}</strong></Link>}
      </div>
      {rows.length ? (
        <ul className="rows">{rows.map((chat) => (
          <li key={chat.id}>
            <div><Link to={`/telegram/${chat.id}`}>{chat.customer_name ?? chat.name}</Link><span className="sub">{chat.last_text}</span></div>
            <div className="side">{chat.unread > 0 ? <span className="badge" aria-label={t('{n} new', { n: chat.unread })}>{chat.unread}</span> : <Tag color="yellow">{t('Waiting for an answer')}</Tag>}</div>
          </li>
        ))}</ul>
      ) : (
        <Empty>{t('Every message has an answer')}</Empty>
      )}
    </Panel>
  );
}

export function Due({ day, done }: { day: string; done?: boolean }) {
  const left = daysBetween(todayInAddis(), day);
  if (done) return <span className="due">{formatDate(day, lang())}</span>;
  const text = left < -1 ? t('{n} days late', { n: -left }) : left === -1 ? t('1 day late') : left === 0 ? t('Due today') : left === 1 ? t('Due tomorrow') : formatDate(day, lang());
  return <span className={`due ${left < 0 ? 'late' : left <= 1 ? 'soon' : ''}`} title={formatDate(day, lang())}>{text}</span>;
}
function JobRows({ rows }: { rows: Row[] }) {
  return (
    <Few rows={rows as Row[]}>{(shown) => <ul className="rows">{shown.map((job) => (
      <li key={job.id}><div><Link to={`/jobs/${job.id}`}>{job.title}</Link> {job.urgent ? <Urgent /> : null}<span className="sub">{job.customer_name} · {job.number}</span></div>
        <div className="side"><Due day={job.due_date} /><span className="sub"><ColourBar stage={job.stage} /></span></div></li>
    ))}</ul>}</Few>
  );
}

// What the person has to do, and the word on the button-like tag beside it.
const TODO: Record<string, string> = {
  mention: 'Read and answer', answer_telegram: 'Answer on Telegram', handover: 'Answer about the handover', collect_credit: 'Ask for the payment', credit_late: 'Credit not paid in time', fix_design: 'Change the design', ask_client: 'Show the design to the customer', price: 'Set the price', send_price: 'Send the saved price', tell_ready: 'Tell the customer it is ready', approve_proforma: 'Approve the prices', approve_purchase: 'Approve the purchase', quote: 'Send the proforma', fix_proforma: 'Prices sent back', fix_purchase: 'Purchase not approved', approve_job: 'Approve the prices', fix_job: 'Prices sent back', confirm_payment: 'Confirm the payment', approve_extra: 'Approve extra material', close_day: 'Close the day', check_count: 'Check the count', count_stock: 'Count the stock', count_late: 'The stock count is late', give_material: 'Write down what you gave',
};
const shortDay = (day: string) => new Intl.DateTimeFormat(lang() === 'am' ? 'am-ET-u-ca-gregory' : 'en-GB', { weekday: 'short', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));
const compactBirr = (santim: number) => {
  const birr = santim / 100;
  return birr >= 1e6 ? `${+(birr / 1e6).toFixed(1)}M` : birr >= 1000 ? `${+(birr / 1000).toFixed(1)}K` : String(Math.round(birr));
};
const niceMax = (value: number) => {
  const safe = Math.max(value, 1);
  const base = 10 ** Math.floor(Math.log10(safe));
  return [1, 2, 2.5, 4, 5, 10].map((step) => step * base).find((step) => step >= safe) ?? safe;
};

function StageDonut({ stages }: { stages: Record<string, Row> }) {
  const entries = OPEN_STAGES.map((stage) => ({ stage, count: Number(stages[stage]?.jobs ?? 0), late: Number(stages[stage]?.late ?? 0) }));
  const total = entries.reduce((sum, item) => sum + item.count, 0);
  const [picked, setPicked] = useState<string | null>(null);
  const radius = 52;
  const circ = 2 * Math.PI * radius;
  let offset = 0;
  const focused = entries.find((item) => item.stage === picked);
  return (
    <Panel title={t('Jobs by stage')} side={<Link to="/jobs" className="small">{t('All jobs')}</Link>} className="chart-panel">
      <div className="panel-body donut-wrap">
        <div className="donut-box">
          <svg viewBox="0 0 140 140" className="donut-svg" role="img" aria-label={t('Jobs by stage')}>
            <circle cx="70" cy="70" r={radius} fill="none" stroke="var(--field)" strokeWidth="18" />
            {total > 0 && entries.map((item) => {
              if (!item.count) return null;
              const seg = (item.count / total) * circ;
              const dashOffset = -offset;
              offset += seg;
              const active = !picked || picked === item.stage;
              return (
                <circle
                  key={item.stage}
                  cx="70"
                  cy="70"
                  r={radius}
                  fill="none"
                  stroke={`var(--${item.stage})`}
                  strokeWidth={picked === item.stage ? 22 : 18}
                  strokeDasharray={`${Math.max(seg - 2, 1)} ${circ}`}
                  strokeDashoffset={dashOffset}
                  transform="rotate(-90 70 70)"
                  style={{ opacity: active ? 1 : 0.35, cursor: 'pointer', transition: 'opacity 160ms ease, stroke-width 160ms ease' }}
                  onClick={() => setPicked((old) => (old === item.stage ? null : item.stage))}
                />
              );
            })}
          </svg>
          <div className="donut-center">
            <strong>{focused ? focused.count : total}</strong>
            <span>{focused ? t(STAGE_LABEL[focused.stage]) : t('Active')}</span>
          </div>
        </div>
        <ul className="donut-legend">
          {entries.map((item) => (
            <li key={item.stage}>
              <button type="button" className={picked === item.stage ? 'active' : ''} onClick={() => setPicked((old) => (old === item.stage ? null : item.stage))}>
                <i style={{ background: `var(--${item.stage})` }} aria-hidden />
                <span className="legend-name">{t(STAGE_LABEL[item.stage])}</span>
                <strong className="num">{item.count}</strong>
                {item.late > 0 && <span className="late-pill">{t('{n} late', { n: item.late })}</span>}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Panel>
  );
}

function CashWeekChart({ rows }: { rows: Row[] }) {
  const [active, setActive] = useState(rows.length - 1);
  const W = 360, H = 178, left = 42, right = 8, top = 12, bottom = 26;
  const max = niceMax(Math.max(...rows.flatMap((row) => [Number(row.collected), Number(row.spent)]), 100));
  const y = (value: number) => top + (H - top - bottom) * (1 - Math.max(value, 0) / max);
  const band = (W - left - right) / Math.max(rows.length, 1);
  const barW = Math.min(14, Math.max(8, Math.floor(band / 2 - 4)));
  const current = rows[active] ?? rows[0];
  return (
    <Panel title={t('Money in & out')} side={<Link to="/reports" className="small">{t('Full reports')}</Link>} className="chart-panel">
      <div className="panel-body mini-chart">
        <div className="legend small">
          <span style={{ '--key': 'var(--chart-in)' } as React.CSSProperties}>{t('Received')}</span>
          <span style={{ '--key': 'var(--chart-out)' } as React.CSSProperties}>{t('Spent')}</span>
          <span className="muted" style={{ marginLeft: 'auto' }}>{t('Last 7 days')}</span>
        </div>
        <svg viewBox={`0 0 ${W} ${H}`} className="chart-svg" role="group" aria-label={t('Money in & out')}>
          {[0, 0.5, 1].map((part) => {
            const val = max * part;
            return <g key={part}><line className="grid" x1={left} x2={W - right} y1={y(val)} y2={y(val)} /><text x={left - 6} y={y(val) + 4} textAnchor="end">{compactBirr(val)}</text></g>;
          })}
          {rows.map((item, idx) => {
            const cx = left + band * idx + band / 2;
            const hIn = y(0) - y(item.collected);
            const hOut = y(0) - y(item.spent);
            const sel = idx === active;
            return (
              <g key={item.day} style={{ cursor: 'pointer' }} onClick={() => setActive(idx)} onMouseEnter={() => setActive(idx)}>
                <rect x={left + band * idx + 1} y={top} width={band - 2} height={H - top - bottom} rx="6" fill={sel ? 'var(--fill)' : 'transparent'} />
                {hIn > 0 && <rect x={cx - barW - 1} y={y(item.collected)} width={barW} height={hIn} rx="3" fill="var(--chart-in)" />}
                {hOut > 0 && <rect x={cx + 1} y={y(item.spent)} width={barW} height={hOut} rx="3" fill="var(--chart-out)" />}
                <text x={cx} y={H - 7} textAnchor="middle" fontWeight={sel ? 700 : 400}>{shortDay(item.day)}</text>
              </g>
            );
          })}
        </svg>
        {current && (
          <p className="tip small">
            <strong>{formatDate(current.day, lang())}</strong> · {t('Received')} <strong className="num">{money(current.collected)}</strong> · {t('Spent')} <strong className="num">{money(current.spent)}</strong>
          </p>
        )}
      </div>
    </Panel>
  );
}

function WeekActivityChart({ rows }: { rows: Row[] }) {
  const [active, setActive] = useState(rows.length - 1);
  const W = 360, H = 178, left = 28, right = 8, top = 12, bottom = 26;
  const max = Math.max(...rows.flatMap((row) => [Number(row.opened), Number(row.delivered)]), 3);
  const y = (value: number) => top + (H - top - bottom) * (1 - Math.max(value, 0) / max);
  const band = (W - left - right) / Math.max(rows.length, 1);
  const barW = Math.min(14, Math.max(8, Math.floor(band / 2 - 4)));
  const current = rows[active] ?? rows[0];
  return (
    <Panel title={t('Last 7 days')} side={<Link to="/jobs" className="small">{t('All jobs')}</Link>} className="chart-panel">
      <div className="panel-body mini-chart">
        <div className="legend small">
          <span style={{ '--key': 'var(--design)' } as React.CSSProperties}>{t('New jobs')}</span>
          <span style={{ '--key': 'var(--ready)' } as React.CSSProperties}>{t('Delivered')}</span>
        </div>
        <svg viewBox={`0 0 ${W} ${H}`} className="chart-svg" role="group" aria-label={t('Last 7 days')}>
          {[0, Math.ceil(max / 2), max].filter((v, i, arr) => arr.indexOf(v) === i).map((val) => (
            <g key={val}><line className="grid" x1={left} x2={W - right} y1={y(val)} y2={y(val)} /><text x={left - 6} y={y(val) + 4} textAnchor="end">{val}</text></g>
          ))}
          {rows.map((item, idx) => {
            const cx = left + band * idx + band / 2;
            const hOpen = y(0) - y(item.opened);
            const hDone = y(0) - y(item.delivered);
            const sel = idx === active;
            return (
              <g key={item.day} style={{ cursor: 'pointer' }} onClick={() => setActive(idx)} onMouseEnter={() => setActive(idx)}>
                <rect x={left + band * idx + 1} y={top} width={band - 2} height={H - top - bottom} rx="6" fill={sel ? 'var(--fill)' : 'transparent'} />
                {hOpen > 0 && <rect x={cx - barW - 1} y={y(item.opened)} width={barW} height={hOpen} rx="3" fill="var(--design)" />}
                {hDone > 0 && <rect x={cx + 1} y={y(item.delivered)} width={barW} height={hDone} rx="3" fill="var(--ready)" />}
                <text x={cx} y={H - 7} textAnchor="middle" fontWeight={sel ? 700 : 400}>{shortDay(item.day)}</text>
              </g>
            );
          })}
        </svg>
        {current && (
          <p className="tip small">
            <strong>{formatDate(current.day, lang())}</strong> · {t('New jobs')} <strong>{current.opened}</strong> · {t('Delivered')} <strong>{current.delivered}</strong>
          </p>
        )}
      </div>
    </Panel>
  );
}

function PipelineChart({ funnel }: { funnel: Row }) {
  const parts = [
    { key: 'new', label: 'Waiting for price', count: Number(funnel.new ?? 0), color: 'var(--gold)' },
    { key: 'priced', label: 'Price ready', count: Number(funnel.priced ?? 0), color: 'var(--ready)' },
    { key: 'quoted', label: 'Proforma made', count: Number(funnel.quoted ?? 0), color: 'var(--design)' },
    { key: 'lost', label: 'Lost', count: Number(funnel.lost ?? 0), color: 'var(--color-neutral-400)' },
  ];
  const total = parts.reduce((sum, p) => sum + p.count, 0);
  if (!total) return null;
  return (
    <Panel title={t('Sales pipeline')} side={<Link to="/opportunities" className="small">{t('Opportunities')}</Link>} className="chart-panel pipeline-panel">
      <div className="panel-body stack" style={{ gap: 10 }}>
        <div className="pipeline-track" role="img" aria-label={t('Sales pipeline')}>
          {parts.filter((p) => p.count > 0).map((p) => (
            <span key={p.key} title={`${t(p.label)}: ${p.count}`} style={{ width: `${(p.count / total) * 100}%`, background: p.color }} />
          ))}
        </div>
        <div className="pipeline-legend">
          {parts.map((p) => (
            <div key={p.key} className="pipeline-stat">
              <i style={{ background: p.color }} aria-hidden />
              <span className="muted small">{t(p.label)}</span>
              <strong className="num">{p.count}</strong>
            </div>
          ))}
        </div>
      </div>
    </Panel>
  );
}

/** What only this person can move on, urgent first, a few at a time. */
function Waiting({ rows }: { rows: Row[] }) {
  const { shown, more } = useFew(rows);
  const name = (row: Row) => (row.kind === 'count_stock' ? t('Stock count') : row.kind === 'close_day' ? formatDate(row.day, lang()) : row.title);
  return (
    <Panel className="todo" title={<span className="feed-title">{t('Waiting for you')}<span className="muted num">{rows.length}</span></span>}>
      <ul className="rows">{shown.map((row) => (
        <li key={row.kind + row.link}><div><Link to={row.link}>{name(row)}</Link> {row.urgent ? <Urgent /> : null}<span className="sub">{row.detail}</span></div>
          <div className="side"><Tag color="yellow">{t(TODO[row.kind])}</Tag>{row.day && row.kind !== 'close_day' && <span className="sub"><Due day={row.day} /></span>}</div></li>))}</ul>
      {more}
    </Panel>
  );
}

export function Today() {
  const { data, error } = useApi('/today');
  const { user } = session();
  if (!data) return <Page title={t('Today')}><Loading error={error} /></Page>;
  const steps: [boolean, string, string][] = data.setup ? [
    [data.setup.company, t('Add the company TIN and check the address'), '/settings/company'],
    [data.setup.bank, t('Add the bank accounts customers pay into'), '/settings/company'],
    [data.setup.prices, t('Fill in the price list'), '/settings/prices'],
    [data.setup.suppliers, t('Add the suppliers you buy from'), '/suppliers'],
    [data.setup.stock, t('Enter the materials in stock'), '/stock'],
    [data.setup.staff, t('Add your staff'), '/settings/staff'],
  ] : [];
  const production = user!.role === 'production' || user!.role === 'designer';
  const todayStr = new Intl.DateTimeFormat(lang() === 'am' ? 'am-ET' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Africa/Addis_Ababa' }).format(new Date());
  const ecDate = ethiopianDate(todayInAddis(), lang());
  return (
    <Page title={t('Today')} actions={<span className="muted">{todayStr}</span>}>
      <section className="greet-card" aria-label={greetingFor(user!.name)}>
        <div>
          <h2>{greetingFor(user!.name)}</h2>
          <p className="small muted">{t(ROLES[user!.role])} · {ecDate}</p>
        </div>
        {!session().practice && <PracticeButton />}
      </section>
      {/* What only this person can move on comes before the news and the charts. */}
      {data.todo.length > 0 && <Waiting rows={data.todo} />}
      <NewsFeed key={user!.id} />
      <nav className="strip" aria-label={t('Work in progress')}>
        {OPEN_STAGES.map((stage) => {
          const { jobs = 0, late = 0 } = data.stages[stage] ?? {};
          return <Link key={stage} to="/jobs" style={{ '--patch': `var(--${stage})` } as React.CSSProperties}><strong>{jobs}</strong>{t(STAGE_LABEL[stage])}{late > 0 && <span className="late"> · {t('{n} late', { n: late })}</span>}</Link>;
        })}
      </nav>
      {may('money.all') && (
        <dl className="figures">
          <div><dt>{t('Received today')}</dt><dd>{money(data.collected_today)}</dd></div>
          {data.month && <><div><dt>{t('Received this month')}</dt><dd>{money(data.month.collected)}</dd></div><div><dt>{t('Spent this month')}</dt><dd>{money(data.month.spent)}</dd></div></>}
          <div><dt>{t('Customers owe us')}</dt><dd><Link to="/money/unpaid">{money(data.unpaid.amount)}</Link> <small>{t('birr on {n} jobs', { n: data.unpaid.jobs })}</small></dd></div>
        </dl>
      )}
      {steps.some(([done]) => !done) && (
        <Panel title={t('Finish setting up')} className="steps-panel"><ul className="rows steps">{steps.map(([done, text, to]) => <li key={text}>{done ? <CheckCircle2 size={18} color="var(--good)" aria-label={t('Done')} /> : <Circle size={18} aria-hidden />}{done ? <span className="done">{text}</span> : <Link to={to}>{text}</Link>}</li>)}</ul></Panel>
      )}
      {/* Panels fill whichever side has room, so neither side ends in an empty space. */}
      <div className="filled">
          {data.telegram && <TelegramCard data={data.telegram} />}
          {(production || data.mine.length > 0) && <Panel title={t('Your jobs')}>{data.mine.length ? <JobRows rows={data.mine} /> : <Empty>{t('No jobs are assigned to you right now')}</Empty>}</Panel>}
          <Panel title={t('Late or due by tomorrow')}>{data.due.length ? <JobRows rows={data.due} /> : <Empty>{t('Nothing is due before the day after tomorrow')}</Empty>}</Panel>
          {may('stock.view') && <Panel title={t('Low stock')} side={may('purchases.edit') && data.low.length > 0 ? <Link to="/purchases/new?low=1" className="small">{t('Order low stock')}</Link> : <Link to="/stock" className="small">{t('All stock')}</Link>}>{data.low.length ? (
            <Few rows={data.low as Row[]}>{(shown) => <ul className="rows">{shown.map((row) => <li key={row.id}><Link to={`/stock/${row.id}`}>{row.name}</Link><div className="side num">{quantity(row.quantity)} {t(row.unit)}<span className="sub">{row.on_order > 0 ? t('{n} on order', { n: quantity(row.on_order) }) : t('Reorder at {n}', { n: quantity(row.reorder_level) })}</span></div></li>)}</ul>}</Few>
          ) : <Empty>{t('Every material is above its reorder level')}</Empty>}</Panel>}
          {data.arriving.length > 0 && <Panel title={t('On its way from suppliers')} side={may('purchases.view') && <Link to="/purchases" className="small">{t('All purchases')}</Link>}><Few rows={data.arriving as Row[]}>{(shown) => <ul className="rows">{shown.map((row) => <li key={row.id}><div>{may('purchases.view') ? <Link to={`/purchases/${row.id}`}>{row.supplier_name}</Link> : row.supplier_name}<span className="sub">{row.number}</span></div><div className="side">{row.expected_on ? <Due day={row.expected_on} /> : <PurchaseTag status={row.status} />}{row.expected_on && row.status === 'part' && <span className="sub">{t('Partly received')}</span>}</div></li>)}</ul>}</Few></Panel>}
          {data.followups && <Panel title={t('Customers to contact')}>{data.followups.length ? (
            <Few rows={data.followups as Row[]}>{(shown) => <ul className="rows">{shown.map((row) => <li key={row.id}><div><Link to={`/customers/${row.customer_id}`}>{row.customer_name}</Link><span className="sub">{row.note}</span><a className="sub" href={`tel:${row.customer_phone}`}><Phone size={16} aria-hidden /> {row.customer_phone}</a></div>
              {may('customers.edit') && <ActionButton run={async () => { await send('POST', `/contacts/${row.id}/done`); toast(t('Marked as done')); }}>{t('Done')}</ActionButton>}</li>)}</ul>}</Few>
          ) : <Empty>{t('No calls or messages are due today')}</Empty>}</Panel>}
          {data.waiting && <Panel title={t('Proformas waiting for an answer')}>{data.waiting.length ? (
            <Few rows={data.waiting as Row[]}>{(shown) => <ul className="rows">{shown.map((row) => <li key={row.id}><div><Link to={`/proformas/${row.id}`}>{row.subject}</Link><span className="sub">{row.customer_name} · {row.number}</span></div><div className="side num">{money(row.total)}<span className="sub"><ProformaTag proforma={row} /></span></div></li>)}</ul>}</Few>
          ) : <Empty>{t('Every proforma you sent has an answer')}</Empty>}</Panel>}
      </div>
      <div className="charts-grid">
        <StageDonut stages={data.stages} />
        {data.cash_week ? <CashWeekChart rows={data.cash_week} /> : data.activity ? <WeekActivityChart rows={data.activity} /> : null}
      </div>
      {data.funnel && <PipelineChart funnel={data.funnel} />}
    </Page>
  );
}
