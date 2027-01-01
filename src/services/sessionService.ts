import {
  ButtonInteraction,
  Client,
  TextChannel,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} from 'discord.js';
import { getDb } from '../database/db';
import { dbGet, dbAll, dbRun } from '../database/helpers';
import { loadConfig, getSessionPolicy } from '../utils/config';
import { getUserTasks } from './taskService';
import {
  deleteInvalidSessions,
  getActiveBreak,
  getActiveSession,
  logBreakEnd,
} from '../database/queries';
import {
  formatTimeInTimeZone,
  getDayBoundsInTimeZone,
  getTimeZoneParts,
  getUserTimeZone,
} from '../utils/timezone';
import { getNotificationRoute, sendNotification, type NotificationFeature } from './notificationService';
import { createRealityCalendarEvent } from './realityCalendarService';

type CompletionType = 'finished' | 'stopped' | 'break' | 'timeout';

const sessionTimeouts = new Map<string, { ping?: NodeJS.Timeout; final?: NodeJS.Timeout }>();
const sessionMessages = new Map<string, string>(); // userId -> messageId
const breakTimeouts = new Map<string, { reminder?: NodeJS.Timeout; timeout?: NodeJS.Timeout }>();
const breakReminders = new Map<string, NodeJS.Timeout>();
const BREAK_REMINDER_MINUTES = 60;
const allTasksNotified = new Set<string>(); // `${userId}:${dateKey}` -> congrats already sent
let cachedClient: Client | null = null;

/**
 * Focus time for a session, excluding any break time recorded during it.
 */
export async function getEffectiveSessionDurationMinutes(
  userId: string,
  joinTime: Date,
  endTime: Date = new Date()
): Promise<number> {
  const totalMs = Math.max(0, endTime.getTime() - joinTime.getTime());
  if (totalMs === 0) return 0;

  try {
    const breaks = await dbAll<any>(
      getDb(),
      `SELECT start_time, end_time FROM breaks
       WHERE user_id = ?
         AND datetime(start_time) >= datetime(?)
         AND datetime(start_time) <= datetime(?)`,
      [userId, joinTime.toISOString(), endTime.toISOString()]
    );

    let breakMs = 0;
    for (const brk of breaks) {
      const startMs = new Date(brk.start_time).getTime();
      const endMs = brk.end_time ? new Date(brk.end_time).getTime() : endTime.getTime();
      if (isNaN(startMs) || isNaN(endMs)) continue;
      const overlapStart = Math.max(startMs, joinTime.getTime());
      const overlapEnd = Math.min(endMs, endTime.getTime());
      if (overlapEnd > overlapStart) breakMs += overlapEnd - overlapStart;
    }

    return Math.max(0, Math.floor((totalMs - breakMs) / 60000));
  } catch (error) {
    console.error('Error calculating session duration excluding breaks:', error);
    return Math.max(0, Math.floor(totalMs / 60000));
  }
}

async function getTextChannel(
  client: Client,
  guildId: string,
  channelId?: string | null
): Promise<TextChannel | null> {
  if (!channelId) return null;
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return null;

  let channel = guild.channels.cache.get(channelId);
  if (!channel) {
    try {
      const fetched = await guild.channels.fetch(channelId);
      channel = fetched ?? undefined;
    } catch {
      return null;
    }
  }
  if (channel && channel.isTextBased() && 'send' in channel) {
    return channel as TextChannel;
  }
  return null;
}

interface FocusDestination {
  isDm: boolean;
  key: string;
  channel?: TextChannel;
  dm?: any;
}

async function getDestinationByKey(
  client: Client,
  guildId: string,
  userId: string,
  key: string
): Promise<FocusDestination | null> {
  if (key === 'dm') {
    try {
      const user = await client.users.fetch(userId);
      const dm = user.dmChannel ?? (await user.createDM());
      return { isDm: true, key: 'dm', dm };
    } catch {
      return null;
    }
  }
  const channel = await getTextChannel(client, guildId, key);
  return channel ? { isDm: false, key: channel.id, channel } : null;
}

async function resolveFocusDestination(
  client: Client,
  guildId: string,
  userId: string
): Promise<FocusDestination | null> {
  const route = await getNotificationRoute(userId, 'session');
  if (route.mode === 'dm') {
    const dm = await getDestinationByKey(client, guildId, userId, 'dm');
    if (dm) return dm;
  } else if (route.channelId) {
    const channel = await getDestinationByKey(client, guildId, userId, route.channelId);
    if (channel) return channel;
  }
  const logChannelId = loadConfig().guilds[guildId]?.logChannelId;
  if (!logChannelId) return null;
  return getDestinationByKey(client, guildId, userId, logChannelId);
}

async function getStoredDestination(
  client: Client,
  guildId: string,
  session: any
): Promise<FocusDestination | null> {
  if (session.log_channel_id) {
    const stored = await getDestinationByKey(client, guildId, session.user_id, session.log_channel_id);
    if (stored) return stored;
  }
  return resolveFocusDestination(client, guildId, session.user_id);
}

function sendToDestination(dest: FocusDestination, payload: any): Promise<any> {
  return dest.isDm ? dest.dm.send(payload) : dest.channel!.send(payload);
}

function fetchDestinationMessage(dest: FocusDestination, messageId: string): Promise<any> {
  return dest.isDm ? dest.dm.messages.fetch(messageId) : dest.channel!.messages.fetch(messageId);
}

/**
 * Post session start embed to log channel
 */
