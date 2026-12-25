import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, CheckCheck, ChevronLeft, CircleAlert, Clock, Download, FileIcon, FileText, LinkIcon, Paperclip, Plus, Send, Telegram } from '../icons.ts';
import { DESIGN_FILE_MB, formatDate, money } from '../../shared/domain.ts';
import { lang, t } from '../i18n.ts';
import { apiAddress, Link, may, navigate, params, send, settings, toast, upload, useApi, useDebounced, useLocation, type Row } from '../lib.tsx';
import { ActionButton, Button, Dialog, Field, FormDialog, Loading, Page, Panel, PasswordInput, Picker, SearchBox, Tabs, Tag } from '../ui.tsx';
import { paperFile, paperName } from '../pdf.ts';

const TZ = 'Africa/Addis_Ababa';
const time = (at: string) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: TZ }).format(new Date(at));
const dayOf = (at: string) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(at));
const today = () => dayOf(new Date().toISOString());
const when = (at: string | null) => (!at ? '' : dayOf(at) === today() ? time(at) : formatDate(dayOf(at), lang()));
const nameOf = (chat: Row) => chat.customer_name ?? chat.name;
const Face = ({ name, id }: { name: string; id: number }) => <span className={`tg-face c${id % 5}`} aria-hidden>{[...name.trim()][0]?.toUpperCase()}</span>;
/** How long the customer has waited, once it is longer than the company allows. */
function waited(chat: Row): string {
  const limit = settings().telegram_wait;
  if (!limit || !chat.waiting_since || chat.kind !== 'user') return '';
  const minutes = Math.floor((Date.now() - Date.parse(chat.waiting_since)) / 60_000);
  if (minutes < limit) return '';
  return minutes < 60 ? t('{n} min', { n: minutes }) : minutes < 1440 ? t('{n} h', { n: Math.floor(minutes / 60) }) : t('{n} days', { n: Math.floor(minutes / 1440) });
}
/** What was typed in a chat stays when somebody looks at another one. */
const typed = new Map<number, string>();

export function TelegramPage({ id }: { id: number }) {
  const { query } = useLocation();
  const [q, setQ] = useState('');
  const [show, setShow] = useState(() => query.get('show') ?? '');
  const [starting, setStarting] = useState(false);
  useEffect(() => {
    const requested = query.get('show');
    if (requested !== null) setShow(requested);
  }, [query.get('show')]);
  const { data, error } = useApi(`/telegram${params({ q: useDebounced(q), show })}`, 20_000);
  const box = useRef<HTMLDivElement>(null);
  // The chat fills the window exactly, whatever stands above it, so only the messages scroll.
  useLayoutEffect(() => {
    const fit = () => { const top = box.current && box.current.getBoundingClientRect().top + window.scrollY; if (top) box.current!.style.setProperty('--tg-above', `${Math.round(top) + (innerWidth > 820 ? 24 : 0)}px`); };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  });
  if (!data) return <Page title={t('Telegram')}><Loading error={error} /></Page>;
  const { status, rows, waiting, unlinked = 0, failed = 0 } = data;
  const on = status.state === 'on' || status.state === 'sample';
  if (!on && !rows.length && !q && !show) return <Page title={t('Telegram')}><Connect status={status} /></Page>;
  const tabOptions: [string, React.ReactNode][] = [
    ['', t('All')],
    ['waiting', <>{t('Waiting for an answer')} <span className="num">{waiting || ''}</span></>],
    ['unlinked', <>{t('Unlinked')} <span className="num">{unlinked || ''}</span></>],
  ];
  if (failed > 0 || show === 'failed') tabOptions.push(['failed', <>{t('Failed')} <span className="num">{failed || ''}</span></>]);
  const emptyText = q ? t('No chat matches') : show === 'waiting' ? t('Everybody has an answer') : show === 'unlinked' ? t('No unlinked chats') : show === 'failed' ? t('No failed messages') : t('No chats yet');
  return (
    <Page title={t('Telegram')} actions={on ? <Button kind="primary" icon={Plus} onClick={() => setStarting(true)}>{t('Write to a customer')}</Button> : undefined}>
      {status.state === 'sample' && <p className="lead">{t('Sample chats with invented customers. Nothing is sent to the real Telegram.')}</p>}
      {!on && <Connect status={status} />}
      <div ref={box} className={id ? 'tg open' : 'tg'}>
        <section className="tg-list" aria-label={t('Chats')}>
          <div className="tg-tools"><SearchBox value={q} onChange={setQ} placeholder={t('Name, phone or a word')} />
            <Tabs label={t('Show')} value={show} onChange={setShow} options={tabOptions} /></div>
          <nav className="tg-rows" aria-label={t('Chats')}>
            {rows.map((chat: Row) => {
              const late = waited(chat);
              return (
                <Link key={chat.id} to={`/telegram/${chat.id}`} className="tg-row" aria-current={chat.id === id ? 'true' : undefined}>
                  <Face name={chat.name} id={chat.id} /><strong>{nameOf(chat)}</strong><time>{when(chat.last_at)}</time>
                  <span className="last">{chat.last_out ? `${t('You')}: ` : ''}{chat.last_text}</span>
                  {chat.failed > 0 ? <span className="late" title={t('Not sent')}>{t('Not sent')}</span> : late ? <span className="late" title={t('Waiting for an answer')}>{late}</span> : chat.unread ? <span className="badge" aria-label={t('{n} new', { n: chat.unread })}>{chat.unread}</span> : <span />}
                </Link>
              );
            })}
            {!rows.length && <p className="empty">{emptyText}</p>}
          </nav>
        </section>
        {id ? <Chat key={id} id={id} /> : <section className="tg-chat"><div className="tg-none">{t('Choose a chat to read and answer')}</div></section>}
      </div>
      {starting && <Start onClose={() => setStarting(false)} />}
    </Page>
  );
}

