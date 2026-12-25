// Finds papers and products from whatever people type: a weight alone ("250"), Amharic, or a word that is not spelled right.
const SAME: [string, string][] = [
  ['ፔፐር', 'paper'], ['ወረቀት', 'paper'], ['አርት', 'art'], ['ካርድ', 'card'], ['ቦንድ', 'bond'], ['ክሬም', 'cream'], ['ፎቶ', 'photo'], ['ክራፍት', 'kraft'], ['ኤንቨሎፕ', 'envelope'], ['ፖስታ', 'envelope'],
  ['ባነር', 'banner'], ['ፍሌክስ', 'flex'], ['ስቲከር', 'sticker'], ['ቪኒል', 'vinyl'], ['ሜሽ', 'mesh'], ['ካንቫስ', 'canvas'], ['ፎም', 'foam'], ['ቦርድ', 'board'], ['ፎይል', 'foil'], ['ላሚኔሽን', 'lamination'], ['ላሚኔት', 'lamination'],
  ['ቀለም', 'ink'], ['ቶነር', 'toner'], ['ኩባያ', 'mug'], ['ማግ', 'mug'], ['ቲሸርት', 't-shirt'], ['እስክሪብቶ', 'pen'], ['ኮፍያ', 'cap'], ['ሳጥን', 'box'], ['ካርቶን', 'board'], ['ማት', 'matt'], ['ግሎሲ', 'gloss'], ['ግሎስ', 'gloss'],
  ['ነጭ', 'white'], ['ጥቁር', 'black'], ['ብሮሸር', 'brochure'], ['ፍላየር', 'flyer'], ['ፖስተር', 'poster'], ['መጽሐፍ', 'book'], ['ሜኑ', 'menu'],
];
/** Words that only say that a number is a weight. */
const WEIGHT = new Set(['g', 'gr', 'gm', 'gms', 'gsm', 'gram', 'grams', 'ግራም', 'ግራ', 'ግ']);

/** People write the same sound with different letters. */
export const plain = (text: string) => text.toLowerCase().replace(/[ሐኀ]/g, 'ሀ').replace(/ሑ|ኁ/g, 'ሁ').replace(/ሒ|ኂ/g, 'ሂ').replace(/ሓ|ኃ|ሃ/g, 'ሀ').replace(/ሔ|ኄ/g, 'ሄ').replace(/ሕ|ኅ/g, 'ህ').replace(/ሖ|ኆ/g, 'ሆ')
  .replace(/ሠ/g, 'ሰ').replace(/ሡ/g, 'ሱ').replace(/ሢ/g, 'ሲ').replace(/ሣ/g, 'ሳ').replace(/ሤ/g, 'ሴ').replace(/ሥ/g, 'ስ').replace(/ሦ/g, 'ሶ').replace(/[ዐኣዓ]/g, 'አ').replace(/ዑ/g, 'ኡ').replace(/ዕ/g, 'እ').replace(/ዒ/g, 'ኢ')
  .replace(/ፀ/g, 'ጸ').replace(/ፁ/g, 'ጹ').replace(/ፂ/g, 'ጺ').replace(/ፃ/g, 'ጻ').replace(/ፄ/g, 'ጼ').replace(/ፅ/g, 'ጽ').replace(/ፆ/g, 'ጾ').trim();

/** "250gsm" is two words, and so is "፣250". */
const split = (text: string) => plain(text).replace(/(\d)(?=[^\d.\s])|([^\d.\s])(?=\d)/g, '$1$2 ').split(/[^\p{L}\p{M}\p{N}.-]+/u).filter((word) => /[\p{L}\p{N}]/u.test(word));
const isNumber = (word: string) => /^\d+(\.\d+)?$/.test(word);
/** The weights somebody typed, such as 250. */
export const numbersIn = (text: string) => split(text).filter(isNumber).map(Number);

/** How many letters differ, up to `most`. Two letters that changed places count once. */
export function differs(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  const rows = [Array.from({ length: b.length + 1 }, (_, index) => index)];
  for (let i = 1; i <= a.length; i++) {
    rows[i] = [i];
    for (let j = 1; j <= b.length; j++) {
      const change = a[i - 1] === b[j - 1] ? 0 : 1;
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + change);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
    }
  }
  return rows[a.length][b.length];
}

const NONE = 100;
function wordScore(word: string, names: string[]): number {
  let best = NONE;
  for (const name of names) {
    if (name === word) return 0;
    if (name.startsWith(word)) best = Math.min(best, 1);
    else if (word.length > 2 && name.includes(word)) best = Math.min(best, 2);
    else if (word.length > 3) {
      const most = word.length > 6 ? 2 : 1;
      // The start of a longer word counts too, because people pick before they finish typing.
      const far = Math.min(differs(word, name, most), differs(word, name.slice(0, word.length), most));
      if (far <= most) best = Math.min(best, 2 + far);
    }
  }
  return best;
}

/** The rows that fit, best first. With nothing typed, all of them in their own order. When the weight does not exist, the nearest weights of that paper come. */
export function search<T>(rows: T[], text: string, textOf: (row: T) => string): T[] {
  const typed = split(text).filter((word) => !WEIGHT.has(word));
  if (!typed.length) return split(text).length ? [] : rows;
  const numbers = typed.filter(isNumber);
  const words = typed.filter((word) => !isNumber(word)).map((word) => {
    const same = SAME.filter(([amharic]) => word.includes(plain(amharic))).map(([, english]) => english);
    return [word, ...same, ...(word.length > 3 && word.endsWith('s') ? [word.slice(0, -1)] : [])];
  });
  const scored = rows.map((row, index) => {
    const names = split(textOf(row));
    const own = names.filter(isNumber);
    const wordsScore = words.reduce((sum, ways) => sum + Math.min(...ways.map((way) => wordScore(way, names))), 0);
    const numbersScore = numbers.reduce((sum, number) => sum + (own.includes(number) ? 0 : own.some((other) => other.startsWith(number)) ? 1 : NONE), 0);
    const near = numbers.length ? Math.min(...numbers.flatMap((number) => own.map((other) => Math.abs(Number(other) - Number(number)))), 1e9) : 0;
    return { row, index, words: wordsScore, numbers: numbersScore, near };
  });
  const fits = scored.filter((item) => item.words + item.numbers < NONE).sort((a, b) => a.words + a.numbers - (b.words + b.numbers) || a.index - b.index);
  if (fits.length || !words.length) return fits.map((item) => item.row);
  return numbers.length ? scored.filter((item) => item.words < NONE).sort((a, b) => a.near - b.near || a.words - b.words || a.index - b.index).map((item) => item.row) : [];
}

/** "Thick card (art card), 250 gsm" and its Amharic, with the number first: people know a paper by its weight. */
export function weightFirst(choice: string): { weight: string; name: string } | null {
  const found = /^(.+?)[,፣] (\d+) (gsm|ግራም)$/.exec(choice);
  if (!found) return null;
  const name = /\((.+?)\)/.exec(found[1])?.[1] ?? found[1];
  return { weight: `${found[2]} ${found[3] === 'gsm' ? 'g' : found[3]}`, name: name[0].toUpperCase() + name.slice(1) };
}
