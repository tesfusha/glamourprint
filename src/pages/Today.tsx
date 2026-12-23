import { CheckCircle2, Circle, Phone } from '../icons.ts';
import { daysBetween, formatDate, money, OPEN_STAGES, quantity, STAGE_LABEL, todayInAddis } from '../../shared/domain.ts';
import { lang, t } from '../i18n.ts';
import { Link, may, send, session, toast, useApi, type Row } from '../lib.tsx';
import { ActionButton, ColourBar, Empty, Loading, Page, Panel, ProformaTag, PurchaseTag, Tag, Urgent } from '../ui.tsx';

export function Due({ day, done }: { day: string; done?: boolean }) {
  const left = daysBetween(todayInAddis(), day);
  if (done) return <span className="due">{formatDate(day, lang())}</span>;
  const text = left < -1 ? t('{n} days late', { n: -left }) : left === -1 ? t('1 day late') : left === 0 ? t('Due today') : left === 1 ? t('Due tomorrow') : formatDate(day, lang());
  return <span className={`due ${left < 0 ? 'late' : left <= 1 ? 'soon' : ''}`} title={formatDate(day, lang())}>{text}</span>;
}
function JobRows({ rows }: { rows: Row[] }) {
  return (
    <ul className="rows">{rows.map((job) => (
      <li key={job.id}><div><Link to={`/jobs/${job.id}`}>{job.title}</Link> {job.urgent ? <Urgent /> : null}<span className="sub">{job.customer_name} · {job.number}</span></div>
        <div className="side"><Due day={job.due_date} /><span className="sub"><ColourBar stage={job.stage} /></span></div></li>
    ))}</ul>
  );
}

