import { ButtonInteraction, Client, EmbedBuilder, MessageFlags } from 'discord.js';
import { getDb } from '../database/db';
import { dbAll, dbGet, dbRun } from '../database/helpers';
import { getUserTasks } from './taskService';
import { getActiveHabits, getTodayCompletion, isHabitSystemEnabled } from './customHabitService';
import {
  formatTimeInTimeZone,
  getDayBoundsInTimeZone,
  getMinutesOfDayInTimeZone,
  getUserTimeZone,
  normalizeHHMM,
} from '../utils/timezone';

export const LOCKDOWN_COMPLETION_THRESHOLD = 100;
export const LOCKDOWN_START_GRACE_MINUTES = 1;

const CALENDAR_CACHE_TTL_MS = 5 * 60 * 1000;
const eventCache = new Map<string, { fetchedAt: number; events: any[] }>();
let accountabilityCheckRunning = false;

export interface AccountabilitySettings {
  userId: string;
  guildId: string;
  enabled: boolean;
  completionThreshold: number;
  startGraceMinutes: number;
  dailyCheckTime: string;
  notStartedEnabled: boolean;
  completionRateEnabled: boolean;
  habitMissedEnabled: boolean;
  lockdownUntil: string | null;
  lockdownStartedAt: string | null;
}

function toBool(value: any, fallback: boolean): boolean {
  if (value === null || value === undefined) return fallback;
  return Number(value) !== 0;
}

export function resolveAccountabilitySettings(row: any): AccountabilitySettings {
  return {
    userId: row.user_id,
    guildId: row.guild_id,
    enabled: toBool(row.enabled, true),
    completionThreshold:
      Number.isFinite(Number(row.completion_threshold)) ? Number(row.completion_threshold) : 80,
    startGraceMinutes:
      Number.isFinite(Number(row.start_grace_minutes)) ? Number(row.start_grace_minutes) : 15,
    dailyCheckTime: normalizeHHMM(row.daily_check_time) ?? '20:00',
    notStartedEnabled: toBool(row.not_started_enabled, true),
    completionRateEnabled: toBool(row.completion_rate_enabled, true),
    habitMissedEnabled: toBool(row.habit_missed_enabled, false),
    lockdownUntil: row.lockdown_until ?? null,
    lockdownStartedAt: row.lockdown_started_at ?? null,
  };
}

export async function ensureAccountabilitySettings(
  userId: string,
  guildId: string
): Promise<AccountabilitySettings> {
  const db = getDb();
  await dbRun(
    db,
    `INSERT OR IGNORE INTO accountability_settings (user_id, guild_id) VALUES (?, ?)`,
    [userId, guildId]
  );
  const row = await dbGet<any>(
    db,
    'SELECT * FROM accountability_settings WHERE user_id = ? AND guild_id = ?',
    [userId, guildId]
  );
  return resolveAccountabilitySettings(row ?? { user_id: userId, guild_id: guildId });
}

export async function getAccountabilitySettings(
  userId: string,
  guildId: string
): Promise<AccountabilitySettings | null> {
  const db = getDb();
  const row = await dbGet<any>(
    db,
    'SELECT * FROM accountability_settings WHERE user_id = ? AND guild_id = ?',
    [userId, guildId]
  );
  return row ? resolveAccountabilitySettings(row) : null;
}

export async function upsertAccountabilitySettings(settings: AccountabilitySettings): Promise<void> {
  const db = getDb();
  await dbRun(
    db,
    `INSERT INTO accountability_settings (
       user_id, guild_id, enabled, completion_threshold, start_grace_minutes,
       daily_check_time, not_started_enabled, completion_rate_enabled,
       habit_missed_enabled, lockdown_until, lockdown_started_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(user_id, guild_id) DO UPDATE SET
       enabled = excluded.enabled,
       completion_threshold = excluded.completion_threshold,
       start_grace_minutes = excluded.start_grace_minutes,
       daily_check_time = excluded.daily_check_time,
       not_started_enabled = excluded.not_started_enabled,
       completion_rate_enabled = excluded.completion_rate_enabled,
       habit_missed_enabled = excluded.habit_missed_enabled,
       lockdown_until = excluded.lockdown_until,
       lockdown_started_at = excluded.lockdown_started_at,
       updated_at = datetime('now')`,
    [
      settings.userId,
      settings.guildId,
      settings.enabled ? 1 : 0,
      settings.completionThreshold,
      settings.startGraceMinutes,
      settings.dailyCheckTime,
      settings.notStartedEnabled ? 1 : 0,
      settings.completionRateEnabled ? 1 : 0,
      settings.habitMissedEnabled ? 1 : 0,
      settings.lockdownUntil,
      settings.lockdownStartedAt,
    ]
  );
}

