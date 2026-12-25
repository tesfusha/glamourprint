import { ASK_LATER, manyOf, NOTHING, addDays, billedQuantity, calcRecipeQty, can, DESIGN_BY, lineTotal, listPrice, money, recipeFor, SERVICE_CATEGORIES, todayInAddis, totals, UNITS, type DesignBy, type ExpectedMaterial, type LineItem, type Listed, type RecipeLine, type SpecGroup } from '../../shared/domain.ts';
import { all, getSettings, insert, log, nextNumber, now, one, run, update, type Db, type Row } from '../db.ts';
import { amount, bad, choice, day, found, HttpError, like, num, rowId, text, type Route, type User } from '../http.ts';
import { notify } from '../notify.ts';
import { contactAnswered, customerFor, recordContact } from './customers.ts';

// ---------------------------------------------------------------- shared with jobs
export function cleanSpecs(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const entries = Object.entries(value as Record<string, unknown>)
    .map(([k, v]) => [String(k).trim().slice(0, 60), String(v ?? '').trim().slice(0, 120)] as const)
    .filter(([k, v]) => k && v);
  return Object.fromEntries(entries.slice(0, 20));
}
export function parseSpecs(raw: unknown): Record<string, string> {
  if (typeof raw !== 'string') return cleanSpecs(raw);
  try { return cleanSpecs(JSON.parse(raw)); } catch { return {}; }
}
export function parseOptions(raw: unknown): SpecGroup[] {
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(parsed)) return [];
    return parsed.map((group: Row) => {
      const choices = Array.isArray(group?.choices) ? [...new Set<string>(group.choices.map((c: unknown) => String(c ?? '').trim().slice(0, 100)).filter(Boolean))] : [];
      const prices = Object.fromEntries(choices.flatMap((name) => { const extra = group?.prices?.[name]; return Number.isInteger(extra) && extra >= 0 && extra <= 1e12 ? [[name, extra as number]] : []; }));
      const kind = ['many', 'number', 'text'].includes(group?.kind) ? { kind: group.kind as SpecGroup['kind'] } : {};
      return { name: String(group?.name ?? '').trim().slice(0, 60), choices: choices.map((name) => name.replaceAll(' + ', ' & ')), prices, ...kind };
    }).filter((g) => g.name && (g.choices.length || g.kind === 'number' || g.kind === 'text'));
  } catch { return []; }
}
export function parseRecipe(raw: unknown): RecipeLine[] {
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(parsed)) return [];
    return parsed.map((line: Row) => ({
      material_id: line?.material_id == null ? null : Number(line.material_id) || null,
      material_name: String(line?.material_name ?? '').trim().slice(0, 160),
      per_qty: Math.max(0.0001, Number(line?.per_qty) || 1),
      qty: Math.max(0, Number(line?.qty) || 0),
      waste_percent: Math.max(0, Math.min(100, Number(line?.waste_percent) || 0)),
      ...(UNITS.includes(line?.unit) ? { unit: line.unit as string } : {}),
      ...(line?.when?.group && line.when.choice ? { when: { group: String(line.when.group).slice(0, 60), choice: String(line.when.choice).slice(0, 100) } } : {}),
    })).filter((l) => (l.material_id || l.material_name) && l.qty >= 0);
  } catch { return []; }
}
export function parseService(row: Row) {
  let info: Row = {};
  try { info = JSON.parse(row.info || '{}'); } catch { /* shown without details */ }
  return { ...row, options: parseOptions(row.options), recipe: parseRecipe(row.recipe), design_fee: Number(row.design_fee) || 0, info };
}
/** The price list's own price for a line, with the choices made. */
export function listedPrice(db: Db, item: { service_id?: number | null; unit: string; qty: number; specs?: Record<string, string> }): number | null {
  const service = item.service_id ? one(db, 'SELECT price, unit, pricing_mode, auto_max_qty, options FROM services WHERE id = ?', item.service_id) : undefined;
  return service ? listPrice({ ...service, options: parseOptions(service.options) } as Listed, item) : null;
}
/** Sales choose from the list, so a paper that does not suit a product cannot be ordered. What a saved record already holds may stay. */
export function checkSpecs(db: Db, user: User, items: LineItem[], before: Row[] = []) {
  if (can(user.role, 'prices.set')) return;
  for (const item of items) {
    const groups = item.service_id ? parseOptions(one(db, 'SELECT options FROM services WHERE id = ?', item.service_id)?.options) : [];
    for (const [name, value] of Object.entries(item.specs ?? {})) {
      const group = groups.find((row) => row.name === name);
      if (group && (value === ASK_LATER || group.kind === 'text' || (group.kind === 'number' && /^\d{1,7}$/.test(value)) || (group.kind === 'many' && (value === NOTHING || manyOf(value).every((part) => group.choices.includes(part)))) || group.choices.includes(value))) continue;
      if (before.some((row) => row.service_id === item.service_id && row.specs?.[name] === value)) continue;
      bad('{value} is not on the list for {name}. Write it in the details, and the sales manager decides.', { value, name: item.description });
    }
  }
}
/** Finds a material by its link, or by exactly the same name. A similar name could be another paper. */
export function recipeMaterial(materials: Row[], id?: number | null, name?: string) {
  return id ? materials.find((row) => row.id === id) : materials.find((row) => name && row.name.toLowerCase() === name.toLowerCase());
}
export function resolveExpectedMaterials(db: Db, items: LineItem[], opportunityId?: number | null): ExpectedMaterial[] {
  const materials = all(db, 'SELECT id, name, unit FROM materials WHERE active = 1');
  const findMat = (id?: number | null, name?: string) => recipeMaterial(materials, id, name);
  const totalsMap = new Map<string, ExpectedMaterial>();
  const add = (mat: Row | undefined, name: string, unit: string, qty: number) => {
    // Nought means that the amount is not known yet: the paper is still named, and the amount is written when it is given.
    if (qty < 0) return;
    const key = mat ? `id:${mat.id}` : `name:${name.toLowerCase()}`;
    const prev = totalsMap.get(key);
    if (prev) prev.qty = Math.round((prev.qty + qty) * 1000) / 1000;
    else totalsMap.set(key, { material_id: mat?.id ?? null, name: mat?.name ?? name, unit: mat?.unit ?? unit, qty: Math.round(qty * 1000) / 1000, done: false });
  };
  // Prefer the manager's explicit opportunity costing when present.
  if (opportunityId) {
    const oppItems = all(db, 'SELECT costing FROM opportunity_items WHERE opportunity_id = ?', opportunityId);
    for (const row of oppItems) {
      try {
        const costing = JSON.parse(row.costing || '{"materials":[]}');
        for (const line of costing.materials ?? []) add(findMat(line.material_id, line.name), line.name, line.unit, Number(line.qty) || 0);
      } catch { /* ignore invalid costing JSON */ }
    }
  }
  // Fall back to service recipe templates if no explicit opportunity materials exist.
  if (!totalsMap.size) {
    for (const item of items) {
      if (!item.service_id) continue;
      const service = one(db, 'SELECT recipe FROM services WHERE id = ?', item.service_id);
      if (!service) continue;
      const billed = billedQuantity(item);
      for (const line of recipeFor(parseRecipe(service.recipe), item.specs)) {
        const mat = findMat(line.material_id, line.material_name);
        const unit = mat?.unit ?? line.unit ?? 'pcs';
        add(mat, line.material_name || mat?.name || '', unit, calcRecipeQty({ ...line, unit }, billed));
      }
    }
  }
  return [...totalsMap.values()];
}

