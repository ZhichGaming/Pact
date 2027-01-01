import { Client, EmbedBuilder, AttachmentBuilder } from 'discord.js';
import { sendNotification } from './notificationService';
import { sendNextDayPrioritizationPrompt } from './prebuiltHabitService';
import { getDb } from '../database/db';
import { dbAll, dbGet, dbRun } from '../database/helpers';
import { isLateForTaskGroup } from '../utils/lateDetection';
import { getUserStatsData } from './statsService';
import { getUserTasks } from './taskService';
import { renderWeeklyTrackingChart } from './chartService';
import {
  formatDateInTimeZone,
  formatTimeInTimeZone,
  getDateKeyInTimeZone,
  getDayBoundsInTimeZone,
  getMinutesOfDayInTimeZone,
  normalizeHHMM,
  resolveTimeZone,
} from '../utils/timezone';

const lastSentSummaryDate = new Map<string, string>(); // `${guildId}:${userId}` -> local YYYY-MM-DD
let summaryCheckRunning = false;

/**
 * Start daily summary scheduler - checks every minute
 */
export function startDailySummaryScheduler(client: Client): void {
  const runCheck = () => {
    checkAndSendSummaries(client).catch(error => {
      console.error('Error in daily summary scheduler:', error);
    });
  };
  const initial = setTimeout(runCheck, 5_000);
  if (typeof initial.unref === 'function') initial.unref();
  const interval = setInterval(runCheck, 60 * 1000);
  if (typeof interval.unref === 'function') interval.unref();

  console.log('📊 Daily summary scheduler started');
}

/**
 * Check if any users need summaries sent at this time
 */
async function checkAndSendSummaries(client: Client): Promise<void> {
  if (summaryCheckRunning) return;
  summaryCheckRunning = true;

  try {
    const db = getDb();
    const users = await dbAll<any>(
      db,
      'SELECT * FROM user_settings WHERE daily_summary_time IS NOT NULL'
    );
    const now = new Date();

    for (const user of users) {
      try {
        const scheduledTime = normalizeHHMM(user.daily_summary_time);
        if (!scheduledTime) {
          console.warn(`Invalid daily_summary_time for user ${user.user_id}: ${user.daily_summary_time}`);
          continue;
        }

        const timezone = resolveTimeZone(user.timezone);
        const currentMinutes = getMinutesOfDayInTimeZone(now, timezone);
        const [schedH, schedM] = scheduledTime.split(':').map(Number);
        const scheduledMinutes = schedH * 60 + schedM;

        // Grace window of 5 minutes: setInterval drift or a busy event loop
        // must not cause a user's entire daily summary to be skipped.
        if (currentMinutes < scheduledMinutes || currentMinutes - scheduledMinutes > 5) continue;

        const dateKey = getDateKeyInTimeZone(now, timezone);
        const dedupeKey = `${user.guild_id}:${user.user_id}`;
        if (lastSentSummaryDate.get(dedupeKey) === dateKey || user.last_summary_date === dateKey) {
          // Already sent today (protects against duplicate ticks / restarts)
          continue;
        }

        const sent = await sendDailySummary(client, user, { now });
        if (sent) {
          lastSentSummaryDate.set(dedupeKey, dateKey);
          await dbRun(
            db,
            'UPDATE user_settings SET last_summary_date = ?, updated_at = datetime(\'now\') WHERE user_id = ?',
            [dateKey, user.user_id]
          ).catch(err => console.error(`Failed to record summary sent date for ${user.user_id}:`, err));
        }
      } catch (error) {
        console.error(`Error checking summary time for user ${user.user_id}:`, error);
      }
    }
  } catch (error) {
    console.error('Error in daily summary scheduler:', error);
  } finally {
    summaryCheckRunning = false;
  }
}

function getSessionDurationMinutes(session: any, now: Date): number {
  if (typeof session.duration_minutes === 'number') return session.duration_minutes;
  if (session.leave_time) {
    return Math.max(0, Math.floor((new Date(session.leave_time).getTime() - new Date(session.join_time).getTime()) / 60000));
  }
  return Math.max(0, Math.floor((now.getTime() - new Date(session.join_time).getTime()) / 60000));
}

/**
 * Build the daily summary embed for a user.
 */
