import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { BarChart3, Bell, Boxes, CalendarCheck, Check, CircleDollarSign, Building2, ClipboardCheck, ChevronDown, ClipboardList, Clock, FileText, Handshake, History, House, Languages, LogOut, Menu, PanelLeftClose, PanelLeftOpen, Receipt, Search, Settings2, ShoppingCart, Sparkles, Tags, UsersRound, Truck, UserCog, UserRound, Users, Wallet, DatabaseBackup, Telegram, type Icon } from './icons.ts';
import { Avatar } from '@/components/base/avatar/avatar';
import { Kbd } from '@/components/base/kbd/kbd';
import { ROLES } from '../shared/domain.ts';
import { lang, setLang, t } from './i18n.ts';
import { ApiError, connectLive, get, keepPractice, leave, leavePractice, practice, practiceEnded, Link, may, navigate, send, session, setSession, settings, toast, useApi, useDebounced, useLocation, type Row, type Session } from './lib.tsx';
import { Button, Dialog, Field, LeaveDialog, Page, PasswordInput, remember, remembered, SearchBox, Toasts, Person } from './ui.tsx';
import { ThemeToggle } from './theme.tsx';
import { Guide, PracticeBar, PracticeButton } from './practice.tsx';
import { Today } from './pages/Today.tsx';
import { CustomerPage, CustomersPage } from './pages/Customers.tsx';
import { NotificationsPage, useNews } from './pages/Notifications.tsx';
import { OpportunitiesPage, OpportunityEditor, OpportunityPage } from './pages/Opportunities.tsx';
import { ResourcesPage } from './pages/Resources.tsx';
import { ProformaEditor, ProformaPage, ProformasPage } from './pages/Proformas.tsx';
import { JobEditor, JobPage, JobsPage, JobTicket } from './pages/Jobs.tsx';
import { MaterialPage, StockPage } from './pages/Stock.tsx';
import { MoneyPage, ReceiptPage } from './pages/Money.tsx';
import { PurchaseEditor, PurchaseOrder, PurchasePage, PurchasesPage } from './pages/Purchases.tsx';
import { SupplierPage, SuppliersPage } from './pages/Suppliers.tsx';
import { ReportsPage } from './pages/Reports.tsx';
import { SettingsPage } from './pages/Settings.tsx';
import { ClosingPage, DayPage } from './pages/Closing.tsx';
import { CountPage, CountsPage } from './pages/Counts.tsx';
import { TelegramPage } from './pages/Telegram.tsx';

export function App() {
  const [state, setState] = useState<Session | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [language, setLanguage] = useState(lang());
  const apply = useCallback((data: Session) => { setSession(data); setState(data); setError(null); }, []);
  const load = useCallback(() => get('/session').then(apply, setError), [apply]);
  useEffect(() => {
    load();
    const changed = () => setLanguage(lang());
    window.addEventListener('signed-out', load);
    window.addEventListener('session-changed', load);
    window.addEventListener('language-changed', changed);
    return () => { window.removeEventListener('signed-out', load); window.removeEventListener('session-changed', load); window.removeEventListener('language-changed', changed); };
  }, [load]);
  useEffect(() => { document.documentElement.lang = language; }, [language]);

  if (!state) return error ? <div className="gate"><div className="gate-card"><p>{error.message}</p><Button kind="primary" onClick={load}>{t('Try again')}</Button></div></div> : null;
  return <div key={language}>{state.state === 'in' ? <Shell state={state} onSession={apply} done={load} /> : <Gate state={state} onSession={apply} done={load} />}<Toasts /></div>;
}

export function Logo() {
  const { logo, company_name } = settings();
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [logo]);
  if (logo && !failed) return <img src={logo} alt={company_name} onError={() => setFailed(true)} />;
  return <div className="wordmark">{company_name}</div>;
}
const LanguageButton = ({ className }: { className?: string }) => (
  <button type="button" className={className} lang={lang() === 'am' ? 'en' : 'am'} onClick={() => setLang(lang() === 'am' ? 'en' : 'am')}><Languages size={16} aria-hidden /> <span>{lang() === 'am' ? 'English' : 'አማርኛ'}</span></button>
);