export async function logSessionStart(
  client: Client,
  guildId: string,
  userId: string,
  userName: string,
  sessionId: number
): Promise<void> {
  try {
    const db = getDb();
    const session = await dbGet<any>(db, 'SELECT * FROM sessions WHERE id = ?', [sessionId]);

    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setAuthor({ name: `${userName} started a focus session`, iconURL: `https://cdn.discordapp.com/avatars/${userId}/avatar.png` })
      .setDescription(`<@${userId}> joined the focus channel`)
      .addFields(
        { name: '⏱️ Started', value: `<t:${Math.floor(Date.now() / 1000)}:R>`, inline: true },
        { name: '📊 Session ID', value: `#${sessionId}`, inline: true },
        { name: '☕ Break Status', value: 'Not on break', inline: true }
      )
      .setTimestamp()
      .setFooter({ text: 'Use the buttons below when you finish or need a break' });

    if (session?.task_name) {
      const timezone = await getUserTimeZone(userId, guildId);
      const taskTime = session.task_start_time
        ? formatTimeInTimeZone(new Date(session.task_start_time), timezone)
        : '';
      embed.addFields({
        name: '📋 Current Task',
        value: `${session.task_name}${taskTime ? ` (${taskTime})` : ''}`,
        inline: false,
      });
    }

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`session_finish_${sessionId}`)
        .setLabel('Finished')
        .setEmoji('✅')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`session_break_${sessionId}`)
        .setLabel('Break')
        .setEmoji('☕')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(`session_stop_${sessionId}`)
        .setLabel('Stop (Unfinished)')
        .setEmoji('⏹️')
        .setStyle(ButtonStyle.Secondary)
    );

    let dest = await resolveFocusDestination(client, guildId, userId);
    let message: any = null;
    if (dest) {
      try {
        message = await sendToDestination(dest, {
          content: dest.isDm ? undefined : `<@${userId}>`,
          embeds: [embed],
          components: [row],
        });
      } catch (error) {
        if (dest.isDm) {
          console.warn(`Failed to DM session start to ${userId}, falling back to log channel:`, error);
          const logChannelId = loadConfig().guilds[guildId]?.logChannelId;
          dest = logChannelId ? await getDestinationByKey(client, guildId, userId, logChannelId) : null;
          if (dest) {
            message = await sendToDestination(dest, {
              content: `<@${userId}>`,
              embeds: [embed],
              components: [row],
            });
          }
        } else {
          throw error;
        }
      }
    }
    if (!dest || !message) return;

    sessionMessages.set(userId, message.id);
    await dbRun(db, 'UPDATE sessions SET log_message_id = ?, log_channel_id = ? WHERE id = ?', [
      message.id,
      dest.key,
      sessionId,
    ]);

    console.log(`📋 Logged session start for ${userName} (ID: ${sessionId}) to ${dest.isDm ? 'DM' : dest.key}`);
  } catch (error) {
    console.error('Error logging session start:', error);
  }
}

/**
 * Whether the hourly break reminder is enabled for a user (default on).
 */
async function isBreakReminderEnabled(userId: string): Promise<boolean> {
  const row = await dbGet<{ break_reminder_enabled?: number }>(
    getDb(),
    'SELECT break_reminder_enabled FROM user_settings WHERE user_id = ?',
    [userId]
  );
  return row?.break_reminder_enabled === undefined || Number(row.break_reminder_enabled) !== 0;
}

export function cancelBreakReminder(userId: string): void {
  if (breakReminders.has(userId)) {
    clearTimeout(breakReminders.get(userId)!);
    breakReminders.delete(userId);
  }
}

export async function refreshBreakReminder(
  client: Client,
  guildId: string,
  userId: string
): Promise<void> {
  await scheduleBreakReminder(client, guildId, userId, getDb());
}

/**
 * Schedule an hourly (default) reminder since the last break or session start.
 */
async function scheduleBreakReminder(
  client: Client,
  guildId: string,
  userId: string,
  db: any
): Promise<void> {
  try {
    cancelBreakReminder(userId);

    if (!(await isBreakReminderEnabled(userId))) return;

    const session = await dbGet<{ join_time?: string }>(
      db,
      'SELECT join_time FROM sessions WHERE user_id = ? AND leave_time IS NULL ORDER BY join_time DESC LIMIT 1',
      [userId]
    );

    if (!session?.join_time) return;

    const lastBreak = await dbGet<{ end_time?: string }>(
      db,
      'SELECT end_time FROM breaks WHERE user_id = ? AND end_time IS NOT NULL ORDER BY end_time DESC LIMIT 1',
      [userId]
    );

    const sessionStart = new Date(session.join_time);
    const lastBreakTime = lastBreak?.end_time ? new Date(lastBreak.end_time) : null;
    // Only a break during this session resets the timer; stale breaks from
    // before the session must not make the reminder overdue/never fire.
    const referenceTime = lastBreakTime && lastBreakTime > sessionStart ? lastBreakTime : sessionStart;
    const reminderAt = referenceTime.getTime() + BREAK_REMINDER_MINUTES * 60 * 1000;
    const rawDelay = reminderAt - Date.now();
    // If the session already ran past the interval (e.g. restored after restart),
    // send the reminder shortly instead of silently dropping it.
    const delay = rawDelay > 0 ? rawDelay : 10_000;

    const timeout = setTimeout(async () => {
      try {
        if (!(await isBreakReminderEnabled(userId))) return;

        const stillActive = await dbGet<any>(
          db,
          'SELECT * FROM sessions WHERE user_id = ? AND leave_time IS NULL',
          [userId]
        );
        if (!stillActive) return;

        const recentBreak = await dbGet<any>(
          db,
          'SELECT end_time FROM breaks WHERE user_id = ? AND end_time > ? ORDER BY end_time DESC LIMIT 1',
          [userId, referenceTime.toISOString()]
        );
        if (recentBreak) return;

        await sendSessionReminder(
          client,
          guildId,
          userId,
          `☕ <@${userId}> You've been focusing for an hour! Consider taking a break to maintain your productivity. 🌟`,
          'break_reminder'
        );

        breakReminders.delete(userId);
      } catch (error) {
        console.error('Error in hourly break reminder:', error);
      }
    }, delay);

    breakReminders.set(userId, timeout);
    console.log(`⏰ Scheduled hourly break reminder for user ${userId} in ${Math.max(0, Math.floor(delay / 1000 / 60))} minutes`);
  } catch (error) {
    console.error('Error scheduling hourly break reminder:', error);
  }
}

