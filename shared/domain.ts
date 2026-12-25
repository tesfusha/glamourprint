// Business rules shared by the server and the browser.
// All money is stored as whole santim (1 birr = 100) so totals never drift.

export type Role = 'owner' | 'manager' | 'sales' | 'designer' | 'production' | 'stock' | 'finance';
export const ROLES: Record<Role, string> = {
  owner: 'Admin',
  manager: 'Sales manager',
  sales: 'Sales & front desk',
  designer: 'Designer',
  production: 'Printing & production',
  stock: 'Stock keeper',
  finance: 'Finance',
};

const PERMISSIONS = {
  'customers.view': ['owner', 'manager', 'sales', 'finance'],
  'customers.edit': ['owner', 'manager', 'sales'],
  'opportunities.view': ['owner', 'manager', 'sales'],
  'opportunities.edit': ['owner', 'manager', 'sales'],
  'proformas.view': ['owner', 'manager', 'sales', 'finance'],
  'proformas.edit': ['owner', 'manager', 'sales'],
  // Reads and answers the customers' chats on Telegram.
  telegram: ['owner', 'manager', 'sales'],
  // Sets the price of an opportunity, and approves a proforma that differs from the price list.
  'prices.set': ['owner', 'manager'],
  'jobs.view': ['owner', 'manager', 'sales', 'designer', 'production', 'stock', 'finance'],
  'jobs.edit': ['owner', 'manager', 'sales'],
  'jobs.move': ['owner', 'manager', 'sales', 'designer', 'production'],
  // Who gives the work to somebody.
  'jobs.assign': ['owner', 'manager', 'sales', 'production'],
  // Only whoever does the work says that it is printed or finished.
  'jobs.produce': ['owner', 'manager', 'production'],
  'stock.view': ['owner', 'manager', 'sales', 'production', 'stock', 'finance'],
  'stock.use': ['owner', 'manager', 'production', 'stock'],
  'stock.receive': ['owner', 'manager', 'stock', 'finance'],
  // Corrections and material details can hide losses, so they stay with admin and finance.
  'stock.manage': ['owner', 'finance'],
  // Counting is for the stock keeper. The manager accepts the result, and only then the stock changes.
  'stock.count': ['owner', 'stock', 'finance'],
  'counts.view': ['owner', 'manager', 'stock', 'finance'],
  'counts.accept': ['owner', 'manager'],
  // A reprint, or more paper than the job was planned with.
  'extra.approve': ['owner', 'manager', 'finance'],
  // Prices need `costs`, and goods arriving need `stock.receive`.
  'purchases.view': ['owner', 'manager', 'stock', 'finance'],
  'purchases.edit': ['owner', 'manager', 'finance'],
  // Finance approves what others ask for; its own purchases go to the admin.
  'purchases.approve': ['owner', 'finance'],
  // What one job or customer paid and owes. The lists of everybody's money need `money.all`.
  'money.view': ['owner', 'manager', 'sales', 'finance'],
  'money.all': ['owner', 'finance'],
  'payments.record': ['owner', 'manager', 'sales', 'finance'],
  // Work starts on money that finance has seen, not on money somebody wrote down.
  'payments.confirm': ['owner', 'finance'],
  'payments.void': ['owner', 'finance'],
  closing: ['owner', 'finance'],
  expenses: ['owner', 'finance'],
  costs: ['owner', 'manager', 'finance'],
  reports: ['owner', 'finance'],
  admin: ['owner'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;
export const can = (role: Role, permission: Permission) =>
  (PERMISSIONS[permission] as readonly Role[]).includes(role);

export const STAGES = ['design', 'approval', 'printing', 'finishing', 'ready', 'delivered'] as const;
export type Stage = (typeof STAGES)[number];
/** Material is used once printing starts, never before. */
export const usesMaterial = (stage: string) => STAGES.indexOf(stage as Stage) >= STAGES.indexOf('printing');
/** A designer finishes the design and nothing else. Sales send a job to printing and hand over what is ready; the steps between belong to production. */
export const mayMoveTo = (role: Role, from: Stage, to: Stage) => can(role, 'jobs.move') && (role === 'designer' ? from === 'design' && to === 'approval' : can(role, 'jobs.produce') || (to === 'delivered' ? from === 'ready' : !['finishing', 'ready'].includes(to)));
export const STAGE_LABEL: Record<Stage, string> = {
  design: 'Design',
  approval: 'Client approval',
  printing: 'Printing',
  finishing: 'Finishing',
  ready: 'Ready',
  delivered: 'Delivered',
};
/** Bigger designs belong on Google Drive, with a link here. */
export const DESIGN_FILE_MB = 50;
export const OPEN_STAGES = STAGES.slice(0, 5) as Stage[];
export const nextStage = (stage: Stage): Stage | null => STAGES[STAGES.indexOf(stage) + 1] ?? null;

export const PROFORMA_STATUSES = ['draft', 'sent', 'accepted', 'declined'] as const;
export type ProformaStatus = (typeof PROFORMA_STATUSES)[number];
export const PROFORMA_LABEL: Record<ProformaStatus | 'expired', string> = {
  draft: 'Draft',
  sent: 'Sent',
  accepted: 'Accepted',
  declined: 'Declined',
  expired: 'Expired',
};
export const shownStatus = (p: { status: ProformaStatus; valid_until: string }, today = todayInAddis()) =>
  p.status === 'sent' && p.valid_until < today ? 'expired' : p.status;

/** Prices that differ from the price list wait for someone who may set prices. `needed` means nobody was asked yet. */
export type Approval = 'ok' | 'needed' | 'waiting' | 'returned';
export const APPROVAL_LABEL: Record<Exclude<Approval, 'ok'>, string> = {
  needed: 'Price not approved', waiting: 'Waiting for approval', returned: 'Sent back',
};

export const OPPORTUNITY_LABEL = {
  new: 'Waiting for price', priced: 'Price ready', quoted: 'Proforma made', lost: 'Lost',
} as const;
export type OpportunityStatus = keyof typeof OPPORTUNITY_LABEL;

export const PURCHASE_LABEL = {
  waiting: 'Waiting for approval', rejected: 'Not approved', ordered: 'Ordered', part: 'Partly received', received: 'Received', cancelled: 'Cancelled',
} as const;
export type PurchaseStatus = keyof typeof PURCHASE_LABEL;

export const UNITS = ['pcs', 'm²', 'm', 'set', 'pack', 'sheet', 'roll', 'litre', 'kg', 'hour', 'job'] as const;
export const PAYMENT_METHODS = ['Cash', 'Telebirr', 'CBE Birr', 'Bank transfer', 'Cheque', 'Withholding tax'] as const;
export const EXPENSE_CATEGORIES = [
  'Materials', 'Rent', 'Salaries', 'Electricity & internet', 'Machine repair', 'Outsourced work', 'Transport', 'Tax', 'Other',
] as const;
export const MATERIAL_CATEGORIES = ['Paper', 'Banner & vinyl', 'Ink & toner', 'Finishing', 'Packaging', 'Blanks & gifts', 'Other'] as const;
export const SERVICE_CATEGORIES = [
  'Business stationery', 'Marketing prints', 'Books and publications', 'Forms and receipts', 'Labels and stickers', 'Packaging', 'Banners and signs', 'Events and weddings', 'ID and cards',
  'Promotional items', 'Clothing and textile', 'Calendars, photo and decor', 'Digital and quick services', 'Graphic design', 'Branding', 'Printing', 'Large format',
] as const;
export const SOURCES = ['Walk-in', 'Phone', 'Telegram', 'WhatsApp', 'Facebook', 'Website', 'Referral', 'Returning customer'] as const;
export const CONTACT_KINDS = ['Call', 'Message', 'Visit', 'Complaint', 'Note'] as const;
/** Whose work can be practised, with the role it belongs to. The names are the usernames in the sample records. */
export const PRACTICE = { hana: 'owner', abel: 'manager', meron: 'sales', dawit: 'designer', yared: 'production', bekele: 'stock', selam: 'finance' } as const satisfies Record<string, Role>;
export type PracticePerson = keyof typeof PRACTICE;
/** Everybody practises their own work; the admin may try anyone's. */
export const mayPractise = (role: Role, person: PracticePerson) => role === 'owner' || PRACTICE[person] === role;

export const MOVE_LABEL = {
  in: 'Received', use: 'Used', waste: 'Wasted', return: 'Returned', adjust: 'Count correction',
} as const;
export type MoveType = keyof typeof MOVE_LABEL;

// ---------------------------------------------------------------- teams and notifications
/** What a team can follow. Each notification belongs to one section. */
export const SECTIONS = { sales: 'Sales', jobs: 'Jobs', stock: 'Stock', purchases: 'Purchases', money: 'Finance' } as const;
export type Section = keyof typeof SECTIONS;

/** Section, who may read it, and its text. Texts never carry a price unless everyone who may read it may see prices. */
export const NOTICES = {
  mention: ['jobs', 'jobs.view', 'You were mentioned on {title}'],
  comment: ['jobs', 'jobs.view', 'New note on {title}'],
  customer_new: ['sales', 'customers.view', 'New customer: {title}'],
  customer_changed: ['sales', 'customers.view', 'Customer details changed: {title}'],
  opportunity_new: ['sales', 'opportunities.view', 'New opportunity needs a price: {title}'],
  opportunity_changed: ['sales', 'opportunities.view', 'Opportunity changed and needs a new price: {title}'],
  opportunity_priced: ['sales', 'opportunities.view', 'The price is ready for {title}'],
  opportunity_lost: ['sales', 'opportunities.view', 'Opportunity lost: {title}'],
  opportunity_reopened: ['sales', 'opportunities.view', 'Opportunity open again: {title}'],
  service_changed: ['sales', 'proformas.view', 'Price list changed: {title}'],
  telegram_waiting: ['sales', 'telegram', '{title} waits for an answer on Telegram'],
  proforma_new: ['sales', 'proformas.view', 'New proforma: {title}'],
  proforma_changed: ['sales', 'proformas.view', 'Proforma changed: {title}'],
  proforma_approval: ['sales', 'proformas.view', 'Prices need approval: {title}'],
  proforma_approved: ['sales', 'proformas.view', 'Prices approved: {title}'],
  proforma_returned: ['sales', 'proformas.view', 'Prices sent back: {title}'],
  proforma_sent: ['sales', 'proformas.view', 'Proforma sent: {title}'],
  proforma_accepted: ['sales', 'proformas.view', 'Customer accepted: {title}'],
  proforma_declined: ['sales', 'proformas.view', 'Customer declined: {title}'],
  job_new: ['jobs', 'jobs.view', 'New job: {title}'],
  job_moved: ['jobs', 'jobs.view', '{title} moved to {stage}'],
  design_ready: ['jobs', 'jobs.view', 'The design is finished. Show it to the customer: {title}'],
  design_changes: ['jobs', 'jobs.view', 'The design needs changes: {title}'],
  handover_ask: ['jobs', 'prices.set', 'May unpaid work be handed over? {title}'],
  credit_given: ['money', 'money.all', 'Handed over on credit, to collect: {title}'],
  credit_moved: ['money', 'money.view', 'The payment day changed: {title}'],
  handover_refused: ['jobs', 'money.view', 'Do not hand over before it is paid: {title}'],
  job_assigned: ['jobs', 'jobs.view', 'You are assigned to {title}'],
  job_sent_design: ['jobs', 'jobs.view', 'Sent to design: {title}'],
  job_deposit_override: ['jobs', 'money.view', 'Job started without the advance payment: {title}'],
  job_changed: ['jobs', 'jobs.view', 'Job changed: {title}'],
  job_price: ['jobs', 'prices.set', 'Job prices differ from the price list: {title}'],
  job_approval: ['jobs', 'prices.set', 'Job prices need approval: {title}'],
  job_approved: ['jobs', 'jobs.view', 'Job prices approved: {title}'],
  job_returned: ['jobs', 'money.view', 'Job prices sent back: {title}'],
  job_cancelled: ['jobs', 'jobs.view', 'Job cancelled: {title}'],
  job_restored: ['jobs', 'jobs.view', 'Job restored: {title}'],
  job_deposit_met: ['jobs', 'jobs.view', 'Advance confirmed, work can start: {title}'],
  material_request: ['stock', 'jobs.view', 'Extra material needs approval: {title}'],
  material_approved: ['stock', 'jobs.view', 'Extra material approved: {title}'],
  material_refused: ['stock', 'jobs.view', 'Extra material not approved: {title}'],
  material_taken: ['stock', 'jobs.view', 'Extra material taken: {title}'],
  stock_damaged: ['stock', 'stock.view', 'Damaged stock: {title}'],
  count_done: ['stock', 'stock.view', 'Stock count to check: {title}'],
  count_approved: ['stock', 'stock.view', 'Stock count accepted: {title}'],
  count_returned: ['stock', 'stock.view', 'Count again: {title}'],
  stock_new: ['stock', 'stock.view', 'New material: {title}'],
  stock_in: ['stock', 'stock.view', 'Stock received: {title}'],
  stock_low: ['stock', 'stock.view', 'Low stock: {title}'],
  stock_count: ['stock', 'stock.view', 'Stock count corrected: {title}'],
  price_changed: ['stock', 'costs', 'New resource price: {title}'],
  prices_changed: ['stock', 'costs', '{n} resource prices were updated'],
  purchase_new: ['purchases', 'purchases.view', 'New purchase: {title}'],
  purchase_approval: ['purchases', 'purchases.view', 'Purchase needs approval: {title}'],
  purchase_approved: ['purchases', 'purchases.view', 'Purchase approved: {title}'],
  purchase_rejected: ['purchases', 'purchases.view', 'Purchase not approved: {title}'],
  purchase_changed: ['purchases', 'purchases.view', 'Purchase changed: {title}'],
  purchase_received: ['purchases', 'purchases.view', 'Goods arrived: {title}'],
  purchase_returned: ['purchases', 'purchases.view', 'Goods sent back: {title}'],
  purchase_cancelled: ['purchases', 'purchases.view', 'Purchase cancelled: {title}'],
  purchase_paid: ['money', 'costs', 'Supplier paid: {title}'],
  payment_in: ['money', 'money.view', 'Payment received: {title}'],
  payment_check: ['money', 'payments.confirm', 'Check that this payment arrived: {title}'],
  payment_confirmed: ['money', 'money.view', 'Payment confirmed: {title}'],
  payment_refund: ['money', 'money.view', 'Payment refunded: {title}'],
  payment_void: ['money', 'money.view', 'Receipt voided: {title}'],
  day_closed: ['money', 'closing', 'Day closed: {title}'],
  expense_new: ['money', 'expenses', 'New expense: {title}'],
  expense_void: ['money', 'expenses', 'Expense voided: {title}'],
} as const satisfies Record<string, readonly [Section, Permission, string]>;
export type Notice = keyof typeof NOTICES;

/** Records that carry notes, with who may read them and where they live. */
export const TOPICS = {
  job: { section: 'jobs', needs: 'jobs.view', path: '/jobs' },
  opportunity: { section: 'sales', needs: 'opportunities.view', path: '/opportunities' },
  proforma: { section: 'sales', needs: 'proformas.view', path: '/proformas' },
  customer: { section: 'sales', needs: 'customers.view', path: '/customers' },
  purchase: { section: 'purchases', needs: 'purchases.view', path: '/purchases' },
} as const satisfies Record<string, { section: Section; needs: Permission; path: string }>;
export type Topic = keyof typeof TOPICS;

/** Product feature groups and material recipes configured per service. */
export interface SpecGroup {
  name: string;
  choices: string[];
  /** How it is answered. Without it, one of the choices. */
  kind?: 'many' | 'number' | 'text';
  /** Santim added per unit for a choice. 0 means it costs nothing extra; a choice that is not here has no price yet. */
  prices?: Record<string, number>;
}
export interface RecipeLine {
  material_id?: number | null; material_name: string; unit?: string; per_qty: number; qty: number; waste_percent?: number;
  /** Counts only when this choice was made, such as 350 gsm paper. */
  when?: { group: string; choice: string };
}
export interface ExpectedMaterial { material_id: number | null; name: string; unit: string; qty: number; done: boolean; move_id?: number | null }
export const DESIGN_BY = ['none', 'gp', 'client'] as const;
export type DesignBy = (typeof DESIGN_BY)[number];
export const DESIGN_BY_LABEL: Record<DesignBy, string> = {
  none: 'No design needed',
  gp: 'Designed by GP',
  client: 'Client sends artwork',
};

/** Combines a line's specs cleanly into readable text for proformas, tickets, and messages. */
export function formatSpecs(specs?: Record<string, string> | null, designBy?: DesignBy | string): string {
  const parts = Object.entries(specs ?? {}).filter(([, value]) => value && value.trim()).map(([name, value]) => (value === ASK_LATER || value === NOTHING || /^\d+$/.test(value.trim()) ? `${name}: ${value.trim()}` : value.trim()));
  if (designBy === 'gp') parts.push('Designed by GP');
  else if (designBy === 'client') parts.push('Client artwork');
  return parts.join(', ');
}
export function formatItemDescription(base: string, specs?: Record<string, string> | null, designBy?: DesignBy | string): string {
  const detail = formatSpecs(specs, designBy);
  if (!detail) return base;
  return base.toLowerCase().includes(detail.toLowerCase()) ? base : `${base} — ${detail}`;
}

export const COUNT_LABEL = { open: 'Counting', submitted: 'Waiting for a check', approved: 'Accepted', cancelled: 'Cancelled' } as const;
export type CountStatus = keyof typeof COUNT_LABEL;
export const REQUEST_LABEL = { waiting: 'Waiting for approval', approved: 'Approved', refused: 'Not approved' } as const;

/** The VAT inside an amount that was paid with VAT. */
export const vatInside = (amount: number, rate: number) => Math.round((amount * rate) / (100 + rate));

/** The first day of the week (Monday) or month a day is in. */
export function periodStart(day: string, every: 'week' | 'month'): string {
  if (every === 'month') return `${day.slice(0, 7)}-01`;
  return addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
}

/** The latest count that has begun, weekly or on the first such day of the month: its day, whether its hours are over, and whether it is still that day. */
export function countWindow({ count_every, count_day, count_from, count_to }: Pick<Settings, 'count_every' | 'count_day' | 'count_from' | 'count_to'>, at = new Date()): { day: string; today: boolean; late: boolean } {
  const today = todayInAddis(at);
  const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: TZ }).format(at);
  const latest = (from: string) => addDays(from, -((new Date(`${from}T00:00:00Z`).getUTCDay() - count_day + 7) % 7));
  let day = latest(time < count_from ? addDays(today, -1) : today);
  // The first Monday of a month is the one that falls on the 1st to the 7th.
  if (count_every === 'month') while (Number(day.slice(8)) > 7) day = addDays(day, -7);
  return { day, today: day === today, late: day !== today || time >= count_to };
}
/** 09:00 is 3 o'clock in the morning on an Ethiopian clock. */
export function clock(time: string, lang: 'en' | 'am' = 'en'): string {
  const [hour, minute] = time.split(':');
  const local = `${(Number(hour) + 6) % 12 || 12}:${minute}`;
  const part = Number(hour) < 6 ? 'ሌሊት' : Number(hour) < 12 ? 'ጠዋት' : Number(hour) < 18 ? 'ከሰዓት' : 'ማታ';
  return lang === 'am' ? `${part} ${local} ሰዓት` : `${time} (${local} Ethiopian time)`;
}
export const weekday = (day: number, lang: 'en' | 'am' = 'en') => new Intl.DateTimeFormat(lang === 'am' ? 'am-ET' : 'en-GB', { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, 7 + day)));

