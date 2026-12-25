// The practice guide: it points at one thing at a time, and waits until the person has done it.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, Circle, List, LogOut, Sparkles, X } from './icons.ts';
import { mayPractise, PRACTICE, ROLES, type PracticePerson } from '../shared/domain.ts';
import { t } from './i18n.ts';
import { keepPractice, leavePractice, navigate, practice, session, startPractice, toast, useLocation } from './lib.tsx';
import { LESSONS, type Step } from './lessons.tsx';
import { Button, Dialog, remember, remembered } from './ui.tsx';

const workOf = (person: PracticePerson) => (person === 'dawit' ? t('Design') : person === 'yared' ? t('Printing') : t(ROLES[PRACTICE[person]]));

/** Opens the practice, after asking whose work when there is a choice. */
export function PracticeButton({ children, ...rest }: { className?: string; kind?: 'plain' | 'primary'; children?: React.ReactNode }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const mine = (Object.keys(PRACTICE) as PracticePerson[]).filter((person) => mayPractise(session().user!.role, person));
  const start = async (person: PracticePerson) => {
    setBusy(true);
    try { await startPractice(person); } catch (problem) { toast((problem as Error).message); setBusy(false); }
  };
  return (
    <>
      {children ? <button type="button" className={rest.className} disabled={busy} onClick={() => setAsking(true)}>{children}</button>
        : <Button {...rest} icon={Sparkles} disabled={busy} onClick={() => setAsking(true)}>{t('Practise')}</Button>}
      {asking && (
        <Dialog title={t('Practise the work')} onClose={() => setAsking(false)}>
          <div className="dialog-body">
            <p>{t('You practise with invented records. Nothing you do there changes the real work, so press whatever you like.')}</p>
            {mine.length > 1 && <p className="muted">{t('Whose work do you want to practise?')}</p>}
            <div className="lesson-list">{mine.map((person) => <button key={person} type="button" disabled={busy} onClick={() => start(person)}><Sparkles size={20} aria-hidden /><span><strong>{mine.length > 1 ? workOf(person) : t('Start practising')}</strong><span className="sub">{t('{n} exercises', { n: LESSONS[person].length })}</span></span></button>)}</div>
          </div>
        </Dialog>
      )}
    </>
  );
}

// ---------------------------------------------------------------- finding things on the screen
const words = (element: Element | null | undefined) => (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
function shows(element: Element) {
  if (element.closest('.guide, [aria-hidden="true"]')) return false;
  const box = element.getBoundingClientRect();
  // The closed menu of a phone waits beside the screen. A board that is wider than the screen can be moved into sight.
  return box.width > 0 && box.height > 0 && (box.right > 4 || !element.closest('.sidebar')) && getComputedStyle(element).visibility !== 'hidden';
}
const openWindow = () => [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].pop() ?? null;
const scope = () => openWindow() ?? document.querySelector('.view-enter') ?? document.body;
interface Found { element: Element; /** Something to press before the real target can be seen. */ first?: string }

function findMenu(to: string): Found | null {
  if (openWindow()) return null;
  const links = [...document.querySelectorAll(`.sidebar a[href="${to}"], .bottom-nav a[href="${to}"], .topbar a[href="${to}"]`)].filter((link) => !link.closest('.brand') && !link.classList.contains('logo'));
  const seen = links.find(shows);
  if (seen) return { element: seen };
  const group = links.map((link) => link.closest('.nav-group')?.querySelector(':scope > button')).find((button) => button && shows(button));
  if (group) return { element: group, first: t('First open “{name}” in the menu.', { name: group.getAttribute('aria-label') ?? '' }) };
  const menu = document.querySelector('.topbar button[aria-expanded]');
  return menu && shows(menu) ? { element: menu, first: t('First open the menu.') } : null;
}
function find(step: Step): Found | null {
  if (step.menu) return findMenu(step.menu);
  const vars = Object.fromEntries(Object.entries(step.vars ?? {}).map(([key, value]) => [key, t(value)]));
  const root = scope();
  const first = (selector: string, fits: (element: Element) => boolean = () => true) => [...root.querySelectorAll(selector)].find((element) => shows(element) && fits(element));
  let element: Element | null | undefined;
  if (step.css) element = step.css.startsWith('.view-enter') ? [...document.querySelectorAll(step.css)].find(shows) : first(step.css);
  else if (step.open) element = first('a[href]', (link) => words(link).startsWith(step.open!));
  else if (step.press) { const label = t(step.press, vars); element = first('button, a', (button) => words(button) === label || button.getAttribute('aria-label') === label); }
  else if (step.field) { const label = t(step.field, vars); element = first('.field', (field) => { const name = words(field.querySelector('label')); return name === label || name.startsWith(`${label} (`); }); }
  else if (step.choose) { const label = t(step.choose); element = first('.choice label', (choice) => words(choice).startsWith(label)); }
  else if (step.panel) { const label = t(step.panel); element = first('.panel', (panel) => words(panel.querySelector('h2, h3')).startsWith(label)); }
  return element ? { element } : null;
}
const show = (element: Element) => element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'auto' });
const asksForText = (step: Step) => Boolean(step.field || (step.css && step.eg));
const onlyShown = (step: Step) => Boolean(step.look || step.panel || (step.css && !step.eg && !step.saved && !step.click));
function isFilled(step: Step, element: Element) {
  if (step.choose) return Boolean(element.querySelector<HTMLInputElement>('input')?.checked);
  if (element.querySelector('.picked')) return true;
  if (step.pick) return Boolean(element.querySelector<HTMLInputElement>('.sr-proxy')?.value);
  const box = element.matches('input, textarea') ? element : element.querySelector('input:not([type=radio], [type=checkbox]), textarea');
  return Boolean((box as HTMLInputElement | null)?.value.trim());
}