function Chat({ id }: { id: number }) {
  const { data, error } = useApi(`/telegram/${id}`, 15_000);
  const [text, setText] = useState(() => typed.get(id) ?? '');
  const [busy, setBusy] = useState(false);
  const [linking, setLinking] = useState(false);
  const [readyLang, setReadyLang] = useState<'am' | 'en'>('am');
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const low = useRef(true);
  const messages: Row[] = data?.messages ?? [];
  const last = messages.at(-1);
  useEffect(() => { typed.set(id, text); }, [id, text]);
  // New messages are followed, unless somebody is reading further up.
  useLayoutEffect(() => { if (low.current && list.current) list.current.scrollTop = list.current.scrollHeight; }, [last?.id, last?.state, Boolean(data)]);
  const unread = data?.chat.unread;
  useEffect(() => {
    const read = () => { if (unread && !document.hidden) send('POST', `/telegram/${id}/read`).catch(() => undefined); };
    read();
    document.addEventListener('visibilitychange', read);
    return () => document.removeEventListener('visibilitychange', read);
  }, [id, unread]);
  if (!data) return <section className="tg-chat"><div className="tg-none"><Loading error={error} /></div></section>;
  const { chat, customer, proformas, status } = data;
  const on = status.state === 'on' || status.state === 'sample';
  const late = waited(chat);
  const person = customer?.contact_person || chat.name;

  async function write() {
    const message = text.trim();
    if (!message || busy) return;
    setBusy(true); low.current = true; setText('');
    // A message that did not go out stays in the chat with a button to try again.
    try { await send('POST', `/telegram/${id}/messages`, { text: message }); } catch (problem) {
      toast((problem as Error).message);
      if ((problem as { status?: number }).status !== 502) setText((now) => now || message);
    }
    setBusy(false);
    field.current?.focus();
  }
  async function attach(file: File | undefined) {
    if (!file) return;
    if (file.size > DESIGN_FILE_MB * 1024 * 1024) return toast(t('This file is too large'));
    setBusy(true); low.current = true;
    const words = text.trim();
    try { await upload(`/telegram/${id}/file${params({ name: file.name, text: words.slice(0, 1000) })}`, file); setText(''); } catch (problem) { toast((problem as Error).message); }
    setBusy(false);
  }
  const ready: [string, string][] = readyLang === 'am' ? [
    [t('Greeting'), `ሰላም ${person}፣ ${settings().company_name} ነው። ምን እንርዳዎት?`],
    [t('Did you see the proforma?'), `ሰላም ${person}፣ የላክንልዎትን ፕሮፎርማ አይተውታል? ጥያቄ ካለ እዚሁ ይጻፉልን።`],
    [t('Your order is ready'), `ሰላም ${person}፣ ትዕዛዝዎ ተዘጋጅቷል። ${settings().pickup_hours} መውሰድ ይችላሉ።`],
    [t('Thank you'), `እናመሰግናለን ${person}!`],
  ] : [
    [t('Greeting'), `Hello ${person}, this is ${settings().company_name}. How can we help you?`],
    [t('Did you see the proforma?'), `Hello ${person}, did you get a chance to review the proforma we sent? Let us know if you have any questions.`],
    [t('Your order is ready'), `Hello ${person}, your order is ready for pickup. ${settings().pickup_hours}`],
    [t('Thank you'), `Thank you ${person}!`],
  ];
  const opportunityUrl = (msgId?: number) => `/opportunities/new${params({ tg: String(id), customer: customer ? String(customer.id) : '', msg: msgId ? String(msgId) : '' })}`;
  let day = '';
  return (
    <section className="tg-chat view-enter" aria-label={nameOf({ ...chat, customer_name: customer?.name })}>
      <header className="tg-head"><button type="button" className="icon-button back-to-list" aria-label={t('Chats')} onClick={() => navigate('/telegram')}><ChevronLeft size={22} /></button>
        <Face name={chat.name} id={chat.id} /><div><strong>{chat.name}</strong><span className="sub">{customer ? customer.name : chat.kind === 'group' ? t('Group') : chat.phone ? `+${chat.phone}` : chat.username ? `@${chat.username}` : t('Not a customer yet')}</span></div>
        {may('opportunities.edit') && <button type="button" className="icon-button" aria-label={t('New opportunity')} title={t('New opportunity')} onClick={() => navigate(opportunityUrl())}><Plus size={20} /></button>}
        {customer && <Button onClick={() => navigate(`/customers/${customer.id}`)}>{t('Customer')}</Button>}</header>
      {!customer && chat.kind === 'user' && <div className="tg-info tg-unlinked"><CircleAlert size={16} aria-hidden /><span>{t('Link a customer to send proformas.')}</span><span style={{ flex: 1 }} /><Button icon={LinkIcon} onClick={() => setLinking(true)}>{t('Who is this?')}</Button></div>}
      {late && <div className="tg-info waits"><Clock size={16} aria-hidden /><span>{t('Waiting for an answer for {time}', { time: late })}</span><span style={{ flex: 1 }} /><ActionButton run={() => send('POST', `/telegram/${id}/close`)}>{t('No answer needed')}</ActionButton></div>}
      {proformas.length > 0 && on && <div className="tg-info tg-proformas">{proformas.slice(0, 3).map((row: Row) => <Button key={row.id} icon={FileText} onClick={() => navigate(`/proformas/${row.id}?telegram=1`)}>{row.status === 'sent' ? t('Send again') : t('Send the proforma')}: {row.number} · {money(row.total)}</Button>)}</div>}
      <div className="tg-messages" ref={list} role="log" onScroll={() => { const { scrollTop, scrollHeight, clientHeight } = list.current!; low.current = scrollHeight - scrollTop - clientHeight < 80; }}>
        {messages.map((message) => {
          const next = dayOf(message.sent_at);
          const head = next !== day ? <span className="tg-day">{next === today() ? t('Today') : formatDate(next, lang())}</span> : null;
          day = next;
          return [head && <div key={`d${message.id}`} style={{ display: 'contents' }}>{head}</div>, <Bubble key={message.id} message={message} on={on} makeUrl={!message.outgoing && message.text && may('opportunities.edit') ? opportunityUrl(message.id) : undefined} />];
        })}
        {!messages.length && <p className="tg-day">{t('No messages yet. Write the first one.')}</p>}
      </div>
      {on ? <>
        {!text && (
          <div className="tg-ready" role="group" aria-label={t('Ready texts')}>
            <button type="button" className="tg-lang" aria-label={t('Language of the message')} onClick={() => setReadyLang((prev) => (prev === 'am' ? 'en' : 'am'))}>{readyLang === 'am' ? 'አማ' : 'EN'}</button>
            {ready.map(([label, words]) => <button key={label} type="button" onClick={() => { setText(words); field.current?.focus(); }}>{label}</button>)}
          </div>
        )}
        <form className="tg-write" onSubmit={(event) => { event.preventDefault(); write(); }}>
          <input ref={picker} type="file" hidden onChange={(event) => { attach(event.target.files?.[0]); event.target.value = ''; }} />
          <button type="button" className="icon-button" aria-label={t('Send a file')} title={t('Send a file')} disabled={busy} onClick={() => picker.current?.click()}><Paperclip size={20} /></button>
          <textarea ref={field} rows={1} maxLength={4000} aria-label={t('Message')} placeholder={t('Write a message')} value={text} onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && matchMedia('(hover: hover)').matches) { event.preventDefault(); write(); } }} />
          <button type="submit" className="icon-button go" aria-label={t('Send')} title={t('Send')} disabled={busy || !text.trim()}>{busy ? <span className="switch-spinner" style={{ margin: 0 }} aria-hidden /> : <Send size={20} />}</button>
        </form></> : <p className="tg-info">{t('Telegram is not connected, so you can read but not write.')}</p>}
      {linking && <LinkDialog chat={chat} onClose={() => setLinking(false)} />}
    </section>
  );
}