/** One material in a cost calculation, at the price it had that day. */
export interface CostLine { material_id: number; name: string; unit: string; qty: number; price: number }
export interface Costing { materials: CostLine[]; other: number }
export const costOf = (costing: Costing) => costing.materials.reduce((sum, line) => sum + Math.round(line.qty * line.price), costing.other);

export interface LineItem {
  service_id?: number | null;
  description: string;
  width?: number | null; // metres
  height?: number | null; // metres
  qty: number;
  unit: string;
  unit_price: number; // santim
  specs?: Record<string, string>;
  design_by?: DesignBy;
}

/** Area-priced work (banners, stickers) is width × height × copies; everything else is a plain quantity. */
export function billedQuantity(item: LineItem): number {
  const area = item.unit === 'm²' && item.width && item.height ? item.width * item.height : 1;
  return Math.round(area * item.qty * 10000) / 10000;
}
export const lineTotal = (item: LineItem) => Math.round(billedQuantity(item) * item.unit_price);

const SHORT_UNITS = new Set(['pcs', 'm²', 'm', 'kg']);
/** Auto title for a new opportunity, e.g. "Magazine 100pcs - Awra Events". */
export function opportunityTitle(
  items: { description: string; width?: number | null; height?: number | null; qty?: number | null; unit?: string | null }[],
  customerName?: string | null,
): string {
  const parts = items.flatMap((item) => {
    const desc = item.description.trim();
    if (!desc) return [];
    const unit = (item.unit ?? '').trim();
    const qty = item.qty ?? 0;
    if (unit === 'm²' && item.width && item.height) {
      const size = `${quantity(item.width)}×${quantity(item.height)}m`;
      return [qty > 1 ? `${desc} ${size} ×${quantity(qty)}` : `${desc} ${size}`];
    }
    if (qty > 0 && unit) return [`${desc} ${quantity(qty)}${SHORT_UNITS.has(unit) ? '' : ' '}${unit}`];
    return [desc];
  });
  if (!parts.length) return '';
  const head = parts.length === 1 ? parts[0] : parts.length === 2 ? `${parts[0]}, ${parts[1]}` : `${parts[0]} + ${parts.length - 1} more`;
  const who = (customerName ?? '').trim();
  return (who ? `${head} - ${who}` : head).slice(0, 200);
}