export function readItems(body: Row): LineItem[] {
  const items: Row[] = Array.isArray(body.items) ? body.items : [];
  if (!items.length) bad('Add at least one item');
  if (items.length > 80) bad('Use at most 80 items');
  return items.map((item) => {
    const unit = choice(item, 'unit', 'unit', UNITS);
    const sized = unit === 'm²' && item.width != null && item.height != null;
    const rawDesign = String(item.design_by ?? 'none');
    const design_by: DesignBy = (DESIGN_BY as readonly string[]).includes(rawDesign) ? (rawDesign as DesignBy) : 'none';
    return {
      service_id: item.service_id == null ? null : rowId(item, 'service_id', 'service'),
      description: text(item, 'description', 'Item description', { required: true, max: 500 }),
      width: sized ? num(item, 'width', 'Width', 0.001, 1000) : null,
      height: sized ? num(item, 'height', 'Height', 0.001, 1000) : null,
      qty: num(item, 'qty', 'Quantity', 0.001, 1e7), unit, unit_price: amount(item, 'unit_price', 'Unit price'),
      specs: cleanSpecs(item.specs),
      design_by,
    };
  });
}
export function priceFields(body: Row, items: LineItem[]) {
  const vat_rate = num(body, 'vat_rate', 'VAT rate', 0, 100);
  return { ...totals(items, amount(body, 'discount', 'Discount'), vat_rate), vat_rate };
}
export interface PriceChange { description: string; unit: string; price: number; listed: number | null }
/** Lines whose price is not the one on the price list. */
export function offList(db: Db, items: LineItem[]): PriceChange[] {
  return items.flatMap((item) => {
    const listed = listedPrice(db, item);
    return listed === item.unit_price ? [] : [{ description: item.description, unit: item.unit, price: item.unit_price, listed }];
  });
}
const LINE_KEYS = ['service_id', 'description', 'width', 'height', 'qty', 'unit', 'unit_price', 'design_by'];
/** The same work at the same price. Dates, notes and instructions do not count. */
export function samePrices(before: Row, beforeItems: Row[], values: Row, items: LineItem[]) {
  const specs = (row: Row) => JSON.stringify(Object.entries(cleanSpecs(row.specs)).sort());
  return before.discount === values.discount && before.vat_rate === values.vat_rate && beforeItems.length === items.length
    && items.every((item, index) => LINE_KEYS.every((key) => ((item as Row)[key] ?? null) === (beforeItems[index][key] ?? null)) && specs(item) === specs(beforeItems[index]));
}
/** Every price waits for somebody who may set prices, also one from the price list. What was agreed stays agreed until the work or the price changes. */
function approvalOf(user: User, items: LineItem[], values: Row, before?: { row: Row; items: Row[] }): { approval?: string; approval_note?: string; approved_by?: number | null; approved_at?: string | null } {
  if (can(user.role, 'prices.set')) return { approval: 'ok', approval_note: '', approved_by: user.id, approved_at: now() };
  // Giving an expired offer a new date is a new offer.
  const expired = before && before.row.valid_until < todayInAddis();
  if (before?.row.approval === 'ok' && !expired && samePrices(before.row, before.items, values, items)) return {};
  return { approval: 'waiting', approval_note: '', approved_by: null, approved_at: null };
}
export function saveItems(db: Db, owner: 'proforma_id' | 'job_id', id: number, items: LineItem[]) {
  run(db, `DELETE FROM line_items WHERE ${owner} = ?`, id);
  items.forEach((item, position) => insert(db, 'line_items', {
    [owner]: id, position, service_id: item.service_id ?? null, description: item.description, width: item.width ?? null, height: item.height ?? null,
    qty: item.qty, unit: item.unit, unit_price: item.unit_price, line_total: lineTotal(item),
    specs: JSON.stringify(cleanSpecs(item.specs)), design_by: item.design_by ?? 'none',
  }));
}
export const loadItems = (db: Db, owner: 'proforma_id' | 'job_id', id: number) =>
  all(db, `SELECT service_id, description, width, height, qty, unit, unit_price, line_total, specs, design_by FROM line_items WHERE ${owner} = ? ORDER BY position`, id)
    .map((row) => ({ ...row, specs: parseSpecs(row.specs) }));
