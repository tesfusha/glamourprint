import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { seedCatalog, seedPapers, seedQuestions } from './catalog.ts';
import { DEFAULT_SETTINGS, todayInAddis, type Settings } from '../shared/domain.ts';

export type Db = DatabaseSync;
export type Row = Record<string, any>;

// Each entry upgrades the database by one version. Add new entries at the end; never edit old ones.
export const HISTORY_LOCK = `
  CREATE TRIGGER activity_no_change BEFORE UPDATE ON activity BEGIN SELECT RAISE(ABORT, 'History cannot be changed'); END;
  CREATE TRIGGER activity_no_delete BEFORE DELETE ON activity BEGIN SELECT RAISE(ABORT, 'History cannot be deleted'); END;
`;
export const MIGRATIONS = [
  `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    role TEXT NOT NULL CHECK (role IN ('owner','sales','production','finance')),
    phone TEXT NOT NULL DEFAULT '', password_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
  );
  CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at TEXT NOT NULL);
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);

  CREATE TABLE customers (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, contact_person TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
    phone_digits TEXT NOT NULL DEFAULT '', alt_phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', tin TEXT NOT NULL DEFAULT '',
    address TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL, created_by INTEGER REFERENCES users(id)
  );
  CREATE INDEX customers_phone ON customers(phone_digits);
  CREATE TABLE contacts (
    id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id), kind TEXT NOT NULL, note TEXT NOT NULL,
    follow_up_on TEXT, done_at TEXT, user_id INTEGER REFERENCES users(id), created_at TEXT NOT NULL
  );
  CREATE INDEX contacts_customer ON contacts(customer_id);

  CREATE TABLE services (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL, unit TEXT NOT NULL, price INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE proformas (
    id INTEGER PRIMARY KEY, number TEXT NOT NULL UNIQUE, customer_id INTEGER NOT NULL REFERENCES customers(id), subject TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','accepted','declined')),
    issue_date TEXT NOT NULL, valid_until TEXT NOT NULL, delivery_time TEXT NOT NULL DEFAULT '', terms TEXT NOT NULL DEFAULT '',
    subtotal INTEGER NOT NULL, discount INTEGER NOT NULL, vat_rate REAL NOT NULL, vat INTEGER NOT NULL, total INTEGER NOT NULL,
    decline_reason TEXT NOT NULL DEFAULT '', created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, decided_at TEXT
  );
  CREATE INDEX proformas_customer ON proformas(customer_id);

  CREATE TABLE jobs (
    id INTEGER PRIMARY KEY, number TEXT NOT NULL UNIQUE, proforma_id INTEGER UNIQUE REFERENCES proformas(id), customer_id INTEGER NOT NULL REFERENCES customers(id),
    title TEXT NOT NULL, stage TEXT NOT NULL DEFAULT 'design' CHECK (stage IN ('design','approval','printing','finishing','ready','delivered')),
    urgent INTEGER NOT NULL DEFAULT 0, due_date TEXT NOT NULL, assigned_to INTEGER REFERENCES users(id), instructions TEXT NOT NULL DEFAULT '',
    artwork TEXT NOT NULL DEFAULT '',
    subtotal INTEGER NOT NULL, discount INTEGER NOT NULL, vat_rate REAL NOT NULL, vat INTEGER NOT NULL, total INTEGER NOT NULL,
    created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, stage_since TEXT NOT NULL,
    delivered_at TEXT, cancelled_at TEXT, cancel_reason TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX jobs_customer ON jobs(customer_id);
  CREATE INDEX jobs_stage ON jobs(stage);

  CREATE TABLE line_items (
    id INTEGER PRIMARY KEY, proforma_id INTEGER REFERENCES proformas(id) ON DELETE CASCADE, job_id INTEGER REFERENCES jobs(id) ON DELETE CASCADE,
    position INTEGER NOT NULL, service_id INTEGER REFERENCES services(id), description TEXT NOT NULL, width REAL, height REAL,
    qty REAL NOT NULL, unit TEXT NOT NULL, unit_price INTEGER NOT NULL, line_total INTEGER NOT NULL,
    CHECK ((proforma_id IS NULL) <> (job_id IS NULL))
  );
  CREATE INDEX line_items_proforma ON line_items(proforma_id);
  CREATE INDEX line_items_job ON line_items(job_id);

  CREATE TABLE job_events (
    id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL REFERENCES jobs(id), from_stage TEXT, to_stage TEXT, note TEXT NOT NULL DEFAULT '',
    user_id INTEGER REFERENCES users(id), created_at TEXT NOT NULL
  );
  CREATE INDEX job_events_job ON job_events(job_id);

  CREATE TABLE materials (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL, unit TEXT NOT NULL, quantity REAL NOT NULL DEFAULT 0,
    reorder_level REAL NOT NULL DEFAULT 0, unit_cost INTEGER NOT NULL DEFAULT 0, supplier TEXT NOT NULL DEFAULT '', location TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
  );
  CREATE TABLE stock_moves (
    id INTEGER PRIMARY KEY, material_id INTEGER NOT NULL REFERENCES materials(id), type TEXT NOT NULL CHECK (type IN ('in','use','waste','return','adjust')),
    qty REAL NOT NULL, balance REAL NOT NULL, unit_cost INTEGER NOT NULL, job_id INTEGER REFERENCES jobs(id), note TEXT NOT NULL DEFAULT '',
    user_id INTEGER REFERENCES users(id), created_at TEXT NOT NULL
  );
  CREATE INDEX stock_moves_material ON stock_moves(material_id);
  CREATE INDEX stock_moves_job ON stock_moves(job_id);

  CREATE TABLE payments (
    id INTEGER PRIMARY KEY, number TEXT NOT NULL UNIQUE, job_id INTEGER NOT NULL REFERENCES jobs(id), amount INTEGER NOT NULL CHECK (amount <> 0),
    method TEXT NOT NULL, reference TEXT NOT NULL DEFAULT '', paid_on TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
    user_id INTEGER REFERENCES users(id), created_at TEXT NOT NULL, voided_at TEXT, void_reason TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX payments_job ON payments(job_id);
  CREATE TABLE expenses (
    id INTEGER PRIMARY KEY, spent_on TEXT NOT NULL, category TEXT NOT NULL, description TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount > 0),
    method TEXT NOT NULL, user_id INTEGER REFERENCES users(id), created_at TEXT NOT NULL, voided_at TEXT, void_reason TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE activity (
    id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id), summary TEXT NOT NULL, link TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
  );

  CREATE VIEW job_money AS
    SELECT j.id AS job_id, COALESCE(SUM(p.amount), 0) AS paid,
      CASE WHEN j.cancelled_at IS NULL THEN j.total - COALESCE(SUM(p.amount), 0) ELSE 0 END AS balance
    FROM jobs j LEFT JOIN payments p ON p.job_id = j.id AND p.voided_at IS NULL GROUP BY j.id;
  `,
  // Suppliers and purchases. Supplier names typed on materials become supplier records.
  `
  CREATE TABLE suppliers (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, contact_person TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', phone_digits TEXT NOT NULL DEFAULT '',
    alt_phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', tin TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '',
    supplies TEXT NOT NULL DEFAULT '[]', bank_details TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL, created_by INTEGER REFERENCES users(id)
  );
  CREATE TABLE purchases (
    id INTEGER PRIMARY KEY, number TEXT NOT NULL UNIQUE, supplier_id INTEGER NOT NULL REFERENCES suppliers(id), ordered_on TEXT NOT NULL, expected_on TEXT,
    invoice_no TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', subtotal INTEGER NOT NULL, vat_rate REAL NOT NULL, vat INTEGER NOT NULL, total INTEGER NOT NULL,
    created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, cancelled_at TEXT, cancel_reason TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX purchases_supplier ON purchases(supplier_id);
  CREATE TABLE purchase_items (
    id INTEGER PRIMARY KEY, purchase_id INTEGER NOT NULL REFERENCES purchases(id), position INTEGER NOT NULL, material_id INTEGER REFERENCES materials(id),
    description TEXT NOT NULL, qty REAL NOT NULL, received_qty REAL NOT NULL DEFAULT 0, unit TEXT NOT NULL, unit_price INTEGER NOT NULL, line_total INTEGER NOT NULL
  );
  CREATE INDEX purchase_items_purchase ON purchase_items(purchase_id);
  CREATE INDEX purchase_items_material ON purchase_items(material_id);

  ALTER TABLE stock_moves ADD COLUMN purchase_id INTEGER REFERENCES purchases(id);
  ALTER TABLE expenses ADD COLUMN purchase_id INTEGER REFERENCES purchases(id);
  ALTER TABLE expenses ADD COLUMN reference TEXT NOT NULL DEFAULT '';
  CREATE INDEX stock_moves_purchase ON stock_moves(purchase_id);
  CREATE INDEX expenses_purchase ON expenses(purchase_id);

  ALTER TABLE materials ADD COLUMN supplier_id INTEGER REFERENCES suppliers(id);
  INSERT INTO suppliers (name, created_at) SELECT MIN(TRIM(supplier)), MIN(created_at) FROM materials WHERE TRIM(supplier) <> '' GROUP BY TRIM(supplier) COLLATE NOCASE;
  UPDATE materials SET supplier_id = (SELECT s.id FROM suppliers s WHERE s.name = TRIM(materials.supplier) COLLATE NOCASE) WHERE TRIM(supplier) <> '';
  ALTER TABLE materials DROP COLUMN supplier;

  CREATE VIEW purchase_state AS
    SELECT p.id AS purchase_id, COALESCE(e.paid, 0) AS paid, CASE WHEN p.cancelled_at IS NULL THEN p.total - COALESCE(e.paid, 0) ELSE 0 END AS balance,
      CASE WHEN p.cancelled_at IS NOT NULL THEN 'cancelled' WHEN i.received <= 0 THEN 'ordered' WHEN i.missing > 0 THEN 'part' ELSE 'received' END AS status
    FROM purchases p
    JOIN (SELECT purchase_id, SUM(received_qty) AS received, SUM(MAX(qty - received_qty, 0)) AS missing FROM purchase_items GROUP BY purchase_id) i ON i.purchase_id = p.id
    LEFT JOIN (SELECT purchase_id, SUM(amount) AS paid FROM expenses WHERE voided_at IS NULL AND purchase_id IS NOT NULL GROUP BY purchase_id) e ON e.purchase_id = p.id;
  CREATE VIEW on_order AS
    SELECT i.material_id, SUM(MAX(i.qty - i.received_qty, 0)) AS qty FROM purchase_items i JOIN purchases p ON p.id = i.purchase_id
    WHERE p.cancelled_at IS NULL AND i.material_id IS NOT NULL GROUP BY i.material_id;
  `,
  // Teams, notifications, notes, opportunities, resource prices and approvals.
  // The users table is rebuilt because its old list of roles had no sales manager. Roles are now checked by the server only.
  `
  CREATE TABLE teams (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, sections TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL);
  INSERT INTO teams (id, name, sections, created_at) VALUES
    (1, 'Management', '["sales","jobs","stock","purchases","money"]', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    (2, 'Sales & front desk', '["sales","jobs"]', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    (3, 'Design & production', '["jobs","stock"]', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    (4, 'Finance', '["purchases","money"]', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
  CREATE TABLE users_next (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE COLLATE NOCASE, role TEXT NOT NULL, team_id INTEGER REFERENCES teams(id),
    phone TEXT NOT NULL DEFAULT '', password_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
  );
  INSERT INTO users_next (id, name, username, role, team_id, phone, password_hash, active, created_at)
    SELECT id, name, username, role, CASE role WHEN 'owner' THEN 1 WHEN 'sales' THEN 2 WHEN 'production' THEN 3 ELSE 4 END, phone, password_hash, active, created_at FROM users;
  DROP TABLE users;
  ALTER TABLE users_next RENAME TO users;

  CREATE TABLE notifications (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, section TEXT NOT NULL, notice TEXT NOT NULL, vars TEXT NOT NULL DEFAULT '{}',
    detail TEXT NOT NULL DEFAULT '', link TEXT NOT NULL DEFAULT '', direct INTEGER NOT NULL DEFAULT 0, actor_id INTEGER REFERENCES users(id), created_at TEXT NOT NULL, read_at TEXT
  );
  CREATE INDEX notifications_user ON notifications(user_id, read_at);
  CREATE INDEX notifications_age ON notifications(created_at);
  CREATE TABLE comments (
    id INTEGER PRIMARY KEY, topic TEXT NOT NULL, topic_id INTEGER NOT NULL, note TEXT NOT NULL, user_id INTEGER REFERENCES users(id), created_at TEXT NOT NULL
  );
  CREATE INDEX comments_topic ON comments(topic, topic_id);

  CREATE TABLE opportunities (
    id INTEGER PRIMARY KEY, number TEXT NOT NULL UNIQUE, customer_id INTEGER NOT NULL REFERENCES customers(id), title TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '', needed_on TEXT,
    status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','priced','quoted','lost')),
    subtotal INTEGER NOT NULL DEFAULT 0, discount INTEGER NOT NULL DEFAULT 0, vat_rate REAL NOT NULL, vat INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0,
    price_note TEXT NOT NULL DEFAULT '', priced_by INTEGER REFERENCES users(id), priced_at TEXT, proforma_id INTEGER REFERENCES proformas(id) ON DELETE SET NULL,
    lost_reason TEXT NOT NULL DEFAULT '', created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE INDEX opportunities_customer ON opportunities(customer_id);
  CREATE INDEX opportunities_proforma ON opportunities(proforma_id);
  CREATE TABLE opportunity_items (
    id INTEGER PRIMARY KEY, opportunity_id INTEGER NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE, position INTEGER NOT NULL, service_id INTEGER REFERENCES services(id),
    description TEXT NOT NULL, width REAL, height REAL, qty REAL NOT NULL, unit TEXT NOT NULL, unit_price INTEGER NOT NULL DEFAULT 0, line_total INTEGER NOT NULL DEFAULT 0,
    costing TEXT NOT NULL DEFAULT '{"materials":[],"other":0}'
  );
  CREATE INDEX opportunity_items_owner ON opportunity_items(opportunity_id);

  ALTER TABLE materials ADD COLUMN price INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE materials ADD COLUMN priced_at TEXT;
  UPDATE materials SET price = unit_cost;
  CREATE TABLE material_prices (
    id INTEGER PRIMARY KEY, material_id INTEGER NOT NULL REFERENCES materials(id), old_price INTEGER NOT NULL, price INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '',
    user_id INTEGER REFERENCES users(id), created_at TEXT NOT NULL
  );
  CREATE INDEX material_prices_material ON material_prices(material_id);

  ALTER TABLE proformas ADD COLUMN approval TEXT NOT NULL DEFAULT 'ok' CHECK (approval IN ('ok','needed','waiting','returned'));
  ALTER TABLE proformas ADD COLUMN approval_note TEXT NOT NULL DEFAULT '';
  ALTER TABLE proformas ADD COLUMN approved_by INTEGER REFERENCES users(id);
  ALTER TABLE proformas ADD COLUMN approved_at TEXT;
  ALTER TABLE purchases ADD COLUMN approval TEXT NOT NULL DEFAULT 'ok' CHECK (approval IN ('ok','waiting','rejected'));
  ALTER TABLE purchases ADD COLUMN approval_note TEXT NOT NULL DEFAULT '';
  ALTER TABLE purchases ADD COLUMN approved_by INTEGER REFERENCES users(id);
  ALTER TABLE purchases ADD COLUMN approved_at TEXT;

  DROP VIEW purchase_state;
  DROP VIEW on_order;
  -- counted marks purchases that belong in totals: approved, or with goods already here.
  CREATE VIEW purchase_state AS
    SELECT p.id AS purchase_id, COALESCE(e.paid, 0) AS paid, p.cancelled_at IS NULL AND (p.approval = 'ok' OR i.received > 0) AS counted,
      CASE WHEN p.cancelled_at IS NULL AND (p.approval = 'ok' OR i.received > 0) THEN p.total - COALESCE(e.paid, 0) ELSE 0 END AS balance,
      CASE WHEN p.cancelled_at IS NOT NULL THEN 'cancelled' WHEN p.approval <> 'ok' AND i.received <= 0 THEN p.approval
        WHEN i.received <= 0 THEN 'ordered' WHEN i.missing > 0 THEN 'part' ELSE 'received' END AS status
    FROM purchases p
    JOIN (SELECT purchase_id, SUM(received_qty) AS received, SUM(MAX(qty - received_qty, 0)) AS missing FROM purchase_items GROUP BY purchase_id) i ON i.purchase_id = p.id
    LEFT JOIN (SELECT purchase_id, SUM(amount) AS paid FROM expenses WHERE voided_at IS NULL AND purchase_id IS NOT NULL GROUP BY purchase_id) e ON e.purchase_id = p.id;
  CREATE VIEW on_order AS
    SELECT i.material_id, SUM(MAX(i.qty - i.received_qty, 0)) AS qty FROM purchase_items i JOIN purchases p ON p.id = i.purchase_id
    WHERE p.cancelled_at IS NULL AND p.approval <> 'rejected' AND i.material_id IS NOT NULL GROUP BY i.material_id;
  `,
  `
  ALTER TABLE services ADD COLUMN options TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE services ADD COLUMN recipe TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE services ADD COLUMN design_fee INTEGER NOT NULL DEFAULT 0;

  ALTER TABLE opportunity_items ADD COLUMN specs TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE opportunity_items ADD COLUMN design_by TEXT NOT NULL DEFAULT 'none';
  ALTER TABLE line_items ADD COLUMN specs TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE line_items ADD COLUMN design_by TEXT NOT NULL DEFAULT 'none';

  ALTER TABLE proformas ADD COLUMN sent_at TEXT;
  ALTER TABLE proformas ADD COLUMN sent_by INTEGER REFERENCES users(id);

  ALTER TABLE jobs ADD COLUMN design_by TEXT NOT NULL DEFAULT 'none';
  ALTER TABLE jobs ADD COLUMN artwork_received INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE jobs ADD COLUMN expected_materials TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE jobs ADD COLUMN deposit_override_by INTEGER REFERENCES users(id);
  ALTER TABLE jobs ADD COLUMN deposit_override_reason TEXT NOT NULL DEFAULT '';

  CREATE TABLE job_watchers (
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (job_id, user_id)
  );
  CREATE INDEX job_watchers_user ON job_watchers(user_id);
  `,
  // The print catalog, prices that need approval on jobs too, and the customer's approval of the design.
  `
  ALTER TABLE services ADD COLUMN catalog_id TEXT;
  ALTER TABLE services ADD COLUMN subcategory TEXT NOT NULL DEFAULT '';
  ALTER TABLE services ADD COLUMN info TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE services ADD COLUMN pricing_mode TEXT NOT NULL DEFAULT 'auto' CHECK (pricing_mode IN ('auto','manager'));
  ALTER TABLE services ADD COLUMN auto_max_qty REAL;
  CREATE UNIQUE INDEX services_catalog ON services(catalog_id) WHERE catalog_id IS NOT NULL;

  ALTER TABLE jobs ADD COLUMN approval TEXT NOT NULL DEFAULT 'ok' CHECK (approval IN ('ok','waiting','returned'));
  ALTER TABLE jobs ADD COLUMN approval_note TEXT NOT NULL DEFAULT '';
  ALTER TABLE jobs ADD COLUMN approved_by INTEGER REFERENCES users(id);
  ALTER TABLE jobs ADD COLUMN approved_at TEXT;
  ALTER TABLE jobs ADD COLUMN client_approved_at TEXT;
  ALTER TABLE jobs ADD COLUMN client_approved_by INTEGER REFERENCES users(id);
  -- Work that is already being printed is not stopped.
  UPDATE jobs SET client_approved_at = stage_since WHERE stage NOT IN ('design', 'approval');
  `,
  // Finance confirms payments and closes each day, stock is counted, extra material is asked for, and contacts keep themselves.
  `
  ALTER TABLE payments ADD COLUMN confirmed_at TEXT;
  ALTER TABLE payments ADD COLUMN confirmed_by INTEGER REFERENCES users(id);
  UPDATE payments SET confirmed_at = created_at;
  DROP VIEW job_money;
  CREATE VIEW job_money AS
    SELECT j.id AS job_id, COALESCE(SUM(p.amount), 0) AS paid, COALESCE(SUM(CASE WHEN p.confirmed_at IS NOT NULL THEN p.amount END), 0) AS confirmed,
      CASE WHEN j.cancelled_at IS NULL THEN j.total - COALESCE(SUM(p.amount), 0) ELSE 0 END AS balance
    FROM jobs j LEFT JOIN payments p ON p.job_id = j.id AND p.voided_at IS NULL GROUP BY j.id;

  -- 1 with VAT, 0 without, NULL when nobody said.
  ALTER TABLE expenses ADD COLUMN with_vat INTEGER;
  ALTER TABLE expenses ADD COLUMN vat INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE expenses ADD COLUMN receipt_no TEXT NOT NULL DEFAULT '';

  CREATE TABLE closings (
    id INTEGER PRIMARY KEY, day TEXT NOT NULL UNIQUE, lines TEXT NOT NULL, difference INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '',
    user_id INTEGER REFERENCES users(id), created_at TEXT NOT NULL
  );
  -- The closing a record was counted in, and the one that took it out again after it was voided. 0 is before the first closing.
  ALTER TABLE payments ADD COLUMN closing_id INTEGER;
  ALTER TABLE payments ADD COLUMN void_closing_id INTEGER;
  ALTER TABLE expenses ADD COLUMN closing_id INTEGER;
  ALTER TABLE expenses ADD COLUMN void_closing_id INTEGER;
  UPDATE payments SET closing_id = 0, void_closing_id = CASE WHEN voided_at IS NULL THEN NULL ELSE 0 END;
  UPDATE expenses SET closing_id = 0, void_closing_id = CASE WHEN voided_at IS NULL THEN NULL ELSE 0 END;

  CREATE TABLE stock_counts (
    id INTEGER PRIMARY KEY, number TEXT NOT NULL UNIQUE, category TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','submitted','approved','cancelled')),
    note TEXT NOT NULL DEFAULT '', decision_note TEXT NOT NULL DEFAULT '', created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    submitted_by INTEGER REFERENCES users(id), submitted_at TEXT, decided_by INTEGER REFERENCES users(id), decided_at TEXT
  );
  CREATE TABLE stock_count_lines (
    id INTEGER PRIMARY KEY, count_id INTEGER NOT NULL REFERENCES stock_counts(id) ON DELETE CASCADE, material_id INTEGER NOT NULL REFERENCES materials(id),
    counted REAL, damaged REAL NOT NULL DEFAULT 0, system_qty REAL, note TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX stock_count_lines_count ON stock_count_lines(count_id);

  CREATE TABLE material_requests (
    id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL REFERENCES jobs(id), material_id INTEGER NOT NULL REFERENCES materials(id), qty REAL NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('extra','reprint')), reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','approved','refused')),
    decision_note TEXT NOT NULL DEFAULT '', move_id INTEGER REFERENCES stock_moves(id), created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL,
    decided_by INTEGER REFERENCES users(id), decided_at TEXT
  );
  CREATE INDEX material_requests_job ON material_requests(job_id);

  -- Contacts the system wrote itself carry the page they are about.
  ALTER TABLE contacts ADD COLUMN link TEXT NOT NULL DEFAULT '';
  INSERT INTO teams (name, sections, created_at)
    SELECT 'Stock keeping', '["stock","purchases"]', strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE NOT EXISTS (SELECT 1 FROM teams WHERE name = 'Stock keeping' COLLATE NOCASE);
  `,
  // History can be read and added to, never changed or removed.
  HISTORY_LOCK,
  // Every product of the catalog asks its own questions.
  '',
  // Anybody can say that a request or a mention cannot wait.
  `ALTER TABLE opportunities ADD COLUMN urgent INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE notifications ADD COLUMN urgent INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE comments ADD COLUMN urgent INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE job_events ADD COLUMN urgent INTEGER NOT NULL DEFAULT 0;`,
  // The finished design of a job, as a file or a link, what the customer wants changed, and who asks to hand over unpaid work.
  `CREATE TABLE designs (
    id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL REFERENCES jobs(id), kind TEXT NOT NULL CHECK (kind IN ('file', 'link')),
    name TEXT NOT NULL, url TEXT NOT NULL DEFAULT '', stored TEXT NOT NULL DEFAULT '', size INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '',
    retired INTEGER NOT NULL DEFAULT 0, user_id INTEGER REFERENCES users(id), created_at TEXT NOT NULL
  );
  CREATE INDEX designs_job ON designs(job_id);
  ALTER TABLE jobs ADD COLUMN design_feedback TEXT NOT NULL DEFAULT '';
  ALTER TABLE jobs ADD COLUMN handover_reason TEXT NOT NULL DEFAULT '';
  ALTER TABLE jobs ADD COLUMN handover_by INTEGER REFERENCES users(id);
  ALTER TABLE jobs ADD COLUMN handover_at TEXT;`,
  // Work handed over on credit: the day the customer pays, and the day finance asks again.
  `ALTER TABLE jobs ADD COLUMN handover_due TEXT;
  ALTER TABLE jobs ADD COLUMN credit_due TEXT;
  ALTER TABLE jobs ADD COLUMN credit_follow_on TEXT;
  ALTER TABLE jobs ADD COLUMN credit_by INTEGER REFERENCES users(id);`,
  // The papers in the price list become materials in the stock list: see seedPapers.
  'SELECT 1;',
  // A price and a note are saved and read once more before anybody is told.
  `ALTER TABLE opportunities ADD COLUMN price_draft TEXT NOT NULL DEFAULT '';
  CREATE TABLE note_drafts (
    user_id INTEGER NOT NULL REFERENCES users(id), topic TEXT NOT NULL, topic_id INTEGER NOT NULL, note TEXT NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, topic, topic_id)
  );`,
  // The customers' chats on Telegram. Files stay on Telegram; the account's own key lies outside the database.
  `CREATE TABLE tg_account (id INTEGER PRIMARY KEY CHECK (id = 1), phone TEXT NOT NULL, secret TEXT NOT NULL, connected_at TEXT NOT NULL);
  CREATE TABLE tg_chats (
    id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, peer TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('user','group')),
    name TEXT NOT NULL, username TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', customer_id INTEGER REFERENCES customers(id), owner_id INTEGER REFERENCES users(id),
    last_text TEXT NOT NULL DEFAULT '', last_out INTEGER NOT NULL DEFAULT 0, last_at TEXT, unread INTEGER NOT NULL DEFAULT 0,
    waiting_since TEXT, reminded INTEGER NOT NULL DEFAULT 0, closed_at TEXT, started_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL
  );
  CREATE INDEX tg_chats_customer ON tg_chats(customer_id);
  CREATE TABLE tg_messages (
    id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL REFERENCES tg_chats(id), tg_id INTEGER, outgoing INTEGER NOT NULL, user_id INTEGER REFERENCES users(id),
    sender TEXT NOT NULL DEFAULT '', text TEXT NOT NULL DEFAULT '', file_name TEXT, file_size INTEGER, file_mime TEXT, proforma_id INTEGER REFERENCES proformas(id) ON DELETE SET NULL,
    state TEXT NOT NULL DEFAULT 'sent' CHECK (state IN ('sending','sent','failed')), problem TEXT NOT NULL DEFAULT '', sent_at TEXT NOT NULL,
    UNIQUE (chat_id, tg_id)
  );
  CREATE INDEX tg_messages_chat ON tg_messages(chat_id, sent_at);`,
];
const PAPERS_VERSION = 11;
const TEMPLATES_VERSION = 3;
const CATALOG_VERSION = 4;
const QUESTIONS_VERSION = 7;