/** What the price list needs to know about a service. */
export interface Listed { price: number; unit: string; pricing_mode?: string; auto_max_qty?: number | null; options?: SpecGroup[] }
/**
 * The price per unit from the price list: the base price plus what each choice adds. Null when somebody has to set it by hand:
 * the service is priced per job, the order is very large, a question is open, or a price is missing.
 */
/** The answer when the customer has not decided. The price waits for it. */
export const ASK_LATER = 'Not decided yet';
export const NOTHING = 'None';
/** Several choices are kept as one text. No choice may hold the sign itself. */
export const manyOf = (value?: string | null) => (value ? value.split(' + ') : []);
/** Which questions of these lines still wait for the customer. */
export const undecided = (items: { description: string; specs?: Record<string, string> | null }[]) =>
  items.flatMap((item) => { const names = Object.entries(item.specs ?? {}).filter(([, value]) => value === ASK_LATER).map(([name]) => name); return names.length ? [{ item: item.description, names }] : []; });
export function listPrice(service: Listed | null | undefined, item: { unit: string; qty?: number | null; specs?: Record<string, string> | null }): number | null {
  if (!service || service.price <= 0 || service.unit !== item.unit || service.pricing_mode === 'manager') return null;
  if (service.auto_max_qty && (item.qty ?? 0) > service.auto_max_qty) return null;
  const groups = service.options ?? [];
  if (Object.entries(item.specs ?? {}).some(([name, value]) => value && !groups.some((group) => group.name === name))) return null;
  let price = service.price;
  for (const group of groups) {
    const answer = item.specs?.[group.name] ?? '';
    if (group.kind === 'many' && (!answer || answer === NOTHING)) continue;
    for (const chosen of group.kind === 'many' ? manyOf(answer) : [answer]) {
      const extra = group.prices?.[chosen];
      if (extra === undefined || !group.choices.includes(chosen)) return null;
      price += extra;
    }
  }
  return price;
}
/** The recipe lines that belong to the choices made. */
export const recipeFor = (recipe: RecipeLine[], specs?: Record<string, string> | null) => recipe.filter((line) => !line.when || specs?.[line.when.group] === line.when.choice || manyOf(specs?.[line.when.group]).includes(line.when.choice));

