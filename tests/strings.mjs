// Lists every sentence the interface shows, for the translation test.
import { readdirSync, readFileSync } from 'node:fs';
import * as domain from '../shared/domain.ts';
import { loadCatalog, optionsOf } from '../server/catalog.ts';

const files = [...readdirSync('src').map((f) => `src/${f}`), ...readdirSync('src/pages').map((f) => `src/pages/${f}`)].filter((f) => f.endsWith('.tsx'));
export function strings() {
  const found = new Set();
  const add = (text) => found.add(text.replace(/\\'/g, "'"));
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)) add(match[1]);
    // Lists whose labels are passed to t() later.
    for (const match of source.matchAll(/label: '([^']+)', icon/g)) add(match[1]);
    for (const match of source.matchAll(/label\('([^']+)'\)/g)) add(match[1]);
    for (const match of source.matchAll(/(?:const ROLE_HELP[\s\S]*?\};|const TODO[\s\S]*?\};|const TYPES[^;]*;)/g)) for (const text of match[0].matchAll(/'([A-Z][^']+)'/g)) add(text[1]);
    // The practice exercises: what to do, and the words on the screen they point at.
    if (file.endsWith('lessons.tsx')) for (const match of source.matchAll(/\b(?:say|title|press|field|choose|panel|stage): '((?:[^'\\]|\\.)*)'/g)) add(match[1]);
    for (const match of source.matchAll(/error: '([^']+)'/g)) add(match[1]);
  }
  for (const list of [domain.ROLES, domain.STAGE_LABEL, domain.PROFORMA_LABEL, domain.PURCHASE_LABEL, domain.MOVE_LABEL, domain.APPROVAL_LABEL, domain.OPPORTUNITY_LABEL, domain.COUNT_LABEL, domain.REQUEST_LABEL, domain.SECTIONS]) Object.values(list).forEach(add);
  for (const [, , text] of Object.values(domain.NOTICES)) add(text);
  // The teams a new system starts with.
  for (const match of readFileSync('server/db.ts', 'utf8').matchAll(/\('([^']+)', '\[/g)) add(match[1]);
  for (const list of [domain.UNITS, domain.PAYMENT_METHODS, domain.EXPENSE_CATEGORIES, domain.MATERIAL_CATEGORIES, domain.SERVICE_CATEGORIES, domain.SOURCES, domain.CONTACT_KINDS]) list.forEach(add);
  // The questions about each product and their answers, apart from plain sizes and numbers.
  const catalog = loadCatalog();
  for (const product of catalog.products) for (const group of optionsOf(product, catalog).options) for (const name of [group.name, ...group.choices]) if (!/^[\d×. ]+( (mm|ml|oz|GB))?$/.test(name) && !/^(PDF|JPG|TIFF|A\d \(.*|SRA3 .*)$/.test(name)) add(name);
  [domain.ASK_LATER, domain.NOTHING].forEach(add);
  // What went wrong on Telegram, and what its messages say in a corner of the screen.
  for (const match of readFileSync('server/telegram-client.ts', 'utf8').matchAll(/return '([A-Z][^']+ [^']+)';/g)) add(match[1]);
  for (const match of readFileSync('server/telegram.ts', 'utf8').matchAll(/toast: '([^']+)'/g)) add(match[1]);
  // Server messages, and the names slotted into them.
  for (const file of ['server/http.ts', 'server/auth.ts', 'server/app.ts', 'server/practice.ts', ...readdirSync('server/api').map((f) => `server/api/${f}`)]) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/(?:bad\(|HttpError\(\d+, |error: |NOT_YET = )'((?:[^'\\]|\\.)*)'/g)) add(match[1]);
    for (const match of source.matchAll(/(?:text|num|amount|day|choice|rowId)\((?:\w+|req\.body|\{ \w+ \}), '\w+', '([^']+)'/g)) add(match[1]);
    // Messages chosen between two, such as bad(open ? 'A' : 'B').
    for (const match of source.matchAll(/(?:bad|HttpError)\([^'\n]*'[^\n]*/g)) for (const text of match[0].matchAll(/[?:] '([A-Z][^']* [^']*)'/g)) add(text[1]);
    for (const match of source.matchAll(/found\([\s\S]*?'(This [a-z ]+)'\)/g)) add(match[1]);
  }
  return [...found].sort();
}
if (process.argv[1]?.endsWith('strings.mjs')) console.log(strings().join('\n'));
