import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEFAULT_SETTINGS, todayInAddis, type Settings } from '../shared/domain.ts';

export type Db = DatabaseSync;
export type Row = Record<string, any>;

// Each entry upgrades the database by one version. Add new entries at the end; never edit old ones.
const MIGRATIONS = [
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
];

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
  for (let v = version; v < MIGRATIONS.length; v++) {
    transaction(db, () => {
      db.exec(MIGRATIONS[v]);
      if (v === 0) {
        const add = db.prepare('INSERT INTO services (name, category, unit) VALUES (?, ?, ?)');
        for (const service of STARTER_SERVICES) add.run(...service);
      }
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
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
export function nextNumber(db: Db, prefix: 'PF' | 'JO' | 'RC' | 'PO'): string {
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