type SessionPayload =
  | string
  | { content?: string; embeds?: EmbedBuilder[]; components?: ActionRowBuilder<ButtonBuilder>[] };

async function sendSessionPayload(
  client: Client,
  guildId: string,
  userId: string,
  payload: SessionPayload,
  feature: NotificationFeature = 'session'
): Promise<boolean> {
  const { sent } = await sendNotification(client, guildId, userId, feature, payload as any);
  return sent;
}

async function sendSessionReminder(
  client: Client,
  guildId: string,
  userId: string,
  message: string,
  feature: NotificationFeature = 'session'
): Promise<boolean> {
  return sendSessionPayload(client, guildId, userId, message, feature);
}

/**
 * Ask the user how to resolve their immediately previous timed-out session.
 */
export async function promptPreviousTimeoutReview(
  client: Client,
  guildId: string,
  userId: string,
  newSessionId: number
): Promise<void> {
  try {
    const db = getDb();
    const previous = await dbGet<any>(
      db,
      `SELECT * FROM sessions
       WHERE user_id = ? AND id <> ? AND leave_time IS NOT NULL
       ORDER BY join_time DESC LIMIT 1`,
      [userId, newSessionId]
    );
    if (!previous || previous.completion_type !== 'timeout' || Number(previous.timeout_reviewed)) return;

    const timezone = await getUserTimeZone(userId, guildId);
    const embed = new EmbedBuilder()
      .setColor(0xfaa61a)
      .setTitle('⏪ Previous session timed out')
      .setDescription('Your previous focus session timed out. How should it be marked?')
      .addFields(
        {
          name: 'Session',
          value: `#${previous.id}${previous.task_name ? ` • ${previous.task_name}` : ''}`,
          inline: true,
        },
        {
          name: 'Started',
          value: formatTimeInTimeZone(new Date(previous.join_time), timezone),
          inline: true,
        },
        { name: 'Recorded duration', value: `${previous.duration_minutes ?? 0} min`, inline: true }
      )
      .setTimestamp();
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`timeout_review:finished:${previous.id}:${newSessionId}`)
        .setLabel('Finished')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`timeout_review:unfinished:${previous.id}:${newSessionId}`)
        .setLabel('Unfinished')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`timeout_review:continue:${previous.id}:${newSessionId}`)
        .setLabel('Continue')
        .setStyle(ButtonStyle.Primary)
    );

    const sent = await sendSessionPayload(client, guildId, userId, {
      content: `<@${userId}>`,
      embeds: [embed],
      components: [row],
    });
    if (sent) {
      await dbRun(db, 'UPDATE sessions SET timeout_reviewed = 1 WHERE id = ?', [previous.id]);
    }
  } catch (error) {
    console.error('Error prompting previous timeout review:', error);
  }
}

export async function handleTimeoutReviewButton(interaction: ButtonInteraction): Promise<void> {
  try {
    const [, action, oldRaw, newRaw] = interaction.customId.split(':');
    const oldId = parseInt(oldRaw, 10);
    const newId = parseInt(newRaw, 10);
    const userId = interaction.user.id;
    const db = getDb();
    const previous = await dbGet<any>(db, 'SELECT * FROM sessions WHERE id = ?', [oldId]);
    if (!previous || previous.user_id !== userId) {
      await interaction.reply({ content: '❌ Session not found.', flags: MessageFlags.Ephemeral });
      return;
    }

    let reply: string;
    if (action === 'finished') {
      await dbRun(
        db,
        `UPDATE sessions SET completion_type = 'finished', completed = 1, timeout_reviewed = 1 WHERE id = ?`,
        [oldId]
      );
      reply = '✅ Previous session marked as finished.';
    } else if (action === 'unfinished') {
      await dbRun(
        db,
        `UPDATE sessions SET completion_type = 'stopped', completed = 0, timeout_reviewed = 1 WHERE id = ?`,
        [oldId]
      );
      reply = '⏹️ Previous session marked as unfinished.';
    } else if (action === 'continue') {
      const current = Number.isFinite(newId)
        ? await dbGet<any>(db, 'SELECT * FROM sessions WHERE id = ? AND user_id = ?', [newId, userId])
        : null;
      if (current && !current.leave_time) {
        await dbRun(
          db,
          `UPDATE sessions
           SET task_id = COALESCE(task_id, ?),
               task_name = COALESCE(task_name, ?),
               task_start_time = COALESCE(task_start_time, ?)
           WHERE id = ?`,
          [previous.task_id || null, previous.task_name || null, previous.task_start_time || null, newId]
        );
        await dbRun(db, 'DELETE FROM sessions WHERE id = ?', [oldId]);
        reply = '▶️ Continuing your previous session in the current focus session.';
      } else {
        await dbRun(
          db,
          `UPDATE sessions
           SET join_time = ?, leave_time = NULL, duration_minutes = NULL,
               completed = 0, completion_type = NULL, timeout_reviewed = 1
           WHERE id = ?`,
          [new Date().toISOString(), oldId]
        );
        reply = '▶️ Previous session resumed.';
      }
    } else {
      await interaction.reply({ content: '❌ Unknown timeout review action.', flags: MessageFlags.Ephemeral });
      return;
    }

    await interaction.update({ content: reply, embeds: [], components: [] });
  } catch (error) {
    console.error('Error handling timeout review button:', error);
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({ content: '❌ Failed to update the previous session.', flags: MessageFlags.Ephemeral }).catch(() => undefined);
    }
  }
}

