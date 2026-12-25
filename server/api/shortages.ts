// Says early that the stock does not have what an order needs: while sales type the order, when the price is set, and on the job.
import { can, type LineItem } from '../../shared/domain.ts';
import { all, type Db, type Row } from '../db.ts';
import { HttpError, type Route, type User } from '../http.ts';
import { parseExpected } from './jobs.ts';
import { cleanSpecs, resolveExpectedMaterials } from './proformas.ts';
import { countingNow } from './stock.ts';

export interface Shortage { material_id: number | null; name: string; unit: string; need: number; left: number; promised: number; coming: number }
const round = (value: number) => Math.round(value * 1000) / 1000;

/** What is missing for these materials. What other open jobs still have to take counts as gone. */
export function shortagesOf(db: Db, user: User, wanted: { material_id: number | null; name: string; unit: string; qty: number }[], jobId = 0): Shortage[] {
  if (!wanted.length) return [];
  const hidden = countingNow(db, user);
  const promised = new Map<number, number>();
  for (const job of all(db, "SELECT expected_materials FROM jobs WHERE id <> ? AND stage <> 'delivered' AND cancelled_at IS NULL", jobId)) {
    for (const row of parseExpected(job.expected_materials)) if (row.material_id && !row.done) promised.set(row.material_id, (promised.get(row.material_id) ?? 0) + row.qty);
  }
  const stock = new Map(all(db, 'SELECT id, quantity FROM materials').map((row) => [row.id as number, row.quantity as number]));
  const coming = new Map(all(db, 'SELECT material_id, qty FROM on_order').map((row) => [row.material_id as number, row.qty as number]));
  return wanted.flatMap((row): Shortage[] => {
    if (!row.material_id) return [{ material_id: null, name: row.name, unit: row.unit, need: row.qty, left: 0, promised: 0, coming: 0 }];
    if (hidden.has(row.material_id)) return [];
    const other = round(promised.get(row.material_id) ?? 0);
    const left = stock.get(row.material_id) ?? 0;
    return row.qty > round(left - other) || left <= 0 ? [{ material_id: row.material_id, name: row.name, unit: row.unit, need: row.qty, left, promised: other, coming: coming.get(row.material_id) ?? 0 }] : [];
  });
}
export const itemShortages = (db: Db, user: User, items: Row[], opportunityId?: number) => shortagesOf(db, user, resolveExpectedMaterials(db, items as unknown as LineItem[], opportunityId));
export const jobShortages = (db: Db, user: User, job: Row) => (job.stage === 'delivered' || job.cancelled_at ? [] : shortagesOf(db, user, parseExpected(job.expected_materials).filter((row) => !row.done), job.id));

export function shortageRoutes(route: Route) {
  // Asked while the order is typed, so a line that is not finished yet is simply left out.
  route('post', '/stock-check', 'stock.view', ({ db, user, body }) => {
    if (!can(user.role, 'opportunities.edit') && !can(user.role, 'jobs.edit')) throw new HttpError(403, 'Your account cannot do this');
    const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1e9 ? value : null);
    const items = (Array.isArray(body.items) ? body.items as Row[] : []).slice(0, 60).flatMap((item) => (Number.isInteger(item?.service_id) && number(item.qty) && (item.unit !== 'm²' || (number(item.width) && number(item.height)))
      ? [{ service_id: item.service_id, qty: number(item.qty), unit: String(item.unit ?? ''), width: number(item.width), height: number(item.height), specs: cleanSpecs(item.specs) }] : []));
    return { rows: itemShortages(db, user, items) };
  });
}
