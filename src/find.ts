// Finds products of the price list from whatever sales type, in English or Amharic.
type Row = Record<string, any>;

const AMHARIC: [string, string][] = [
  ['መጽሐፍ', 'book'], ['ቡክ', 'book'], ['ደብተር', 'notebook'], ['መጽሔት', 'magazine'], ['ቢዝነስ ካርድ', 'business card'], ['ካርድ', 'card'], ['ፍላየር', 'flyer'], ['ብሮሸር', 'brochure'], ['ፖስተር', 'poster'],
  ['ባነር', 'banner'], ['ስቲከር', 'sticker'], ['ፖስታ', 'envelope'], ['ካላንደር', 'calendar'], ['ኩባያ', 'mug'], ['ቲሸርት', 't-shirt'], ['ኮፍያ', 'cap'], ['ቦርሳ', 'bag'], ['ሳጥን', 'box'], ['ካርቶን', 'carton'],
  ['ሠርግ', 'wedding'], ['ጥሪ', 'invitation'], ['ደረሰኝ', 'receipt'], ['ፎልደር', 'folder'], ['ሜኑ', 'menu'], ['ሰርተፍኬት', 'certificate'], ['መታወቂያ', 'student id'], ['እስክሪብቶ', 'pen'], ['ጃንጥላ', 'umbrella'], ['ሰዓት', 'clock'],
  ['ቲኬት', 'ticket'], ['ፎቶ', 'photo'], ['ሎጎ', 'logo'], ['ማሊያ', 'jersey'], ['ዋንጫ', 'trophy'], ['ሜዳሊያ', 'medal'], ['ፎቶ ኮፒ', 'copy'], ['ጥራዝ', 'binding'], ['ፕሮፋይል', 'company profile'], ['ቡክሌት', 'booklet'],
];
// People write the same sound with different letters.
const plain = (text: string) => text.toLowerCase().replace(/[ሐኀ]/g, 'ሀ').replace(/ሑ|ኁ/g, 'ሁ').replace(/ሒ|ኂ/g, 'ሂ').replace(/ሓ|ኃ|ሃ/g, 'ሀ').replace(/ሔ|ኄ/g, 'ሄ').replace(/ሕ|ኅ/g, 'ህ').replace(/ሖ|ኆ/g, 'ሆ')
  .replace(/ሠ/g, 'ሰ').replace(/ሡ/g, 'ሱ').replace(/ሢ/g, 'ሲ').replace(/ሣ/g, 'ሳ').replace(/ሤ/g, 'ሴ').replace(/ሥ/g, 'ስ').replace(/ሦ/g, 'ሶ').replace(/[ዐኣዓ]/g, 'አ').replace(/ዑ/g, 'ኡ').replace(/ዕ/g, 'እ').replace(/ዒ/g, 'ኢ')
  .replace(/ፀ/g, 'ጸ').replace(/ፁ/g, 'ጹ').replace(/ፂ/g, 'ጺ').replace(/ፃ/g, 'ጻ').replace(/ፄ/g, 'ጼ').replace(/ፅ/g, 'ጽ').replace(/ፆ/g, 'ጾ').trim();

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
  return parts.length ? rank(parts) : whole;
}