/**
 * Check if all today's tasks are completed and send completion message
 */
async function checkAllTasksCompleted(
  client: Client,
  guildId: string,
  userId: string
): Promise<void> {
  try {
    const db = getDb();

    const timezone = await getUserTimeZone(userId, guildId);
    const now = new Date();
    const { start: startOfDay, end: endOfDay, dateKey } = getDayBoundsInTimeZone(now, timezone);

    // Avoid sending the "all tasks completed" congrats more than once per day.
    const notifyKey = `${userId}:${dateKey}`;
    if (allTasksNotified.has(notifyKey)) return;

    const allEvents = await getUserTasks(guildId, userId, startOfDay, endOfDay).catch(error => {
      console.error('Error fetching tasks for completion check:', error);
      return [];
    });
    if (allEvents.length === 0) return;

    const completedTaskIds = await dbAll<{ task_id: string }>(
      db,
      `SELECT DISTINCT task_id FROM sessions
       WHERE user_id = ?
         AND task_id IS NOT NULL
         AND completion_type = 'finished'
         AND datetime(join_time) >= datetime(?)
         AND datetime(join_time) < datetime(?)`,
      [userId, startOfDay.toISOString(), endOfDay.toISOString()]
    );

    const doneIds = new Set(completedTaskIds.map(r => r.task_id));
    const allTasksCompleted = allEvents.every(event => doneIds.has(event.id));
    if (!allTasksCompleted) {
      console.log(`User ${userId} still has uncompleted tasks`);
      return;
    }

    const currentHour = getTimeZoneParts(now, timezone).hour;
    const message = currentHour < 17
      ? `🎉 <@${userId}> Congratulations! You've completed all your tasks for today. You're free for the rest of the day! 🌟`
      : `✅ <@${userId}> Great job! You've completed all your tasks for today. 👏`;

    const sent = await sendSessionReminder(client, guildId, userId, message);
    if (!sent) return;
    allTasksNotified.add(notifyKey);
    console.log(`📣 Sent all-tasks-completed message to ${userId} (${currentHour < 17 ? 'before' : 'after'} 5pm ${timezone})`);
  } catch (error) {
    console.error('Error checking all tasks completed:', error);
  }
}

function getCompletionDisplay(completionType: CompletionType): {
  color: number;
  statusEmoji: string;
  statusText: string;
} {
  switch (completionType) {
    case 'finished':
      return { color: 0x57f287, statusEmoji: '✅', statusText: 'Task Completed' };
    case 'stopped':
      return { color: 0xfee75c, statusEmoji: '⏹️', statusText: 'Stopped (Unfinished)' };
    case 'break':
      return { color: 0x5865f2, statusEmoji: '☕', statusText: 'Break Time' };
    case 'timeout':
      return { color: 0xed4245, statusEmoji: '⚠️', statusText: 'Session Timeout' };
    default:
      return { color: 0x747f8d, statusEmoji: '❓', statusText: 'Unknown' };
  }
}

async function buildSessionEmbed(
  guildId: string,
  session: any,
  duration: number,
  completionType: CompletionType,
  imageUrl?: string,
  note?: string
): Promise<EmbedBuilder> {
  const { color, statusEmoji, statusText } = getCompletionDisplay(completionType);
  const hours = Math.floor(duration / 60);
  const minutes = duration % 60;
  const durationText = hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;

  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(`${statusEmoji} ${statusText}`)
    .setDescription(`Focus session summary for <@${session.user_id}>${note ? `\n\n${note}` : ''}`)
    .addFields(
      { name: '⏱️ Duration', value: durationText, inline: true },
      { name: '📊 Session ID', value: `#${session.id}`, inline: true },
      { name: '🕐 Started', value: `<t:${Math.floor(new Date(session.join_time).getTime() / 1000)}:t>`, inline: true },
      { name: '🕐 Ended', value: `<t:${Math.floor(Date.now() / 1000)}:t>`, inline: true }
    )
    .setTimestamp();

  if (session.task_name) {
    const timezone = await getUserTimeZone(session.user_id, guildId);
    const taskTime = session.task_start_time
      ? formatTimeInTimeZone(new Date(session.task_start_time), timezone)
      : '';
    embed.addFields({
      name: '📋 Task',
      value: `${session.task_name}${taskTime ? ` (${taskTime})` : ''}`,
      inline: false,
    });
  }

  if (session.completion_note && !note) {
    embed.addFields({ name: '📝 Note', value: String(session.completion_note).slice(0, 1024), inline: false });
  }

  if (imageUrl) {
    embed.setImage(imageUrl);
  }

  return embed;
}