function Gate({ state, onSession, done }: { state: Session; onSession: (next: Session) => void; done: () => void }) {
  const setup = state.state === 'setup';
  const [form, setForm] = useState({ name: '', username: '', password: '', code: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [pickedId, setPickedId] = useState<number | null>(null);
  const field = (key: keyof typeof form) => ({ value: form[key], onChange: (event: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: event.target.value }) });
  async function enter(path: string, body: Row, userId?: number) {
    setBusy(true); setPickedId(userId ?? null); setError('');
    try {
      const res = await send('POST', path, body);
      if (res?.session) onSession(res.session as Session);
      else await done();
    } catch (problem) {
      setError((problem as Error).message);
      setPickedId(null);
      setBusy(false);
    }
  }
  const submit = (event: FormEvent) => { event.preventDefault(); enter(setup ? '/setup' : '/login', form); };
  useEffect(() => { document.title = 'Glamour ERP'; }, []);
  return (
    <div className="gate"><div className="gate-enter">
      <div className="gate-logo"><Logo /></div>
      <div className="gate-card">
        <h1>{state.demo ? t('Try the sample system') : setup ? t('Create the admin account') : t('Sign in')}</h1>
        {error && <div className="notice bad" role="alert">{error}</div>}
        {state.demo ? (
          <><p className="muted">{t('Choose who you want to be. Each role sees different pages. All records are invented.')}</p>
            <div className="demo-users">{state.demo.map((user) => {
              const loading = pickedId === user.id;
              return (
                <Button key={user.id} className={loading ? 'picking' : undefined} aria-busy={loading || undefined} disabled={busy} onClick={() => enter('/demo-login', { id: user.id }, user.id)}>
                  <Person name={user.name} />
                  {loading ? <span className="switch-spinner" aria-hidden /> : <span className="muted">{t(ROLES[user.role])}</span>}
                </Button>
              );
            })}</div></>
        ) : (
          <form onSubmit={submit}>
            {setup && <p className="muted">{t('This account controls staff, prices and settings. You can add everyone else after signing in.')}</p>}
            {setup && <Field label={t('Your name')}><input required autoComplete="name" {...field('name')} /></Field>}
            <Field label={t('Username')}><input required autoComplete="username" autoCapitalize="none" spellCheck={false} {...field('username')} /></Field>
            <Field label={t('Password')} hint={setup ? t('At least 8 characters') : undefined}><PasswordInput required minLength={setup ? 8 : undefined} autoComplete={setup ? 'new-password' : 'current-password'} {...field('password')} /></Field>
            {setup && state.needs_code && <Field label={t('Setup code')} hint={t('Shown in the server window')}><input required autoComplete="off" {...field('code')} /></Field>}
            <Button type="submit" kind="primary" disabled={busy}>{busy ? <span className="switch-spinner" aria-hidden /> : null}{setup ? t('Create account') : t('Sign in')}</Button>
          </form>
        )}
      </div>
      <div className="prefs"><ThemeToggle /><LanguageButton /></div>
    </div></div>
  );
}

interface Item { to: string; label: string; icon: Icon; show?: () => boolean; also?: string }
interface Group { key: string; label: string; icon: Icon; items: Item[] }
const TOP: Item[] = [{ to: '/', label: 'Today', icon: House }, { to: '/notifications', label: 'Notifications', icon: Bell }, { to: '/jobs', label: 'Jobs', icon: ClipboardList }];
const GROUPS: Group[] = [
  { key: 'sales', label: 'Sales', icon: Handshake, items: [
    { to: '/telegram', label: 'Telegram', icon: Telegram, show: () => may('telegram') },
    { to: '/opportunities', label: 'Opportunities', icon: Sparkles, show: () => may('opportunities.view') },
    { to: '/proformas', label: 'Proformas', icon: FileText, show: () => may('proformas.view') },
    { to: '/customers', label: 'Customers', icon: Users, show: () => may('customers.view') },
  ] },
  { key: 'buying', label: 'Buying & stock', icon: ShoppingCart, items: [
    { to: '/purchases', label: 'Purchases', icon: ShoppingCart, show: () => may('purchases.view') },
    { to: '/suppliers', label: 'Suppliers', icon: Truck, show: () => may('purchases.view') },
    { to: '/stock', label: 'Stock', icon: Boxes, show: () => may('stock.view') },
    { to: '/counts', label: 'Stock counts', icon: ClipboardCheck, show: () => may('counts.view') },
    { to: '/resources', label: 'Resource prices', icon: CircleDollarSign, show: () => may('costs') },
  ] },
  { key: 'finance', label: 'Finance', icon: Wallet, items: [
    { to: '/money/unpaid', label: 'Unpaid jobs', icon: Clock, show: () => may('money.all'), also: '/money' },
    { to: '/money/received', label: 'Payments received', icon: Receipt, show: () => may('money.all'), also: '/payments' },
    { to: '/money/expenses', label: 'Expenses', icon: Wallet, show: () => may('expenses') },
    { to: '/closing', label: 'Day closing', icon: CalendarCheck, show: () => may('closing') },
    { to: '/day', label: 'Daily report', icon: FileText, show: () => may('reports') },
    { to: '/reports', label: 'Reports', icon: BarChart3, show: () => may('reports') },
  ] },
  { key: 'settings', label: 'Settings', icon: Settings2, items: [
    { to: '/settings/company', label: 'Company', icon: Building2, show: () => may('admin'), also: '/settings' },
    { to: '/settings/prices', label: 'Price list', icon: Tags, show: () => may('admin') },
    { to: '/settings/staff', label: 'Staff', icon: UserCog, show: () => may('admin') },
    { to: '/settings/teams', label: 'Teams', icon: UsersRound, show: () => may('admin') },
    { to: '/settings/telegram', label: 'Telegram', icon: Telegram, show: () => may('admin') },
    { to: '/settings/history', label: 'Activity', icon: History, show: () => may('admin') },
    { to: '/settings/backup', label: 'Backup', icon: DatabaseBackup, show: () => may('admin') },
    { to: '/settings/account', label: 'My account', icon: UserRound },
  ] },
];
// The first five a person may open sit at the bottom of a phone; the bell is at the top.
const PHONE_BAR = ['/', '/jobs', '/opportunities', '/telegram', '/proformas', '/customers', '/stock', '/purchases'];
const visible = (item: Item) => item.show?.() ?? true;
/** `also` covers pages that belong to an item but live at another address, such as one receipt. */
function isCurrent({ to, also }: Item, path: string) {
  if (path === to || (to !== '/' && path.startsWith(`${to}/`))) return true;
  return also === '/payments' ? path.startsWith('/payments/') : path === also;
}
function canStay(path: string) {
  const [, section = ''] = path.split('/');
  if (section === 'opportunities') return may('opportunities.view');
  if (section === 'proformas') return may('proformas.view');
  if (section === 'customers') return may('customers.view');
  if (section === 'telegram') return may('telegram');
  if (section === 'resources') return may('costs');
  if (section === 'purchases' || section === 'suppliers') return may('purchases.view');
  if (section === 'money') return may('money.all');
  if (section === 'payments') return may('money.view');
  if (section === 'counts') return may('counts.view');
  if (section === 'stock') return may('stock.view');
  if (section === 'closing') return may('closing');
  if (section === 'day' || section === 'reports') return may('reports');
  return true;
}

const Badge = ({ n }: { n: number }) => <span className="badge" aria-label={t('{n} new', { n })}>{n > 99 ? '99+' : n}</span>;

/** Categories like Eco-Plus: one open at a time, collapsing cleanly on free-space click or when leaving the category. */
function MainMenu({ path, rail, news, chats, collapseKey }: { path: string; rail: boolean; news: number; chats: number; collapseKey: number }) {
  const groups = GROUPS.map((group) => ({ ...group, items: group.items.filter(visible) })).filter((group) => group.items.length);
  const here = groups.find((group) => group.items.some((item) => isCurrent(item, path)))?.key;
  const [open, setOpen] = useState<string | null>(() => here ?? null);
  const choose = (key: string | null) => { setOpen(key); remember('glamour-menu-open', key); };
  useEffect(() => { setOpen(here ?? null); }, [here, path]);
  useEffect(() => { if (collapseKey > 0) setOpen(null); }, [collapseKey]);
  const link = (item: Item, label?: string) => (
    <Link key={item.to} to={item.to} aria-current={isCurrent(item, path) ? 'page' : undefined} title={rail && label === undefined ? t(item.label) : undefined} onClick={() => { if (!groups.some((group) => group.items.some((sub) => sub.to === item.to))) choose(null); if (rail) (document.activeElement as HTMLElement | null)?.blur(); }}><item.icon size={20} aria-hidden /> <span>{t(label ?? item.label)}</span>{item.to === '/notifications' && news > 0 && <Badge n={news} />}{item.to === '/telegram' && chats > 0 && <Badge n={chats} />}</Link>
  );
  return (
    <nav className="nav" aria-label={t('Main menu')}>
      {TOP.map((item) => link(item))}
      {groups.some((group) => group.items.length > 1) && <div className="nav-head"><span>{t('Categories')}</span><button type="button" disabled={!open} onClick={() => choose(null)}>{t('Collapse all')}</button></div>}
      {groups.map((group) => {
        // A category with a single page is just that page.
        if (group.items.length === 1) return link(group.items[0]);
        const expanded = open === group.key;
        return (
          <div key={group.key} className={`nav-group ${expanded ? 'open' : ''} ${here === group.key ? 'here' : ''}`}>
            <button type="button" aria-expanded={rail ? undefined : expanded} aria-haspopup={rail ? 'true' : undefined} aria-label={t(group.label)} onClick={() => { if (!rail) choose(expanded ? null : group.key); }}><group.icon size={20} aria-hidden /> <span>{t(group.label)}</span>{!expanded && chats > 0 && group.items.some((item) => item.to === '/telegram') && <Badge n={chats} />}<ChevronDown className="chevron" size={20} aria-hidden /></button>
            {rail ? (
              <div className="nav-items"><div className="nav-title">{t(group.label)}</div>{group.items.map((item) => link(item, item.label))}</div>
            ) : (
              <div className="nav-items-wrap" aria-hidden={!expanded}>
                <div className="nav-items">{group.items.map((item) => link(item, item.label))}</div>
              </div>
            )}
          </div>
        );
      })}
    </nav>
  );
}

const WIDE = '(min-width: 821px)';
function Shell({ state, onSession, done }: { state: Session; onSession: (next: Session) => void; done: () => void }) {
  const { path } = useLocation();
  const [open, setOpen] = useState(false);
  const [finding, setFinding] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [collapseKey, setCollapseKey] = useState(0);
  const [switchingId, setSwitchingId] = useState<number | null>(null);
  const [switching, setSwitching] = useState(false);
  const [guide, setGuide] = useState(0);
  const [small, setSmall] = useState(() => remembered('glamour-menu-small', false));
  const [wide, setWide] = useState(() => matchMedia(WIDE).matches);
  const user = state.user ?? session().user!;
  const demo = state.demo;
  const news = useNews(path, user.id);
  const chats: number = useApi(may('telegram') ? '/telegram/new' : null, 30_000).data?.count ?? 0;
  const rail = small && wide;
  const collapseMenu = () => { setCollapseKey((n) => n + 1); setPickerOpen(false); };
  useEffect(() => { setOpen(false); setFinding(false); setPickerOpen(false); }, [path]);
  useEffect(() => { if (practiceEnded()) window.setTimeout(() => toast(t('This practice has ended. Start it again.')), 300); }, []);
  useEffect(() => {
    const disconnect = connectLive();
    return disconnect;
  }, [user.id]);
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setFinding(true); }
      if (event.key === 'Escape') { setOpen(false); collapseMenu(); }
    };
    const screen = matchMedia(WIDE);
    const resized = () => setWide(screen.matches);
    window.addEventListener('keydown', shortcut);
    screen.addEventListener('change', resized);
    return () => { window.removeEventListener('keydown', shortcut); screen.removeEventListener('change', resized); };
  }, []);
  const switchTo = (targetId: number) => {
    if (targetId === user.id) { setPickerOpen(false); return; }
    leave(async () => {
      setSwitching(true); setSwitchingId(targetId);
      try {
        const res = await send('POST', '/demo-login', { id: targetId });
        const next = res?.session as Session | undefined;
        if (next) {
          onSession(next);
          if (!canStay(path)) navigate('/', true);
          window.dispatchEvent(new Event('data-changed'));
          if (next.user) toast(t('Switched to {name} ({role})', { name: next.user.name, role: t(ROLES[next.user.role]) }));
        } else {
          await done();
        }
        setPickerOpen(false);
        setOpen(false);
      } catch (problem) {
        toast((problem as Error).message);
      } finally {
        setSwitching(false);
        setSwitchingId(null);
      }
    });
  };
  const signOutNow = () => state.practice ? leavePractice() : leave(async () => {
    setSwitching(true);
    try {
      const res = await send('POST', '/logout');
      navigate('/', true);
      if (res?.session) onSession(res.session as Session);
      else window.dispatchEvent(new Event('session-changed'));
    } finally {
      setSwitching(false);
    }
  });
  const shrink = () => { setSmall(!small); remember('glamour-menu-small', !small); setPickerOpen(false); };
  const bar = [...TOP, ...GROUPS.flatMap((group) => group.items)].filter((item) => PHONE_BAR.includes(item.to) && visible(item)).sort((a, b) => PHONE_BAR.indexOf(a.to) - PHONE_BAR.indexOf(b.to)).slice(0, 5);
  const signOut = state.practice ? t('Leave the practice') : demo ? t('Switch person') : t('Sign out');
  return (
    <div className={`${rail ? 'shell small-menu' : 'shell'}${state.practice ? ' practising' : ''}${switching ? ' is-switching' : ''}`}>
      {switching && <div className="switch-bar" aria-hidden />}
      <aside className={open ? 'sidebar open' : 'sidebar'} onClick={(event) => {
        if (!(event.target as Element).closest('a, button, .nav-group, .nav-head, .switcher-panel, .theme-toggle')) collapseMenu();
      }}>
        <div className="brand"><Link to="/" aria-label={t('Today')}>{rail ? <img src="/icon.svg" alt="" /> : <Logo />}</Link>
          <button type="button" className="icon-button shrink" aria-label={rail ? t('Expand menu') : t('Shrink menu')} title={rail ? t('Expand menu') : t('Shrink menu')} onClick={shrink}>{rail ? <PanelLeftOpen size={20} /> : <PanelLeftClose size={20} />}</button></div>
        <button type="button" className="find" aria-label={t('Find')} title={rail ? `${t('Find')} (Ctrl K)` : undefined} onClick={() => { setOpen(false); setFinding(true); }}><Search size={20} aria-hidden /> <span>{t('Find')}</span><Kbd>Ctrl K</Kbd></button>
        <MainMenu path={path} rail={rail} news={news} chats={chats} collapseKey={collapseKey} />
        <div className="who">
          <div className="prefs"><ThemeToggle /><LanguageButton /></div>
          {demo && pickerOpen && !rail && (
            <div className="switcher-panel" role="group" aria-label={t('Switch person')}>
              {demo.map((person) => {
                const active = person.id === user.id;
                const loading = switchingId === person.id;
                return (
                  <button key={person.id} type="button" className={`switcher-item${active ? ' active' : ''}`} disabled={switching} aria-current={active ? 'true' : undefined} onClick={() => switchTo(person.id)}>
                    <Person name={person.name} />
                    <span className="switcher-role">{t(ROLES[person.role])}</span>
                    {loading ? <span className="switch-spinner" aria-hidden /> : active ? <Check size={16} aria-hidden /> : null}
                  </button>
                );
              })}
              <button type="button" className="switcher-exit" disabled={switching} onClick={signOutNow}><LogOut size={16} aria-hidden /> <span>{t('Back to sign-in screen')}</span></button>
            </div>
          )}
          {!state.practice && !rail && <PracticeButton className="practise"><Sparkles size={20} aria-hidden /> <span>{t('Practise')}</span></PracticeButton>}
          <button type="button" aria-label={signOut} aria-expanded={demo && !rail ? pickerOpen : undefined} title={rail ? `${user.name}: ${signOut}` : undefined} onClick={() => { if (demo && !rail) setPickerOpen((prev) => !prev); else signOutNow(); }}><LogOut size={20} aria-hidden /> <span>{signOut}</span>{demo && !rail && <ChevronDown className={`chevron switcher-chevron${pickerOpen ? ' open' : ''}`} size={18} aria-hidden />}</button>
          {demo && !rail ? (
            <button type="button" key={user.id} className="me me-enter me-button" onClick={() => setPickerOpen((prev) => !prev)}>
              <Avatar initials={[...user.name][0]?.toUpperCase()} aria-hidden />
              <div className="name"><strong>{user.name}</strong>{t(ROLES[user.role])}</div>
            </button>
          ) : (
            <div key={user.id} className="me me-enter" title={rail ? `${user.name}, ${t(ROLES[user.role])}` : undefined}>
              <Avatar initials={[...user.name][0]?.toUpperCase()} aria-hidden />
              <div className="name"><strong>{user.name}</strong>{t(ROLES[user.role])}</div>
            </div>
          )}
        </div>
      </aside>
      {open && <button type="button" className="scrim" aria-label={t('Close menu')} onClick={() => { setOpen(false); collapseMenu(); }} />}
      <main>
        {state.practice && <PracticeBar onLessons={() => { keepPractice({ ...practice()!, lesson: null, step: 0 }); setGuide(guide + 1); }} />}
        <div className="topbar"><Link to="/" className="logo" aria-label={t('Today')}><Logo /></Link><div>
          <Link to="/notifications" className="icon-button bell" aria-label={news ? `${t('Notifications')}, ${t('{n} new', { n: news })}` : t('Notifications')}><Bell size={20} aria-hidden />{news > 0 && <span className="badge" aria-hidden>{news > 99 ? '99+' : news}</span>}</Link>
          <button type="button" className="icon-button" aria-label={t('Search')} onClick={() => setFinding(true)}><Search size={20} /></button>
          <button type="button" className="icon-button" aria-label={t('Open menu')} aria-expanded={open} onClick={() => setOpen(true)}><Menu size={20} /></button>
        </div></div>
        {demo && <div className="demo-bar">{t('Sample data. Everything here is invented and resets when the demo restarts.')}</div>}
        <div key={`${user.id}:${path.startsWith('/telegram') ? '/telegram' : path}`} className="view-enter"><Routes path={path} /></div>
        <nav className="bottom-nav no-print" aria-label={t('Main menu')}>{bar.map((item) => <Link key={item.to} to={item.to} aria-current={isCurrent(item, path) ? 'page' : undefined}><span className="bar-icon"><item.icon size={20} aria-hidden />{item.to === '/telegram' && chats > 0 && <span className="badge" aria-label={t('{n} new', { n: chats })}>{chats > 99 ? '99+' : chats}</span>}</span>{t(item.label)}</Link>)}</nav>
      </main>
      {state.practice && practice() && <Guide key={guide} />}
      {finding && <Finder onClose={() => setFinding(false)} />}
      <LeaveDialog />
    </div>
  );
}