function Bubble({ message, on, makeUrl }: { message: Row; on: boolean; makeUrl?: string }) {
  const [failed, setFailed] = useState(false);
  const open = message.tg_id && on ? apiAddress(`/telegram/messages/${message.id}/file`) : undefined;
  const picture = open && !failed && (/^image\/(png|jpeg|webp|gif)$/.test(message.file_mime ?? '') || /\.(png|jpe?g)$/i.test(message.file_name ?? ''));
  return (
    <article className={`tg-bubble${message.outgoing ? ' out' : ''}${message.state === 'failed' ? ' failed' : ''}`}>
      {message.sender && <span className="sender">{message.sender}</span>}
      {message.file_name && (picture ? <a href={open} target="_blank" rel="noreferrer"><img src={open} alt={message.file_name} loading="lazy" onError={() => setFailed(true)} /></a>
        : open ? <a className="tg-file" href={open} target="_blank" rel="noreferrer"><FileIcon size={20} aria-hidden />{message.file_name}<Download size={16} aria-hidden /></a> : <span className="tg-file"><FileIcon size={20} aria-hidden />{message.file_name}</span>)}
      {message.text && <p>{message.text}</p>}
      <footer>
        {makeUrl && <Link className="tg-msg-link" to={makeUrl}>{t('New opportunity')}</Link>}
        {message.proforma_id && <Link to={`/proformas/${message.proforma_id}`}>{t('Proforma')}</Link>}
        {message.state === 'failed' && <><CircleAlert aria-hidden /><span className="bad-text">{t('Not sent')}{message.problem ? `: ${t(message.problem)}` : ''}</span>{!message.file_name && on && <ActionButton kind="quiet" run={() => send('POST', `/telegram/messages/${message.id}/retry`)}>{t('Try again')}</ActionButton>}</>}
        {message.user_name && <span>{message.user_name}</span>}<time>{time(message.sent_at)}</time>
        {message.outgoing && message.state !== 'failed' ? message.state === 'sending' ? <Clock role="img" aria-label={t('Sending')} /> : <Check role="img" aria-label={t('Sent')} /> : null}
      </footer>
    </article>
  );
}