/** Two people editing the same record: the second save is refused instead of silently replacing the first. */
export function refuseStale(row: Row, body: Row) {
  if (body.updated_at !== row.updated_at) throw new HttpError(409, 'Someone else changed this while you were editing. Reload and make your change again.');
}

const LIST = `SELECT p.id, p.number, p.subject, p.status, p.issue_date, p.valid_until, p.total, p.approval, p.customer_id, c.name AS customer_name, u.name AS created_by_name
  FROM proformas p JOIN customers c ON c.id = p.customer_id LEFT JOIN users u ON u.id = p.created_by`;

function read(db: Db, user: User, body: Row, before: Row[] = []) {
  const issue_date = day(body, 'issue_date', 'Date');
  const valid_until = day(body, 'valid_until', 'Valid until');
  if (valid_until < issue_date) bad('The proforma cannot expire before its own date');
  const items = readItems(body);
  checkSpecs(db, user, items, before);
  return {
    items,
    values: {
      customer_id: customerFor(db, user, body), subject: text(body, 'subject', 'Subject', { required: true, max: 200 }), issue_date, valid_until,
      delivery_time: text(body, 'delivery_time', 'Delivery time', { max: 120 }), terms: text(body, 'terms', 'Terms', { max: 2000 }), ...priceFields(body, items),
    },
  };
}
const load = (db: Db, id: number) => found(one(db, 'SELECT * FROM proformas WHERE id = ?', id), 'This proforma');
const NOT_APPROVED = 'The prices on this proforma are not approved yet';
const askApproval = (db: Db, user: User, id: number, title: string, number: string) =>
  notify(db, user, 'proforma_approval', { title, link: `/proformas/${id}`, detail: number, ask: 'prices.set' });

