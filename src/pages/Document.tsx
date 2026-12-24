import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { billedQuantity, ethiopianDate, formatDate, formatSpecs, money, quantity, type LineItem } from '../../shared/domain.ts';
import { Download, Printer } from '../icons.ts';
import { t } from '../i18n.ts';
import { session, settings, toast, type Row } from '../lib.tsx';
import { downloadPaper } from '../pdf.ts';
import { ActionButton, Button } from '../ui.tsx';
import { Logo } from '../App.tsx';

// Printed papers go to customers and government offices, so their labels are always bilingual.
export const Two = ({ en, am }: { en: string; am: string }) => <>{en} <span className="am" lang="am">{am}</span></>;

/** A4 at 96 dots per inch, as in .sheet. */
const PAPER_WIDTH = 794;
export function Sheet({ title, am, number, children, short, sign, stamp, closed }: { closed?: boolean; title: string; am: string; number: string; children: ReactNode; short?: boolean; sign?: [ReactNode, ReactNode]; stamp?: ReactNode }) {
  const company = settings();
  const board = useRef<HTMLDivElement>(null);
  // The whole width of the paper shows in a narrow window. On a phone it is small, but two fingers make it bigger, and the PDF opens in the phone's own reader.
  useLayoutEffect(() => {
    const fit = () => {
      const box = board.current!;
      const style = getComputedStyle(box);
      const room = box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      box.style.setProperty('--paper-zoom', String(Math.max(0.4, Math.min(1, room / PAPER_WIDTH))));
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(board.current!);
    return () => watch.disconnect();
  }, []);
  return (
    <div className={closed ? 'pasteboard closed' : 'pasteboard'} ref={board}><article className={short ? 'sheet short' : 'sheet'} lang="en">
      {['tl', 'tr', 'bl', 'br'].map((corner) => <span key={corner} className={`crop ${corner}`} aria-hidden />)}
      {!stamp && session().practice && <><div className="doc-draft" aria-hidden>PRACTICE</div><div className="doc-stamp">PRACTICE, NOT REAL · ለልምምድ ብቻ</div></>}
      {stamp && <><div className="doc-draft" aria-hidden>DRAFT</div><div className="doc-stamp">{stamp}</div></>}
      <header className="doc-head"><div className="doc-logo"><Logo /></div><div className="doc-title"><h2>{title}</h2><div className="am" lang="am">{am}</div><div className="no">{number}</div></div></header>
      {children}
      {sign && <div className="doc-sign"><div>{sign[0]}</div><div>{sign[1]}</div></div>}
      <footer className="doc-foot">
        {[company.legal_name || company.company_name, company.tin && `TIN ${company.tin}`, company.vat_no && `VAT Reg. ${company.vat_no}`].filter(Boolean).join('  ·  ')}<br />
        {[company.address, company.phone, company.email, company.website].filter(Boolean).join('  ·  ')}
      </footer>
    </article></div>
  );
}
export function DocDate({ day }: { day: string }) {
  return <>{formatDate(day)} <span className="muted">({ethiopianDate(day)})</span></>;
}
export function DocCustomer({ customer, label = <Two en="To" am="ለ" /> }: { customer: Row; label?: ReactNode }) {
  return (
    <div><h3>{label}</h3><div className="to">{customer.name}</div>
      {customer.contact_person && <div>{customer.contact_person}</div>}{customer.address && <div>{customer.address}</div>}{customer.phone && <div>{customer.phone}</div>}{customer.tin && <div>TIN {customer.tin}</div>}</div>
  );
}
export function DocItems({ items, prices = true }: { items: Row[]; prices?: boolean }) {
  return (
    <table className="doc-table"><thead><tr><th>#</th><th><Two en="Description" am="ዝርዝር" /></th><th className="num"><Two en="Qty" am="ብዛት" /></th><th><Two en="Unit" am="መለኪያ" /></th>{prices && <><th className="num"><Two en="Unit price" am="ነጠላ ዋጋ" /></th><th className="num"><Two en="Amount" am="ድምር" /></th></>}</tr></thead>
      <tbody>{items.map((item, index) => {
        const sized = item.width && item.height;
        const specText = formatSpecs(item.specs, item.design_by);
        return <tr key={index}><td>{index + 1}</td><td><strong>{item.description}</strong>{specText && <div className="muted">{specText}</div>}{sized && <div className="muted">{quantity(item.width)} × {quantity(item.height)} m, {quantity(item.qty)} {item.qty === 1 ? 'copy' : 'copies'}</div>}</td>
          <td className="num">{quantity(billedQuantity(item as LineItem))}</td><td>{item.unit}</td>{prices && <><td className="num">{money(item.unit_price)}</td><td className="num">{money(item.line_total)}</td></>}</tr>;
      })}</tbody></table>
  );
}
/** The two ways a paper leaves the page. Both work while it is closed. */
export function PaperButtons({ name, disabled, main }: { name: string; disabled?: boolean; main?: boolean }) {
  return <>
    <ActionButton kind={main ? 'primary' : undefined} icon={Download} disabled={disabled} run={async () => { await downloadPaper(name); toast(t('The PDF is in your downloads')); }}>{t('Download PDF')}</ActionButton>
    <Button icon={Printer} disabled={disabled} onClick={() => printSheet(name)}>{t('Print')}</Button></>;
}
/** Prints the sheet. The page title becomes the suggested PDF file name. */
export function printSheet(name: string) {
  const title = document.title;
  document.title = name.replace(/[\\/:*?"<>|]/g, ' ');
  window.addEventListener('afterprint', () => { document.title = title; }, { once: true });
  window.print();
}
