import { useCallback, useEffect, useRef, useState, type AnchorHTMLAttributes } from 'react';
import { can, type Permission, type PracticePerson, type Role, type Settings } from '../shared/domain.ts';
import { t } from './i18n.ts';

export type Row = Record<string, any>;

// ---------------------------------------------------------------- practice
/** Kept for this browser tab only, so another tab goes on with the real work. */
export interface PracticeState { token: string; person: PracticePerson; lesson: string | null; step: number; place: string }
const PRACTICE_KEY = 'glamour-practice';
let practising: PracticeState | null = null;
try { practising = JSON.parse(sessionStorage.getItem(PRACTICE_KEY) ?? 'null'); } catch { /* storage is off */ }
export const practice = () => practising;
export function keepPractice(next: PracticeState | null) {
  practising = next;
  try { if (next) sessionStorage.setItem(PRACTICE_KEY, JSON.stringify(next)); else sessionStorage.removeItem(PRACTICE_KEY); } catch { /* it lasts until the page is loaded again */ }
}
/** Both start with a fresh page, so nothing from one system stays on screen in the other. */
export async function startPractice(person: PracticePerson) {
  const { token } = await request('POST', '/practice', { person });
  keepPractice({ token, person, lesson: null, step: 0, place: '/' });
  isUnsaved = null;
  location.assign('/');
}
export async function leavePractice() {
  await request('DELETE', '/practice', {}).catch(() => undefined);
  endPractice();
}
const ENDED_KEY = 'glamour-practice-ended';
/** True once, on the first page after the practice was closed by the server. */
export function practiceEnded() {
  try { const ended = sessionStorage.getItem(ENDED_KEY) === '1'; sessionStorage.removeItem(ENDED_KEY); return ended; } catch { return false; }
}
function endPractice() { keepPractice(null); isUnsaved = null; location.assign('/'); }
/** For addresses the browser opens by itself, where a header cannot be added. */
export const apiAddress = (path: string) => `/api${path}${practising ? `${path.includes('?') ? '&' : '?'}practice=${practising.token}` : ''}`;
const headers = (type?: string) => ({ ...(type ? { 'Content-Type': type } : {}), ...(practising ? { 'X-Practice': practising.token } : {}) });
/** The practice guide moves on when something was really saved. */
const tellSaved = (method: string, path: string) => window.dispatchEvent(new CustomEvent('saved', { detail: `${method} ${path}` }));

// ---------------------------------------------------------------- requests
export class ApiError extends Error {
  status: number;
  data: Row;
  constructor(status: number, data: Row) {
    const vars = Object.fromEntries(Object.entries(data.vars ?? {}).map(([key, value]) => [key, typeof value === 'string' ? t(value) : value]));
    super(t(data.error ?? 'Something went wrong on the server. Nothing was saved.', vars as Row));
    this.status = status;
    this.data = data;
  }
}
async function request(method: string, path: string, body?: Row): Promise<any> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { method, headers: headers(body && 'application/json'), body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new ApiError(0, { error: 'The server cannot be reached. Check the connection and try again.' });
  }
  const data = await response.json().catch(() => ({}));
  if (response.ok) return data;
  if (response.status === 410 && practising) {
    try { sessionStorage.setItem(ENDED_KEY, '1'); } catch { /* it ends without a message */ }
    endPractice();
  }
  if (response.status === 401 && path !== '/login') window.dispatchEvent(new Event('signed-out'));
  throw new ApiError(response.status, data);
}
export const get = (path: string) => request('GET', path);
/** Saves something, then refreshes every list on screen. */
export async function send(method: 'POST' | 'PUT' | 'DELETE', path: string, body: Row = {}) {
  const result = await request(method, path, body);
  tellSaved(method, path);
  window.dispatchEvent(new Event('data-changed'));
  return result;
}