/** Sent, declined or a draft again. A proforma sent on Telegram comes here too. */
export function setStatus(db: Db, user: User, id: number, body: Row) {
  const row = load(db, id);
  const status = choice(body, 'status', 'status', ['draft', 'sent', 'declined'] as const);
  if (row.status === 'accepted') bad('This proforma is already closed. Duplicate it to make a new version.');
  if (status === 'sent' && row.total <= 0) bad('Add prices before sending this proforma');
  if (status === 'sent' && row.approval !== 'ok') bad(NOT_APPROVED);
  const at = now();
  update(db, 'proformas', id, {
    status, updated_at: at, decided_at: status === 'declined' ? at : null,
    ...(status === 'sent' ? { sent_at: at, sent_by: user.id } : status === 'draft' ? { sent_at: null, sent_by: null } : {}),
    decline_reason: status === 'declined' ? text(body, 'reason', 'Reason', { required: true, max: 300 }) : '',
  });
  log(db, user.id, `Marked proforma ${row.number} as ${status}`, `/proformas/${id}`);
  const page = `/proformas/${id}`;
  if (status !== row.status) {
    contactAnswered(db, page);
    // Two days is enough time to read an offer, and an offer that ends sooner is asked about on its last day.
    const ask = [addDays(todayInAddis(), 2), row.valid_until as string].sort()[0];
    if (status === 'sent') recordContact(db, user, row.customer_id, `Sent proforma ${row.number}, ${money(row.total)} birr`, page, { kind: 'Message', follow_up_on: ask });
    if (status === 'declined') recordContact(db, user, row.customer_id, `Declined proforma ${row.number}${body.reason ? `: ${text(body, 'reason', 'Reason', { max: 300 })}` : ''}`, page);
  }
  if (status !== 'draft') notify(db, user, status === 'sent' ? 'proforma_sent' : 'proforma_declined', { title: row.subject, link: `/proformas/${id}`, detail: status === 'declined' ? text(body, 'reason', 'Reason', { max: 300 }) : row.number, to: [row.created_by] });
  return { id };
}

