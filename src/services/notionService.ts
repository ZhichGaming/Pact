import { NotionCalendarConfig } from '../types';
import { CalendarEvent } from '../types/calendar';
import {
  addDaysToDateKey,
  getDateKeyInTimeZone,
  resolveTimeZone,
  zonedDateTimeToUtcForDateKey,
} from '../utils/timezone';

const NOTION_VERSION = '2022-06-28';
const SCHEMA_TTL_MS = 10 * 60 * 1000;

interface NotionSchema {
  titleProperty: string;
  dateProperty: string;
}

const schemaCache = new Map<string, { schema: NotionSchema; fetchedAt: number }>();

export function getNotionToken(): string {
  return (process.env.NOTION_API_TOKEN || process.env.NOTION_TOKEN || '').trim();
}

export function extractNotionDatabaseId(input: string): string | null {
  const match = input
    .trim()
    .match(/[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/i);
  return match ? match[0].replace(/-/g, '') : null;
}

async function notionRequest(path: string, init: { method?: string; body?: any } = {}): Promise<any> {
  const token = getNotionToken();
  if (!token) {
    throw new Error('NOTION_API_TOKEN is not set in .env');
  }

  const response = await fetch(`https://api.notion.com/v1${path}`, {
    method: init.method || 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'Notion-Version': NOTION_VERSION,
      'Content-Type': 'application/json',
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });

  const raw = await response.text();
  let parsed: any = null;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    const message =
      typeof parsed?.message === 'string' ? parsed.message : raw.slice(0, 200) || `HTTP ${response.status}`;
    throw new Error(`Notion API error (${response.status}): ${message}`);
  }
  return parsed;
}

export async function getNotionDatabaseSchema(
  databaseId: string,
  overrides: Pick<NotionCalendarConfig, 'dateProperty' | 'titleProperty'> = {}
): Promise<NotionSchema> {
  const cacheKey = `${databaseId}:${overrides.dateProperty ?? ''}:${overrides.titleProperty ?? ''}`;
  const cached = schemaCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < SCHEMA_TTL_MS) {
    return cached.schema;
  }

  const database = await notionRequest(`/databases/${databaseId}`);
  const properties: Record<string, any> = database?.properties || {};
  const entries = Object.entries(properties);

  const titleProperty =
    overrides.titleProperty ||
    entries.find(([, prop]) => prop?.type === 'title')?.[0] ||
    'Name';
  const dateProperty =
    overrides.dateProperty ||
    entries.find(([, prop]) => prop?.type === 'date')?.[0] ||
    'Date';

  if (!properties[titleProperty] || properties[titleProperty].type !== 'title') {
    throw new Error(`No Notion title property found (looked for "${titleProperty}")`);
  }
  if (!properties[dateProperty] || properties[dateProperty].type !== 'date') {
    throw new Error(`No Notion date property found (looked for "${dateProperty}")`);
  }

  const schema = { titleProperty, dateProperty };
  schemaCache.set(cacheKey, { schema, fetchedAt: Date.now() });
  return schema;
}

function parseNotionDate(value: any, timezone: string): { start: Date; end: Date } | null {
  const startRaw = typeof value?.start === 'string' ? value.start : null;
  if (!startRaw) return null;

  const startHasTime = startRaw.includes('T');
  const start = startHasTime
    ? new Date(startRaw)
    : zonedDateTimeToUtcForDateKey(startRaw.slice(0, 10), 0, 0, timezone);
  if (Number.isNaN(start.getTime())) return null;

  let end: Date;
  const endRaw = typeof value?.end === 'string' ? value.end : null;
  if (endRaw) {
    end = endRaw.includes('T')
      ? new Date(endRaw)
      : new Date(zonedDateTimeToUtcForDateKey(endRaw.slice(0, 10), 0, 0, timezone).getTime() + 24 * 60 * 60 * 1000 - 1);
  } else {
    end = new Date(start.getTime() + (startHasTime ? 60 * 60 * 1000 : 24 * 60 * 60 * 1000 - 1));
  }
  if (Number.isNaN(end.getTime()) || end <= start) {
    end = new Date(start.getTime() + (startHasTime ? 60 * 60 * 1000 : 24 * 60 * 60 * 1000 - 1));
  }
  return { start, end };
}

function getNotionTitle(page: any, titleProperty: string): string {
  const prop = page?.properties?.[titleProperty];
  const richText = prop?.title || prop?.rich_text || [];
  const text = Array.isArray(richText)
    ? richText.map((part: any) => part?.plain_text ?? '').join('')
    : '';
  return text.trim() || 'Untitled';
}

/**
 * Read timed/dated pages from a Notion database (read-only query).
 * Tasks are returned with ids equal to the Notion page id.
 */
export async function getNotionEvents(
  config: NotionCalendarConfig,
  start: Date,
  end: Date,
  timezone?: string
): Promise<CalendarEvent[]> {
  const tz = resolveTimeZone(timezone);
  const schema = await getNotionDatabaseSchema(config.databaseId, config);
  const startKey = addDaysToDateKey(getDateKeyInTimeZone(start, tz), -1);
  const endKey = addDaysToDateKey(getDateKeyInTimeZone(end, tz), 1);

  const events: CalendarEvent[] = [];
  let cursor: string | undefined;
  let pageCount = 0;

  do {
    const response = await notionRequest(`/databases/${config.databaseId}/query`, {
      method: 'POST',
      body: {
        page_size: 100,
        start_cursor: cursor,
        filter: {
          and: [
            { property: schema.dateProperty, date: { on_or_after: startKey } },
            { property: schema.dateProperty, date: { on_or_before: endKey } },
          ],
        },
      },
    });

    for (const page of response?.results || []) {
      if (page?.archived || page?.in_trash) continue;
      const dateValue = page?.properties?.[schema.dateProperty]?.date;
      const parsed = parseNotionDate(dateValue, tz);
      if (!parsed) continue;
      if (parsed.end <= start || parsed.start >= end) continue;
      events.push({
        id: String(page.id),
        summary: getNotionTitle(page, schema.titleProperty),
        start: parsed.start,
        end: parsed.end,
        userId: config.userId,
      });
    }

    cursor = response?.has_more ? response.next_cursor : undefined;
    pageCount++;
  } while (cursor && pageCount < 10);

  return events;
}
