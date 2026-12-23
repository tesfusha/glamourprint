import { useState } from 'react';
import { t } from './i18n.ts';
import { Moon, Sun } from './icons.ts';

const KEY = 'glamour-theme';
const isDark = () => document.documentElement.classList.contains('dark');
function apply(dark: boolean) {
  document.documentElement.classList.toggle('dark', dark);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#121212' : '#ffffff');
}
/** Runs before the first page is drawn. A new visitor starts in light mode. */
export function restoreTheme() {
  try { apply(localStorage.getItem(KEY) === 'dark'); } catch { /* storage is off */ }
  // Paper is white: dark mode would print a black border and pale text.
  let dark = false;
  addEventListener('beforeprint', () => { dark = isDark(); apply(false); });
  addEventListener('afterprint', () => apply(dark));
}
/** BoardUI's light and dark switch. */
export function ThemeToggle() {
  const [dark, setDark] = useState(isDark);
  const choose = (next: boolean) => { apply(next); setDark(next); try { localStorage.setItem(KEY, next ? 'dark' : 'light'); } catch { /* lasts until the page closes */ } };
  return (
    <div className="theme-toggle" role="group" aria-label={t('Theme')}>
      <button type="button" aria-pressed={!dark} aria-label={t('Light mode')} title={t('Light mode')} onClick={() => choose(false)}><Sun size={16} aria-hidden /></button>
      <button type="button" aria-pressed={dark} aria-label={t('Dark mode')} title={t('Dark mode')} onClick={() => choose(true)}><Moon size={16} aria-hidden /></button>
    </div>
  );
}
