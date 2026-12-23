// The print catalog: 110 products with their size, paper and finishing. It fills the price list once, without prices.
import { readFileSync } from 'node:fs';
import type { RecipeLine, SpecGroup } from '../shared/domain.ts';
import { QUESTIONS } from './questions.ts';
import { all, one, run, update, insert, type Db, type Row } from './db.ts';

interface Product {
  id: string; category_id: string; subcategory_id: string; name: string; pricing_mode: 'auto' | 'manager'; size: string;
  flat_mm: [number, number] | null; per_sheet: { A4: number | null; A3: number | null; SRA3: number | null } | null;
  material: string; weight: string | null; finishing: string | null; print_method: string; customer_chooses: string;
  options?: { paper_type: string; gsm: number[]; default_gsm: number; sides: string[]; finish: string[] };
}
interface Catalog { sides: Row[]; finishes: Row[]; categories: { id: string; name: string; subcategories: { id: string; name: string }[] }[]; products: Product[] }
export const loadCatalog = (): Catalog => JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url), 'utf8'));

// Everyday name first, trade name behind it, so nobody has to know the trade name.
const PAPER: Record<string, string> = { art_card: 'Thick card (art card)', art_paper: 'Thin paper (art paper)', woodfree: 'Office paper (bond)', sticker_paper: 'Sticker paper' };
const STOCK: Record<string, string> = { art_card: 'Art card', art_paper: 'Art paper', woodfree: 'Bond paper', sticker_paper: 'Sticker paper' };
const WASTE = 5;

/** The choices sales may offer, and the material each choice uses. A question with one possible answer is not asked. */
export function optionsOf(product: Product, catalog: Catalog): { options: SpecGroup[]; recipe: RecipeLine[] } {
  const chosen = product.options;
  if (!chosen) return { options: QUESTIONS[product.id] ?? [], recipe: [] };
  const names = (list: Row[], ids: string[]) => ids.map((id) => list.find((row) => row.id === id)!.name as string);
  const options: SpecGroup[] = [];
  const recipe: RecipeLine[] = [];
  const size = product.per_sheet?.A4 ? 'A4' : 'A3';
  const pieces = product.per_sheet?.[size] ?? 1;
  const paper = (gsm: number) => `${PAPER[chosen.paper_type]}, ${gsm} gsm`;
  if (chosen.gsm.length > 1) options.push({ name: 'Paper', choices: chosen.gsm.map(paper) });
  for (const gsm of chosen.gsm) recipe.push({
    material_name: `${STOCK[chosen.paper_type]} ${gsm} gsm, ${size}`, unit: 'sheet', per_qty: pieces, qty: 1, waste_percent: WASTE,
    ...(chosen.gsm.length > 1 ? { when: { group: 'Paper', choice: paper(gsm) } } : {}),
  });
  if (chosen.sides.length > 1) options.push({ name: 'Sides', choices: names(catalog.sides, chosen.sides) });
  if (chosen.finish.length > 1) options.push({ name: 'Lamination', choices: names(catalog.finishes, chosen.finish) });
  return { options, recipe };
}

// Broad services that the catalog replaces with exact products.
const REPLACED = ['Envelope', 'Business cards', 'Flyers', 'Brochures', 'Posters', 'Packaging', 'Banner', 'Sticker', 'Promotional items'];

/** Adds the catalog. A service that already has a price or was used keeps its name, price and place. */
export function seedCatalog(db: Db) {
  const catalog = loadCatalog();
  const unused = (row: Row) => !row.price && !one(db, 'SELECT 1 FROM line_items WHERE service_id = ?', row.id) && !one(db, 'SELECT 1 FROM opportunity_items WHERE service_id = ?', row.id);
  for (const row of all(db, 'SELECT id, name, price FROM services WHERE active = 1')) if (REPLACED.includes(row.name) && unused(row)) run(db, 'UPDATE services SET active = 0 WHERE id = ?', row.id);
  for (const product of catalog.products) {
    const category = catalog.categories.find((row) => row.id === product.category_id)!;
    const { options, recipe } = optionsOf(product, catalog);
    const details = {
      catalog_id: product.id, subcategory: category.subcategories.find((row) => row.id === product.subcategory_id)!.name,
      info: JSON.stringify({ size: product.size, material: product.material, weight: product.weight, finishing: product.finishing, print_method: product.print_method, ask: product.customer_chooses, per_sheet: product.per_sheet }),
    };
    const fresh = { category: category.name, unit: /square metre/.test(product.size) ? 'm²' : product.category_id === 'digital-and-quick-services' && product.print_method.endsWith('service') ? 'job' : 'pcs', pricing_mode: product.pricing_mode, options: JSON.stringify(options), recipe: JSON.stringify(recipe) };
    const existing = one(db, 'SELECT id, name, price FROM services WHERE catalog_id = ? OR name = ? COLLATE NOCASE ORDER BY catalog_id = ? DESC', product.id, product.name, product.id);
    if (!existing) insert(db, 'services', { name: product.name, price: 0, active: 1, ...details, ...fresh });
    else update(db, 'services', existing.id, { ...details, ...(unused(existing) ? fresh : {}) });
  }
}

/** The first catalog left most products without questions. Products whose choices somebody already filled in are kept. */
export function seedQuestions(db: Db) {
  const catalog = loadCatalog();
  for (const product of catalog.products) run(db, "UPDATE services SET options = ? WHERE catalog_id = ? AND options IN ('', '[]')", JSON.stringify(optionsOf(product, catalog).options), product.id);
}