// Starter feature options & material recipe templates for common Glamour Design & Print products.
const STARTER_TEMPLATES: Record<string, { options: { name: string; choices: string[] }[]; recipe: { material_name: string; per_qty: number; qty: number; waste_percent: number }[] }> = {
  'Business cards': {
    options: [
      { name: 'Paper weight', choices: ['300g Art Card', '350g Art Card', '250g Matte Card', 'Textured Card'] },
      { name: 'Lamination', choices: ['Matte laminate', 'Glossy laminate', 'Soft touch', 'None'] },
      { name: 'Sides', choices: ['Double-sided', 'Single-sided'] },
      { name: 'Corners', choices: ['Square corners', 'Rounded corners'] },
    ],
    recipe: [
      { material_name: 'Art card 300g', per_qty: 100, qty: 10, waste_percent: 10 },
      { material_name: 'Matte lamination film', per_qty: 100, qty: 1, waste_percent: 5 },
    ],
  },
  Flyers: {
    options: [
      { name: 'Size', choices: ['A5', 'A4', 'A6', 'DL'] },
      { name: 'Paper weight', choices: ['150g Glossy', '130g Art Paper', '170g Matte', '200g Art Paper'] },
      { name: 'Sides', choices: ['Double-sided', 'Single-sided'] },
    ],
    recipe: [{ material_name: 'Art paper 150g', per_qty: 100, qty: 50, waste_percent: 5 }],
  },
  Brochures: {
    options: [
      { name: 'Fold', choices: ['Tri-fold', 'Bi-fold', 'Z-fold', 'Flat'] },
      { name: 'Paper weight', choices: ['170g Art Paper', '200g Art Paper', '250g Matte', '150g Glossy'] },
      { name: 'Lamination', choices: ['Matte laminate', 'Glossy laminate', 'None'] },
    ],
    recipe: [
      { material_name: 'Art paper 170g', per_qty: 100, qty: 100, waste_percent: 5 },
      { material_name: 'Matte lamination film', per_qty: 100, qty: 2, waste_percent: 5 },
    ],
  },
  Posters: {
    options: [
      { name: 'Size', choices: ['A3', 'A2', 'A1', 'A0'] },
      { name: 'Paper weight', choices: ['200g Photo Paper', '170g Glossy', '250g Matte'] },
      { name: 'Finish', choices: ['None', 'Matte laminate', 'Glossy laminate'] },
    ],
    recipe: [{ material_name: 'Art paper 200g', per_qty: 1, qty: 1, waste_percent: 5 }],
  },
  Banner: {
    options: [
      { name: 'Material', choices: ['Frontlit Flex 440g', 'Backlit Flex', 'Mesh Banner'] },
      { name: 'Finishing', choices: ['Eyelets & hemming', 'Pole pockets', 'Raw cut'] },
    ],
    recipe: [{ material_name: 'Flex banner', per_qty: 1, qty: 1, waste_percent: 5 }],
  },
  Sticker: {
    options: [
      { name: 'Material', choices: ['Vinyl Glossy', 'Vinyl Matte', 'Transparent Vinyl', 'Paper Sticker'] },
      { name: 'Cutting', choices: ['Die-cut', 'Kiss-cut', 'Straight cut'] },
      { name: 'Lamination', choices: ['None', 'Matte laminate', 'Glossy laminate'] },
    ],
    recipe: [{ material_name: 'Vinyl sticker', per_qty: 1, qty: 1, waste_percent: 8 }],
  },
  'Roll-up banner': {
    options: [
      { name: 'Size', choices: ['85 × 200 cm', '100 × 200 cm', '120 × 200 cm'] },
      { name: 'Stand', choices: ['Standard aluminium', 'Broadbase heavy-duty', 'Print only (refill)'] },
    ],
    recipe: [
      { material_name: 'Roll-up stand', per_qty: 1, qty: 1, waste_percent: 0 },
      { material_name: 'PP synthetic paper', per_qty: 1, qty: 1.7, waste_percent: 5 },
    ],
  },
  Letterhead: {
    options: [
      { name: 'Paper weight', choices: ['100g Bond', '80g Bond', '120g Bond'] },
      { name: 'Colour', choices: ['Full colour (CMYK)', '1–2 spot colours'] },
    ],
    recipe: [{ material_name: 'Bond paper 100g', per_qty: 100, qty: 100, waste_percent: 3 }],
  },
  Envelope: {
    options: [
      { name: 'Size', choices: ['DL (standard)', 'A5 (C5)', 'A4 (C4)'] },
      { name: 'Paper weight', choices: ['120g Offset', '100g Offset', '150g Kraft'] },
    ],
    recipe: [{ material_name: 'Envelope', per_qty: 1, qty: 1, waste_percent: 5 }],
  },
  Packaging: {
    options: [
      { name: 'Material', choices: ['350g Ivory Board', '300g Kraft Board', 'Corrugated Box'] },
      { name: 'Finish', choices: ['Matte laminate', 'Glossy laminate', 'UV spot', 'None'] },
    ],
    recipe: [{ material_name: 'Art card 350g', per_qty: 1, qty: 1, waste_percent: 8 }],
  },
  'Promotional items': {
    options: [
      { name: 'Item', choices: ['Ceramic mug', 'T-shirt (cotton)', 'Cap', 'Pen', 'Tote bag', 'Keychain'] },
      { name: 'Printing method', choices: ['Sublimation', 'Heat press (DTF)', 'Screen print', 'UV print', 'Embroidery'] },
    ],
    recipe: [],
  },
};