function Routes({ path }: { path: string }) {
  const [, section = '', id = '', action = ''] = path.split('/');
  const number = /^\d+$/.test(id) ? Number(id) : 0;
  const missing = <Page title={t('Page not found')}><p>{t('This page does not exist, or your account cannot open it')}</p></Page>;
  switch (section) {
    case '': return <Today />;
    case 'notifications': return <NotificationsPage />;
    case 'opportunities':
      if (!may('opportunities.view')) return missing;
      if (!id) return <OpportunitiesPage />;
      if (id === 'new' || action === 'edit') return may('opportunities.edit') ? <OpportunityEditor key={number} id={number} /> : missing;
      return number ? <OpportunityPage key={number} id={number} /> : missing;
    case 'telegram': return may('telegram') ? <TelegramPage id={number} /> : missing;
    case 'resources': return may('costs') ? <ResourcesPage /> : missing;
    case 'customers': if (!may('customers.view')) return missing; return !id ? <CustomersPage /> : number ? <CustomerPage key={number} id={number} /> : missing;
    case 'proformas':
      if (!may('proformas.view')) return missing;
      if (!id) return <ProformasPage />;
      if (action === 'edit') return may('proformas.edit') && number ? <ProformaEditor key={number} id={number} /> : missing;
      return number ? <ProformaPage key={number} id={number} /> : missing;
    case 'jobs':
      if (!id) return <JobsPage />;
      if (id === 'new' || action === 'edit') return may('jobs.edit') ? <JobEditor key={number} id={number} /> : missing;
      if (action === 'ticket') return <JobTicket key={number} id={number} />;
      return number ? <JobPage key={number} id={number} /> : missing;
    case 'stock': return !id ? <StockPage /> : number ? <MaterialPage key={number} id={number} /> : missing;
    case 'purchases':
      if (!may('purchases.view')) return missing;
      if (!id) return <PurchasesPage />;
      if (id === 'new' || action === 'edit') return may('purchases.edit') ? <PurchaseEditor key={number} id={number} /> : missing;
      if (action === 'print') return may('costs') && number ? <PurchaseOrder key={number} id={number} /> : missing;
      return number ? <PurchasePage key={number} id={number} /> : missing;
    case 'suppliers': if (!may('purchases.view')) return missing; return !id ? <SuppliersPage /> : number ? <SupplierPage key={number} id={number} /> : missing;
    case 'money': return may('money.all') ? <MoneyPage tab={id || 'unpaid'} /> : missing;
    case 'payments': return may('money.view') && number ? <ReceiptPage key={number} id={number} /> : missing;
    case 'counts': if (!may('counts.view')) return missing; return !id ? <CountsPage /> : number ? <CountPage key={number} id={number} /> : missing;
    case 'closing': return may('closing') ? <ClosingPage /> : missing;
    case 'day': return may('reports') ? <DayPage /> : missing;
    case 'reports': return may('reports') ? <ReportsPage /> : missing;
    case 'settings': return <SettingsPage tab={id} />;
    default: return missing;
  }
}

function Finder({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('');
  const settled = useDebounced(q.trim());
  const { data } = useApi(settled.length > 1 ? `/search?q=${encodeURIComponent(settled)}` : null);
  const rows: Row[] = settled.length > 1 ? data?.rows ?? [] : [];
  return (
    <Dialog title={t('Find')} className="dialog-top" onBackdrop onClose={onClose}>
      <div className="dialog-body" style={{ paddingBottom: 12 }}><SearchBox value={q} onChange={setQ} placeholder={t('Find a name, phone or number')} /></div>
      <ul className="rows find-results">{rows.map((row) => <li key={row.link} style={{ display: 'block', padding: 0 }}><Link to={row.link} onClick={onClose}>{row.title}<span className="sub">{t(row.kind)} · {row.detail}</span></Link></li>)}</ul>
      {settled.length > 1 && data && !rows.length && <p className="empty">{t('Nothing found for “{q}”', { q: settled })}</p>}
    </Dialog>
  );
}