/** Calculates expected materials for a line item from its service recipe. Sheets are whole. */
export function calcRecipeQty(line: RecipeLine, billed: number): number {
  const base = (billed / Math.max(line.per_qty || 1, 0.0001)) * (line.qty || 0);
  const waste = 1 + Math.max(0, line.waste_percent ?? 0) / 100;
  const qty = Math.round(base * waste * 1000) / 1000;
  return line.unit === 'sheet' ? Math.ceil(qty) : qty;
}

export function totals(items: LineItem[], discount: number, vatRate: number) {
  const subtotal = items.reduce((sum, item) => sum + lineTotal(item), 0);
  const appliedDiscount = Math.min(Math.max(0, Math.round(discount || 0)), subtotal);
  const taxable = subtotal - appliedDiscount;
  const vat = Math.round((taxable * vatRate) / 100);
  return { subtotal, discount: appliedDiscount, vat, total: taxable + vat };
}
export const depositNeeded = (total: number, percent: number) => Math.round((total * Math.max(0, percent)) / 100);

export interface BankAccount { bank: string; holder: string; number: string }
export interface Settings {
  company_name: string;
  legal_name: string;
  tin: string;
  vat_no: string;
  phone: string;
  email: string;
  address: string;
  website: string;
  logo: string; // https address or uploaded image, shown on black
  vat_rate: number;
  valid_days: number;
  deposit_percent: number;
  /** Which jobs wait for the advance payment. */
  deposit_for: 'all' | 'gp';
  design_fee: number; // santim, default fee when designed at GP
  pickup_hours: string;
  /** Extra paper for a job: ask first, or take it at once and write why. */
  extra_material: 'ask' | 'take';
  /** Minutes a customer may wait for an answer on Telegram before sales is reminded. 0 never reminds. */
  telegram_wait: number;
  count_every: 'week' | 'month' | 'off';
  count_by: number | null; // a person, or every stock keeper
  /** The day of the count (0 is Sunday; for a monthly count, the first such day of the month) and its hours, in Addis Ababa time. */
  count_day: number;
  count_from: string;
  count_to: string;
  terms: string;
  bank_accounts: BankAccount[];
}

