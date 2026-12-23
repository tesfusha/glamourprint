// Business rules shared by the server and the browser.
// All money is stored as whole santim (1 birr = 100) so totals never drift.

export type Role = 'owner' | 'sales' | 'production' | 'finance';
export const ROLES: Record<Role, string> = {
  owner: 'Owner',
  sales: 'Front desk',
  production: 'Design & production',
  finance: 'Finance',
};

const PERMISSIONS = {
  'customers.view': ['owner', 'sales', 'finance'],
  'customers.edit': ['owner', 'sales'],
  'proformas.view': ['owner', 'sales', 'finance'],
  'proformas.edit': ['owner', 'sales'],
  'jobs.view': ['owner', 'sales', 'production', 'finance'],
  'jobs.edit': ['owner', 'sales'],
  'jobs.move': ['owner', 'sales', 'production'],
  'stock.view': ['owner', 'sales', 'production', 'finance'],
  'stock.use': ['owner', 'sales', 'production'],
  'stock.receive': ['owner', 'sales', 'production', 'finance'],
  // Corrections and material details can hide losses, so they stay with owner and finance.
  'stock.manage': ['owner', 'finance'],
  // Everyone sees what is on its way; prices need `costs`, and goods arriving need `stock.receive`.
  'purchases.view': ['owner', 'sales', 'production', 'finance'],
  'purchases.edit': ['owner', 'finance'],
  'money.view': ['owner', 'sales', 'finance'],
  'payments.record': ['owner', 'sales', 'finance'],
  'payments.void': ['owner', 'finance'],
  expenses: ['owner', 'finance'],
  costs: ['owner', 'finance'],
  reports: ['owner', 'finance'],
  admin: ['owner'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;
export const can = (role: Role, permission: Permission) =>
  (PERMISSIONS[permission] as readonly Role[]).includes(role);

export const STAGES = ['design', 'approval', 'printing', 'finishing', 'ready', 'delivered'] as const;
export type Stage = (typeof STAGES)[number];
export const STAGE_LABEL: Record<Stage, string> = {
  design: 'Design',
  approval: 'Client approval',
  printing: 'Printing',
  finishing: 'Finishing',
  ready: 'Ready',
  delivered: 'Delivered',
};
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

export const PURCHASE_LABEL = {
  ordered: 'Ordered', part: 'Partly received', received: 'Received', cancelled: 'Cancelled',
} as const;
export type PurchaseStatus = keyof typeof PURCHASE_LABEL;

export const UNITS = ['pcs', 'm²', 'm', 'set', 'pack', 'sheet', 'roll', 'litre', 'kg', 'hour', 'job'] as const;
export const PAYMENT_METHODS = ['Cash', 'Telebirr', 'CBE Birr', 'Bank transfer', 'Cheque', 'Withholding tax'] as const;
export const EXPENSE_CATEGORIES = [
  'Materials', 'Rent', 'Salaries', 'Electricity & internet', 'Machine repair', 'Outsourced work', 'Transport', 'Tax', 'Other',
] as const;
export const MATERIAL_CATEGORIES = ['Paper', 'Banner & vinyl', 'Ink & toner', 'Finishing', 'Packaging', 'Blanks & gifts', 'Other'] as const;
export const SERVICE_CATEGORIES = ['Graphic design', 'Branding', 'Printing', 'Large format', 'Promotional items'] as const;
export const SOURCES = ['Walk-in', 'Phone', 'Telegram', 'WhatsApp', 'Facebook', 'Website', 'Referral', 'Returning customer'] as const;
export const CONTACT_KINDS = ['Call', 'Message', 'Visit', 'Complaint', 'Note'] as const;
export const MOVE_LABEL = {
  in: 'Received', use: 'Used', waste: 'Wasted', return: 'Returned', adjust: 'Count correction',
} as const;
export type MoveType = keyof typeof MOVE_LABEL;

export interface LineItem {
  service_id?: number | null;
  description: string;
  width?: number | null; // metres
  height?: number | null; // metres
  qty: number;
  unit: string;
  unit_price: number; // santim
}

/** Area-priced work (banners, stickers) is width × height × copies; everything else is a plain quantity. */
export function billedQuantity(item: LineItem): number {
  const area = item.unit === 'm²' && item.width && item.height ? item.width * item.height : 1;
  return Math.round(area * item.qty * 10000) / 10000;
}
export const lineTotal = (item: LineItem) => Math.round(billedQuantity(item) * item.unit_price);

export function totals(items: LineItem[], discount: number, vatRate: number) {
  const subtotal = items.reduce((sum, item) => sum + lineTotal(item), 0);
  const appliedDiscount = Math.min(Math.max(0, Math.round(discount || 0)), subtotal);
  const taxable = subtotal - appliedDiscount;
  const vat = Math.round((taxable * vatRate) / 100);
  return { subtotal, discount: appliedDiscount, vat, total: taxable + vat };
}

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