export function isLockdownActive(settings: AccountabilitySettings, now: Date = new Date()): boolean {
  if (!settings.lockdownUntil) return false;
  const until = new Date(settings.lockdownUntil);
  return !isNaN(until.getTime()) && until.getTime() > now.getTime();
}

export async function getAccountabilityAlertCount(
  userId: string,
  from?: Date,
  to?: Date
): Promise<number> {
  const db = getDb();
  const filters = ['user_id = ?'];
  const params: any[] = [userId];
  if (from) {
    filters.push('datetime(sent_at) >= datetime(?)');
    params.push(from.toISOString());
  }
  if (to) {
    filters.push('datetime(sent_at) < datetime(?)');
    params.push(to.toISOString());
  }
  const row = await dbGet<{ count: number }>(
    db,
    `SELECT COUNT(*) as count FROM accountability_alerts WHERE ${filters.join(' AND ')}`,
    params
  );
  return Number(row?.count || 0);
}

export async function sendDirectMessage(
  client: Client,
  userId: string,
  payload: string | { content?: string; embeds?: EmbedBuilder[]; components?: any[] }
): Promise<boolean> {
  try {
    const user = await client.users.fetch(userId);
    if (typeof payload === 'string') {
      await user.send({ content: payload });
    } else {
      await user.send(payload);
    }
    return true;
  } catch (error) {
    console.warn(`Failed to send DM to user ${userId}:`, error);
    return false;
  }
}

async function getPartners(db: any, userId: string): Promise<string[]> {
  const rows = await dbAll<{ partner_user_id: string }>(
    db,
    `SELECT DISTINCT partner_user_id FROM accountability_links
     WHERE user_id = ? AND status = 'accepted'`,
    [userId]
  );
  return rows.map(row => row.partner_user_id);
}

async function notifyUserAndPartners(
  client: Client,
  db: any,
  userId: string,
  content: string
): Promise<void> {
  const partners = await getPartners(db, userId);
  const recipients = Array.from(new Set([userId, ...partners]));
  for (const recipient of recipients) {
    await sendDirectMessage(client, recipient, content);
  }
}

async function claimAlert(
  db: any,
  userId: string,
  alertKey: string,
  alertType: string
): Promise<boolean> {
  const result = await dbRun(
    db,
    `INSERT OR IGNORE INTO accountability_alerts (user_id, alert_key, alert_type, sent_at)
     VALUES (?, ?, ?, ?)`,
    [userId, alertKey, alertType, new Date().toISOString()]
  );
  return result.changes > 0;
}

async function getTodayCalendarEvents(
  guildId: string,
  userId: string,
  start: Date,
  end: Date,
  dateKey: string
): Promise<any[]> {
  const cacheKey = `${guildId}:${userId}:${dateKey}`;
  const cached = eventCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < CALENDAR_CACHE_TTL_MS) {
    return cached.events;
  }

  const tasks = await getUserTasks(guildId, userId, start, end).catch(error => {
    console.error('Error loading tasks for accountability:', error);
    return [];
  });
  const events = tasks.map(task => ({
    id: task.id,
    summary: task.name,
    start: task.start,
    end: task.end,
  }));
  eventCache.set(cacheKey, { fetchedAt: Date.now(), events });
  return events;
}

function sessionMatchesEvent(session: any, event: any): boolean {
  if (session.task_id && session.task_id === event.id) return true;
  if (!session.task_id && session.task_name && session.task_name === event.summary) return true;
  return false;
}

function isSessionFinished(session: any): boolean {
  return session.completion_type === 'finished' || Number(session.completed) === 1;
}

export function startAccountabilityScheduler(client: Client): void {
  const runCheck = () => {
    checkAccountability(client).catch(error => {
      console.error('Error in accountability scheduler:', error);
    });
  };
  const initial = setTimeout(runCheck, 5_000);
  if (typeof initial.unref === 'function') initial.unref();
  const interval = setInterval(runCheck, 60 * 1000);
  if (typeof interval.unref === 'function') interval.unref();
  console.log('🛡️ Accountability scheduler started');
}