export function seedServiceTemplates(db: Db) {
  const put = db.prepare("UPDATE services SET options = ?, recipe = ? WHERE name = ? AND (options = '[]' OR options IS NULL)");
  for (const [name, template] of Object.entries(STARTER_TEMPLATES)) {
    put.run(JSON.stringify(template.options), JSON.stringify(template.recipe), name);
  }
}

/** The first recipes used one paper whatever was chosen, so the wrong paper left the stock. Recipes somebody edited are kept. */
export function clearGuessedRecipes(db: Db) {
  for (const [name, template] of Object.entries(STARTER_TEMPLATES)) db.prepare("UPDATE services SET recipe = '[]' WHERE name = ? AND recipe = ?").run(name, JSON.stringify(template.recipe));
}

// Names come from the services listed on glamourdesignprint.com. Prices start empty for the owner to fill in.
const STARTER_SERVICES: [string, string, string][] = [
  ['Logo design', 'Graphic design', 'job'],
  ['Social media graphics', 'Graphic design', 'pcs'],
  ['Brochure design', 'Graphic design', 'job'],
  ['Company profile', 'Branding', 'job'],
  ['Brand guidelines', 'Branding', 'job'],
  ['Letterhead', 'Branding', 'pcs'],
  ['Envelope', 'Branding', 'pcs'],
  ['Business cards', 'Printing', 'pcs'],
  ['Flyers', 'Printing', 'pcs'],
  ['Brochures', 'Printing', 'pcs'],
  ['Posters', 'Printing', 'pcs'],
  ['Packaging', 'Printing', 'pcs'],
  ['Banner', 'Large format', 'm²'],
  ['Sticker', 'Large format', 'm²'],
  ['Roll-up banner', 'Large format', 'pcs'],
  ['Promotional items', 'Promotional items', 'pcs'],
];