/** Sends a file as it is, then refreshes every list on screen. */
export async function upload(path: string, file: File): Promise<any> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { method: 'POST', headers: headers('application/octet-stream'), body: file });
  } catch {
    throw new ApiError(0, { error: 'The server cannot be reached. Check the connection and try again.' });
  }
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) window.dispatchEvent(new Event('signed-out'));
  if (!response.ok) throw new ApiError(response.status, data);
  tellSaved('POST', path);
  window.dispatchEvent(new Event('data-changed'));
  return data;
}

/** Opens a Server-Sent Events connection so job moves and notices appear across phones and computers right away. */
export function connectLive(): () => void {
  let source: EventSource | null = null;
  let fallback: number | null = null;
  const stopFallback = () => { if (fallback !== null) { window.clearInterval(fallback); fallback = null; } };
  const startFallback = () => {
    if (fallback !== null) return;
    fallback = window.setInterval(() => { if (!document.hidden) window.dispatchEvent(new Event('data-changed')); }, 10_000);
  };
  if (typeof EventSource === 'undefined') { startFallback(); return stopFallback; }
  try {
    source = new EventSource(apiAddress('/events'));
    source.onopen = stopFallback;
    source.onerror = startFallback;
    source.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data) as { type?: string; link?: string; toast?: string; vars?: Record<string, unknown> };
        window.dispatchEvent(new Event('data-changed'));
        // Nobody needs to be told about the page they are looking at.
        if (payload.type === 'notice' && payload.toast && (payload.link !== location.pathname || document.hidden)) {
          const vars = Object.fromEntries(Object.entries(payload.vars ?? {}).map(([k, v]) => [k, typeof v === 'string' ? t(v) : v]));
          toast(t(payload.toast, vars as Row), { link: payload.link || undefined, kind: 'notice' });
        }
      } catch { /* ignore malformed event */ }
    };
  } catch { startFallback(); }
  return () => { stopFallback(); source?.close(); };
}

/** Loads data and keeps it current: via real-time events, after any save, when focused, and every 60s as fallback. */
export function useApi(path: string | null, every = 60_000): { data: Row | null; error: ApiError | null; reload: () => void } {
  const [state, setState] = useState<{ path: string | null; data: Row | null; error: ApiError | null }>({ path: null, data: null, error: null });
  const latest = useRef(0);
  const reload = useCallback(() => {
    if (!path) return;
    const ticket = ++latest.current;
    get(path).then(
      (data) => { if (ticket === latest.current) setState({ path, data, error: null }); },
      (error) => { if (ticket === latest.current) setState((old) => ({ path, data: old.path === path ? old.data : null, error })); },
    );
  }, [path]);
  useEffect(() => {
    reload();
    const visible = () => { if (!document.hidden) reload(); };
    const timer = setInterval(visible, every);
    window.addEventListener('data-changed', reload);
    window.addEventListener('focus', visible);
    return () => { latest.current++; clearInterval(timer); window.removeEventListener('data-changed', reload); window.removeEventListener('focus', visible); };
  }, [reload, every]);
  // While a filter changes, the previous rows of the same list stay visible instead of flashing empty.
  const sameList = state.path?.split('?')[0] === path?.split('?')[0];
  return { data: sameList ? state.data : null, error: sameList ? state.error : null, reload };
}