// What the person has to do, and the word on the button-like tag beside it.
const TODO: Record<string, string> = {
  price: 'Set the price', approve_proforma: 'Approve the prices', approve_purchase: 'Approve the purchase', quote: 'Send the proforma', fix_proforma: 'Prices sent back', fix_purchase: 'Purchase not approved', approve_job: 'Approve the prices', fix_job: 'Prices sent back', confirm_payment: 'Confirm the payment', approve_extra: 'Approve extra material', close_day: 'Close the day', check_count: 'Check the count', count_stock: 'Count the stock',
};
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
  const production = user!.role === 'production';
  return (
    <Page title={t('Today')} actions={<span className="muted">{new Intl.DateTimeFormat(lang() === 'am' ? 'am-ET' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Africa/Addis_Ababa' }).format(new Date())}</span>}>
      <nav className="strip" aria-label={t('Work in progress')}>
        {OPEN_STAGES.map((stage) => {
          const { jobs = 0, late = 0 } = data.stages[stage] ?? {};
          return <Link key={stage} to="/jobs" style={{ '--patch': `var(--${stage})` } as React.CSSProperties}><strong>{jobs}</strong>{t(STAGE_LABEL[stage])}{late > 0 && <span className="late"> · {t('{n} late', { n: late })}</span>}</Link>;
        })}
      </nav>
      {data.todo.length > 0 && <Panel title={t('Waiting for you')} className="todo"><ul className="rows">{data.todo.map((row: Row) => <li key={row.kind + row.link}><div><Link to={row.link}>{row.kind === 'count_stock' ? t('Stock count') : row.kind === 'close_day' ? formatDate(row.day, lang()) : row.title}</Link><span className="sub">{row.detail}</span></div>
        <div className="side"><Tag color="yellow">{t(TODO[row.kind])}</Tag>{row.day && row.kind !== 'close_day' && <span className="sub"><Due day={row.day} /></span>}</div></li>)}</ul></Panel>}
      {may('money.view') && (
        <dl className="figures">
          <div><dt>{t('Received today')}</dt><dd>{money(data.collected_today)}</dd></div>
          {data.month && <><div><dt>{t('Received this month')}</dt><dd>{money(data.month.collected)}</dd></div><div><dt>{t('Spent this month')}</dt><dd>{money(data.month.spent)}</dd></div></>}
          <div><dt>{t('Customers owe us')}</dt><dd><Link to="/money/unpaid">{money(data.unpaid.amount)}</Link> <small>{t('birr on {n} jobs', { n: data.unpaid.jobs })}</small></dd></div>
        </dl>
      )}
      {steps.some(([done]) => !done) && (
        <Panel title={t('Finish setting up')} className="steps-panel"><ul className="rows steps">{steps.map(([done, text, to]) => <li key={text}>{done ? <CheckCircle2 size={18} color="var(--good)" aria-label={t('Done')} /> : <Circle size={18} aria-hidden />}{done ? <span className="done">{text}</span> : <Link to={to}>{text}</Link>}</li>)}</ul></Panel>
      )}
      <div className="columns even" style={{ marginTop: 16 }}>
        <div className="stack">
          {(production || data.mine.length > 0) && <Panel title={t('Your jobs')}>{data.mine.length ? <JobRows rows={data.mine} /> : <Empty>{t('No jobs are assigned to you right now')}</Empty>}</Panel>}
          <Panel title={t('Late or due by tomorrow')}>{data.due.length ? <JobRows rows={data.due} /> : <Empty>{t('Nothing is due before the day after tomorrow')}</Empty>}</Panel>
        </div>
        <div className="stack">
          {data.followups && <Panel title={t('Customers to contact')}>{data.followups.length ? (
            <ul className="rows">{data.followups.map((row: Row) => <li key={row.id}><div><Link to={`/customers/${row.customer_id}`}>{row.customer_name}</Link><span className="sub">{row.note}</span><a className="sub" href={`tel:${row.customer_phone}`}><Phone size={16} aria-hidden /> {row.customer_phone}</a></div>
              {may('customers.edit') && <ActionButton run={async () => { await send('POST', `/contacts/${row.id}/done`); toast(t('Marked as done')); }}>{t('Done')}</ActionButton>}</li>)}</ul>
          ) : <Empty>{t('No calls or messages are due today')}</Empty>}</Panel>}
          {data.waiting && <Panel title={t('Proformas waiting for an answer')}>{data.waiting.length ? (
            <ul className="rows">{data.waiting.map((row: Row) => <li key={row.id}><div><Link to={`/proformas/${row.id}`}>{row.subject}</Link><span className="sub">{row.customer_name} · {row.number}</span></div><div className="side num">{money(row.total)}<span className="sub"><ProformaTag proforma={row} /></span></div></li>)}</ul>
          ) : <Empty>{t('Every proforma you sent has an answer')}</Empty>}</Panel>}
          {data.arriving.length > 0 && <Panel title={t('On its way from suppliers')} side={<Link to="/purchases" className="small">{t('All purchases')}</Link>}><ul className="rows">{data.arriving.map((row: Row) => <li key={row.id}><div><Link to={`/purchases/${row.id}`}>{row.supplier_name}</Link><span className="sub">{row.number}</span></div><div className="side">{row.expected_on ? <Due day={row.expected_on} /> : <PurchaseTag status={row.status} />}{row.expected_on && row.status === 'part' && <span className="sub">{t('Partly received')}</span>}</div></li>)}</ul></Panel>}
          <Panel title={t('Low stock')} side={may('purchases.edit') && data.low.length > 0 ? <Link to="/purchases/new?low=1" className="small">{t('Order low stock')}</Link> : <Link to="/stock" className="small">{t('All stock')}</Link>}>{data.low.length ? (
            <ul className="rows">{data.low.map((row: Row) => <li key={row.id}><Link to={`/stock/${row.id}`}>{row.name}</Link><div className="side num">{quantity(row.quantity)} {t(row.unit)}<span className="sub">{row.on_order > 0 ? t('{n} on order', { n: quantity(row.on_order) }) : t('Reorder at {n}', { n: quantity(row.reorder_level) })}</span></div></li>)}</ul>
          ) : <Empty>{t('Every material is above its reorder level')}</Empty>}</Panel>
        </div>
      </div>
    </Page>
  );
}