/**
 * Delete sessions that are outside the configured validity window and return a
 * note explaining the deletion (or undefined if kept).
 */
async function discardIfInvalid(sessionId: number, duration: number, guildId?: string): Promise<string | undefined> {
  const policy = getSessionPolicy();
  // DM sessions have no voice channel to verify; only the max-duration guard applies.
  const minMinutes = guildId === 'dm' ? 0 : policy.minMinutes;
  if (duration >= minMinutes && duration <= policy.maxMinutes) {
    return undefined;
  }

  const reason = duration < minMinutes
    ? `under ${minMinutes} min`
    : `over ${policy.maxMinutes} min`;

  await dbRun(getDb(), 'DELETE FROM sessions WHERE id = ?', [sessionId]);
  console.log(`🗑️ Deleted focus session #${sessionId} (${duration}m): ${reason} (accidental join / AFK)`);

  return `🚫 This session (${duration}m) was discarded because it was ${reason} and is not counted in statistics.`;
}

/**
 * Handle session completion and update embed
 */
export interface CompleteSessionResult {
  sessionId: number;
  durationMinutes: number;
  completionType: CompletionType;
  discardedNote?: string;
}

export async function completeSession(
  client: Client,
  guildId: string,
  userId: string,
  userName: string,
  completionType: CompletionType,
  imageUrl?: string,
  note?: string
): Promise<CompleteSessionResult | null> {
  try {
    const db = getDb();
    const session = await dbGet<any>(
      db,
      'SELECT * FROM sessions WHERE user_id = ? AND leave_time IS NULL ORDER BY join_time DESC LIMIT 1',
      [userId]
    );

    if (!session) {
      console.log(`No active session found for ${userName}`);
      return null;
    }

    const effectiveGuildId = session.guild_id || guildId;
    const now = new Date();
    const duration = await getEffectiveSessionDurationMinutes(
      userId,
      new Date(session.join_time),
      now
    );
    const normalizedNote = note?.trim() ? note.trim().slice(0, 500) : null;

    await dbRun(
      db,
      `UPDATE sessions
       SET leave_time = ?,
           duration_minutes = ?,
           completed = ?,
           completion_type = ?,
           completion_image_url = ?,
           completion_note = ?
       WHERE id = ?`,
      [
        now.toISOString(),
        duration,
        completionType === 'finished' ? 1 : 0,
        completionType,
        imageUrl || null,
        normalizedNote,
        session.id,
      ]
    );

    if (completionType === 'timeout') {
      await dbRun(db, 'UPDATE sessions SET timeout_reviewed = 0 WHERE id = ?', [session.id]);
    }

    const discardNote = await discardIfInvalid(session.id, duration, effectiveGuildId);

    // Clear any pending timeouts
    cancelSessionTimeout(effectiveGuildId, userId);

    // If the user completes the session while a break is still open, close it.
    const activeBreak = await getActiveBreak(userId);
    if (activeBreak) {
      const breakEnd = new Date(activeBreak.start_time);
      breakEnd.setMinutes(breakEnd.getMinutes() + activeBreak.break_duration_minutes);
      const returnedOnTime = now <= new Date(breakEnd.getTime() + 5 * 60 * 1000);
      await logBreakEnd(userId, returnedOnTime).catch(() => undefined);
      cancelBreakTimeout(effectiveGuildId, userId);
    }

    const sessionWithNote = { ...session, completion_note: normalizedNote };
    await updateSessionEmbed(client, effectiveGuildId, sessionWithNote, duration, completionType, imageUrl, discardNote ?? undefined);

    if (!discardNote) {
      if (completionType === 'finished') {
        await checkAllTasksCompleted(client, effectiveGuildId, userId);
      }
      await createRealityCalendarEvent(effectiveGuildId, userId, session, now, duration, completionType).catch(error => {
        console.error('Error creating reality calendar event:', error);
      });
      if (effectiveGuildId === 'dm') {
        const embed = await buildSessionEmbed(effectiveGuildId, sessionWithNote, duration, completionType, imageUrl);
        await sendNotification(client, effectiveGuildId, userId, 'session', { embeds: [embed] });
      }
    }

    return {
      sessionId: session.id,
      durationMinutes: duration,
      completionType,
      discardedNote: discardNote,
    };
  } catch (error) {
    console.error('Error completing session:', error);
    return null;
  }
}

/**
 * Post session summary embed (fallback when the original message is gone)
 */
async function postSessionSummary(
  client: Client,
  guildId: string,
  session: any,
  duration: number,
  completionType: CompletionType,
  imageUrl?: string,
  note?: string
): Promise<void> {
  try {
    const dest = await getStoredDestination(client, guildId, session);
    if (!dest) return;

    // Remove buttons from original message if it still exists
    if (session.log_message_id) {
      try {
        const originalMessage = await fetchDestinationMessage(dest, session.log_message_id);
        await originalMessage.edit({ components: [] });
      } catch {
        // Original message may have been deleted.
      }
    }

    const embed = await buildSessionEmbed(guildId, session, duration, completionType, imageUrl, note);
    await sendToDestination(dest, { embeds: [embed] });
    sessionMessages.delete(session.user_id);

    console.log(`📊 Posted session summary for ${session.user_name} (${completionType})`);
  } catch (error) {
    console.error('Error posting session summary:', error);
  }
}