async function checkAccountability(client: Client): Promise<void> {
  if (accountabilityCheckRunning) return;
  accountabilityCheckRunning = true;

  try {
    const db = getDb();
    const now = new Date();

    // Prune old cache entries periodically.
    for (const [key, cached] of eventCache.entries()) {
      if (now.getTime() - cached.fetchedAt > 24 * 60 * 60 * 1000) {
        eventCache.delete(key);
      }
    }
    const settingsRows = await dbAll<any>(db, 'SELECT * FROM accountability_settings');

    for (const row of settingsRows) {
      try {
        const settings = resolveAccountabilitySettings(row);
        const lockdownActive = isLockdownActive(settings, now);
        if (!settings.enabled && !lockdownActive) continue;

        const userId = settings.userId;
        const guildId = settings.guildId;
        const timezone = await getUserTimeZone(userId, guildId);
        const { start: startOfDay, end: endOfDay, dateKey } = getDayBoundsInTimeZone(now, timezone);
        const effectiveNotStarted = lockdownActive ? true : settings.notStartedEnabled;
        const effectiveCompletionRate = lockdownActive ? true : settings.completionRateEnabled;
        const threshold = lockdownActive
          ? LOCKDOWN_COMPLETION_THRESHOLD
          : Math.max(0, Math.min(100, settings.completionThreshold));
        const graceMinutes = lockdownActive
          ? LOCKDOWN_START_GRACE_MINUTES
          : Math.max(0, settings.startGraceMinutes);
        const lockdownTag = lockdownActive ? '[LOCKDOWN] ' : '';

        let eventStatus: Array<{ event: any; started: boolean; completed: boolean }> = [];
        if (effectiveNotStarted || effectiveCompletionRate) {
          const events = await getTodayCalendarEvents(guildId, userId, startOfDay, endOfDay, dateKey);
          const sessions = await dbAll<any>(
            db,
            `SELECT * FROM sessions
             WHERE user_id = ?
               AND datetime(join_time) >= datetime(?)
               AND datetime(join_time) < datetime(?)`,
            [userId, startOfDay.toISOString(), endOfDay.toISOString()]
          );

          eventStatus = events.map(event => {
            const matchingSessions = sessions.filter(session => sessionMatchesEvent(session, event));
            return {
              event,
              started: matchingSessions.length > 0,
              completed: matchingSessions.some(isSessionFinished),
            };
          });
        }

        if (effectiveNotStarted) {
          for (const { event, started } of eventStatus) {
            if (started) continue;

            const startTime = new Date(event.start);
            if (isNaN(startTime.getTime())) continue;
            const alertAfterMs = startTime.getTime() + graceMinutes * 60 * 1000;
            if (now.getTime() < alertAfterMs) continue;

            const alertKey = `not_started:${event.id}:${dateKey}`;
            if (!(await claimAlert(db, userId, alertKey, 'not_started'))) continue;

            const scheduledTime = formatTimeInTimeZone(startTime, timezone);
            const content =
              `⚠️ ${lockdownTag}Accountability alert for <@${userId}>: ` +
              `task "${event.summary}" was scheduled for ${scheduledTime} and has not been started ` +
              `after ${graceMinutes} minute(s).`;
            await notifyUserAndPartners(client, db, userId, content);
          }
        }

        if (effectiveCompletionRate) {
          const checkTime = normalizeHHMM(settings.dailyCheckTime) ?? '20:00';
          const [checkHour, checkMinute] = checkTime.split(':').map(Number);
          const checkMinutes = checkHour * 60 + checkMinute;
          const currentMinutes = getMinutesOfDayInTimeZone(now, timezone);

          if (currentMinutes >= checkMinutes && eventStatus.length > 0) {
            // Only count tasks that have already started; future tasks later
            // today should not be treated as missed at the daily check time.
            const pastTasks = eventStatus.filter(item => {
              const start = new Date(item.event.start);
              return !isNaN(start.getTime()) && start.getTime() <= now.getTime();
            });
            const completedCount = pastTasks.filter(item => item.completed).length;
            const totalCount = pastTasks.length;
            if (totalCount > 0) {
              const rate = Math.round((completedCount / totalCount) * 100);
              if (rate < threshold) {
                const alertKey = `completion:${dateKey}`;
                if (await claimAlert(db, userId, alertKey, 'completion_rate')) {
                  const content =
                    `⚠️ ${lockdownTag}Accountability check for <@${userId}>: ` +
                    `completed ${completedCount}/${totalCount} tasks today (${rate}%), ` +
                    `below the ${threshold}% target.`;
                  await notifyUserAndPartners(client, db, userId, content);
                }
              }
            }
          }
        }

        if (settings.habitMissedEnabled && (await isHabitSystemEnabled(userId, guildId))) {
          const currentMinutes = getMinutesOfDayInTimeZone(now, timezone);
          const habits = await getActiveHabits(userId, guildId);
          const missedHabits: string[] = [];
          for (const habit of habits) {
            if (habit.completion_time_minutes === null || habit.completion_time_minutes === undefined) continue;
            const deadline = Number(habit.completion_time_minutes) + 5;
            if (currentMinutes <= deadline) continue;
            const completion = await getTodayCompletion(habit.id, dateKey);
            if (!completion) missedHabits.push(habit.name);
          }
          if (missedHabits.length > 0) {
            const alertKey = `habit:${dateKey}`;
            if (await claimAlert(db, userId, alertKey, 'habit_missed')) {
              const content =
                `⚠️ ${lockdownTag}Accountability check for <@${userId}>: ` +
                `missed habit deadline(s): ${missedHabits.join(', ')}.`;
              await notifyUserAndPartners(client, db, userId, content);
            }
          }
        }
      } catch (error) {
        console.error(`Error checking accountability for ${row.user_id}:`, error);
      }
    }
  } catch (error) {
    console.error('Error in accountability scheduler:', error);
  } finally {
    accountabilityCheckRunning = false;
  }
}

