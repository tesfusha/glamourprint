import { am } from './am.ts';

export type Lang = 'en' | 'am';
const KEY = 'glamour-language';
let current: Lang = 'en';
try { if (localStorage.getItem(KEY) === 'am') current = 'am'; } catch { /* storage is off: stay in English */ }

export const lang = () => current;
export function setLang(next: Lang) {
  current = next;
  try { localStorage.setItem(KEY, next); } catch { /* the choice lasts until the page closes */ }
  window.dispatchEvent(new Event('language-changed'));
}
/** English text is the key. A sentence without a translation shows in English. */
export function t(text: string, vars: Record<string, string | number> = {}): string {
  const template = current === 'am' ? am[text] ?? text : text;
  return template.replace(/\{(\w+)\}/g, (match, name) => (name in vars ? String(vars[name]) : match));
}