/**
 * Update existing session embed with completion status
 */
async function updateSessionEmbed(
  client: Client,
  guildId: string,
  session: any,
  duration: number,
  completionType: CompletionType,
  imageUrl?: string,
  note?: string
): Promise<void> {
  try {
    if (!session.log_message_id) {
      await postSessionSummary(client, guildId, session, duration, completionType, imageUrl, note);
      return;
    }

    const dest = await getStoredDestination(client, guildId, session);
    if (!dest) {
      await postSessionSummary(client, guildId, session, duration, completionType, imageUrl, note);
      return;
    }

    try {
      const message = await fetchDestinationMessage(dest, session.log_message_id);
      if (!message) {
        await postSessionSummary(client, guildId, session, duration, completionType, imageUrl, note);
        return;
      }

      const embed = await buildSessionEmbed(guildId, session, duration, completionType, imageUrl, note);
      await message.edit({ embeds: [embed], components: [] });
      sessionMessages.delete(session.user_id);
      console.log(`✏️ Updated session embed for ${session.user_name} (${completionType})`);
    } catch (error) {
      console.error('Error updating session embed:', error);
      await postSessionSummary(client, guildId, session, duration, completionType, imageUrl, note);
    }
  } catch (error) {
    console.error('Error updating session embed:', error);
  }
}

/**
 * Edit the original session log message from any destination (DM or channel).
 */
export async function updateSessionLogMessage(
  client: Client,
  guildId: string,
  session: any,
  mutate: (embed: EmbedBuilder) => void
): Promise<void> {
  if (!session.log_message_id) return;
  const dest = await getStoredDestination(client, guildId || session.guild_id || 'dm', session);
  if (!dest) return;
  const message = await fetchDestinationMessage(dest, session.log_message_id);
  if (!message?.embeds?.length) return;
  const embed = EmbedBuilder.from(message.embeds[0]);
  mutate(embed);
  await message.edit({ embeds: [embed] });
}

/**
 * Schedule timeout for unresponsive user after leaving
 */
export function scheduleSessionTimeout(
  client: Client,
  guildId: string,
  userId: string,
  userName: string
): void {
  const timeoutKey = `${guildId}-${userId}`;

  if (sessionTimeouts.has(timeoutKey)) {
    const existing = sessionTimeouts.get(timeoutKey)!;
    if (existing.ping) clearTimeout(existing.ping);
    if (existing.final) clearTimeout(existing.final);
  }

  const timeouts: { ping?: NodeJS.Timeout; final?: NodeJS.Timeout } = {};

  // Wait 1 minute, then ping user
  timeouts.ping = setTimeout(async () => {
    try {
      const activeSession = await getActiveSession(userId);
      if (!activeSession) {
        sessionTimeouts.delete(timeoutKey);
        return;
      }

      const activeBreak = await getActiveBreak(userId);
      if (activeBreak) {
        sessionTimeouts.delete(timeoutKey);
        return;
      }

      const guildConfig = loadConfig().guilds[guildId];
      if (!guildConfig) return;

      const guild = client.guilds.cache.get(guildId);
      if (!guild) return;

      let member = guild.members.cache.get(userId);
      if (!member) {
        try {
          member = await guild.members.fetch(userId);
        } catch (error) {
          console.error(`Error fetching member ${userId}:`, error);
        }
      }

      console.log(`[TIMEOUT CHECK] ${userName} voice state: channelId=${member?.voice.channelId}, target=${guildConfig.voiceChannelId}`);

      if (member?.voice.channelId === guildConfig.voiceChannelId) {
        console.log(`✅ ${userName} is back in voice channel, cancelling timeout`);
        sessionTimeouts.delete(timeoutKey);
        return;
      }

      await sendNotification(
        client,
        guildId,
        userId,
        'session',
        `⚠️ <@${userId}> You left the focus session. Please mark your session status within 5 minutes:\n` +
        `• Use \`/finish\` if you completed your task\n` +
        `• Use the ☕ **Break** button on your session log message if you're taking a break\n` +
        `• Use the ⏹️ **Stop (Unfinished)** button on your session log message if the task is unfinished`
      );

      const storedTimeouts = sessionTimeouts.get(timeoutKey);
      if (storedTimeouts) {
        storedTimeouts.final = setTimeout(async () => {
          try {
            const stillActive = await getActiveSession(userId);
            if (!stillActive) {
              sessionTimeouts.delete(timeoutKey);
              return;
            }

            const finalGuild = client.guilds.cache.get(guildId);
            if (finalGuild) {
              const finalConfig = loadConfig().guilds[guildId];
              let member = finalGuild.members.cache.get(userId);
              if (!member) {
                try {
                  member = await finalGuild.members.fetch(userId);
                } catch (error) {
                  console.error(`Error fetching member ${userId}:`, error);
                }
              }

              console.log(`[FINAL TIMEOUT CHECK] ${userName} voice state: channelId=${member?.voice.channelId}, target=${finalConfig?.voiceChannelId}`);

              if (member?.voice.channelId === finalConfig?.voiceChannelId) {
                console.log(`✅ ${userName} returned before final timeout, cancelling`);
                sessionTimeouts.delete(timeoutKey);
                return;
              }
            }

            await completeSession(client, guildId, userId, userName, 'timeout');
            sessionTimeouts.delete(timeoutKey);
          } catch (error) {
            console.error('Error handling final session timeout:', error);
          }
        }, 5 * 60 * 1000);
      }
    } catch (error) {
      console.error('Error handling session timeout:', error);
    }
  }, 60 * 1000);

  sessionTimeouts.set(timeoutKey, timeouts);
}

