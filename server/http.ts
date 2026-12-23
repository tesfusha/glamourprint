import type { Permission, Role } from '../shared/domain.ts';
import type { Db, Row } from './db.ts';

/** `message` may contain {placeholders}; the browser fills them from `vars` after translating. */
export class HttpError extends Error {
  status: number;
  details: Row;
  constructor(status: number, message: string, details: Row = {}) {
    super(message);
    this.status = status;
    this.details = details;
  }
}
export const bad = (message: string, vars: Row = {}): never => {
  throw new HttpError(400, message, { vars });
};
export function found<T>(row: T | undefined, what = 'This record'): T {
  if (!row) throw new HttpError(404, '{what} was not found. It may have been removed.', { vars: { what } });
  return row;
}

export interface User { id: number; name: string; username: string; role: Role }
export interface Ctx { db: Db; user: User; body: Row; query: Row; id: number }
export type Route = (
  method: 'get' | 'post' | 'put' | 'delete', path: string, permission: Permission, handler: (c: Ctx) => unknown,
) => void;

// ---------------------------------------------------------------- reading request values
export function text(body: Row, key: string, label: string, options: { max?: number; required?: boolean } = {}): string {
  const value = body[key] == null ? '' : String(body[key]).trim();
  if (options.required && !value) bad('{label} is required', { label });
  if (value.length > (options.max ?? 200)) bad('{label} is too long', { label });
  return value;
}
export function num(body: Row, key: string, label: string, min: number, max: number): number {
  const value = typeof body[key] === 'number' ? body[key] : Number.NaN;
  if (!Number.isFinite(value) || value < min || value > max) bad('{label} is not a valid number', { label });
  return value;
}
/** Whole santim. */
export function amount(body: Row, key: string, label: string, min = 0): number {
  const value = num(body, key, label, min, 1e12);
  if (!Number.isInteger(value)) bad('{label} is not a valid number', { label });
  return value;
}
export function day(body: Row, key: string, label: string): string {
  const value = String(body[key] ?? '');
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) bad('{label} is not a valid date', { label });
  return value;
}
export function choice<T extends string>(body: Row, key: string, label: string, options: readonly T[]): T {
  if (!options.includes(body[key])) bad('Choose a valid {label}', { label });
  return body[key];
}
export function rowId(body: Row, key: string, label: string): number {
  if (!Number.isInteger(body[key]) || body[key] < 1) bad('Choose a valid {label}', { label });
  return body[key];
}

/** Text for a LIKE search, with % and _ treated as ordinary characters. */
export const like = (value: unknown) => `%${String(value ?? '').trim().replace(/[\\%_]/g, '\\$&')}%`;