const customerSub = (row: Row) => [row.contact_person, row.phone].filter(Boolean).join(' · ');
function LinkDialog({ chat, onClose }: { chat: Row; onClose: () => void }) {
  const save = async (customer_id: number) => { try { await send('PUT', `/telegram/${chat.id}/customer`, { customer_id }); toast(t('The chat belongs to this customer now')); onClose(); } catch (problem) { toast((problem as Error).message); } };
  return (
    <Dialog title={t('Who is {name}?', { name: chat.name })} onClose={onClose}>
      <div className="dialog-body" style={{ minHeight: 280, alignContent: 'start' }}><p>{t('Choose the customer. Then you can send their proforma from this chat.')}</p>
        <Field label={t('Customer')}><Picker path="/customers" autoFocus placeholder={t('Name or phone')} sub={customerSub} onPick={(row) => save(row.id)} /></Field>
        {may('opportunities.edit') && <p className="muted">{t('A new customer? Write their request as an opportunity first.')} <Link to="/opportunities/new">{t('New opportunity')}</Link></p>}</div>
    </Dialog>
  );
}
async function openChat(customer_id: number) { const { id } = await send('POST', '/telegram/start', { customer_id }); return id as number; }
function Start({ onClose }: { onClose: () => void }) {
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const pick = async (row: Row) => { setProblem(''); setBusy(true); try { navigate(`/telegram/${await openChat(row.id)}`); onClose(); } catch (error) { setProblem((error as Error).message); setBusy(false); } };
  return (
    <Dialog title={t('Write to a customer')} onClose={onClose}>
      <div className="dialog-body" style={{ minHeight: 280, alignContent: 'start' }}>{problem && <div className="notice bad" role="alert">{problem}</div>}
        <Field label={t('Customer')} hint={t('We find them on Telegram by their phone number')}><Picker path="/customers" autoFocus disabled={busy} placeholder={t('Name or phone')} sub={customerSub} onPick={pick} /></Field></div>
    </Dialog>
  );
}
export const OpenChat = ({ customer }: { customer: number }) => <ActionButton icon={Telegram} run={async () => navigate(`/telegram/${await openChat(customer)}`)}>{t('Telegram')}</ActionButton>;

