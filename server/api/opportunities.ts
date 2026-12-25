// An opportunity is a customer's request before it has a price. Sales writes down what is wanted, somebody who may
// set prices works them out from the resource costs, and sales turns the answer into a proforma.
import { undecided, money, addDays, billedQuantity, calcRecipeQty, can, costOf, lineTotal, recipeFor, todayInAddis, type Costing, type LineItem } from '../../shared/domain.ts';
import { all, getSettings, insert, log, nextNumber, now, one, run, update, type Db, type Row } from '../db.ts';
import { amount, bad, day, found, like, num, rowId, text, type Route } from '../http.ts';
import { mentioned, notify } from '../notify.ts';
import { contactAnswered, customerFor, recordContact } from './customers.ts';
import { checkSpecs, cleanSpecs, listedPrice, parseRecipe, parseSpecs, priceFields, readItems, recipeMaterial, refuseStale, saveItems } from './proformas.ts';
import { itemShortages } from './shortages.ts';
import { announceNote } from './team.ts';
import { loadMaterial } from './stock.ts';

const LIST = `SELECT o.id, o.number, o.title, o.status, o.urgent, o.needed_on, o.source, o.total, o.created_at, o.customer_id, c.name AS customer_name, u.name AS created_by_name,
    (SELECT group_concat(description, ', ') FROM (SELECT description FROM opportunity_items WHERE opportunity_id = o.id ORDER BY position LIMIT 3)) AS items,
    p.number AS proforma_number, p.status AS proforma_status, p.valid_until
  FROM opportunities o JOIN customers c ON c.id = o.customer_id LEFT JOIN users u ON u.id = o.created_by LEFT JOIN proformas p ON p.id = o.proforma_id`;
const load = (db: Db, id: number) => found(one(db, 'SELECT * FROM opportunities WHERE id = ?', id), 'This opportunity');
const loadLines = (db: Db, id: number): Row[] => all(db, 'SELECT * FROM opportunity_items WHERE opportunity_id = ? ORDER BY position', id)
  .map((row) => ({ ...row, specs: parseSpecs(row.specs) }));

const read = (body: Row) => ({
  title: text(body, 'title', 'Title', { required: true, max: 200 }), details: text(body, 'details', 'Details', { max: 4000 }), source: text(body, 'source', 'Source', { max: 60 }),
  needed_on: body.needed_on ? day(body, 'needed_on', 'Needed by') : null, urgent: body.urgent ? 1 : 0,
});
/** What is wanted, without a price: that is for somebody else to decide. */
const readWanted = (body: Row) => readItems({ items: Array.isArray(body.items) ? body.items.map((item: Row) => ({ ...item, unit_price: 0 })) : [] });
const same = (a: Row, b: Row) => ['service_id', 'description', 'width', 'height', 'qty', 'unit', 'design_by'].every((key) => (a[key] ?? null) === (b[key] ?? null))
  && JSON.stringify(cleanSpecs(a.specs)) === JSON.stringify(cleanSpecs(b.specs));

function suggestMaterials(db: Db, item: Row) {
  if (!item.service_id) return [];
  const service = one(db, 'SELECT recipe FROM services WHERE id = ?', item.service_id);
  if (!service) return [];
  const recipe = parseRecipe(service.recipe);
  if (!recipe.length) return [];
  const materials = all(db, 'SELECT id, name, unit, price FROM materials WHERE active = 1');
  const billed = billedQuantity(item as LineItem);
  return recipeFor(recipe, item.specs).flatMap((line) => {
    const mat = recipeMaterial(materials, line.material_id, line.material_name);
    return mat && line.qty > 0 ? [{ material_id: mat.id, name: mat.name, unit: mat.unit, qty: calcRecipeQty({ ...line, unit: mat.unit }, billed), price: mat.price }] : [];
  });
}

