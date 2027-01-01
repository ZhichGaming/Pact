import { Client, TextChannel } from 'discord.js';
import { getCalendarClient } from './googleAuth';
import { CalendarEvent } from '../types/calendar';
import { getDb } from '../database/db';
import { dbGet, dbRun } from '../database/helpers';
import { randomUUID } from 'crypto';
import { logError } from '../utils/errorLogger';
import { isFeatureEnabled } from '../utils/featureFlags';
import { loadConfig } from '../utils/config';
import { getNotionEvents } from './notionService';
import { sendNotification } from './notificationService';
import {
  formatTimeInTimeZone,
  getDateKeyInTimeZone,
  getDayBoundsInTimeZone,
  getUserTimeZone,
} from '../utils/timezone';

const CHECK_INTERVAL = 60 * 1000; // Check every minute
const REMINDER_DELAY = 3; // Minutes after task start to send reminder
const activeReminders = new Map<string, { timeout: NodeJS.Timeout; eventTime: number }>();
const eventCache = new Map<string, { date: string; events: Map<string, any> }>(); // guildId-userId -> { date, events }
const authErrorsNotified = new Set<string>(); // Track calendars with auth errors already notified
let calendarCheckRunning = false;

function isPlaceholderCalendarId(value?: string | null): boolean {
  if (!value) return true;

  const normalized = value.trim().toLowerCase();
  return normalized === ''
    || normalized.includes('example')
    || normalized.includes('placeholder')
    || normalized.includes('voice_channel_id')
    || normalized.includes('discord_user_id')
    || normalized.includes('user1_')
    || normalized.includes('calendar_id');
}

function shouldSkipCalendarConfig(guildConfig: any, calendarConfig: any): boolean {
  if (!calendarConfig) {
    return false;
  }

  return !guildConfig?.voiceChannelId
    || isPlaceholderCalendarId(guildConfig.voiceChannelId)
    || !calendarConfig?.calendarId
    || isPlaceholderCalendarId(calendarConfig.calendarId)
    || !calendarConfig?.userId
    || isPlaceholderCalendarId(calendarConfig.userId);
}

// Removed notifyAdmin function - now using centralized errorLogger

async function fetchGoogleEvents(
  calendarId: string,
  start: Date,
  end: Date
): Promise<CalendarEvent[]> {
  const calendar = await getCalendarClient();
  const response = await calendar.events.list({
    calendarId,
    timeMin: start.toISOString(),
    timeMax: end.toISOString(),
    singleEvents: true,
    orderBy: 'startTime',
  });

  return (response.data.items || [])
    .filter((event: any) => event.id && event.start?.dateTime && event.end?.dateTime)
    .map((event: any) => ({
      id: event.id,
      summary: event.summary || 'Untitled Event',
      description: event.description || undefined,
      start: new Date(event.start.dateTime),
      end: new Date(event.end.dateTime),
      userId: '',
    }));
}

/**
 * Fetch upcoming events from a specific calendar (today in the user's timezone)
 */
async function fetchCalendarEvents(
  calendarId: string,
  userId: string,
  guildId: string,
  timeZone?: string
): Promise<CalendarEvent[]> {
  if (isPlaceholderCalendarId(calendarId)) {
    return [];
  }

  try {
    const timezone = timeZone || await getUserTimeZone(userId, guildId);
    const { start, end } = getDayBoundsInTimeZone(new Date(), timezone);
    return await fetchGoogleEvents(calendarId, start, end);
  } catch (error: any) {
    // Only notify about auth errors once per calendar
    if (!authErrorsNotified.has(calendarId)) {
      authErrorsNotified.add(calendarId);

      if (error?.response?.data?.error === 'invalid_grant') {
        const errorMsg = `Google Calendar authentication failed for ${calendarId}: Token expired or revoked. Please re-authenticate using 'npm run setup:calendar'`;
        await logError(errorMsg, 'Calendar Authentication', true);
      } else if (error?.code === 404) {
        const errorMsg = `Calendar not found: ${calendarId}. It may have been deleted.`;
        await logError(errorMsg, 'Calendar Not Found', true);
      } else if (error?.code === 'ENOTFOUND' || error?.code === 'ETIMEDOUT') {
        const errorMsg = `Network error while fetching calendar ${calendarId}. Check internet connection.`;
        await logError(errorMsg, 'Calendar Network Error', true);
      } else {
        const errorMsg = `Error fetching calendar events for ${calendarId}: ${error?.message || 'Unknown error'}`;
        await logError(error, 'Calendar Fetch Error', true);
      }
    }
    return [];
  }
}

