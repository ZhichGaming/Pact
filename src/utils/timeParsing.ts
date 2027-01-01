import {
  addDaysToDateKey,
  getDateKeyInTimeZone,
  getTimeZoneParts,
  resolveTimeZone,
  zonedDateTimeToUtc,
} from './timezone';

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * Parse a time-of-day string into 24h hour/minute.
 * Supports "18:30", "6:30pm", "9 am", "noon", "midnight".
 */
export function parseTimeOfDay(input: string): { hour: number; minute: number } | null {
  const value = input.trim().toLowerCase();
  if (!value) return null;
  if (value === 'noon') return { hour: 12, minute: 0 };
  if (value === 'midnight') return { hour: 0, minute: 0 };

  const ampmMatch = value.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/);
  if (ampmMatch) {
    let hour = parseInt(ampmMatch[1], 10);
    const minute = ampmMatch[2] ? parseInt(ampmMatch[2], 10) : 0;
    const period = ampmMatch[3];
    if (hour < 1 || hour > 12 || minute < 0 || minute > 59) return null;
    if (period === 'am') {
      if (hour === 12) hour = 0;
    } else if (hour !== 12) {
      hour += 12;
    }
    return { hour, minute };
  }

  const hhmmMatch = value.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (hhmmMatch) {
    return { hour: parseInt(hhmmMatch[1], 10), minute: parseInt(hhmmMatch[2], 10) };
  }

  return null;
}

/**
 * Parse a duration like "30m", "2h", "1d", "1w", or "in 2 hours".
 * Returns minutes, or null if invalid.
 */
export function parseDurationMinutes(input: string): number | null {
  const value = input.trim().toLowerCase().replace(/^in\s+/, '');
  const match = value.match(/^(\d+(?:\.\d+)?)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|week|weeks)?$/);
  if (!match) return null;

  const amount = parseFloat(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;

  const unit = match[2] || 'm';
  if (unit === 'm' || unit === 'min' || unit === 'mins' || unit === 'minute' || unit === 'minutes') {
    return Math.round(amount);
  }
  if (unit === 'h' || unit === 'hr' || unit === 'hrs' || unit === 'hour' || unit === 'hours') {
    return Math.round(amount * 60);
  }
  if (unit === 'd' || unit === 'day' || unit === 'days') {
    return Math.round(amount * 60 * 24);
  }
  if (unit === 'w' || unit === 'week' || unit === 'weeks') {
    return Math.round(amount * 60 * 24 * 7);
  }
  return null;
}

/**
 * Parse a user-entered date/time in the user's timezone.
 * Supported formats:
 *   - relative: "in 2h", "30m", "1d"
 *   - "today 18:00", "tomorrow 9am", "tomorrow"
 *   - "2026-01-02 18:30", "2026-01-02", "2026/01/02 18:30"
 *   - "18:30", "6:30pm" (next occurrence in user's timezone)
 *   - full ISO timestamps with Z or offset
 */
export function parseUserDateTime(
  input: string,
  timeZone: string,
  now: Date = new Date()
): Date | null {
  const raw = input.trim();
  if (!raw) return null;
  const tz = resolveTimeZone(timeZone);

  // Full ISO timestamp with explicit timezone information.
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw)) {
    const parsed = new Date(raw);
    return isNaN(parsed.getTime()) ? null : parsed;
  }

  const relativeMinutes = parseDurationMinutes(raw);
  if (relativeMinutes !== null && /^(?:in\s+)?\d/.test(raw.toLowerCase())) {
    return new Date(now.getTime() + relativeMinutes * 60 * 1000);
  }

  const lower = raw.toLowerCase();
  const todayTomorrow = lower.match(/^(today|tomorrow)(?:\s+(?:at\s+)?(.+))?$/);
  if (todayTomorrow) {
    const baseDateKey = getDateKeyInTimeZone(now, tz);
    const dateKey = todayTomorrow[1] === 'tomorrow' ? addDaysToDateKey(baseDateKey, 1) : baseDateKey;
    const timePart = todayTomorrow[2] ? parseTimeOfDay(todayTomorrow[2]) : { hour: 9, minute: 0 };
    if (!timePart) return null;
    const [year, month, day] = dateKey.split('-').map(Number);
    return zonedDateTimeToUtc(year, month, day, timePart.hour, timePart.minute, 0, tz);
  }

  const dateTimeMatch = raw.match(/^(\d{4})[-/](\d{2})[-/](\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (dateTimeMatch) {
    const year = parseInt(dateTimeMatch[1], 10);
    const month = parseInt(dateTimeMatch[2], 10);
    const day = parseInt(dateTimeMatch[3], 10);
    const hour = dateTimeMatch[4] ? parseInt(dateTimeMatch[4], 10) : 9;
    const minute = dateTimeMatch[5] ? parseInt(dateTimeMatch[5], 10) : 0;
    const second = dateTimeMatch[6] ? parseInt(dateTimeMatch[6], 10) : 0;
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
    // Validate the calendar date (e.g. reject Feb 30).
    const check = new Date(Date.UTC(year, month - 1, day));
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day
    ) {
      return null;
    }
    return zonedDateTimeToUtc(year, month, day, hour, minute, second, tz);
  }

  const timeOnly = parseTimeOfDay(raw);
  if (timeOnly) {
    const p = getTimeZoneParts(now, tz);
    let candidate = zonedDateTimeToUtc(p.year, p.month, p.day, timeOnly.hour, timeOnly.minute, 0, tz);
    if (candidate.getTime() <= now.getTime()) {
      const dateKey = addDaysToDateKey(getDateKeyInTimeZone(now, tz), 1);
      const [year, month, day] = dateKey.split('-').map(Number);
      candidate = zonedDateTimeToUtc(year, month, day, timeOnly.hour, timeOnly.minute, 0, tz);
    }
    return candidate;
  }

  return null;
}

export function formatNoteDateTime(date: Date | string, timeZone: string): string {
  const d = date instanceof Date ? date : new Date(date);
  if (isNaN(d.getTime())) return '—';
  const tz = resolveTimeZone(timeZone);
  const datePart = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(d);
  const p = getTimeZoneParts(d, tz);
  return `${datePart}, ${pad2(p.hour)}:${pad2(p.minute)} (${tz})`;
}