/** Sends the paper as a PDF with a short message. The proforma page has the paper this is made from. */
export function SendOnTelegram({ proforma, customer, texts, onClose }: { proforma: Row; customer: Row; texts: { en: string; am: string }; onClose: () => void }) {
  // Customers here mostly read Amharic, whatever language the seller works in.
  const [text, setText] = useState(texts.am);
  const name = `${proforma.number} ${customer.name}`;
  return (
    <FormDialog title={t('Send on Telegram')} submit={t('Send')} onClose={onClose} onSubmit={async () => {
      const chat = await openChat(customer.id);
      const paper = new File([await paperFile(name)], paperName(name), { type: 'application/pdf' });
      await upload(`/telegram/${chat}/file${params({ name: paper.name, text, proforma: String(proforma.id) })}`, paper);
      navigate(`/telegram/${chat}`);
      toast(t('Sent to customer'));
    }}>
      <p>{t('To {name}', { name: [customer.contact_person, customer.name, customer.phone].filter(Boolean).join(' · ') })}</p>
      <div className="tg-file"><FileText size={20} aria-hidden />{paperName(name)} <Tag>PDF</Tag></div>
      <div className="quick" style={{ margin: 0 }} role="group" aria-label={t('Language of the message')}><button type="button" onClick={() => setText(texts.am)}>አማርኛ</button><button type="button" onClick={() => setText(texts.en)}>English</button></div>
      <Field label={t('Message')}><textarea rows={7} maxLength={1000} value={text} onChange={(event) => setText(event.target.value)} /></Field>
    </FormDialog>
  );
}

