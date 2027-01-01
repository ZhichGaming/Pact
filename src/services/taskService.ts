import { loadConfig } from '../utils/config';
import { NotionCalendarConfig } from '../types';
import { CalendarEvent } from '../types/calendar';
import { getCalendarEvents } from './calendarService';
import { getNotionEvents } from './notionService';
import { getUserTimeZone } from '../utils/timezone';

export interface TrackedTask {
  id: string;
  name: string;
  start: Date;
  end: Date;
  calendarLabel: string;
}

export function getUserNotionConfigs(
  guildId: string,
  userId: string
): Array<NotionCalendarConfig & { label: string }> {
  const notionCalendars = loadConfig().guilds[guildId]?.notionCalendar ?? {};
  return Object.entries(notionCalendars)
    .filter(([, config]) => config.userId === userId && Boolean(config.databaseId))
    .map(([label, config]) => ({ ...config, label }));
}

export function hasNotionConnection(guildId: string, userId: string): boolean {
  return getUserNotionConfigs(guildId, userId).length > 0;
}

/**
 * Fetch a user's tasks for a range. When the user has connected Notion,
 * Notion replaces Google Calendar as the task source.
 */
export async function getUserCalendarEvents(
  guildId: string,
  userId: string,
  start: Date,
  end: Date
): Promise<CalendarEvent[]> {
  const notionConfigs = getUserNotionConfigs(guildId, userId);
  if (notionConfigs.length > 0) {
    const timezone = await getUserTimeZone(userId, guildId);
    const events: CalendarEvent[] = [];
    for (const config of notionConfigs) {
      try {
        const notionEvents = await getNotionEvents(config, start, end, timezone);
        events.push(...notionEvents);
      } catch (error) {
        console.error(`Error loading Notion database ${config.label}:`, error);
      }
    }
    return events.filter((event, index, list) => list.findIndex(e => e.id === event.id) === index);
  }

  const calendars = Object.entries(loadConfig().guilds[guildId]?.googleCalendar ?? {})
    .filter(([, config]) => config.userId === userId)
    .map(([, config]) => config);
  const byId = new Map<string, CalendarEvent>();
  for (const calendar of calendars) {
    try {
      const events = await getCalendarEvents(calendar.calendarId, start, end);
      for (const event of events) {
        byId.set(event.id, { ...event, userId });
      }
    } catch (error) {
      console.error(`Error loading calendar ${calendar.calendarId}:`, error);
    }
  }
  return Array.from(byId.values());
}

export async function getUserTasks(
  guildId: string,
  userId: string,
  start: Date,
  end: Date
): Promise<TrackedTask[]> {
  const tasks: TrackedTask[] = [];
  const notionConfigs = getUserNotionConfigs(guildId, userId);

  if (notionConfigs.length > 0) {
    const timezone = await getUserTimeZone(userId, guildId);
    for (const config of notionConfigs) {
      try {
        const events = await getNotionEvents(config, start, end, timezone);
        tasks.push(
          ...events.map(event => ({
            id: event.id,
            name: event.summary,
            start: event.start,
            end: event.end,
            calendarLabel: config.label,
          }))
        );
      } catch (error) {
        console.error(`Error loading Notion database ${config.label}:`, error);
      }
    }
  } else {
    for (const [label, config] of Object.entries(loadConfig().guilds[guildId]?.googleCalendar ?? {})) {
      if (config.userId !== userId) continue;
      try {
        const events = await getCalendarEvents(config.calendarId, start, end);
        tasks.push(
          ...events.map(event => ({
            id: event.id,
            name: event.summary,
            start: event.start,
            end: event.end,
            calendarLabel: label,
          }))
        );
      } catch (error) {
        console.error(`Error loading calendar ${label}:`, error);
      }
    }
  }

  return tasks
    .filter((task, index, list) => list.findIndex(item => item.id === task.id) === index)
    .sort((a, b) => a.start.getTime() - b.start.getTime());
}