export const DEFAULT_SETTINGS: Settings = {
  company_name: 'Glamour Design & Print',
  legal_name: '',
  tin: '',
  vat_no: '',
  phone: '+251 922 865 540',
  email: 'glamourdesignprint@gmail.com',
  address: 'Aberus Complex, Bole Dembel, Addis Ababa',
  website: 'glamourdesignprint.com',
  logo: 'https://glamourdesignprint.com/wp-content/uploads/2026/06/2glogo-e1780578882525-1.png',
  vat_rate: 15,
  valid_days: 7,
  deposit_percent: 50,
  deposit_for: 'all',
  design_fee: 50000,
  pickup_hours: 'Mon–Sat, 8:30 AM – 6:00 PM',
  extra_material: 'ask',
  telegram_wait: 30,
  count_every: 'month',
  count_by: null,
  count_day: 1,
  count_from: '09:00',
  count_to: '11:00',
  terms: 'Work starts after design approval and advance payment.\nThe balance is due on delivery.',
  bank_accounts: [],
};

// ---------------------------------------------------------------- dates
const TZ = 'Africa/Addis_Ababa';
export const todayInAddis = (at = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(at);
export function addDays(day: string, count: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}
export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);

export function formatDate(day: string | null | undefined, lang: 'en' | 'am' = 'en'): string {
  if (!day) return '—';
  const date = day.length === 10 ? new Date(`${day}T00:00:00Z`) : new Date(day);
  return new Intl.DateTimeFormat(lang === 'am' ? 'am-ET-u-ca-gregory' : 'en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: day.length === 10 ? 'UTC' : TZ,
  }).format(date);
}
/** Date and time in Addis Ababa, for histories. */
export const formatTime = (at: string, lang: 'en' | 'am' = 'en') =>
  `${formatDate(at, lang)}, ${new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: TZ }).format(new Date(at))}`;