// ---------------------------------------------------------------- the guide
interface View { left: number; top: number; width: number; height: number }
type Seen = { box: View; first?: string; ready: boolean; /** Scrolled out of sight. */ away: boolean } | null;

export function Guide() {
  const { path } = useLocation();
  const saved = practice()!;
  const person = saved.person;
  const doneKey = `glamour-practised-${person}`;
  const lessons = LESSONS[person];
  const [lesson, setLesson] = useState(saved.lesson);
  const [at, setAt] = useState(saved.step);
  const [choosing, setChoosing] = useState(!saved.lesson);
  const [finished, setFinished] = useState<string | null>(null);
  const [done, setDone] = useState<string[]>(() => remembered(doneKey, []));
  const [seen, setSeen] = useState<Seen>(null);
  const [lost, setLost] = useState(false);
  const [host, setHost] = useState<HTMLElement>(document.body);
  const current = lessons.find((row) => row.key === lesson);
  const step = current?.steps[at];

  const go = useCallback((next: number) => { setSeen(null); setLost(false); setAt(next); keepPractice({ ...practice()!, step: next }); }, []);
  const choose = (key: string | null) => {
    setChoosing(!key); setLesson(key); setFinished(null);
    keepPractice({ ...practice()!, lesson: key, step: 0, place: '/' });
    go(0);
    setHost(document.body);
    if (key) navigate('/');
  };
  // The last step of a lesson was done.
  useEffect(() => {
    if (!current || step) return;
    const next = [...new Set([...done, current.key])];
    setDone(next); remember(doneKey, next); setFinished(current.title); setLesson(null); setChoosing(true);
    keepPractice({ ...practice()!, lesson: null, step: 0 });
  }, [current, step]);

  useEffect(() => {
    if (!step || choosing) return;
    let since = Date.now();
    let shown: Element | null = null;
    let over = false;
    const finish = () => { if (!over) { over = true; go(at + 1); } };
    const look = () => {
      if (over) return;
      const top = openWindow();
      setHost(top ?? document.body);
      if (step.menu && location.pathname === step.menu && !top) return finish();
      const target = find(step);
      if (!target) {
        shown = null;
        setSeen(null);
        const waited = Date.now() - since;
        if (step.optional && waited > 1200) return finish();
        // Its window was closed: back to the step that opens it.
        if (step.in && !top && waited > 1200) { over = true; let back = at; while (back > 0 && current!.steps[back].in) back--; return go(back); }
        setLost(waited > 2500);
        return;
      }
      since = Date.now();
      setLost(false);
      const { element, first } = target;
      if (element !== shown) {
        shown = element;
        const box = element.getBoundingClientRect();
        if (box.height > innerHeight * 0.6) { if (box.top > innerHeight * 0.5 || box.bottom < 200) scrollBy(0, box.top - 140); }
        else if (box.top < 90 || box.bottom > innerHeight - 90 || box.left < 0 || box.right > innerWidth || asksForText(step)) show(element);
        const state = practice()!;
        if (state.place !== location.pathname) keepPractice({ ...state, place: location.pathname });
      }
      const ready = (onlyShown(step) && !(step.until && document.querySelector(step.until))) || ((asksForText(step) || Boolean(step.choose)) && isFilled(step, element));
      if (step.pick && ready) return finish();
      const box = element.getBoundingClientRect();
      const next = { box: { left: box.left, top: box.top, width: box.width, height: box.height }, first, ready, away: box.bottom < 60 || box.top > innerHeight - 30 || box.right < 20 || box.left > innerWidth - 20 };
      setSeen((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
    };
    const target = (event: Event) => { const found = find(step); return found && !found.first && found.element.contains(event.target as Node) ? found.element : null; };
    const pressed = (event: Event) => { if ((step.press || step.open || step.click) && !step.look && !step.saved && target(event)) window.setTimeout(finish, 0); };
    // Choosing an answer is one press, so the guide goes on by itself.
    const chosen = (event: Event) => { if (step.choose && target(event)) window.setTimeout(finish, 350); };
    const left = (event: FocusEvent) => {
      const field = asksForText(step) && !step.pick ? target(event) : null;
      const to = event.relatedTarget as Element | null;
      if (field && to && !field.contains(to) && !to.closest('.guide') && isFilled(step, field)) window.setTimeout(finish, 150);
    };
    // A person who already knows the way may be ahead of the guide.
    const stored = (event: Event) => {
      const index = current!.steps.findIndex((row, i) => i >= at && row.saved?.test((event as CustomEvent<string>).detail.split('?')[0]));
      if (index >= 0 && !over) { over = true; go(index + 1); }
    };
    look();
    const timer = window.setInterval(look, 150);
    document.addEventListener('click', pressed, true);
    document.addEventListener('click', chosen, true);
    document.addEventListener('focusout', left, true);
    document.addEventListener('scroll', look, true);
    window.addEventListener('resize', look);
    window.addEventListener('saved', stored);
    return () => {
      over = true;
      window.clearInterval(timer);
      document.removeEventListener('click', pressed, true); document.removeEventListener('click', chosen, true); document.removeEventListener('focusout', left, true);
      document.removeEventListener('scroll', look, true); window.removeEventListener('resize', look); window.removeEventListener('saved', stored);
    };
  }, [step, at, choosing, current, go]);

  if (choosing) return (
    <Dialog title={finished ? t('Well done') : t('What do you want to practise?')} onClose={() => setChoosing(false)}>
      <div className="dialog-body">
        {finished && <div className="notice" role="status">{t('You finished “{name}”. Choose the next one, or do it again.', { name: t(finished) })}</div>}
        <p className="muted">{t('{a} of {b}', { a: lessons.filter((row) => done.includes(row.key)).length, b: lessons.length })} · {workOf(person)}</p>
        <div className="lesson-list">{lessons.map((row) => <button key={row.key} type="button" data-lesson={row.key} onClick={() => choose(row.key)}>{done.includes(row.key) ? <CheckCircle2 size={20} color="var(--good)" aria-label={t('Done')} /> : <Circle size={20} aria-hidden />}<span><strong>{t(row.title)}</strong></span></button>)}</div>
      </div>
      <footer><Button onClick={() => setChoosing(false)}>{t('Look around by myself')}</Button></footer>
    </Dialog>
  );
  if (!step || !current) return null;
  const blocked = lost && !step.in && Boolean(openWindow());
  return createPortal(
    <Layer key={host === document.body ? 'page' : 'window'} seen={seen} step={step} at={at}>
      <div className="guide-top"><span>{t('Practice')} · {t('{a} of {b}', { a: at + 1, b: current.steps.length })}</span><button type="button" className="icon-button" aria-label={t('Stop this exercise')} title={t('Stop this exercise')} onClick={() => { setLesson(null); keepPractice({ ...saved, ...practice()!, lesson: null, step: 0 }); }}><X size={18} aria-hidden /></button></div>
      <p aria-live="polite">{seen?.first && <strong>{seen.first} </strong>}{t(step.say)}</p>
      {step.eg && !seen?.ready && <p className="guide-eg">{t('For example')}: <strong>{step.field === 'What to count' || step.field === 'Team' ? t(step.eg) : step.eg}</strong></p>}
      {lost && <p className="guide-lost">{blocked ? t('Close the open window to go on.') : t('This is not on the page you are looking at.')}</p>}
      <div className="guide-foot">
        <button type="button" className="link" onClick={() => go(at + 1)}>{t('Skip this step')}</button>
        {seen?.away ? <Button kind="primary" onClick={() => { const found = find(step); if (found) show(found.element); }}>{t('Show me where')}</Button> : lost && !blocked && practice()!.place !== path ? <Button kind="primary" onClick={() => navigate(practice()!.place)}>{t('Go back to the exercise')}</Button>
          : (onlyShown(step) || asksForText(step) || step.choose) && !step.pick && <Button kind="primary" className="guide-next" disabled={!seen?.ready} onClick={() => go(at + 1)}>{t('Next')}</Button>}
      </div>
    </Layer>, host);
}

const GAP = 14;
/** Lies above everything, also above an open window, and lets every press through except on the card. */
function Layer({ seen, step, at, children }: { seen: Seen; step: Step; at: number; children: React.ReactNode }) {
  const layer = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const [spot, setSpot] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => { const box = layer.current!; if (box.isConnected && !box.matches(':popover-open')) box.showPopover(); }, []);
  useLayoutEffect(() => {
    const { offsetWidth: width, offsetHeight: height } = card.current!;
    const place = (left: number, top: number) => setSpot((old) => (old && Math.abs(old.left - left) < 1 && Math.abs(old.top - top) < 1 ? old : { left, top }));
    const narrow = innerWidth <= 820;
    const low = innerHeight - height - (narrow && !openWindow() ? 76 : 16);
    if (!seen || seen.away) return place(narrow ? (innerWidth - width) / 2 : innerWidth - width - 24, low);
    const { left, top, width: wide, height: tall } = seen.box;
    const middle = Math.min(Math.max(top + tall / 2 - height / 2, 12), innerHeight - height - 12);
    // The bar that says this is practice stays in sight.
    const under = (document.querySelector('.practice-bar')?.getBoundingClientRect().bottom ?? 0) + 8;
    const across = Math.min(Math.max(left + wide / 2 - width / 2, 12), innerWidth - width - 12);
    if (narrow) {
      // Lists open below a field, so the card stays above it.
      if (top > height + under + 8) return place(across, asksForText(step) ? top - height - GAP : under);
      return place(across, Math.min(Math.max(top + tall + GAP, 12), low));
    }
    if (left + wide + GAP + width < innerWidth - 12) return place(left + wide + GAP, middle);
    if (left - GAP - width > 12) return place(left - GAP - width, middle);
    if (!asksForText(step) && top + tall + GAP + height < innerHeight - 12) return place(across, top + tall + GAP);
    if (top - GAP - height > 12) return place(across, top - GAP - height);
    place(innerWidth - width - 24, low);
  });
  const press = seen && (seen.first || !(onlyShown(step) || asksForText(step)));
  return (
    <div className="guide" popover="manual" ref={layer} data-step={at} data-does={seen ? (press ? 'press' : asksForText(step) ? 'type' : 'read') : ''} data-eg={step.eg} data-pick={step.pick}>
      {seen && <div className={press ? 'guide-ring press' : 'guide-ring'} aria-hidden style={{ left: seen.box.left - 5, top: seen.box.top - 5, width: seen.box.width + 10, height: seen.box.height + 10 }} />}
      {press && <svg className="guide-hand" aria-hidden viewBox="0 0 24 24" style={{ left: Math.min(seen.box.left + seen.box.width / 2, innerWidth - 34), top: seen.box.top + seen.box.height * 0.6 }}><path d="M5 2l14 11.2-6.3.9 3.6 6.9-2.9 1.5-3.6-7L5 20z" /></svg>}
      <div className="guide-card" role="region" aria-label={t('Practice')} ref={card} style={spot ? { left: spot.left, top: spot.top } : { visibility: 'hidden' }}>{children}</div>
    </div>
  );
}

/** Always on top while practising, so nobody takes it for the real system. */
export function PracticeBar({ onLessons }: { onLessons: () => void }) {
  const { user } = session();
  return (
    <div className="practice-bar no-print" role="status">
      <div><strong>{t('PRACTICE, not real')}</strong> <span>{t('Everything here is invented. The real work does not change.')} {t('You are {name}, {role}.', { name: user!.name, role: t(ROLES[user!.role]) })}</span></div>
      <div className="actions"><Button icon={List} onClick={onLessons}>{t('Exercises')}</Button><Button icon={LogOut} onClick={leavePractice}>{t('Leave the practice')}</Button></div>
    </div>
  );
}
