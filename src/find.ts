// Finds products of the price list from whatever sales type, in English or Amharic.
import { numbersIn, plain, search } from '../shared/search.ts';

type Row = Record<string, any>;

const AMHARIC: [string, string][] = [
  ['መጽሐፍ', 'book'], ['ቡክ', 'book'], ['ደብተር', 'notebook'], ['መጽሔት', 'magazine'], ['ቢዝነስ ካርድ', 'business card'], ['ካርድ', 'card'], ['ፍላየር', 'flyer'], ['ብሮሸር', 'brochure'], ['ፖስተር', 'poster'],
  ['ባነር', 'banner'], ['ስቲከር', 'sticker'], ['ፖስታ', 'envelope'], ['ካላንደር', 'calendar'], ['ኩባያ', 'mug'], ['ቲሸርት', 't-shirt'], ['ኮፍያ', 'cap'], ['ቦርሳ', 'bag'], ['ሳጥን', 'box'], ['ካርቶን', 'carton'],
  ['ሠርግ', 'wedding'], ['ጥሪ', 'invitation'], ['ደረሰኝ', 'receipt'], ['ፎልደር', 'folder'], ['ሜኑ', 'menu'], ['ሰርተፍኬት', 'certificate'], ['መታወቂያ', 'student id'], ['እስክሪብቶ', 'pen'], ['ጃንጥላ', 'umbrella'], ['ሰዓት', 'clock'],
  ['ቲኬት', 'ticket'], ['ፎቶ', 'photo'], ['ሎጎ', 'logo'], ['ማሊያ', 'jersey'], ['ዋንጫ', 'trophy'], ['ሜዳሊያ', 'medal'], ['ፎቶ ኮፒ', 'copy'], ['ጥራዝ', 'binding'], ['ፕሮፋይል', 'company profile'], ['ቡክሌት', 'booklet'],
];
/** Lower is closer; 4 and above is no match. */
function far(service: Row, typed: string): number {
  const name = plain(service.name);
  const group = plain(service.subcategory ?? '');
  if (name === typed) return 0;
  if (` ${name} `.includes(` ${typed} `)) return 1;
  if (` ${name}`.includes(` ${typed}`)) return 2;
  if (name.includes(typed) || group.includes(typed)) return 3;
  return 4;
}
export function nearest(services: Row[], text: string): { service: Row; far: number }[] {
  const typed = plain(text);
  const rank = (terms: string[]) => services.map((service) => ({ service, far: Math.min(...terms.map((term) => far(service, term)), 4) })).sort((a, b) => a.far - b.far);
  if (!typed) return services.map((service) => ({ service, far: 3 }));
  const meanings = AMHARIC.filter(([word]) => typed.includes(plain(word))).map(([, english]) => english);
  const whole = rank([typed, typed.replace(/s$/, ''), ...meanings]);
  if (whole.some((row) => row.far < 4)) return whole;
  // Nothing has the whole text, so any word of it counts: "500 books for school" finds books.
  const parts = typed.split(/\s+/).map((word) => word.replace(/s$/, '')).filter((word) => word.length > 2 && !/^\d+$/.test(word));
  const some = parts.length ? rank(parts) : whole;
  if (some.some((row) => row.far < 4)) return some;
  // Still nothing: perhaps it is not spelled right.
  const found = search(services, text.replace(/\d+/g, ''), (service) => `${service.name} ${service.subcategory ?? ''}`);
  return found.length && typed.length > 3 && found.length < services.length ? found.map((service) => ({ service, far: 3 })) : some;
}

/** Products that can be made on a paper of the weight somebody typed, with that paper: "250" or "250 brochure". */
export function byWeight(services: Row[], text: string): { service: Row; group: string; choice: string }[] {
  if (!numbersIn(text).length) return [];
  const rows = services.flatMap((service) => ((service.options ?? []) as Row[]).flatMap((group) => ((group.choices ?? []) as string[]).filter((choice) => numbersIn(text).some((n) => choice.endsWith(`, ${n} gsm`))).map((choice) => ({ service, group: group.name as string, choice }))));
  return search(rows, text, (row) => `${row.service.name} ${row.service.subcategory ?? ''} ${row.choice}`);
}