export function proformaRoutes(route: Route) {
  route('get', '/proformas', 'proformas.view', ({ db, query }) => {
    const today = todayInAddis();
    const filters: Record<string, string> = {
      draft: "p.status = 'draft'", sent: `p.status = 'sent' AND p.valid_until >= '${today}'`, expired: `p.status = 'sent' AND p.valid_until < '${today}'`,
      accepted: "p.status = 'accepted'", declined: "p.status = 'declined'", approval: "p.approval <> 'ok' AND p.status IN ('draft', 'sent')",
    };
    const where = `WHERE ${filters[query.status] ?? '1'} AND (p.number LIKE ? ESCAPE '\\' OR p.subject LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')`;
    const args = [like(query.q), like(query.q), like(query.q)];
    return {
      rows: all(db, `${LIST} ${where} ORDER BY p.id DESC LIMIT 300`, ...args),
      count: one(db, `SELECT COUNT(*) AS n FROM proformas p JOIN customers c ON c.id = p.customer_id ${where}`, ...args)!.n,
      counts: Object.fromEntries(Object.entries(filters).map(([key, sql]) => [key, one(db, `SELECT COUNT(*) AS n FROM proformas p WHERE ${sql}`)!.n])),
    };
  });
  route('get', '/proformas/:id', 'proformas.view', ({ db, id }) => ({
    proforma: found(one(db, `SELECT p.*, COALESCE(u.name, '') AS created_by_name, a.name AS approved_by_name, s.name AS sent_by_name FROM proformas p LEFT JOIN users u ON u.id = p.created_by LEFT JOIN users a ON a.id = p.approved_by LEFT JOIN users s ON s.id = p.sent_by WHERE p.id = ?`, id), 'This proforma'),
    items: loadItems(db, 'proforma_id', id),
    changes: offList(db, loadItems(db, 'proforma_id', id) as LineItem[]),
    opportunity: one(db, 'SELECT id, number, urgent, needed_on FROM opportunities WHERE proforma_id = ?', id) ?? null,
    customer: one(db, 'SELECT c.* FROM customers c JOIN proformas p ON p.customer_id = c.id WHERE p.id = ?', id),
    job: one(db, 'SELECT id, number, stage, cancelled_at FROM jobs WHERE proforma_id = ?', id) ?? null,
  }));

  route('post', '/proformas', 'proformas.edit', ({ db, user, body }) => {
    const { items, values } = read(db, user, body);
    const number = nextNumber(db, 'PF');
    const approval = approvalOf(user, items, values);
    const id = insert(db, 'proformas', { ...values, ...approval, number, created_by: user.id, created_at: now(), updated_at: now() });
    saveItems(db, 'proforma_id', id, items);
    log(db, user.id, `Created proforma ${number} for ${money(values.total)} birr`, `/proformas/${id}`);
    if (approval.approval === 'waiting') askApproval(db, user, id, values.subject, number);
    else notify(db, user, 'proforma_new', { title: values.subject, link: `/proformas/${id}`, detail: number });
    return { id, number, approval: approval.approval };
  });
  route('put', '/proformas/:id', 'proformas.edit', ({ db, user, body, id }) => {
    const row = load(db, id);
    if (row.status !== 'draft' && row.status !== 'sent') bad('This proforma is already closed. Duplicate it to make a new version.');
    refuseStale(row, body);
    const before = loadItems(db, 'proforma_id', id);
    const { items, values } = read(db, user, body, before);
    const approval = approvalOf(user, items, values, { row, items: before });
    update(db, 'proformas', id, { ...values, ...approval, updated_at: now() });
    saveItems(db, 'proforma_id', id, items);
    log(db, user.id, row.total === values.total ? `Edited proforma ${row.number}` : `Changed proforma ${row.number} from ${money(row.total)} to ${money(values.total)} birr`, `/proformas/${id}`);
    const about = { title: values.subject, link: `/proformas/${id}`, detail: row.number };
    if (approval.approval === 'waiting') askApproval(db, user, id, values.subject, row.number);
    else if (approval.approved_by && row.approval !== 'ok') notify(db, user, 'proforma_approved', { ...about, to: [row.created_by] });
    else notify(db, user, 'proforma_changed', about);
    return { id, approval: approval.approval ?? row.approval };
  });
  route('delete', '/proformas/:id', 'proformas.edit', ({ db, user, id }) => {
    const row = load(db, id);
    if (row.status !== 'draft') bad('Only drafts can be deleted. Mark this proforma as declined instead.');
    // The opportunity behind it keeps its price and can make a new proforma.
    run(db, "UPDATE opportunities SET status = 'priced', proforma_id = NULL, updated_at = ? WHERE proforma_id = ?", now(), id);
    run(db, 'DELETE FROM comments WHERE topic = ? AND topic_id = ?', 'proforma', id);
    run(db, 'DELETE FROM proformas WHERE id = ?', id);
    run(db, 'DELETE FROM notifications WHERE link = ?', `/proformas/${id}`);
    log(db, user.id, `Deleted draft proforma ${row.number}`);
    return { id };
  });

  route('post', '/proformas/:id/status', 'proformas.edit', ({ db, user, body, id }) => setStatus(db, user, id, body));

  route('post', '/proformas/:id/duplicate', 'proformas.edit', ({ db, user, id }) => {
    const row = load(db, id);
    if (one(db, 'SELECT archived FROM customers WHERE id = ?', row.customer_id)!.archived) bad('This customer is archived. Restore the customer first.');
    const today = todayInAddis();
    const number = nextNumber(db, 'PF');
    const { id: _id, decided_at: _decided, decline_reason: _reason, sent_at: _sentAt, sent_by: _sentBy, approval: _approval, approval_note: _note, approved_by: _by, approved_at: _at, ...copy } = row;
    const items = loadItems(db, 'proforma_id', id) as LineItem[];
    // An old price is not a promise for today, so a copy asks again.
    const approval = can(user.role, 'prices.set') ? { approved_by: user.id, approved_at: now() } : { approval: 'needed' };
    const newId = insert(db, 'proformas', {
      ...copy, ...approval, number, status: 'draft', issue_date: today, valid_until: addDays(today, getSettings(db).valid_days), created_by: user.id, created_at: now(), updated_at: now(),
    });
    saveItems(db, 'proforma_id', newId, items);
    log(db, user.id, `Copied proforma ${row.number} to ${number}`, `/proformas/${newId}`);
    return { id: newId, number };
  });

  route('post', '/proformas/:id/ask', 'proformas.edit', ({ db, user, id }) => {
    const row = load(db, id);
    if (row.approval !== 'needed' && row.approval !== 'returned') return { id };
    update(db, 'proformas', id, { approval: 'waiting', approval_note: '', updated_at: now() });
    askApproval(db, user, id, row.subject, row.number);
    return { id };
  });
  route('post', '/proformas/:id/approve', 'prices.set', ({ db, user, body, id }) => {
    const row = load(db, id);
    if (row.approval === 'ok') return { id };
    refuseStale(row, body);
    const approved = body.approved === true;
    const reason = approved ? '' : text(body, 'reason', 'Reason', { required: true, max: 300 });
    update(db, 'proformas', id, { approval: approved ? 'ok' : 'returned', approval_note: reason, approved_by: user.id, approved_at: now(), updated_at: now() });
    log(db, user.id, approved ? `Approved the prices on proforma ${row.number}` : `Sent back the prices on proforma ${row.number}: ${reason}`, `/proformas/${id}`);
    notify(db, user, approved ? 'proforma_approved' : 'proforma_returned', { title: row.subject, link: `/proformas/${id}`, detail: reason || row.number, to: [row.created_by] });
    return { id };
  });

  // Accepting a proforma opens the job order with the same items, specs, expected materials, and price.
  route('post', '/proformas/:id/accept', 'proformas.edit', ({ db, user, body, id }) => {
    const row = load(db, id);
    if (row.status === 'accepted') bad('This proforma already has a job order');
    if (row.total <= 0) bad('Add prices before accepting this proforma');
    if (row.approval !== 'ok') bad(NOT_APPROVED);
    if (row.valid_until < todayInAddis()) bad('This proforma has expired. Give it a new date first.');
    const assigned_to = body.assigned_to == null ? null : rowId(body, 'assigned_to', 'staff member');
    const items = loadItems(db, 'proforma_id', id) as LineItem[];
    const inferredDesign: DesignBy = items.some((item) => item.design_by === 'gp') ? 'gp' : items.some((item) => item.design_by === 'client') ? 'client' : 'none';
    const design_by: DesignBy = (DESIGN_BY as readonly string[]).includes(String(body.design_by ?? '')) ? (body.design_by as DesignBy) : inferredDesign;
    const opp = one(db, 'SELECT id FROM opportunities WHERE proforma_id = ?', id);
    const expected = resolveExpectedMaterials(db, items, opp?.id ?? null);
    const number = nextNumber(db, 'JO');
    const at = now();
    const jobId = insert(db, 'jobs', {
      number, proforma_id: id, customer_id: row.customer_id, title: row.subject, due_date: day(body, 'due_date', 'Due date'), urgent: body.urgent ? 1 : 0, assigned_to,
      instructions: text(body, 'instructions', 'Instructions', { max: 4000 }), design_by, artwork_received: body.artwork_received ? 1 : 0,
      expected_materials: JSON.stringify(expected),
      subtotal: row.subtotal, discount: row.discount, vat_rate: row.vat_rate, vat: row.vat, total: row.total,
      created_by: user.id, created_at: at, updated_at: at, stage_since: at,
    });
    saveItems(db, 'job_id', jobId, items);
    run(db, 'INSERT OR IGNORE INTO job_watchers (job_id, user_id) VALUES (?, ?)', jobId, user.id);
    if (row.created_by) run(db, 'INSERT OR IGNORE INTO job_watchers (job_id, user_id) VALUES (?, ?)', jobId, row.created_by);
    if (assigned_to) run(db, 'INSERT OR IGNORE INTO job_watchers (job_id, user_id) VALUES (?, ?)', jobId, assigned_to);
    insert(db, 'job_events', { job_id: jobId, to_stage: 'design', note: `From proforma ${row.number}`, user_id: user.id, created_at: at });
    update(db, 'proformas', id, { status: 'accepted', decided_at: at, updated_at: at });
    log(db, user.id, `Accepted proforma ${row.number} and opened job ${number}`, `/jobs/${jobId}`);
    contactAnswered(db, `/proformas/${id}`);
    recordContact(db, user, row.customer_id, `Accepted proforma ${row.number}`, `/proformas/${id}`);
    notify(db, user, 'proforma_accepted', { title: row.subject, link: `/proformas/${id}`, detail: row.number, to: [row.created_by] });
    notify(db, user, 'job_new', { title: row.subject, link: `/jobs/${jobId}`, detail: number, skip: [assigned_to ?? 0] });
    if (assigned_to) notify(db, user, 'job_assigned', { title: row.subject, link: `/jobs/${jobId}`, detail: number, to: [assigned_to], only: true });
    return { id: jobId, number };
  });

  // Price list, product specs & material recipes
  route('get', '/services', 'proformas.view', ({ db }) => ({
    rows: all(db, 'SELECT * FROM services ORDER BY active DESC, category, subcategory, name').map(parseService),
  }));
  const readService = (body: Row) => ({
    name: text(body, 'name', 'Name', { required: true, max: 120 }), category: choice(body, 'category', 'category', SERVICE_CATEGORIES),
    unit: choice(body, 'unit', 'unit', UNITS), price: amount(body, 'price', 'Price'),
    design_fee: body.design_fee == null ? 0 : Math.max(0, Math.round(Number(body.design_fee) || 0)),
    options: JSON.stringify(parseOptions(body.options)),
    recipe: JSON.stringify(parseRecipe(body.recipe)),
    ...(body.pricing_mode === undefined ? {} : { pricing_mode: choice(body, 'pricing_mode', 'way of pricing', ['auto', 'manager'] as const) }),
    ...(body.auto_max_qty === undefined ? {} : { auto_max_qty: body.auto_max_qty === null ? null : num(body, 'auto_max_qty', 'Largest quantity', 0.001, 1e7) }),
    active: body.active === false ? 0 : 1,
  });
  route('post', '/services', 'admin', ({ db, user, body }) => {
    const values = readService(body);
    log(db, user.id, `Added ${values.name} to the price list`, '/settings/prices');
    return { id: insert(db, 'services', values) };
  });
  route('put', '/services/:id', 'admin', ({ db, user, body, id }) => {
    const before = found(one(db, 'SELECT * FROM services WHERE id = ?', id), 'This service');
    const values = readService(body);
    update(db, 'services', id, values);
    const extras = (raw: string) => JSON.stringify(parseOptions(raw).map((group) => [group.name, group.prices]));
    if (extras(before.options) !== extras(values.options)) log(db, user.id, `Changed what the choices of ${values.name} cost`, '/settings/prices');
    log(db, user.id, before.price === values.price ? `Edited ${values.name} in the price list` : `Changed the price of ${values.name} from ${money(before.price)} to ${money(values.price)} birr`, '/settings/prices');
    if (before.price !== values.price) notify(db, user, 'service_changed', { title: values.name, link: '', detail: `${money(before.price)} → ${money(values.price)}` });
    return { id };
  });
  // The sales manager can add a choice right from an opportunity or proforma. It has no price until the admin gives it one.
  route('post', '/services/:id/option', 'prices.set', ({ db, user, body, id }) => {
    const service = found(one(db, 'SELECT * FROM services WHERE id = ?', id), 'This service');
    const groupName = text(body, 'group', 'Option group', { required: true, max: 60 });
    const value = text(body, 'value', 'Option value', { required: true, max: 100 });
    const options = parseOptions(service.options);
    const existing = options.find((g) => g.name.toLowerCase() === groupName.toLowerCase());
    if (existing) {
      if (!existing.choices.some((c) => c.toLowerCase() === value.toLowerCase())) existing.choices.push(value);
    } else {
      options.push({ name: groupName, choices: [value] });
    }
    update(db, 'services', id, { options: JSON.stringify(options) });
    log(db, user.id, `Added option "${value}" to ${service.name} (${groupName})`, '/settings/prices');
    return { options };
  });
}