export function openDb(file: string): Db {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 4000;');
  const version = Number(db.prepare('PRAGMA user_version').get()!.user_version);
  // A copy from just before an upgrade, in case it has to be undone.
  if (version > 0 && version < MIGRATIONS.length && file !== ':memory:') {
    const copy = join(dirname(file), 'backups', `before-version-${MIGRATIONS.length}.db`);
    mkdirSync(dirname(copy), { recursive: true });
    if (!existsSync(copy)) db.prepare('VACUUM INTO ?').run(copy);
  }
  // Rebuilding a table others point to needs the checks off; they are run once over everything before saving.
  if (version < MIGRATIONS.length) db.exec('PRAGMA foreign_keys = OFF');
  for (let v = version; v < MIGRATIONS.length; v++) {
    transaction(db, () => {
      db.exec(MIGRATIONS[v]);
      if (v === 0) {
        const add = db.prepare('INSERT INTO services (name, category, unit) VALUES (?, ?, ?)');
        for (const service of STARTER_SERVICES) add.run(...service);
      }
      if (v === TEMPLATES_VERSION) seedServiceTemplates(db);
      if (v === CATALOG_VERSION) {
        clearGuessedRecipes(db);
        seedCatalog(db);
      }
      if (v === QUESTIONS_VERSION) seedQuestions(db);
      if (v === PAPERS_VERSION) seedPapers(db);
      if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error(`Database upgrade ${v + 1} would break links between records. Nothing was changed.`);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
  db.exec('PRAGMA foreign_keys = ON');
  return db;
}

export function transaction<T>(db: Db, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export const all = (db: Db, sql: string, ...args: any[]) => db.prepare(sql).all(...args) as Row[];
export const one = (db: Db, sql: string, ...args: any[]) => db.prepare(sql).get(...args) as Row | undefined;
export const run = (db: Db, sql: string, ...args: any[]) => db.prepare(sql).run(...args);

/** Insert a row from an object. Table and column names always come from our own code, never from a request. */
export function insert(db: Db, table: string, row: Row): number {
  const keys = Object.keys(row);
  const sql = `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`;
  return Number(run(db, sql, ...keys.map((key) => row[key])).lastInsertRowid);
}
export function update(db: Db, table: string, id: number, row: Row) {
  const keys = Object.keys(row);
  run(db, `UPDATE ${table} SET ${keys.map((key) => `${key} = ?`).join(', ')} WHERE id = ?`, ...keys.map((key) => row[key]), id);
}

/** PF-2026-0001, PF-2026-0002 … restarting each year. Call inside a transaction. */
export function nextNumber(db: Db, prefix: 'OP' | 'PF' | 'JO' | 'RC' | 'PO' | 'SC'): string {
  const name = `${prefix}-${todayInAddis().slice(0, 4)}`;
  const row = one(db, 'INSERT INTO counters (name, value) VALUES (?, 1) ON CONFLICT (name) DO UPDATE SET value = value + 1 RETURNING value', name)!;
  return `${name}-${String(row.value).padStart(4, '0')}`;
}

export function getSettings(db: Db): Settings {
  const saved = Object.fromEntries(all(db, 'SELECT key, value FROM settings').map((row) => [row.key, JSON.parse(row.value)]));
  return { ...DEFAULT_SETTINGS, ...saved };
}
export function saveSettings(db: Db, values: Partial<Settings>) {
  for (const [key, value] of Object.entries(values)) {
    run(db, 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
  }
}

export const now = () => new Date().toISOString();
export function log(db: Db, userId: number | null, summary: string, link = '') {
  insert(db, 'activity', { user_id: userId, summary, link, created_at: now() });
}
