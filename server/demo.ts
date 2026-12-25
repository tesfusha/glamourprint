// Sample data for trying the system. Every company, person, phone number and price here is invented.
import { addDays, todayInAddis, type Role, type SpecGroup } from '../shared/domain.ts';
import { all, getSettings, HISTORY_LOCK, insert, now, one, run, saveSettings, transaction, type Db, type Row } from './db.ts';
import { hashPassword } from './auth.ts';
import type { Ctx, User } from './http.ts';
import { customerRoutes } from './api/customers.ts';
import { proformaRoutes } from './api/proformas.ts';
import { jobRoutes } from './api/jobs.ts';
import { designRoutes } from './api/designs.ts';
import { stockRoutes } from './api/stock.ts';
import { moneyRoutes } from './api/money.ts';
import { opportunityRoutes } from './api/opportunities.ts';
import { purchaseRoutes } from './api/purchases.ts';
import { teamRoutes } from './api/team.ts';
import { closingRoutes } from './api/closing.ts';
import { countRoutes } from './api/counts.ts';
import { receive } from './telegram.ts';
import { randomBytes } from 'node:crypto';

const birr = (value: number) => Math.round(value * 100);

export function seedDemo(db: Db) {
  // Run the real route handlers, so sample records follow the same rules as real ones.
  const handlers = new Map<string, (c: Ctx) => unknown>();
  const register = (method: string, path: string, _permission: string, handler: (c: Ctx) => unknown) => { handlers.set(`${method} ${path}`, handler); };
  for (const add of [customerRoutes, opportunityRoutes, proformaRoutes, jobRoutes, designRoutes, stockRoutes, purchaseRoutes, moneyRoutes, teamRoutes, closingRoutes, countRoutes]) add(register);

  transaction(db, () => {
    const staff = (name: string, username: string, role: Role): User => ({
      id: insert(db, 'users', { name, username, role, team_id: { owner: 1, manager: 2, sales: 2, designer: 3, production: 3, stock: one(db, "SELECT id FROM teams WHERE name = 'Stock keeping'")!.id as number, finance: 4 }[role], password_hash: hashPassword(randomBytes(16).toString('hex')), created_at: now() }), name, username, role,
    });
    const owner = staff('Hana', 'hana', 'owner');
    const desk = staff('Meron', 'meron', 'sales');
    const designer = staff('Dawit', 'dawit', 'designer');
    const printer = staff('Yared', 'yared', 'production');
    const keeper = staff('Bekele', 'bekele', 'stock');
    const finance = staff('Selam', 'selam', 'finance');
    const manager = staff('Abel', 'abel', 'manager');
    const call = (method: string, path: string, user: User, body: Row, id = 0) => handlers.get(`${method} ${path}`)!({ db, user, body, id, query: {} }) as { id: number };
    const post = (path: string, user: User, body: Row, id = 0) => call('post', path, user, body, id);
    const today = todayInAddis();
    /** Special prices in the sample were agreed by the sales manager, as the rules ask. */
    const agree = (id: number) => {
      const row = one(db, 'SELECT approval, updated_at FROM proformas WHERE id = ?', id)!;
      if (row.approval === 'waiting') post('/proformas/:id/approve', manager, { approved: true, updated_at: row.updated_at }, id);
    };
    const at = (day: string, hour = 7) => `${day}T0${hour}:15:00.000Z`;

    saveSettings(db, {
      ...getSettings(db), tin: '0000000000', vat_no: '000000',
      bank_accounts: [{ bank: 'CBE (sample)', holder: 'Glamour Design & Print', number: '1000 0000 0000' }, { bank: 'Telebirr (sample)', holder: 'Glamour Design & Print', number: '0900 000 000' }],
    });
    const prices: Record<string, number> = {
      'Logo design': 8000, 'Social media graphics': 600, 'Brochure design': 4500, 'Company profile': 15000, 'Brand guidelines': 18000, Letterhead: 9, Envelope: 14,
      'Business cards': 6, Flyers: 11, Brochures: 48, Posters: 160, Packaging: 65, Banner: 420, Sticker: 560, 'Roll-up banner': 4200, 'Promotional items': 450,
    };
    for (const [name, price] of Object.entries(prices)) run(db, 'UPDATE services SET price = ?, active = 1 WHERE name = ?', birr(price), name);
    // Two catalog products with every choice priced, to show a calculated price.
    const extras: Record<string, number> = { '250 gsm': 0, '300 gsm': 1, '350 gsm': 1.8, '130 gsm': 0, '150 gsm': 0.6, '170 gsm': 1.1, 'One side': 0, 'Two sides': 1.5, 'No lamination': 0, 'Matt lamination': 0.8, 'Gloss lamination': 0.8, 'Soft-touch (velvet) lamination': 2 };
    for (const [name, price] of [['Standard business card', 5], ['A5 flyer', 7]] as const) {
      const options = (JSON.parse(one(db, 'SELECT options FROM services WHERE name = ?', name)!.options) as SpecGroup[]).map((group) => ({ ...group, prices: Object.fromEntries(group.choices.map((choice) => [choice, birr(extras[choice.split(', ').pop()!])])) }));
      run(db, 'UPDATE services SET price = ?, auto_max_qty = 5000, options = ? WHERE name = ?', birr(price), JSON.stringify(options), name);
    }
    const line = (name: string, qty: number, description = name, size: [number, number] | null = null, price?: number) => {
      const service = one(db, 'SELECT * FROM services WHERE name = ?', name)!;
      return { service_id: service.id, description, width: size?.[0] ?? null, height: size?.[1] ?? null, qty, unit: service.unit, unit_price: price == null ? service.price : birr(price) };
    };

    const customer = (name: string, contact_person: string, last: string, source: string, tin = '', address = 'Bole, Addis Ababa') =>
      post('/customers', desk, { name, contact_person, phone: `0900 00 00 ${last}`, source, tin, address }).id;
    const coffee = customer('Blue Nile Coffee Roasters', 'Tigist Alemu', '11', 'Returning customer', '0011111111');
    const clinic = customer('Entoto Dental Clinic', 'Dr. Kaleb Tesfaye', '12', 'Referral', '0022222222', 'Kazanchis, Addis Ababa');
    const school = customer('Lucy Kids Academy', 'Rahel Bekele', '13', 'Phone', '0033333333', 'CMC, Addis Ababa');
    const events = customer('Awra Events', 'Nahom Girma', '14', 'Telegram', '0044444444');
    const boutique = customer('Zemen Boutique', 'Sara Yohannes', '15', 'Facebook');
    const homes = customer('Tana Homes', 'Henok Assefa', '16', 'Website', '0066666666', 'Sarbet, Addis Ababa');
    const bereket = customer('Bereket Alemu', '', '17', 'Walk-in');
    const restaurant = customer('Kaffa Restaurant', 'Mahlet Desta', '18', 'WhatsApp', '', 'Bole Medhanialem, Addis Ababa');

    const supplier = (name: string, contact_person: string, last: string, supplies: string[], address: string, notes = '') =>
      post('/suppliers', owner, { name, contact_person, phone: `0900 00 01 ${last}`, supplies, address, tin: `00777777${last}`, bank_details: `CBE (sample) 1000 0000 00${last}`, notes }).id;
    const paperHouse = supplier('Paper House (sample)', 'Girma Tadesse', '21', ['Paper', 'Packaging'], 'Merkato, Addis Ababa', 'Delivers free for orders above 20,000 birr.');
    const wideFormat = supplier('Wide Format Supplies (sample)', 'Liya Mengistu', '22', ['Banner & vinyl', 'Ink & toner', 'Finishing'], 'Gotera, Addis Ababa');
    const giftBlanks = supplier('Gift Blanks Import (sample)', 'Samuel Fikre', '23', ['Blanks & gifts'], 'Piassa, Addis Ababa', 'Order mugs two weeks ahead.');
    const sources: Record<string, number> = { Paper: paperHouse, 'Blanks & gifts': giftBlanks };
    const material = (name: string, category: string, unit: string, opening: number, reorder_level: number, cost: number, location: string) => {
      const id = post('/materials', owner, { name, category, unit, opening, reorder_level, unit_cost: birr(cost), supplier_id: sources[category] ?? wideFormat, location }).id;
      run(db, 'UPDATE stock_moves SET created_at = ? WHERE material_id = ?', at(addDays(today, -170)), id);
      return id;
    };
    const card = material('Art card 300 g, 50×70 cm', 'Paper', 'sheet', 900, 200, 32, 'Shelf A1');
    const gloss = material('Glossy paper 150 g, 50×70 cm', 'Paper', 'sheet', 2400, 500, 14, 'Shelf A2');
    const office = material('Offset paper 80 g, A4', 'Paper', 'pack', 18, 20, 620, 'Shelf A3');
    const flex = material('Banner flex 440 g', 'Banner & vinyl', 'm²', 310, 60, 145, 'Rack B');
    const vinyl = material('Sticker vinyl, gloss white', 'Banner & vinyl', 'm²', 96, 40, 190, 'Rack B');
    const cyan = material('Eco-solvent ink, cyan', 'Ink & toner', 'litre', 4, 2, 2900, 'Ink cabinet');
    const magenta = material('Eco-solvent ink, magenta', 'Ink & toner', 'litre', 1.5, 2, 2900, 'Ink cabinet');
    const yellow = material('Eco-solvent ink, yellow', 'Ink & toner', 'litre', 3, 2, 2900, 'Ink cabinet');
    const black = material('Eco-solvent ink, black', 'Ink & toner', 'litre', 5, 2, 2700, 'Ink cabinet');
    const film = material('Lamination film, matte', 'Finishing', 'm', 260, 100, 38, 'Shelf C1');
    const stand = material('Roll-up stand 85×200 cm', 'Finishing', 'pcs', 14, 5, 1750, 'Store room');
    const mug = material('White sublimation mug', 'Blanks & gifts', 'pcs', 72, 48, 165, 'Store room');
    // The papers of the price list, some full, some low and some empty, as in a real store.
    for (const [name, opening, reorder, cost] of [['Art card 250 gsm, A4', 1200, 200, 7], ['Art card 300 gsm, A4', 2500, 400, 8.5], ['Art card 350 gsm, A4', 150, 200, 10], ['Art paper 130 gsm, A4', 4000, 800, 3.2], ['Art paper 150 gsm, A4', 3500, 800, 3.6],
      ['Art paper 170 gsm, A4', 260, 500, 4.1], ['Bond paper 80 gsm, A4', 6000, 1000, 1.3], ['Bond paper 100 gsm, A4', 2000, 500, 1.7], ['Sticker paper 80 gsm, A4', 700, 200, 6]] as const) {
      const paper = one(db, 'SELECT * FROM materials WHERE name = ?', name)!;
      run(db, 'UPDATE materials SET reorder_level = ?, unit_cost = ?, price = ?, supplier_id = ? WHERE id = ?', reorder, birr(cost), birr(cost), paperHouse, paper.id);
      const moved = insert(db, 'stock_moves', { material_id: paper.id, type: 'in', qty: opening, balance: opening, unit_cost: birr(cost), note: 'Opening stock', user_id: owner.id, created_at: at(addDays(today, -170)) });
      if (moved) run(db, 'UPDATE materials SET quantity = ? WHERE id = ?', opening, paper.id);
    }
    // So that an order for more mugs than the stock has shows the warning.
    run(db, "UPDATE services SET recipe = ? WHERE name = 'Ceramic mug'", JSON.stringify([{ material_id: mug, material_name: 'White sublimation mug', per_qty: 1, qty: 1 }]));

    type Stage = 'design' | 'approval' | 'printing' | 'finishing' | 'ready' | 'delivered';
    interface Sample { customer: number; title: string; items: Row[]; opened: number; due: number; stage: Stage; paid?: number; who?: User; urgent?: boolean; uses?: [number, number][]; discount?: number; proforma?: boolean; design?: 'gp'; method?: string; done?: number; note?: string }
    let slip = 41000;
    const path: Stage[] = ['design', 'approval', 'printing', 'finishing', 'ready', 'delivered'];
    const job = (sample: Sample) => {
      const opened = addDays(today, -sample.opened);
      const base = { customer_id: sample.customer, discount: birr(sample.discount ?? 0), vat_rate: 15, items: sample.items };
      const details = { due_date: addDays(today, sample.due), urgent: sample.urgent, assigned_to: sample.who?.id ?? null, instructions: sample.note ?? '', design_by: sample.design };
      let id: number;
      if (sample.proforma === false) {
        id = post('/jobs', desk, { ...base, ...details, title: sample.title }).id;
        post('/jobs/:id/approve', manager, { approved: true, updated_at: one(db, 'SELECT updated_at FROM jobs WHERE id = ?', id)!.updated_at }, id);
      }
      else {
        const quote = post('/proformas', desk, { ...base, subject: sample.title, issue_date: addDays(opened, -2), valid_until: addDays(today, 5), delivery_time: '5 working days', terms: getSettings(db).terms }).id;
        agree(quote);
        id = post('/proformas/:id/accept', desk, details, quote).id;
        run(db, 'UPDATE proformas SET created_at = ?, decided_at = ?, valid_until = ? WHERE id = ?', at(addDays(opened, -2)), at(opened), addDays(opened, 5), quote);
      }
      const total = one(db, 'SELECT total FROM jobs WHERE id = ?', id)!.total;
      const share = sample.paid ?? 0.5;
      const pay = (amount: number, on: string) => {
        const method = sample.method ?? 'Bank transfer';
        const paidId = post('/payments', desk, { job_id: id, amount, method, reference: method === 'Cash' ? '' : `SAMPLE-${slip++}`, paid_on: on }).id;
        post('/payments/:id/confirm', finance, {}, paidId);
        run(db, 'UPDATE payments SET created_at = ? WHERE id = ?', at(on, 8), paidId);
      };
      const finish = addDays(today, -(sample.done ?? 0));
      if (share > 0) pay(share === 1 ? Math.round(total / 2) : Math.round(total * share), opened);
      const steps = path.indexOf(sample.stage);
      const span = Math.max(sample.opened - (sample.done ?? 0), 0);
      for (let step = 1; step <= steps; step++) {
        if (step === 3) for (const [materialId, qty] of sample.uses ?? []) post('/materials/:id/use', printer, { type: 'use', qty, job_id: id, note: sample.title }, materialId);
        if (step === 5 && share === 1) pay(total - Math.round(total / 2), finish);
        if (step === 1 && sample.design) post('/jobs/:id/designs', designer, { url: 'https://drive.google.com/sample-design', note: 'Two colour options' }, id);
        // A regular customer may start with less than the advance, which only the sales manager allows.
        const early = step === 1 && share < 0.5;
        post('/jobs/:id/stage', early ? manager : step < 2 ? designer : step < 3 ? desk : step < 5 ? printer : share < 1 ? manager : desk, { stage: path[step], client_approved: true, client_note: 'Approved on Telegram', ...(step === 5 && share < 1 ? { allow_unpaid: true, unpaid_reason: 'Regular customer, pays at the end of the month', credit_due: today } : {}), ...(early ? { deposit_override: true, deposit_reason: 'Regular customer' } : {}) }, id);
      }
      // Spread the history over the days between opening and now.
      const events = db.prepare('SELECT id FROM job_events WHERE job_id = ? ORDER BY id').all(id) as Row[];
      events.forEach((event, index) => run(db, 'UPDATE job_events SET created_at = ? WHERE id = ?', at(addDays(opened, Math.round((span * index) / Math.max(events.length - 1, 1))), 9), event.id));
      const last = one(db, 'SELECT created_at FROM job_events WHERE job_id = ? ORDER BY id DESC LIMIT 1', id)!.created_at;
      run(db, 'UPDATE jobs SET created_at = ?, stage_since = ?, delivered_at = CASE WHEN delivered_at IS NULL THEN NULL ELSE ? END WHERE id = ?', at(opened), last, last, id);
      run(db, 'UPDATE stock_moves SET created_at = ? WHERE job_id = ?', at(addDays(opened, Math.round(span / 2)), 9), id);
      return id;
    };

    // Finished work from earlier months, oldest first.
    const past: [number, string, Row[], number, [number, number][]][] = [
      [coffee, 'Coffee bag labels', [line('Sticker', 1, 'Coffee bag labels, gloss', [1.2, 18])], 158, [[vinyl, 8]]],
      [clinic, 'Clinic signage and cards', [line('Banner', 1, 'Entrance banner', [4, 1.5]), line('Business cards', 1000)], 149, [[flex, 7]]],
      [school, 'School opening flyers', [line('Flyers', 3000, 'A5 flyers, two sides')], 126, [[gloss, 380]]],
      [events, 'Trade fair roll-ups', [line('Roll-up banner', 4, 'Roll-up banner 85×200 cm')], 119, [[stand, 4], [flex, 8]]],
      [homes, 'Project brochure', [line('Brochure design', 1), line('Brochures', 500, 'Tri-fold brochure, 150 g')], 97, [[gloss, 270]]],
      [restaurant, 'Menu and table cards', [line('Posters', 40, 'Laminated menus, A3')], 88, [[card, 45], [film, 40]]],
      [coffee, 'Gift mugs for staff', [line('Promotional items', 24, 'Printed mug')], 74, [[mug, 24]]],
      [events, 'Conference backdrop', [line('Banner', 1, 'Stage backdrop with eyelets', [6, 3])], 61, [[flex, 20]]],
      [homes, 'Site hoarding banners', [line('Banner', 6, 'Site banner', [5, 2])], 44, [[flex, 64]]],
      [clinic, 'Letterheads and envelopes', [line('Letterhead', 1500), line('Envelope', 500, 'DL envelope, one colour')], 36, [[gloss, 120]]],
      [boutique, 'Shopping bags', [line('Packaging', 300, 'Paper bag with logo')], 27, [[card, 160]]],
    ];
    past.forEach(([who, title, items, ago, uses], index) =>
      job({ customer: who, title, items, opened: ago, due: -ago + 7, done: ago - 6, stage: 'delivered', paid: 1, uses, who: printer, method: index % 3 === 0 ? 'Telebirr' : index % 3 === 1 ? 'Bank transfer' : 'Cash' }));

    // Work happening now.
    const banners = job({ customer: homes, title: 'Launch day banners', items: [line('Banner', 4, 'Launch banner with eyelets', [3, 1.5]), line('Roll-up banner', 2, 'Roll-up banner 85×200 cm')], opened: 9, due: -1, stage: 'printing', who: printer, urgent: true, note: 'Eyelets every 50 cm. Match the blue to the client’s printed sample.' });
    job({ customer: school, title: 'Graduation certificates', items: [line('Posters', 120, 'Certificate, 300 g card, A4', null, 55)], opened: 6, due: 0, stage: 'finishing', who: printer, uses: [[card, 34]] });
    const logo = job({ customer: coffee, title: 'New logo and packaging design', items: [line('Logo design', 1), line('Packaging', 200, 'Coffee box, 250 g')], opened: 5, due: 4, stage: 'approval', design: 'gp', who: designer, discount: 1000, note: 'Client wants two colour options.' });
    job({ customer: restaurant, title: 'Holiday menu', items: [line('Brochure design', 1, 'Menu design, 4 pages'), line('Posters', 25, 'Laminated menus, A3')], opened: 2, due: 5, stage: 'design', design: 'gp', who: designer });
    job({ customer: bereket, title: 'Business cards', items: [line('Business cards', 300, 'Business cards, matte lamination')], opened: 3, due: 1, stage: 'ready', who: printer, proforma: false, method: 'Cash', uses: [[card, 12], [film, 6]] });
    const stickers = job({ customer: clinic, title: 'Window stickers', items: [line('Sticker', 3, 'Frosted window sticker', [1.8, 0.9])], opened: 1, due: 6, stage: 'design', design: 'gp', paid: 0 });
    job({ customer: boutique, title: 'Sale posters', items: [line('Posters', 15, 'A2 poster, gloss')], opened: 16, due: -9, done: 9, stage: 'delivered', paid: 0.4, who: printer, uses: [[gloss, 18]] });

    // Offers still waiting for an answer.
    const quote = (who: number, subject: string, items: Row[], ago: number, status: 'draft' | 'sent' | 'declined', reason = '') => {
      const day = addDays(today, -ago);
      const id = post('/proformas', desk, { customer_id: who, subject, items, discount: 0, vat_rate: 15, issue_date: day, valid_until: addDays(day, 7), delivery_time: '5 working days', terms: getSettings(db).terms }).id;
      if (status !== 'draft') agree(id);
      if (status !== 'draft') post('/proformas/:id/status', desk, { status, reason }, id);
      run(db, 'UPDATE proformas SET created_at = ? WHERE id = ?', at(day), id);
    };
    quote(events, 'New Year gala branding', [line('Banner', 2, 'Photo wall with frame print', [4, 2.5]), line('Roll-up banner', 3, 'Roll-up banner 85×200 cm'), line('Flyers', 500, 'A5 invitation, 300 g', null, 22)], 5, 'sent');
    quote(school, 'Report card printing', [line('Brochures', 650, 'Report card, folded A4', null, 26)], 1, 'sent');
    quote(homes, 'Company profile 2019 E.C.', [line('Company profile', 1, 'Company profile design, 16 pages'), line('Brochures', 200, 'Company profile, 16 pages, stapled', null, 210)], 12, 'sent');
    quote(restaurant, 'Delivery bike stickers', [line('Sticker', 6, 'Cut vinyl sticker', [0.6, 0.4])], 0, 'draft');
    quote(boutique, 'Shop front sign', [line('Banner', 1, 'Shop front banner', [6, 1.2])], 20, 'declined', 'Price too high');

    const contact = (who: number, kind: string, note: string, due: number | null) => post('/customers/:id/contacts', desk, { kind, note, follow_up_on: due == null ? null : addDays(today, due) }, who);
    contact(events, 'Call', 'Asked about the gala proforma. Will confirm with the hotel.', 0);
    contact(coffee, 'Message', 'Sent two logo options on Telegram.', -1);
    contact(school, 'Call', 'Needs the certificates before the ceremony.', null);

    // Buying: monthly supplies, then one purchase in each state.
    interface Order { from: number; ago: number; due?: number; lines: [number | string, number, number][]; received?: boolean; paid?: string; invoice?: string; note?: string }
    const purchase = (order: Order) => {
      const day = addDays(today, -order.ago);
      const items = order.lines.map(([what, qty, price]) => ({ ...(typeof what === 'number' ? { material_id: what } : { description: what, unit: 'pcs' }), qty, unit_price: birr(price) }));
      const { id } = post('/purchases', owner, {
        supplier_id: order.from, ordered_on: day, expected_on: order.due == null ? null : addDays(today, order.due), invoice_no: order.invoice ?? '', notes: order.note ?? '', vat_rate: 15, items,
        received: order.received, payment: order.paid ? { method: order.paid, reference: order.paid === 'Cash' ? '' : `SAMPLE-${slip++}` } : null,
      });
      run(db, 'UPDATE purchases SET created_at = ?, created_by = ? WHERE id = ?', at(day), finance.id, id);
      run(db, 'UPDATE stock_moves SET created_at = ? WHERE purchase_id = ?', at(day, 8), id);
      return id;
    };
    for (let month = 5; month >= 0; month--) {
      const colour = [cyan, magenta, yellow][month % 3];
      const ago = month * 30 + 14;
      purchase({ from: paperHouse, ago, lines: [[office, 8, 620]], received: true, paid: 'Cash', invoice: `SAMPLE-${100 + month}` });
      purchase({ from: wideFormat, ago, lines: [[black, 1, 2700], [colour, 1, 2900]], received: true, paid: 'Bank transfer', invoice: `SAMPLE-${200 + month}` });
      for (const [id, qty] of [[office, 8], [black, 1], [colour, 1]]) {
        post('/materials/:id/use', printer, { type: 'use', qty, note: 'Daily work' }, id);
        run(db, 'UPDATE stock_moves SET created_at = ? WHERE id = (SELECT MAX(id) FROM stock_moves)', at(addDays(today, -ago + 10), 9));
      }
    }
    const rolls = purchase({ from: wideFormat, ago: 2, lines: [[flex, 100, 152], ['Cutter blades, box of 10', 2, 380]], received: true, invoice: 'SAMPLE-301' });
    post('/purchases/:id/pay', finance, { amount: birr(9000), method: 'Telebirr', reference: `SAMPLE-${slip++}`, spent_on: addDays(today, -1), category: 'Materials' }, rolls);
    const cards = purchase({ from: paperHouse, ago: 8, due: -1, lines: [[card, 500, 33], [gloss, 1000, 14.5]], note: 'The rest of the art card comes with the next truck.' });
    const cardLine = one(db, 'SELECT id FROM purchase_items WHERE purchase_id = ? ORDER BY position', cards)!.id;
    post('/purchases/:id/receive', printer, { items: [{ id: cardLine, qty: 300 }] }, cards);
    run(db, 'UPDATE stock_moves SET created_at = ? WHERE purchase_id = ?', at(addDays(today, -3), 8), cards);
    purchase({ from: giftBlanks, ago: 1, due: 6, lines: [[mug, 96, 168]] });

    for (let month = 5; month >= 0; month--) {
      const costs: [string, string, number, number][] = [
        ['Rent', 'Shop rent', 22000, 24], ['Electricity & internet', 'Electricity and internet', 3100 + month * 140, 20], ['Transport', 'Deliveries', 1800 + month * 90, 9],
      ];
      for (const [category, description, value, back] of costs) {
        post('/expenses', finance, { category, description, amount: birr(value), method: 'Bank transfer', with_vat: category !== 'Transport', receipt_no: category === 'Transport' ? '' : `SAMPLE-${month}${back}`, spent_on: addDays(today, -(month * 30 + back)) });
      }
    }
    // Resource prices move over the year.
    const reprice = (id: number, price: number, note: string, ago: number) => {
      post('/materials/prices', owner, { prices: [{ id, price: birr(price) }], note });
      run(db, 'UPDATE material_prices SET created_at = ? WHERE id = (SELECT MAX(id) FROM material_prices)', at(addDays(today, -ago)));
      run(db, 'UPDATE materials SET priced_at = ? WHERE id = ?', at(addDays(today, -ago)), id);
    };
    reprice(card, 32.5, 'New price list from Paper House', 95);
    reprice(gloss, 14.5, 'New price list from Paper House', 95);
    reprice(flex, 152, 'Dollar rate changed', 40);
    reprice(mug, 168, 'New shipment', 12);

    // The books start three days ago. Yesterday is closed with a small difference.
    for (const [table, date] of [['payments', 'paid_on'], ['expenses', 'spent_on']]) run(db, `UPDATE ${table} SET closing_id = 0 WHERE ${date} < ?`, addDays(today, -3));
    const books = handlers.get('get /closings')!({ db, user: finance, body: {}, id: 0, query: { day: addDays(today, -1) } }) as Row;
    post('/closings', finance, { day: addDays(today, -1), opening: birr(6000), lines: (books.lines as Row[]).map((line) => (line.method === 'Cash'
      ? { method: 'Cash', counted: line.expected + birr(6000) - birr(50), banked: 0, reason: 'Change given for a taxi, no receipt' } : { method: line.method, counted: line.expected, reason: '' })) });
    // A finished count and a reprint waiting for the manager.
    const { id: counting } = post('/counts', keeper, { category: '' });
    const lines = all(db, 'SELECT l.id, m.quantity, m.id AS material FROM stock_count_lines l JOIN materials m ON m.id = l.material_id WHERE l.count_id = ?', counting);
    call('put', '/counts/:id', keeper, {
      updated_at: one(db, 'SELECT updated_at FROM stock_counts WHERE id = ?', counting)!.updated_at, submit: true, note: '',
      lines: lines.map((row) => ({ id: row.id, counted: row.material === card ? row.quantity - 14 : row.material === mug ? row.quantity - 3 : row.quantity, damaged: row.material === card ? 6 : 0, note: row.material === card ? 'Wet from the window' : '' })),
    }, counting);
    post('/jobs/:id/extra', printer, { material_id: flex, qty: 4.5, kind: 'reprint', reason: 'The blue came out too dark on one banner' }, banners);

    // Requests from customers, before they have a price.
    const wanted = ({ unit_price: _price, ...item }: Row) => item;
    const lead = (title: string, details: string, items: Row[], extra: Row, ago: number) => {
      const { id } = post('/opportunities', desk, { title, details, items: items.map(wanted), ...extra });
      run(db, 'UPDATE opportunities SET created_at = ? WHERE id = ?', at(addDays(today, -ago)), id);
      return id;
    };
    const setPrice = (id: number, prices: [number, [number, number][], number][], price_note = '', discount = 0) => {
      const lines = all(db, 'SELECT id FROM opportunity_items WHERE opportunity_id = ? ORDER BY position', id);
      const { updated_at } = one(db, 'SELECT updated_at FROM opportunities WHERE id = ?', id)!;
      post('/opportunities/:id/price', manager, {
        updated_at, discount: birr(discount), vat_rate: 15, price_note,
        items: lines.map((row, index) => ({ id: row.id, unit_price: birr(prices[index][0]), costing: { materials: prices[index][1].map(([material_id, qty]) => ({ material_id, qty })), other: birr(prices[index][2]) } })),
      }, id);
    };
    const lost = lead('Wedding invitation cards', 'Gold foil on thick card, 150 sets with envelopes.', [line('Packaging', 150, 'Invitation card with envelope')], { customer_id: bereket, source: 'Walk-in' }, 30);
    setPrice(lost, [[95, [[card, 40]], 2500]]);
    post('/opportunities/:id/lost', desk, { reason: 'Chose digital invitations' }, lost);
    const quoted = lead('Trade fair stand 2019 E.C.', 'Back wall and two roll-ups. They bring their own frame.', [line('Banner', 1, 'Back wall print', [5, 2.5]), line('Roll-up banner', 2, 'Roll-up banner 85×200 cm')], { customer_id: homes, source: 'Phone', needed_on: addDays(today, 18) }, 4);
    setPrice(quoted, [[400, [[flex, 14]], 600], [4100, [[stand, 2], [flex, 4]], 200]], '', 500);
    const { id: standQuote } = post('/opportunities/:id/proforma', desk, {}, quoted);
    post('/proformas/:id/status', desk, { status: 'sent' }, standQuote);

    // What happened in the last hours is what people find in their notifications.
    run(db, 'DELETE FROM notifications');
    const mugs = lead('Mugs for the harvest festival', 'Two designs, 60 of each. The logo files are on Telegram. They compare us with one other shop.', [line('Promotional items', 120, 'Printed mug, full colour')], { customer_id: coffee, source: 'Telegram', needed_on: addDays(today, 12) }, 1);
    setPrice(mugs, [[310, [[mug, 124]], 3500]], 'I added four mugs for test prints. Do not go below 300.');
    post('/comments', desk, { topic: 'opportunity', id: mugs, note: 'The customer asked if delivery to the farm is included. @Abel can we add it for free?' });
    post('/comments', designer, { topic: 'job', id: logo, note: '@Meron the client has not answered about the second colour option. Can you call them?' });
    post('/jobs/:id/assign', desk, { assigned_to: designer.id }, stickers);
    post('/payments', desk, { job_id: banners, amount: birr(2000), method: 'Telebirr', reference: `SAMPLE-${slip++}`, paid_on: today });
    lead('Pharmacy shop sign and labels', 'New branch opens next month. Sign over the door, and labels for medicine bags. Send someone to measure the door.', [line('Banner', 1, 'Shop sign, lit from behind', [3.2, 0.9]), line('Sticker', 1, 'Medicine bag labels', [1.2, 10])],
      { new_customer: { name: 'Adey Pharmacy (sample)', contact_person: 'Betelhem Worku', phone: '0900 00 00 19', address: 'Megenagna, Addis Ababa', source: 'Referral' }, source: 'Referral', needed_on: addDays(today, 9) }, 0);
    const choices = Object.fromEntries((JSON.parse(one(db, "SELECT options FROM services WHERE name = 'Standard business card'")!.options) as SpecGroup[]).map((group) => [group.name, group.choices[1]]));
    lead('Cards for two doctors', 'Same design as last year, new phone number.', [{ ...line('Standard business card', 400), specs: choices }], { customer_id: clinic, source: 'Phone', needed_on: addDays(today, 5) }, 0);
    lead('School year calendars', 'A3 wall calendar with 13 pages for each class.', [line('Brochures', 80, 'Wall calendar A3, 13 pages')], { customer_id: school, source: 'Phone', needed_on: addDays(today, 21) }, 0);
    post('/proformas', desk, {
      customer_id: boutique, subject: 'Loyalty cards', items: [line('Business cards', 2000, 'Loyalty card, two sides', null, 4.8)], discount: birr(300), vat_rate: 15, issue_date: today, valid_until: addDays(today, 7), delivery_time: '4 working days', terms: getSettings(db).terms,
    });
    const waiting = post('/purchases', finance, { supplier_id: paperHouse, ordered_on: today, expected_on: addDays(today, 3), invoice_no: '', notes: '', vat_rate: 15, items: [{ material_id: office, qty: 20, unit_price: birr(640) }, { material_id: gloss, qty: 1500, unit_price: birr(15) }] }).id;
    post('/comments', finance, { topic: 'purchase', id: waiting, note: '@Hana the paper price goes up next week, so I ordered for two months.' });
    // Spread them over the last hours, newest last, and leave the newest unread.
    const heard = all(db, 'SELECT id FROM notifications ORDER BY id DESC');
    heard.forEach((row, index) => run(db, 'UPDATE notifications SET created_at = ?, read_at = ? WHERE id = ?', new Date(Date.now() - (6 + index * 9) * 60_000).toISOString(), index > heard.length * 0.7 ? now() : null, row.id));
    for (const table of ['comments', 'job_events']) run(db, `UPDATE ${table} SET created_at = ? WHERE created_at > ?`, new Date(Date.now() - 50 * 60_000).toISOString(), new Date(Date.now() - 60_000).toISOString());

    // The three older products name their papers differently, so new orders for them point to the same stock.
    for (const [service, pieces] of [['Business cards', 10], ['Flyers', 0], ['Brochures', 1]] as const) {
      const weights = (JSON.parse(one(db, 'SELECT options FROM services WHERE name = ?', service)!.options) as SpecGroup[]).find((group) => group.name === 'Paper weight')!;
      const recipe = weights.choices.flatMap((choice) => {
        const gsm = Number.parseInt(choice, 10);
        const paper = gsm ? one(db, 'SELECT id, name FROM materials WHERE name = ?', `${gsm >= 250 ? 'Art card' : 'Art paper'} ${gsm} gsm, A4`) : undefined;
        return paper ? [{ material_id: paper.id, material_name: paper.name, unit: 'sheet', per_qty: pieces || 1, qty: pieces ? 1 : 0, waste_percent: pieces ? 5 : 0, when: { group: weights.name, choice } }] : [];
      });
      run(db, 'UPDATE services SET recipe = ? WHERE name = ?', JSON.stringify(recipe), service);
    }

    // Telegram chats, as a sales desk sees them on an ordinary morning.
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    let message = 0;
    /** Lines from oldest to newest: minutes ago, who wrote (1 is us), the text, and a file. */
    const chat = (name: string, last: string, lines: [number, 0 | 1, string, string?][], owner_id: number | null = null) => {
      for (const [minutes, out, words, file] of lines) {
        const id = receive(db, {
          peer: `user/2519000000${last}`, kind: 'user', name, phone: `0900 00 00 ${last}`, tg_id: ++message, outgoing: Boolean(out), text: words, sent_at: ago(minutes), old: true,
          file: file ? { name: file, size: 184_000, mime: file.endsWith('.pdf') ? 'application/pdf' : 'image/png' } : null,
        })!;
        if (out) run(db, 'UPDATE tg_messages SET user_id = ? WHERE tg_id = ?', desk.id, message);
        run(db, 'UPDATE tg_chats SET owner_id = ?, unread = CASE WHEN ? = 1 THEN 0 ELSE unread + 1 END WHERE id = ?', owner_id, out, id);
      }
    };
    chat('Henok Assefa', '16', [
      [2900, 0, 'ሰላም፣ ለንግድ ትርኢቱ የባነር ዋጋ ፈልጌ ነበር።'], [2880, 1, 'ሰላም አቶ ሄኖክ፣ ዛሬ ፕሮፎርማውን እናዘጋጃለን።'], [95, 0, 'እሺ፣ ፕሮፎርማው ደረሰ? ዛሬ መወሰን አለብን።'], [92, 0, 'ከ10 በላይ ካዘዝን ቅናሽ አለ?'],
    ], desk.id);
    chat('Tigist Alemu', '11', [
      [1500, 0, 'ለበዓሉ ኩባያዎቹ ሎጎው ይሄ ነው።', 'coffee-logo.png'], [1490, 1, 'አመሰግናለሁ፣ ደርሶኛል። ዲዛይኑን ነገ እንልክልዎታለን።'], [48, 0, 'ወደ እርሻው ማድረስ ዋጋው ውስጥ አለ?'],
    ], desk.id);
    chat('Dr. Kaleb Tesfaye', '12', [[14, 0, 'እንደምን አደሩ። የካርዱ ስልክ ቁጥር ተቀይሯል፣ አዲሱን ልላክ?']]);
    chat('Rahel Bekele', '13', [[300, 0, 'የካሌንደሩን ናሙና አየነው፣ በጣም ቆንጆ ነው!'], [290, 1, 'በጣም ደስ ይለናል! ማተም እንጀምራለን።'], [285, 1, 'እስከ አርብ ይደርሳል።']], desk.id);
    chat('Nahom Girma', '14', [[1700, 1, 'ሰላም አቶ ናሆም፣ ባነሮቹ ተዘጋጅተዋል። መቼ ይወስዳሉ?'], [1690, 0, 'ነገ ጠዋት እመጣለሁ።'], [1685, 1, 'እሺ፣ እንጠብቅዎታለን።']], desk.id);
    chat('Selamawit', '88', [[33, 0, 'ሰላም! የሰርግ ጥሪ ካርድ ታትማላችሁ? 200 ፍሬ ስንት ይሆናል?'], [32, 0, 'እንደዚህ አይነት ዲዛይን ነው የምፈልገው', 'invitation.png']]);

    // Only the sample is trimmed; the lock goes straight back on.
    db.exec('DROP TRIGGER activity_no_change; DROP TRIGGER activity_no_delete');
    run(db, 'DELETE FROM activity WHERE id NOT IN (SELECT id FROM activity ORDER BY id DESC LIMIT 25)');
    db.exec(HISTORY_LOCK);
  });
}