/**
 * Cancel timeout (user marked session manually)
 */
export function cancelSessionTimeout(guildId: string, userId: string): void {
  const timeoutKey = `${guildId}-${userId}`;
  if (sessionTimeouts.has(timeoutKey)) {
    const timeouts = sessionTimeouts.get(timeoutKey)!;
    if (timeouts.ping) clearTimeout(timeouts.ping);
    if (timeouts.final) clearTimeout(timeouts.final);
    sessionTimeouts.delete(timeoutKey);
  }
}

async function setBreakStatusField(
  client: Client,
  guildId: string,
  userId: string,
  value: string
): Promise<void> {
  const session = await dbGet<any>(
    getDb(),
    'SELECT * FROM sessions WHERE user_id = ? AND leave_time IS NULL ORDER BY join_time DESC LIMIT 1',
    [userId]
  );
  if (!session?.log_message_id) return;

  try {
    const dest = await getStoredDestination(client, guildId, session);
    if (!dest) return;
    const message = await fetchDestinationMessage(dest, session.log_message_id);
    const embed = message.embeds[0];
    if (!embed) return;

    const updatedEmbed = EmbedBuilder.from(embed);
    const fields = updatedEmbed.data.fields || [];
    const breakFieldIndex = fields.findIndex(f => f.name === '☕ Break Status');

    if (breakFieldIndex !== -1) {
      fields[breakFieldIndex] = { name: '☕ Break Status', value, inline: true };
      updatedEmbed.setFields(fields);
      await message.edit({ embeds: [updatedEmbed] });
    }
  } catch (error) {
    console.error('Error updating break status:', error);
  }
}

/**
 * Update session embed to show break status
 */
export async function updateBreakStatus(
  client: Client,
  guildId: string,
  userId: string,
  breakDuration: number,
  breakEndTime: Date
): Promise<void> {
  await setBreakStatusField(
    client,
    guildId,
    userId,
    `On break (${breakDuration}m) - Return by <t:${Math.floor(breakEndTime.getTime() / 1000)}:t>`
  );
}

/**
 * Clear break status on embed when user returns
 */
export async function clearBreakStatus(
  client: Client,
  guildId: string,
  userId: string
): Promise<void> {
  await setBreakStatusField(client, guildId, userId, 'Not on break');
}

/**
 * Schedule break end reminder and timeout
 */
export function scheduleBreakEnd(
  client: Client,
  guildId: string,
  userId: string,
  userName: string,
  breakDuration: number,
  startedAt?: string
): void {
  const breakKey = `${guildId}-${userId}`;

  if (breakTimeouts.has(breakKey)) {
    const timers = breakTimeouts.get(breakKey)!;
    if (timers.reminder) clearTimeout(timers.reminder);
    if (timers.timeout) clearTimeout(timers.timeout);
  }

  if (breakReminders.has(userId)) {
    clearTimeout(breakReminders.get(userId)!);
    breakReminders.delete(userId);
  }

  const timers: { reminder?: NodeJS.Timeout; timeout?: NodeJS.Timeout } = {};
  const elapsedMs = startedAt ? Math.max(0, Date.now() - new Date(startedAt).getTime()) : 0;
  const reminderDelay = Math.max(1000, breakDuration * 60 * 1000 - elapsedMs);
  const timeoutDelay = Math.max(
    reminderDelay + 5 * 60 * 1000,
    (breakDuration + 5) * 60 * 1000 - elapsedMs
  );

  // Ping when break ends
  timers.reminder = setTimeout(async () => {
    try {
      if (guildId === 'dm') {
        await sendSessionReminder(client, guildId, userId, `⏰ <@${userId}> Your break time is up!`, 'break_reminder');
        await logBreakEnd(userId, true).catch(() => undefined);
        breakTimeouts.delete(breakKey);
        return;
      }
      const guildConfig = loadConfig().guilds[guildId];
      if (!guildConfig) return;

      const guild = client.guilds.cache.get(guildId);
      if (!guild) return;
      let member = guild.members.cache.get(userId);
      if (!member) {
        try {
          member = await guild.members.fetch(userId);
        } catch {
          // Member may have left the server.
        }
      }
      const voiceChannel = member?.voice.channel;

      if (!voiceChannel || voiceChannel.id !== guildConfig.voiceChannelId) {
        await sendSessionReminder(client, guildId, userId, `⏰ <@${userId}> Your break time is up! Please return to the focus channel.`, 'break_reminder');
      } else {
        await setBreakStatusField(client, guildId, userId, 'Not on break');
        // User stayed in (or returned to) the channel: close the open break row
        await logBreakEnd(userId, true).catch(() => undefined);
      }
    } catch (error) {
      console.error('Error in break reminder:', error);
    }
  }, reminderDelay);

  // Timeout 5 minutes after break ends
  timers.timeout = setTimeout(async () => {
    try {
      if (guildId === 'dm') {
        await logBreakEnd(userId, false).catch(() => undefined);
        await completeSession(client, guildId, userId, userName, 'timeout');
        breakTimeouts.delete(breakKey);
        return;
      }
      const guildConfig = loadConfig().guilds[guildId];
      if (!guildConfig) return;

      const guild = client.guilds.cache.get(guildId);
      if (!guild) return;

      let member = guild.members.cache.get(userId);
      if (!member) {
        try {
          member = await guild.members.fetch(userId);
        } catch {
          // Member may have left the server.
        }
      }
      const voiceChannel = member?.voice.channel;

      if (!voiceChannel || voiceChannel.id !== guildConfig.voiceChannelId) {
        await sendNotification(client, guildId, userId, 'session', `⚠️ <@${userId}> did not return from break. Session timed out.`);
        // Close the open break record too, so it doesn't stay active forever.
        await logBreakEnd(userId, false).catch(() => undefined);
        await completeSession(client, guildId, userId, userName, 'timeout');
        breakTimeouts.delete(breakKey);
      }
    } catch (error) {
      console.error('Error in break timeout:', error);
    }
  }, timeoutDelay);

  breakTimeouts.set(breakKey, timers);
}