/**
 * Detect changes in calendar events
 * Excludes "created" events (new tasks don't require justification)
 */
function detectEventChanges(
  guildId: string,
  userId: string,
  oldEvents: Map<string, any>,
  newEvents: CalendarEvent[],
  timeZone: string,
  todayDateKey: string
): Array<{ eventId: string; eventTitle: string; changeType: string; oldValue: string; newValue: string }> {
  const changes: Array<{ eventId: string; eventTitle: string; changeType: string; oldValue: string; newValue: string }> = [];
  const newEventsMap = new Map(newEvents.map(e => [e.id, e]));

  // Check for deleted events
  for (const [eventId, oldEvent] of oldEvents.entries()) {
    if (getDateKeyInTimeZone(new Date(oldEvent.start), timeZone) !== todayDateKey) {
      // Skip events not from today (in the user's timezone)
      continue;
    }

    if (!newEventsMap.has(eventId)) {
      changes.push({
        eventId,
        eventTitle: oldEvent.summary,
        changeType: 'deleted',
        oldValue: JSON.stringify({ summary: oldEvent.summary, start: oldEvent.start, end: oldEvent.end }),
        newValue: '',
      });
    }
  }

  // Check for new and modified events
  for (const newEvent of newEvents) {
    const oldEvent = oldEvents.get(newEvent.id);

    if (!oldEvent) {
      // New event - don't ask for justification for created tasks
      // This is intentional task creation, not a modification
      // Skip logging as a "change" that needs justification
      continue;
    } else {
      // Check for modifications
      if (oldEvent.summary !== newEvent.summary) {
        changes.push({
          eventId: newEvent.id,
          eventTitle: newEvent.summary,
          changeType: 'title_changed',
          oldValue: oldEvent.summary,
          newValue: newEvent.summary,
        });
      }

      const oldStart = new Date(oldEvent.start).getTime();
      const newStart = new Date(newEvent.start).getTime();
      if (oldStart !== newStart) {
        changes.push({
          eventId: newEvent.id,
          eventTitle: newEvent.summary,
          changeType: 'time_changed',
          oldValue: new Date(oldEvent.start).toISOString(),
          newValue: new Date(newEvent.start).toISOString(),
        });
      }
    }
  }

  return changes;
}

/**
 * Log calendar changes to database
 */