function readCosting(db: Db, value: Row | undefined): Costing {
  const lines: Row[] = Array.isArray(value?.materials) ? value.materials : [];
  if (lines.length > 40) bad('Use at most 40 resources for one item');
  return {
    materials: lines.map((line) => {
      const material = loadMaterial(db, rowId(line, 'material_id', 'material'));
      return { material_id: material.id, name: material.name, unit: material.unit, qty: num(line, 'qty', 'Quantity', 0.0001, 1e7), price: material.price };
    }),
    other: value?.other == null ? 0 : amount(value, 'other', 'Other costs'),
  };
}

export function opportunityRoutes(route: Route) {
  route('get', '/opportunities', 'opportunities.view', ({ db, query }) => {
    const filters: Record<string, string> = { open: "o.status IN ('new', 'priced')", new: "o.status = 'new'", priced: "o.status = 'priced'", quoted: "o.status = 'quoted'", lost: "o.status = 'lost'" };
    const where = `WHERE ${filters[query.show] ?? '1'} AND (o.number LIKE ? ESCAPE '\\' OR o.title LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')`;
    const args = [like(query.q), like(query.q), like(query.q)];
    return {
      rows: all(db, `${LIST} ${where} ORDER BY o.status = 'new' DESC, o.status = 'priced' DESC, (o.urgent AND o.status IN ('new', 'priced')) DESC, o.id DESC LIMIT 300`, ...args),
      count: one(db, `SELECT COUNT(*) AS n FROM opportunities o JOIN customers c ON c.id = o.customer_id ${where}`, ...args)!.n,
      counts: Object.fromEntries(Object.entries(filters).map(([key, sql]) => [key, one(db, `SELECT COUNT(*) AS n FROM opportunities o WHERE ${sql}`)!.n])),
    };
  });
  route('get', '/opportunities/:id', 'opportunities.view', ({ db, user, id }) => {
    const opportunity = found(one(db, `SELECT o.*, c.name AS customer_name, c.contact_person, c.phone AS customer_phone, u.name AS created_by_name, m.name AS priced_by_name
      FROM opportunities o JOIN customers c ON c.id = o.customer_id LEFT JOIN users u ON u.id = o.created_by LEFT JOIN users m ON m.id = o.priced_by WHERE o.id = ?`, id), 'This opportunity');
    const draft = opportunity.price_draft && can(user.role, 'prices.set') && ['new', 'priced'].includes(opportunity.status) ? JSON.parse(opportunity.price_draft) : null;
    delete opportunity.price_draft;
    return {
      opportunity,
      draft,
      items: loadLines(db, id).map(({ costing, ...item }) => {
        const parsedCosting = JSON.parse(costing) as Costing;
        const suggested = can(user.role, 'costs') ? suggestMaterials(db, item) : [];
        return {
          ...item,
          listed: listedPrice(db, item as unknown as LineItem),
          ...(can(user.role, 'costs') ? { costing: parsedCosting, suggested_materials: suggested } : {}),
        };
      }),
      shortages: ['new', 'priced'].includes(opportunity.status) ? itemShortages(db, user, loadLines(db, id), id) : [],
      proforma: one(db, 'SELECT id, number, status, valid_until, total, approval FROM proformas WHERE id = ?', opportunity.proforma_id) ?? null,
    };
  });

  route('post', '/opportunities', 'opportunities.edit', ({ db, user, body }) => {
    const values = read(body);
    const items = readWanted(body);
    checkSpecs(db, user, items);
    const customer_id = customerFor(db, user, body);
    const number = nextNumber(db, 'OP');
    const id = insert(db, 'opportunities', { ...values, number, customer_id, vat_rate: getSettings(db).vat_rate, created_by: user.id, created_at: now(), updated_at: now() });
    items.forEach((item, position) => insert(db, 'opportunity_items', { opportunity_id: id, position, ...item, service_id: item.service_id ?? null, specs: JSON.stringify(cleanSpecs(item.specs)), design_by: item.design_by ?? 'none' }));
    log(db, user.id, `Added opportunity ${number}: ${values.title}`, `/opportunities/${id}`);
    recordContact(db, user, customer_id, `Asked for: ${values.title} (${number})`, `/opportunities/${id}`, { kind: ({ 'Walk-in': 'Visit', Phone: 'Call' } as Record<string, string>)[values.source] ?? 'Message' });
    notify(db, user, 'opportunity_new', { title: values.title, link: `/opportunities/${id}`, detail: number, ask: 'prices.set', urgent: Boolean(values.urgent), to: mentioned(db, values.details) });
    return { id, number };
  });
  route('put', '/opportunities/:id', 'opportunities.edit', ({ db, user, body, id }) => {
    const row = load(db, id);
    if (row.status === 'quoted' || row.status === 'lost') bad('This opportunity is already closed');
    refuseStale(row, body);
    const values = read(body);
    const items = readWanted(body);
    const before = loadLines(db, id);
    checkSpecs(db, user, items, before);
    const customer_id = customerFor(db, user, body);
    const changed = items.length !== before.length || items.some((item, index) => !same(item, before[index]));
    if (changed) {
      // Lines that stayed the same keep their price and costs, so only the new ones need work.
      run(db, 'DELETE FROM opportunity_items WHERE opportunity_id = ?', id);
      items.forEach((item, position) => {
        const old = before.find((line) => same(item, line));
        insert(db, 'opportunity_items', { opportunity_id: id, position, ...item, service_id: item.service_id ?? null, specs: JSON.stringify(cleanSpecs(item.specs)), design_by: item.design_by ?? 'none', ...(old ? { unit_price: old.unit_price, line_total: old.line_total, costing: old.costing } : {}) });
      });
    }
    const reprice = changed && row.status === 'priced';
    update(db, 'opportunities', id, { ...values, customer_id, ...(changed ? { price_draft: '' } : {}), ...(reprice ? { status: 'new', priced_at: null, priced_by: null, price_note: '' } : {}), updated_at: now() });
    log(db, user.id, `Edited opportunity ${row.number}`, `/opportunities/${id}`);
    if (changed || (values.urgent && !row.urgent)) notify(db, user, 'opportunity_changed', { title: values.title, link: `/opportunities/${id}`, detail: row.number, ask: 'prices.set', urgent: Boolean(values.urgent), to: mentioned(db, values.details) });
    return { id };
  });

  route('post', '/opportunities/:id/price', 'prices.set', ({ db, user, body, id }) => {
    const row = load(db, id);
    if (row.status === 'quoted' || row.status === 'lost') bad('This opportunity is already closed');
    refuseStale(row, body);
    const [open] = undecided(loadLines(db, id) as unknown as { description: string; specs: Record<string, string> }[]);
    if (open) bad('Ask the customer first about {name}: {list}. Then press Edit and fill it in.', { name: open.item, list: open.names.join(', ') });
    const answers: Row[] = Array.isArray(body.items) ? body.items : [];
    const items = loadLines(db, id).map((item) => {
      const answer = answers.find((line) => line.id === item.id);
      if (!answer) return bad('Set a price for every item');
      return { ...item, unit_price: amount(answer, 'unit_price', 'Unit price', 1), costing: readCosting(db, answer.costing) } as Row & LineItem & { id: number; costing: Costing };
    });
    const price_note = text(body, 'price_note', 'Note', { max: 1000 });
    // Saved first and read once more. Sales hears nothing until it is sent.
    if (body.draft) {
      const { discount, vat_rate } = priceFields(body, items);
      update(db, 'opportunities', id, { price_draft: JSON.stringify({ items: items.map((item) => ({ id: item.id, unit_price: item.unit_price, costing: item.costing })), discount, vat_rate, price_note, by: user.name, at: now() }) });
      return { id };
    }
    for (const item of items) update(db, 'opportunity_items', item.id, { unit_price: item.unit_price, line_total: lineTotal(item), costing: JSON.stringify(item.costing) });
    const prices = priceFields(body, items);
    update(db, 'opportunities', id, { ...prices, status: 'priced', price_draft: '', price_note, priced_by: user.id, priced_at: now(), updated_at: now() });
    log(db, user.id, `Set the price of opportunity ${row.number}: ${money(prices.total)} birr`, `/opportunities/${id}`);
    notify(db, user, 'opportunity_priced', { title: row.title, link: `/opportunities/${id}`, detail: price_note || row.number, to: [row.created_by] });
    if (price_note) announceNote(db, user, 'opportunity', id, price_note, false, [row.created_by]);
    return { id, cost: items.reduce((sum, item) => sum + costOf(item.costing), 0) };
  });

  route('post', '/opportunities/:id/proforma', 'proformas.edit', ({ db, user, id }) => {
    const row = load(db, id);
    if (row.status !== 'priced') bad(row.status === 'new' ? 'This opportunity still needs a price' : 'This opportunity is already closed');
    if (one(db, 'SELECT archived FROM customers WHERE id = ?', row.customer_id)!.archived) bad('This customer is archived. Restore the customer first.');
    const settings = getSettings(db);
    const today = todayInAddis();
    const number = nextNumber(db, 'PF');
    const proformaId = insert(db, 'proformas', {
      number, customer_id: row.customer_id, subject: row.title, issue_date: today, valid_until: addDays(today, settings.valid_days), terms: settings.terms,
      subtotal: row.subtotal, discount: row.discount, vat_rate: row.vat_rate, vat: row.vat, total: row.total, approval: 'ok', approved_by: row.priced_by, approved_at: row.priced_at,
      created_by: user.id, created_at: now(), updated_at: now(),
    });
    saveItems(db, 'proforma_id', proformaId, loadLines(db, id) as unknown as LineItem[]);
    update(db, 'opportunities', id, { status: 'quoted', proforma_id: proformaId, updated_at: now() });
    log(db, user.id, `Made proforma ${number} from opportunity ${row.number}`, `/proformas/${proformaId}`);
    notify(db, user, 'proforma_new', { title: row.title, link: `/proformas/${proformaId}`, detail: number, to: [row.created_by] });
    return { id: proformaId, number };
  });

  route('post', '/opportunities/:id/lost', 'opportunities.edit', ({ db, user, body, id }) => {
    const row = load(db, id);
    if (body.lost === false) {
      if (row.status !== 'lost') return { id };
      update(db, 'opportunities', id, { status: row.priced_at ? 'priced' : 'new', lost_reason: '', updated_at: now() });
      log(db, user.id, `Reopened opportunity ${row.number}`, `/opportunities/${id}`);
      notify(db, user, 'opportunity_reopened', { title: row.title, link: `/opportunities/${id}`, detail: row.number, ...(row.priced_at ? {} : { ask: 'prices.set' as const }) });
      return { id };
    }
    if (row.status === 'quoted') bad('This opportunity has a proforma. Mark the proforma as declined instead.');
    if (row.status === 'lost') return { id };
    const reason = text(body, 'reason', 'Reason', { required: true, max: 300 });
    update(db, 'opportunities', id, { status: 'lost', lost_reason: reason, updated_at: now() });
    contactAnswered(db, `/opportunities/${id}`);
    recordContact(db, user, row.customer_id, `Did not go on with ${row.number}${reason ? `: ${reason}` : ''}`, `/opportunities/${id}`);
    log(db, user.id, `Marked opportunity ${row.number} as lost${reason ? `: ${reason}` : ''}`, `/opportunities/${id}`);
    notify(db, user, 'opportunity_lost', { title: row.title, link: `/opportunities/${id}`, detail: reason || row.number, to: [row.created_by] });
    return { id };
  });
}