export async function buildDailySummaryEmbed(
  userSettings: any,
  options: { now?: Date; debug?: boolean } = {}
): Promise<EmbedBuilder> {
  const db = getDb();
  const userId = userSettings.user_id;
  const guildId = userSettings.guild_id;
  const timezone = resolveTimeZone(userSettings.timezone);
  const now = options.now ?? new Date();
  const { start: startOfDay, end: endOfDay } = getDayBoundsInTimeZone(now, timezone);

  const sessions = await dbAll<any>(
    db,
    `SELECT * FROM sessions
     WHERE user_id = ?
       AND datetime(join_time) >= datetime(?)
       AND datetime(join_time) < datetime(?)
     ORDER BY join_time ASC`,
    [userId, startOfDay.toISOString(), endOfDay.toISOString()]
  );

  const breaks = await dbAll<any>(
    db,
    `SELECT * FROM breaks
     WHERE user_id = ?
       AND datetime(start_time) >= datetime(?)
       AND datetime(start_time) < datetime(?)`,
    [userId, startOfDay.toISOString(), endOfDay.toISOString()]
  );

  const totalFocusMinutes = sessions.reduce((sum, s) => sum + getSessionDurationMinutes(s, now), 0);
  const totalBreakMinutes = breaks.reduce((sum, b) => sum + (b.break_duration_minutes || 0), 0);
  const alertRow = await dbGet<{ count: number }>(
    db,
    `SELECT COUNT(*) as count FROM accountability_alerts
     WHERE user_id = ?
       AND datetime(sent_at) >= datetime(?)
       AND datetime(sent_at) < datetime(?)`,
    [userId, startOfDay.toISOString(), endOfDay.toISOString()]
  );
  const alertCount = Number(alertRow?.count || 0);

  let completedTasks: any[] = [];
  let unfinishedTasks: any[] = [];
  let missedTasks: any[] = [];

  const allCalendarEvents = guildId
    ? await getUserTasks(guildId, userId, startOfDay, endOfDay).catch(error => {
        console.error('Error fetching tasks for summary:', error);
        return [];
      })
    : [];

  // Group events by title (recurring/multiple instances of the same task)
  const tasksByTitle = new Map<string, any[]>();
  for (const event of allCalendarEvents) {
    const task = { id: event.id, summary: event.name, start: event.start };
    if (!tasksByTitle.has(event.name)) tasksByTitle.set(event.name, []);
    tasksByTitle.get(event.name)!.push(task);
  }

  for (const [title, events] of tasksByTitle.entries()) {
    const taskSessions = sessions.filter(s => events.some(e => e.id === s.task_id));

    if (taskSessions.length === 0) {
      const pastEvents = events.filter(e => new Date(e.start) < now);
      if (pastEvents.length > 0) {
        missedTasks.push({ summary: title, start: pastEvents[0].start });
      }
    } else {
      const totalDuration = taskSessions.reduce((sum, s) => sum + getSessionDurationMinutes(s, now), 0);
      const anyCompleted = taskSessions.some(s => s.completion_type === 'finished');
      const isLate = isLateForTaskGroup(taskSessions, events, now);
      const taskInfo = {
        summary: title.length > 20 ? title.substring(0, 17) + '...' : title,
        duration: totalDuration,
        isLate,
      };
      if (anyCompleted) completedTasks.push(taskInfo);
      else unfinishedTasks.push(taskInfo);
    }
  }

  const dateLabel = formatDateInTimeZone(now, timezone, {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(options.debug ? '📊 Daily Focus Summary (DEBUG)' : '📊 Daily Focus Summary')
    .setDescription(
      (options.debug
        ? `Debug summary for <@${userId}> — ${dateLabel} (${timezone})`
        : `Here's your productivity summary for ${dateLabel} (${timezone})`) +
      (sessions.length === 0 ? '\n\nNo focus sessions recorded today. Start one tomorrow!' : '')
    )
    .addFields(
      { name: '⏱️ Total Focus Time', value: formatDurationLabel(totalFocusMinutes), inline: true },
      { name: '☕ Total Break Time', value: formatDurationLabel(totalBreakMinutes), inline: true },
      { name: '📈 Sessions', value: sessions.length.toString(), inline: true },
      { name: '⚠️ Accountability Alerts', value: alertCount.toString(), inline: true }
    )
    .setTimestamp(now);

  if (completedTasks.length > 0) {
    const taskList = completedTasks
      .slice(0, 5)
      .map(t => `✅ ${t.summary} (${t.duration}m${t.isLate ? ', Late ⚠️' : ''})`)
      .join('\n');
    embed.addFields({ name: `Completed Tasks (${completedTasks.length})`, value: taskList, inline: false });
  }

  if (unfinishedTasks.length > 0) {
    const taskList = unfinishedTasks
      .slice(0, 5)
      .map(t => `⏹️ ${t.summary} (${t.duration}m${t.isLate ? ', Late ⚠️' : ''})`)
      .join('\n');
    embed.addFields({ name: `Unfinished Tasks (${unfinishedTasks.length})`, value: taskList, inline: false });
  }

  if (missedTasks.length > 0) {
    const taskList = missedTasks
      .slice(0, 5)
      .map(t => `❌ ${t.summary}`)
      .join('\n');
    embed.addFields({
      name: `Completely Missed (${missedTasks.length})`,
      value: taskList + (missedTasks.length > 5 ? '\n...' : ''),
      inline: false,
    });
  }

  const calendarChanges = await dbAll<any>(
    db,
    `SELECT change_group_id, event_title, change_type, old_value, new_value, detected_at, justification
     FROM calendar_changes
     WHERE user_id = ? AND guild_id = ?
       AND datetime(detected_at) >= datetime(?)
       AND datetime(detected_at) < datetime(?)
     ORDER BY detected_at ASC`,
    [userId, guildId, startOfDay.toISOString(), endOfDay.toISOString()]
  );

  if (calendarChanges.length > 0) {
    const changeGroups = new Map<string, any[]>();
    for (const change of calendarChanges) {
      const groupId = change.change_group_id;
      if (!changeGroups.has(groupId)) changeGroups.set(groupId, []);
      changeGroups.get(groupId)!.push(change);
    }

    const changesList: string[] = [];
    for (const [, changes] of changeGroups.entries()) {
      const time = formatTimeInTimeZone(changes[0].detected_at, timezone);
      const justification = changes[0].justification;

      const changeDescriptions = changes.map(c => {
        switch (c.change_type) {
          case 'created':
            return `• **Added:** "${c.event_title}"`;
          case 'deleted':
            return `• **Removed:** "${c.event_title}"`;
          case 'title_changed':
            return `• **Renamed:** "${c.old_value}" → "${c.new_value}"`;
          case 'time_changed': {
            const oldT = formatTimeInTimeZone(c.old_value, timezone);
            const newT = formatTimeInTimeZone(c.new_value, timezone);
            return `• **Rescheduled:** "${c.event_title}" from ${oldT} to ${newT}`;
          }
          default:
            return `• **Modified:** "${c.event_title}"`;
        }
      }).join('\n');

      let entry = `**⏰ ${time}**\n${changeDescriptions}`;
      entry += justification
        ? `\n> 💬 *${justification}*`
        : `\n> ⚠️ *No justification provided*`;
      changesList.push(entry);
    }

    const changesText = changesList.slice(0, 3).join('\n\n');
    embed.addFields({
      name: `📅 Calendar Changes Today (${changeGroups.size} change group${changeGroups.size > 1 ? 's' : ''})`,
      value: changesText + (changeGroups.size > 3 ? `\n\n_...and ${changeGroups.size - 3} more change group(s)_` : ''),
      inline: false,
    });
  }

  return embed;
}

function formatDurationLabel(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;
}

/**
 * Build the complete daily summary message: page 1 (daily summary) and
 * page 2 (weekly tracking bar chart, each bar is a day).
 */
export async function buildDailySummaryMessage(
  userSettings: any,
  options: { now?: Date; debug?: boolean } = {}
): Promise<{ embeds: EmbedBuilder[]; files: AttachmentBuilder[] }> {
  const summaryEmbed = await buildDailySummaryEmbed(userSettings, options);
  summaryEmbed.setFooter({ text: 'Page 1 / 2 • Daily Focus Summary' });

  let weeklyEmbed: EmbedBuilder;
  const files: AttachmentBuilder[] = [];

  try {
    const stats = await getUserStatsData(userSettings.user_id, userSettings.guild_id);
    const weeklyEntries = stats.dailySeries.slice(-7);
    const weeklyBuffer = renderWeeklyTrackingChart(weeklyEntries);
    const filename = 'summary-weekly-tracking.png';
    files.push(new AttachmentBuilder(weeklyBuffer, { name: filename }));

    weeklyEmbed = new EmbedBuilder()
      .setColor(0x57f287)
      .setTitle(options.debug ? '📈 Weekly Tracking (DEBUG)' : '📈 Weekly Tracking')
      .setDescription(`Focus minutes per day — last 7 days (${stats.timezone}).`)
      .setImage(`attachment://${filename}`)
      .setFooter({ text: 'Page 2 / 2 • Weekly Tracking' });
  } catch (error) {
    console.error('Error building weekly tracking chart for daily summary:', error);
    weeklyEmbed = new EmbedBuilder()
      .setColor(0x57f287)
      .setTitle('📈 Weekly Tracking')
      .setDescription('Could not render the weekly tracking chart.')
      .setFooter({ text: 'Page 2 / 2 • Weekly Tracking' });
  }

  return { embeds: [summaryEmbed, weeklyEmbed], files };
}

export interface SummaryPlacePayload {
  content?: string;
  embeds?: EmbedBuilder[];
  files?: AttachmentBuilder[];
  components?: any[];
}

/**
 * Deliver a message to the same place as daily summaries: DM when enabled,
 * otherwise the configured personal/summary channel or thread.
 */
export async function sendToSummaryPlace(
  client: Client,
  userSettings: any,
  payload: SummaryPlacePayload,
  channelContent?: string
): Promise<boolean> {
  const { sent } = await sendNotification(
    client,
    userSettings.guild_id,
    userSettings.user_id,
    'daily_summary',
    {
      ...(channelContent ? { content: channelContent } : {}),
      ...payload,
    }
  );
  return sent;
}

/**
 * Generate and send daily summary for a user (two embed pages + weekly chart)
 */
export async function sendDailySummary(
  client: Client,
  userSettings: any,
  options: { now?: Date; debug?: boolean } = {}
): Promise<boolean> {
  try {
    const message = await buildDailySummaryMessage(userSettings, options);
    const sent = await sendToSummaryPlace(
      client,
      userSettings,
      { embeds: message.embeds, files: message.files },
      `<@${userSettings.user_id}>`
    );
    if (sent) {
      console.log(`📊 Sent daily summary to ${userSettings.user_id}`);
      await sendNextDayPrioritizationPrompt(client, userSettings, options.now ?? new Date());
    }
    return sent;
  } catch (error) {
    console.error('Error sending daily summary:', error);
    return false;
  }
}
