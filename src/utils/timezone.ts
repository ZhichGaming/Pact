import { getDb } from '../database/db';
import { dbGet } from '../database/helpers';

export const DEFAULT_TIMEZONE = 'UTC';

export interface ZonedDateParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number;
  second: number;
  weekday: number; // 0 = Sunday .. 6 = Saturday
}

export interface DayBounds {
  start: Date;
  end: Date; // exclusive
  dateKey: string; // YYYY-MM-DD in the target timezone
  timeZone: string;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function isValidTimeZone(timeZone?: string | null): boolean {
  if (!timeZone || typeof timeZone !== 'string') return false;
  const trimmed = timeZone.trim();
  if (!trimmed) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function resolveTimeZone(timeZone?: string | null): string {
  return isValidTimeZone(timeZone) ? (timeZone as string).trim() : DEFAULT_TIMEZONE;
}

export function getTimeZoneParts(date: Date, timeZone: string): ZonedDateParts {
  const tz = resolveTimeZone(timeZone);
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  const map: Record<string, string> = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }

  const year = parseInt(map.year, 10);
  const month = parseInt(map.month, 10);
  const day = parseInt(map.day, 10);
  const hourRaw = parseInt(map.hour, 10);
  const hour = hourRaw === 24 ? 0 : hourRaw;
  const minute = parseInt(map.minute, 10);
  const second = parseInt(map.second, 10);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();

  return { year, month, day, hour, minute, second, weekday };
}

/**
 * Offset of the timezone from UTC at the given instant, in milliseconds
 * (e.g. America/New_York in summer returns -4h).
 */
export function getTimeZoneOffsetMs(date: Date, timeZone: string): number {
  const p = getTimeZoneParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const truncated = Math.floor(date.getTime() / 1000) * 1000;
  return asUtc - truncated;
}

/**
 * Convert a wall-clock date/time in a timezone to the corresponding UTC instant.
 */
export function zonedDateTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string
): Date {
  const tz = resolveTimeZone(timeZone);
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  let offset = getTimeZoneOffsetMs(new Date(guess), tz);
  let candidate = guess - offset;
  // Second pass handles DST transitions correctly in most cases.
  offset = getTimeZoneOffsetMs(new Date(candidate), tz);
  candidate = guess - offset;
  return new Date(candidate);
}

export function getDateKeyInTimeZone(date: Date, timeZone: string): string {
  const p = getTimeZoneParts(date, timeZone);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

export function addDaysToDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

/**
 * Start/end (exclusive) of the calendar day containing `date`, in the user's
 * timezone, returned as UTC instants suitable for DB queries and API calls.
 */
export function getDayBoundsInTimeZone(date: Date, timeZone: string): DayBounds {
  const tz = resolveTimeZone(timeZone);
  const p = getTimeZoneParts(date, tz);

  const start = zonedDateTimeToUtc(p.year, p.month, p.day, 0, 0, 0, tz);
  const next = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
  const end = zonedDateTimeToUtc(
    next.getUTCFullYear(),
    next.getUTCMonth() + 1,
    next.getUTCDate(),
    0,
    0,
    0,
    tz
  );

  return {
    start,
    end,
    dateKey: `${p.year}-${pad2(p.month)}-${pad2(p.day)}`,
    timeZone: tz,
  };
}

export function getMinutesOfDayInTimeZone(date: Date, timeZone: string): number {
  const p = getTimeZoneParts(date, timeZone);
  return p.hour * 60 + p.minute;
}

export function getCurrentHHMMInTimeZone(date: Date, timeZone: string): string {
  const p = getTimeZoneParts(date, timeZone);
  return `${pad2(p.hour)}:${pad2(p.minute)}`;
}

/**
 * Normalize a user-entered HH:MM string to zero-padded 24h form.
 * Returns null for invalid input.
 */
export function normalizeHHMM(value?: string | null): string | null {
  if (!value) return null;
  const match = value.trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (!match) return null;
  return `${pad2(parseInt(match[1], 10))}:${match[2]}`;
}

export function zonedDateTimeToUtcForDateKey(
  dateKey: string,
  hour: number,
  minute: number,
  timeZone: string
): Date {
  const [y, m, d] = dateKey.split('-').map(Number);
  return zonedDateTimeToUtc(y, m, d, hour, minute, 0, timeZone);
}

export function formatDateInTimeZone(
  date: Date | string | number,
  timeZone: string,
  options: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric' }
): string {
  const d = date instanceof Date ? date : new Date(date);
  if (isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-US', {
    ...options,
    timeZone: resolveTimeZone(timeZone),
  }).format(d);
}

export function formatTimeInTimeZone(
  date: Date | string | number,
  timeZone: string,
  options: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' }
): string {
  const d = date instanceof Date ? date : new Date(date);
  if (isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-US', {
    ...options,
    timeZone: resolveTimeZone(timeZone),
  }).format(d);
}

/**
 * Look up a user's configured timezone (falling back to UTC).
 */
export async function getUserTimeZone(userId: string, _guildId?: string): Promise<string> {
  try {
    const db = getDb();
    // user_settings is keyed by user_id (one row per user).
    const row = await dbGet<{ timezone?: string }>(
      db,
      'SELECT timezone FROM user_settings WHERE user_id = ?',
      [userId]
    );
    return resolveTimeZone(row?.timezone);
  } catch {
    return DEFAULT_TIMEZONE;
  }
}