async function logCalendarChanges(
  guildId: string,
  userId: string,
  changes: Array<{ eventId: string; eventTitle: string; changeType: string; oldValue: string; newValue: string }>
): Promise<string> {
  if (changes.length === 0) return '';

  const db = getDb();
  const changeGroupId = randomUUID();
  const detectedAt = new Date().toISOString();

  for (const change of changes) {
    await new Promise<void>((resolve, reject) => {
      db.run(
        `INSERT INTO calendar_changes 
         (user_id, guild_id, event_id, event_title, change_type, old_value, new_value, detected_at, change_group_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [userId, guildId, change.eventId, change.eventTitle, change.changeType, change.oldValue, change.newValue, detectedAt, changeGroupId],
        (err) => {
          if (err) reject(err);
          else resolve();
        }
      );
    });
  }

  console.log(`📝 Logged ${changes.length} calendar change(s) for user ${userId} (group: ${changeGroupId})`);
  
  return changeGroupId;
}

/**
 * Send justification request ping
 */
async function sendJustificationRequest(
  client: Client,
  guildId: string,
  userId: string,
  changeGroupId: string,
  changes: Array<{ eventId: string; eventTitle: string; changeType: string; oldValue: string; newValue: string }>
): Promise<void> {
  try {
    if (!(await isFeatureEnabled(userId, 'calendarJustificationsEnabled'))) {
      console.log(`⏭️ Skipped justification request for ${userId} in guild ${guildId} because calendar justifications are disabled.`);
      return;
    }

    const db = getDb();
    const timezone = await getUserTimeZone(userId, guildId);

    // Build change description
    const changeDesc = changes.map(c => {
      switch (c.changeType) {
        case 'created': return `➕ Created: ${c.eventTitle}`;
        case 'deleted': return `➖ Deleted: ${c.eventTitle}`;
        case 'title_changed': return `✏️ Renamed: ${c.oldValue} → ${c.newValue}`;
        case 'time_changed':
          const oldT = formatTimeInTimeZone(c.oldValue, timezone);
          const newT = formatTimeInTimeZone(c.newValue, timezone);
          return `🕐 ${c.eventTitle}: ${oldT} → ${newT}`;
        default: return `• ${c.eventTitle}`;
      }
    }).slice(0, 3).join('\n');

    const sendContent = `⚠️ <@${userId}> Calendar change detected!\n\n${changeDesc}${changes.length > 3 ? `\n_...and ${changes.length - 3} more_` : ''}\n\n📝 Please use \`/justify\` to explain why these changes were made.`;
    const { sent, message } = await sendNotification(client, guildId, userId, 'calendar', sendContent);
    if (!sent || !message) return;

    // Store message ID for later editing
    await dbRun(
      db,
      'UPDATE calendar_changes SET justification_message_id = ? WHERE change_group_id = ?',
      [message.id, changeGroupId]
    );

    console.log(`📨 Sent justification request to ${userId} for ${changes.length} change(s)`);
  } catch (error) {
    console.error('Error sending justification request:', error);
  }
}

/**
 * Check if user is in the designated voice channel
 */
async function isUserInVoiceChannel(client: Client, guildId: string, userId: string, channelId: string): Promise<boolean> {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return false;

  let member = guild.members.cache.get(userId);
  if (!member) {
    try {
      member = await guild.members.fetch(userId);
    } catch {
      return false;
    }
  }

  return member?.voice.channelId === channelId;
}

/**
 * Send reminder to user
 */
async function sendReminder(
  client: Client,
  guildId: string,
  userId: string,
  event: CalendarEvent
): Promise<void> {
  try {
    const config = loadConfig();
    const guildConfig = config.guilds[guildId];
    if (!guildConfig || !guildConfig.voiceChannelId) return;

    const reminderDelayMinutes = config.reminderDelayMinutes ?? REMINDER_DELAY;
    const reminderText = `⚠️ <@${userId}> Reminder: Your task "${event.summary}" started ${reminderDelayMinutes} minutes ago! Please join <#${guildConfig.voiceChannelId}> to track your focus time.`;

    const { sent } = await sendNotification(client, guildId, userId, 'calendar', reminderText);
    if (!sent) {
      console.warn(`No suitable notification destination found for user ${userId} in guild ${guildId}`);
      return;
    }
    console.log(`📨 Sent reminder to ${userId} for event: ${event.summary}`);
  } catch (error) {
    console.error('Error sending reminder:', error);
  }
}

/**
 * Schedule a reminder for an event
 */
function scheduleReminder(
  client: Client,
  guildId: string,
  userId: string,
  event: CalendarEvent,
  voiceChannelId: string,
  reminderDelayMinutes: number
): void {
  const reminderKey = `${guildId}-${userId}-${event.id}`;
  const eventTime = new Date(event.start).getTime();
  
  // Check if reminder is already scheduled with the same time
  const existing = activeReminders.get(reminderKey);
  if (existing && existing.eventTime === eventTime) {
    // Already scheduled for the same time, don't reschedule
    return;
  }
  
  // Event time changed or not scheduled yet - cancel old reminder if exists
  if (existing) {
    clearTimeout(existing.timeout);
    activeReminders.delete(reminderKey);
    console.log(`🔄 Rescheduling reminder for ${userId} - "${event.summary}"`);
  }

  const reminderTime = new Date(event.start);
  reminderTime.setMinutes(reminderTime.getMinutes() + reminderDelayMinutes);
  
  const now = new Date();
  const delay = reminderTime.getTime() - now.getTime();

  // Only schedule if in the future
  if (delay > 0) {
    const timeout = setTimeout(async () => {
      if (!(await isFeatureEnabled(userId, 'voiceReminderEnabled'))) {
        console.log(`⏭️ Skipped reminder for ${userId} - voice reminder disabled.`);
        activeReminders.delete(reminderKey);
        return;
      }

      // Check if user is already in voice channel - don't send reminder if they are
      if (!(await isUserInVoiceChannel(client, guildId, userId, voiceChannelId))) {
        await sendReminder(client, guildId, userId, event);
      } else {
        console.log(`⏭️  Skipped reminder for ${userId} - already in voice channel`);
      }
      activeReminders.delete(reminderKey);
    }, delay);

    activeReminders.set(reminderKey, { timeout, eventTime });
    console.log(`⏰ Scheduled reminder for ${userId} - "${event.summary}" at ${reminderTime.toLocaleString()}`);
  }
}

/**
 * Check all calendars for upcoming events
 */
async function checkCalendars(client: Client): Promise<void> {
  if (calendarCheckRunning) return;
  calendarCheckRunning = true;

  try {
  const config = loadConfig();
  const reminderDelayMinutes = config.reminderDelayMinutes ?? REMINDER_DELAY;

  for (const [guildId, guildConfig] of Object.entries(config.guilds)) {
    const notionUsers = new Set(
      Object.values(guildConfig.notionCalendar ?? {})
        .map(cal => cal.userId)
        .filter(Boolean)
    );

    for (const [, calendarConfig] of Object.entries(guildConfig.googleCalendar ?? {})) {
      if (shouldSkipCalendarConfig(guildConfig, calendarConfig) || notionUsers.has(calendarConfig.userId)) {
        continue;
      }

      try {
        const timezone = await getUserTimeZone(calendarConfig.userId, guildId);
        const events = await fetchCalendarEvents(calendarConfig.calendarId, calendarConfig.userId, guildId, timezone);
        // Cache per calendar so users with multiple calendars don't get false
        // "deleted" or "changed" events from comparing different calendars.
        const cacheKey = `${guildId}-${calendarConfig.userId}-${calendarConfig.calendarId}`;
        const today = getDateKeyInTimeZone(new Date(), timezone); // user's local YYYY-MM-DD
        
        // Get cached data
        const cachedData = eventCache.get(cacheKey);
        const newlyDetectedEvents = !cachedData
          ? events
          : events.filter(event => !cachedData.events.has(event.id));

        if (newlyDetectedEvents.length > 0) {
          console.log(`🆕 Detected ${newlyDetectedEvents.length} new calendar event(s) for ${calendarConfig.userId}: ${newlyDetectedEvents.map(event => event.summary).join(', ')}`);
        }
        
        // Check if this is a day transition (prevents false positives at midnight)
        if (cachedData && cachedData.date !== today) {
          // Date changed - clear old cache without comparing
          console.log(`📅 Date changed from ${cachedData.date} to ${today} for ${calendarConfig.userId} - skipping comparison`);
        } else if (!cachedData) {
          // First time fetching for this user
          console.log(`🆕 First fetch for ${calendarConfig.userId} - initializing cache`);
        } else if (cachedData.date === today && cachedData.events.size > 0) {
          // Same day comparison - check for actual changes
          const changes = detectEventChanges(guildId, calendarConfig.userId, cachedData.events, events, timezone, today);
          if (changes.length > 0) {
            console.log(`📝 Detected ${changes.length} change(s) for ${calendarConfig.userId}: ${changes.map(c => c.changeType).join(', ')}`);
            
            // Cancel reminders for changed/deleted events
            for (const change of changes) {
              if (change.changeType === 'time_changed' || change.changeType === 'deleted') {
                const reminderKey = `${guildId}-${calendarConfig.userId}-${change.eventId}`;
                const existing = activeReminders.get(reminderKey);
                if (existing) {
                  clearTimeout(existing.timeout);
                  activeReminders.delete(reminderKey);
                  console.log(`🔕 Cancelled old reminder for ${change.eventTitle} (${change.changeType})`);
                }
              }
            }
            
            const changeGroupId = await logCalendarChanges(guildId, calendarConfig.userId, changes);
            if (await isFeatureEnabled(calendarConfig.userId, 'calendarJustificationsEnabled')) {
              await sendJustificationRequest(client, guildId, calendarConfig.userId, changeGroupId, changes);
            } else {
              console.log(`⏭️ Skipped justification request for ${calendarConfig.userId} because calendar justifications are disabled.`);
            }
          }
        }

        // Update cache with today's date
        const newCache = new Map(events.map(e => [e.id, { summary: e.summary, start: e.start, end: e.end }]));
        eventCache.set(cacheKey, { date: today, events: newCache });
        
        for (const event of events) {
          event.userId = calendarConfig.userId;
          if (guildConfig.voiceChannelId) {
            scheduleReminder(client, guildId, calendarConfig.userId, event, guildConfig.voiceChannelId, reminderDelayMinutes);
          }
        }
      } catch (error: any) {
        // Already logged in fetchCalendarEvents, just continue
        continue;
      }
    }

    if (!guildConfig.voiceChannelId) continue;
    for (const [, notionConfig] of Object.entries(guildConfig.notionCalendar ?? {})) {
      if (!notionConfig.databaseId || !notionConfig.userId) continue;
      try {
        const timezone = await getUserTimeZone(notionConfig.userId, guildId);
        const { start, end } = getDayBoundsInTimeZone(new Date(), timezone);
        const events = await getNotionEvents(notionConfig, start, end, timezone);
        const cacheKey = `${guildId}-${notionConfig.userId}-notion-${notionConfig.databaseId}`;
        const today = getDateKeyInTimeZone(new Date(), timezone);
        eventCache.set(cacheKey, {
          date: today,
          events: new Map(events.map(e => [e.id, { summary: e.summary, start: e.start, end: e.end }])),
        });
        for (const event of events) {
          event.userId = notionConfig.userId;
          scheduleReminder(client, guildId, notionConfig.userId, event, guildConfig.voiceChannelId, reminderDelayMinutes);
        }
      } catch (error) {
        console.error(`Error checking Notion calendar for user ${notionConfig.userId}:`, error);
      }
    }
  }
  } finally {
    calendarCheckRunning = false;
  }
}

/**
 * Start monitoring calendars
 */
export function startCalendarMonitoring(client: Client): void {
  console.log('📅 Calendar monitoring service started');

  const runCheck = () => {
    checkCalendars(client).catch(err => {
      console.error('Error checking calendars:', err);
    });
  };

  // Initial check
  checkCalendars(client).catch(err => {
    console.error('Error in initial calendar check:', err);
    console.log('ℹ️  Calendar monitoring will continue. Make sure credentials.json and token.json are set up.');
  });

  // Check every minute
  const interval = setInterval(runCheck, CHECK_INTERVAL);
  if (typeof interval.unref === 'function') interval.unref();
}

/**
 * Get calendar events for a date range
 */
export async function getCalendarEvents(
  calendarId: string,
  startDate: Date,
  endDate: Date
): Promise<CalendarEvent[]> {
  if (isPlaceholderCalendarId(calendarId)) {
    return [];
  }

  try {
    return await fetchGoogleEvents(calendarId, startDate, endDate);
  } catch (error) {
    console.error(`Error fetching calendar events:`, error);
    return [];
  }
}