/**
 * Cancel break timers (user returned)
 */
export function cancelBreakTimeout(guildId: string, userId: string): void {
  const breakKey = `${guildId}-${userId}`;
  if (breakTimeouts.has(breakKey)) {
    const timers = breakTimeouts.get(breakKey)!;
    if (timers.reminder) clearTimeout(timers.reminder);
    if (timers.timeout) clearTimeout(timers.timeout);
    breakTimeouts.delete(breakKey);
  }

  const db = getDb();
  if (cachedClient) {
    scheduleBreakReminder(cachedClient, guildId, userId, db).catch(err => {
      console.error('Error rescheduling hourly break reminder:', err);
    });
  }
}

export function setCachedClient(client: Client): void {
  cachedClient = client;
}

async function findRestoreGuildId(client: Client, userId: string): Promise<string | null> {
  const guilds = Object.entries(loadConfig().guilds);
  let fallback: string | null = null;
  for (const [guildId, guildConfig] of guilds) {
    if (!guildConfig.voiceChannelId) continue;
    const guild = client.guilds.cache.get(guildId);
    if (!guild) continue;
    const member = guild.members.cache.get(userId) ?? await guild.members.fetch(userId).catch(() => null);
    if (!member) continue;
    if (fallback === null) fallback = guildId;
    if (member.voice.channelId === guildConfig.voiceChannelId) return guildId;
  }
  return fallback;
}

/**
 * Re-arm timers for open sessions/breaks after a restart.
 */
export async function restoreSessionTimers(client: Client): Promise<void> {
  setCachedClient(client);
  const db = getDb();
  const now = Date.now();
  const openBreaks = await dbAll<any>(db, 'SELECT * FROM breaks WHERE end_time IS NULL');
  const breakUsers = new Set<string>();

  for (const activeBreak of openBreaks) {
    const userId = activeBreak.user_id as string;
    breakUsers.add(userId);
    const guildId = await findRestoreGuildId(client, userId);
    if (!guildId) continue;
    const userName = activeBreak.user_name || userId;
    const elapsedMinutes = (now - new Date(activeBreak.start_time).getTime()) / 60_000;
    if (elapsedMinutes < 0) continue;
    scheduleBreakEnd(
      client,
      guildId,
      userId,
      userName,
      activeBreak.break_duration_minutes,
      activeBreak.start_time
    );
  }

  const openSessions = await dbAll<any>(db, 'SELECT * FROM sessions WHERE leave_time IS NULL');
  for (const session of openSessions) {
    const userId = session.user_id as string;
    if (breakUsers.has(userId)) continue;
    const guildId = await findRestoreGuildId(client, userId);
    if (!guildId) continue;
    const userName = session.user_name || userId;
    await scheduleBreakReminder(client, guildId, userId, db);

    const guild = client.guilds.cache.get(guildId);
    const member = guild?.members.cache.get(userId) ?? await guild?.members.fetch(userId).catch(() => null);
    const guildConfig = loadConfig().guilds[guildId];
    if (!member || member.voice.channelId !== guildConfig?.voiceChannelId) {
      scheduleSessionTimeout(client, guildId, userId, userName);
    }
  }

  console.log(`🔄 Restored timers for ${openBreaks.length} break(s) and ${openSessions.length} open session(s)`);
}

/**
 * Remove sessions that are too short or too long (accidental joins / AFK).
 */
export async function purgeInvalidSessions(): Promise<{ deletedCompleted: number; deletedStale: number }> {
  const policy = getSessionPolicy();
  const result = await deleteInvalidSessions(policy.minMinutes, policy.maxMinutes);
  if (result.deletedCompleted > 0 || result.deletedStale > 0) {
    console.log(
      `🧹 Session cleanup removed ${result.deletedCompleted} completed session(s) outside ` +
      `${policy.minMinutes}-${policy.maxMinutes} min and ${result.deletedStale} stale open session(s).`
    );
  }
  return result;
}

/**
 * Run cleanup at startup and periodically thereafter.
 */
export function startSessionMaintenance(): void {
  purgeInvalidSessions().catch(err => console.error('Error purging invalid sessions on startup:', err));

  const interval = setInterval(() => {
    purgeInvalidSessions().catch(err => console.error('Error purging invalid sessions:', err));
  }, 15 * 60 * 1000);
  if (typeof interval.unref === 'function') interval.unref();

  console.log('🧹 Session maintenance started (discarding sessions outside the configured window)');
}