export async function handleAccountabilityButton(interaction: ButtonInteraction): Promise<void> {
  try {
    const parts = interaction.customId.split(':');
    const action = parts[1];
    const linkId = parseInt(parts[2], 10);
    if ((action !== 'accept' && action !== 'decline') || !Number.isFinite(linkId)) return;

    const db = getDb();
    const link = await dbGet<any>(db, 'SELECT * FROM accountability_links WHERE id = ?', [linkId]);
    if (!link) {
      await interaction.deferUpdate();
      await interaction.editReply({ content: 'This accountability request no longer exists.', embeds: [], components: [] });
      return;
    }
    if (interaction.user.id !== link.partner_user_id) {
      await interaction.reply({
        content: 'This request is not for you.',
        ...(interaction.inGuild() ? { flags: MessageFlags.Ephemeral } : {}),
      }).catch(() => undefined);
      return;
    }
    if (link.status !== 'pending') {
      await interaction.deferUpdate();
      await interaction.editReply({ content: 'This request has already been handled.', embeds: [], components: [] });
      return;
    }

    await interaction.deferUpdate();
    const nowIso = new Date().toISOString();

    if (action === 'decline') {
      await dbRun(db, `UPDATE accountability_links SET status = 'declined' WHERE id = ?`, [linkId]);
      await interaction.editReply({ content: 'Accountability request declined.', embeds: [], components: [] });
      await sendDirectMessage(
        interaction.client,
        link.requested_by,
        `<@${link.partner_user_id}> declined your accountability partner request.`
      );
      return;
    }

    await dbRun(
      db,
      `UPDATE accountability_links SET status = 'accepted', accepted_at = ? WHERE id = ?`,
      [nowIso, linkId]
    );
    await dbRun(
      db,
      `INSERT INTO accountability_links (user_id, partner_user_id, requested_by, guild_id, status, accepted_at)
       VALUES (?, ?, ?, ?, 'accepted', ?)
       ON CONFLICT(user_id, partner_user_id) DO UPDATE SET
         status = 'accepted',
         guild_id = excluded.guild_id,
         accepted_at = excluded.accepted_at`,
      [link.partner_user_id, link.user_id, link.requested_by, link.guild_id, nowIso]
    );

    await ensureAccountabilitySettings(link.user_id, link.guild_id);
    await ensureAccountabilitySettings(link.partner_user_id, link.guild_id);

    await interaction.editReply({
      content: `You are now accountability partners with <@${link.user_id}>.`,
      embeds: [],
      components: [],
    });
    await sendDirectMessage(
      interaction.client,
      link.requested_by,
      `<@${link.partner_user_id}> accepted your accountability partner request. You are now accountability partners.`
    );
  } catch (error) {
    console.error('Error handling accountability button:', error);
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content: 'Something went wrong handling this request.', embeds: [], components: [] }).catch(() => undefined);
    }
  }
}