// ---------------------------------------------------------------- the account
function Connect({ status }: { status: Row }) {
  const [form, setForm] = useState({ api_id: '', api_hash: '', phone: status.phone ?? '' });
  const [value, setValue] = useState('');
  useEffect(() => setValue(''), [status.state]);
  if (!may('admin')) return <Panel><div className="panel-body"><p>{t('Telegram is not connected yet. The admin connects it on this page.')}</p></div></Panel>;
  const field = (key: keyof typeof form) => ({ value: form[key], onChange: (event: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: event.target.value }) });
  const asks = status.state === 'code' || status.state === 'password';
  return (
    <Panel title={t('Connect the company’s Telegram')}><div className="panel-body stack">
      {status.problem && <div className="notice bad" role="alert">{t(status.problem)}</div>}
      {status.state === 'connecting' ? <p>{t('Talking to Telegram…')}</p> : asks ? <>
        <p>{status.state === 'code' ? t('Telegram sent a code to {phone}. Open Telegram on that phone and write the code here.', { phone: status.phone }) : t('This account has a second password. Write the password you set in Telegram. It is not saved.')}</p>
        <form className="fields" onSubmit={(event) => event.preventDefault()}>{status.state === 'code' ? <Field label={t('Code')}><input required autoFocus inputMode="numeric" autoComplete="one-time-code" value={value} onChange={(event) => setValue(event.target.value)} /></Field>
          : <Field label={t('Telegram password')}><PasswordInput required autoComplete="off" value={value} onChange={(event) => setValue(event.target.value)} /></Field>}
          <div className="actions" style={{ alignSelf: 'end' }}><ActionButton type="submit" kind="primary" icon={CheckCheck} disabled={!value} run={() => send('POST', `/telegram/${status.state}`, { value })}>{t('Continue')}</ActionButton></div></form></>
        : <>
          <p>{t('Use the company’s own number, not somebody’s private one: everybody in sales and the manager can read its chats here.')}</p>
          <ol className="stack" style={{ listStyle: 'decimal', paddingInlineStart: 20, gap: 4 }}><li>{t('Open my.telegram.org and sign in with that number')}</li><li>{t('Press “API development tools” and fill in any app name')}</li><li>{t('Copy the api_id and api_hash into this form')}</li></ol>
          <div className="fields"><Field label="API ID"><input inputMode="numeric" autoComplete="off" {...field('api_id')} /></Field><Field label="API hash"><input autoComplete="off" spellCheck={false} {...field('api_hash')} /></Field>
            <Field label={t('Phone')}><input type="tel" placeholder="+251 9…" {...field('phone')} /></Field></div>
          <div className="actions"><ActionButton kind="primary" icon={Telegram} disabled={!form.api_id || !form.api_hash || !form.phone} run={() => send('POST', '/telegram/connect', form)}>{t('Connect')}</ActionButton></div></>}
    </div></Panel>
  );
}
export function TelegramSettings() {
  const { data } = useApi('/telegram');
  const [asking, setAsking] = useState(false);
  if (!data) return <Loading />;
  const { status } = data;
  if (status.state === 'sample') return <Panel title={t('Telegram')}><p className="panel-body">{t('This is a sample. A real Telegram account is never connected here.')}</p></Panel>;
  if (status.state !== 'on') return <Connect status={status} />;
  return (
    <Panel title={t('Telegram')} side={<Button onClick={() => setAsking(true)}>{t('Disconnect')}</Button>}>
      <dl className="facts panel-body"><dt>{t('Connected account')}</dt><dd>{status.name} · {status.phone}</dd></dl>
      {asking && <FormDialog danger title={t('Disconnect Telegram?')} submit={t('Disconnect')} onClose={() => setAsking(false)} onSubmit={() => send('POST', '/telegram/disconnect')}><p>{t('New messages stop coming in. The chats already here stay and can be read.')}</p></FormDialog>}
    </Panel>
  );
}