export function ethiopianDate(day: string, lang: 'en' | 'am' = 'en'): string {
  const parts = new Intl.DateTimeFormat(`${lang === 'am' ? 'am-ET' : 'en'}-u-ca-ethiopic`, {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  }).formatToParts(new Date(`${day.slice(0, 10)}T00:00:00Z`));
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('day')} ${part('month')} ${part('year')} ${lang === 'am' ? 'ዓ.ም.' : 'E.C.'}`;
}

// ---------------------------------------------------------------- money and text
export const money = (santim: number) =>
  (santim / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const quantity = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 3 });

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
function numberInWords(n: number): string {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : '');
  if (n < 1000) return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${numberInWords(n % 100)}` : ''}`;
  for (const [size, name] of [[1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']] as const) {
    if (n >= size) return `${numberInWords(Math.floor(n / size))} ${name}${n % size ? ` ${numberInWords(n % size)}` : ''}`;
  }
  return String(n);
}
export function amountInWords(santim: number): string {
  const birr = Math.floor(santim / 100);
  const cents = santim % 100;
  const text = `${numberInWords(birr)} birr${cents ? ` and ${numberInWords(cents)} santim` : ''} only`;
  return text[0].toUpperCase() + text.slice(1);
}

/** 0911 22 33 44, +251 911…, 251911… all become 251911223344. Other numbers keep their digits. */
export function phoneDigits(phone: string): string {
  const digits = phone.replace(/\D/g, '').replace(/^00/, '');
  if (/^0[1-9]\d{8}$/.test(digits)) return `251${digits.slice(1)}`;
  if (/^[79]\d{8}$/.test(digits)) return `251${digits}`;
  return digits;
}