// ---------------------------------------------------------------- pages
const address = () => location.pathname + location.search;
let onScreen = address();
let isUnsaved: (() => boolean) | null = null;
/** Runs now, or once the person agrees to lose what they typed on this page. */
export function leave(run: () => void) {
  if (!isUnsaved?.()) return run();
  window.dispatchEvent(new CustomEvent('leave', { detail: () => { isUnsaved = null; run(); } }));
}
export function navigate(to: string, replace = false) {
  leave(() => {
    history[replace ? 'replaceState' : 'pushState'](null, '', to);
    onScreen = address();
    window.dispatchEvent(new Event('navigated'));
    if (!replace) window.scrollTo(0, 0);
  });
}
// The browser has already moved when it reports Back, so an unsaved page is put back before asking.
window.addEventListener('popstate', (event) => {
  if (!isUnsaved?.()) { onScreen = address(); return; }
  const target = address();
  event.stopImmediatePropagation();
  history.pushState(null, '', onScreen);
  navigate(target);
}, true);
/** Watches a form page. Call `saved` after saving, and `expect` just before filling the form in for the person. */
export function useUnsaved(form: unknown) {
  const now = JSON.stringify(form);
  const saved = useRef(now);
  const latest = useRef(now);
  const filling = useRef(false);
  if (filling.current && now !== latest.current) { saved.current = now; filling.current = false; }
  latest.current = now;
  useEffect(() => {
    const changed = () => latest.current !== saved.current;
    const closing = (event: BeforeUnloadEvent) => { if (isUnsaved && changed()) event.preventDefault(); };
    isUnsaved = changed;
    window.addEventListener('beforeunload', closing);
    return () => { isUnsaved = null; window.removeEventListener('beforeunload', closing); };
  }, []);
  return { saved: () => { saved.current = latest.current; }, expect: () => { filling.current = true; } };
}
export function useLocation() {
  const [url, setUrl] = useState(address);
  useEffect(() => {
    const update = () => setUrl(address());
    window.addEventListener('popstate', update);
    window.addEventListener('navigated', update);
    return () => { window.removeEventListener('popstate', update); window.removeEventListener('navigated', update); };
  }, []);
  const parsed = new URL(url, location.origin);
  return { path: parsed.pathname, query: parsed.searchParams };
}
export function Link({ to, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) {
  return (
    <a href={to} {...rest} onClick={(event) => {
      onClick?.(event);
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.button) return;
      event.preventDefault();
      navigate(to);
    }} />
  );
}

// ---------------------------------------------------------------- who is signed in
export interface Session {
  state: 'in' | 'out' | 'setup';
  user: { id: number; name: string; username: string; role: Role } | null;
  settings: Settings;
  needs_code: boolean;
  practice: PracticePerson | null;
  demo: { id: number; name: string; role: Role }[] | null;
}
let current: Session | null = null;
export const setSession = (session: Session) => { current = session; };
export const session = () => current!;
export const settings = () => current!.settings;
export const may = (permission: Permission) => Boolean(current?.user && can(current.user.role, permission));

// ---------------------------------------------------------------- small helpers
export interface ToastPayload { message: string; link?: string; kind?: 'info' | 'notice' }
export function toast(message: string, opts?: Omit<ToastPayload, 'message'>) {
  window.dispatchEvent(new CustomEvent<ToastPayload>('toast', { detail: { message, ...opts } }));
}

export function useDebounced<T>(value: T, wait = 200): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => { const timer = setTimeout(() => setSettled(value), wait); return () => clearTimeout(timer); }, [value, wait]);
  return settled;
}
export const params = (values: Record<string, string | undefined | false | null>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value) search.set(key, value);
  const text = search.toString();
  return text ? `?${text}` : '';
};

export function downloadCsv(name: string, headers: string[], rows: (string | number | null | undefined)[][]) {
  const cell = (value: string | number | null | undefined) => {
    let text = String(value ?? '');
    // A leading = + - @ would run as a formula in Excel when it comes from typed text.
    if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text) && !/^\+?[\d\s()-]+$/.test(text)) text = `'${text}`;
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const csv = [headers, ...rows].map((row) => row.map(cell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: `${name}.csv` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function parseCsv(source: string): string[][] {
  const text = source.replace(/^\ufeff/, '');
  const firstLine = text.split(/\r?\n/, 1)[0];
  const separator = [',', ';', '\t'].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0];
  const rows: string[][] = [];
  let row: string[] = [];
  let value = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { value += '"'; i++; } else if (char === '"') quoted = false; else value += char;
    } else if (char === '"') quoted = true;
    else if (char === separator) { row.push(value); value = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(value); rows.push(row); row = []; value = '';
    } else value += char;
  }
  if (value || row.length) { row.push(value); rows.push(row); }
  return rows.filter((cells) => cells.some((cell) => cell.trim()));
}
