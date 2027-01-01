import {
  ActionRowBuilder,
  ChatInputCommandInteraction,
  EmbedBuilder,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
} from 'discord.js';
import { getDb } from '../database/db';
import { dbGet, dbRun } from '../database/helpers';
import { getActiveSession } from '../database/queries';
import {
  cancelSessionTimeout,
  completeSession,
  getEffectiveSessionDurationMinutes,
} from '../services/sessionService';
import { loadConfig } from '../utils/config';
import { getUserTasks } from '../services/taskService';
import { logError } from '../utils/errorLogger';
import { getInteractionDisplayName } from '../utils/userNames';
import {
  addDaysToDateKey,
  formatTimeInTimeZone,
  getDateKeyInTimeZone,
  getDayBoundsInTimeZone,
  getUserTimeZone,
  zonedDateTimeToUtcForDateKey,
} from '../utils/timezone';

function formatDurationLabel(minutes: number): string {
  const safe = Math.max(0, Math.floor(minutes));
  const hours = Math.floor(safe / 60);
  const mins = safe % 60;
  return hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;
}

function isImageAttachment(attachment: { contentType?: string | null; name?: string | null; url: string }): boolean {
  if (attachment.contentType?.startsWith('image/')) return true;
  return /\.(png|jpe?g|gif|webp|bmp)(\?|$)/i.test(attachment.name ?? attachment.url);
}

export const data = new SlashCommandBuilder()
  .setName('session')
  .setDescription('Manage your focus session: finish, stop, break, link a task, add proof, or adjust time')
  .addSubcommand(sub =>
    sub
      .setName('finish')
      .setDescription('Mark your active focus session as completed')
      .addAttachmentOption(opt =>
        opt.setName('image').setDescription('Optional proof screenshot of your completed work').setRequired(false)
      )
  )
  .addSubcommand(sub =>
    sub
      .setName('stop')
      .setDescription('Mark your active focus session as stopped (unfinished)')
      .addStringOption(opt =>
        opt.setName('reason').setDescription('Optional reason why you stopped').setMaxLength(500).setRequired(false)
      )
  )
  .addSubcommand(sub =>
    sub.setName('break').setDescription('Take a Flowmodoro break (short, long, or custom duration)')
  )
  .addSubcommand(sub =>
    sub.setName('task').setDescription('Link your active session to a calendar task from today')
  )
  .addSubcommand(sub =>
    sub
      .setName('upload')
      .setDescription('Add or replace a screenshot for your most recent completed session')
      .addAttachmentOption(opt =>
        opt.setName('image').setDescription('Screenshot of your completed work').setRequired(true)
      )
  )
  .addSubcommand(sub =>
    sub
      .setName('modify')
      .setDescription('Adjust the end time of your most recent session (within 24 hours)')
      .addStringOption(opt =>
        opt
          .setName('time')
          .setDescription('New end time in HH:MM (24h) using your timezone')
          .setRequired(true)
      )
  );

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  try {
    if (!interaction.guildId) {
      await interaction.reply({ content: '❌ This command can only be used in a server.', ephemeral: true });
      return;
    }

    const sub = interaction.options.getSubcommand();
    const guildId = interaction.guildId;
    const userId = interaction.user.id;
    const userName = getInteractionDisplayName(interaction);

    if (sub === 'finish') {
      await handleFinish(interaction, guildId, userId, userName);
    } else if (sub === 'stop') {
      await handleStop(interaction, guildId, userId, userName);
    } else if (sub === 'break') {
      await handleBreak(interaction, userId);
    } else if (sub === 'task') {
      await handleTask(interaction, guildId, userId);
    } else if (sub === 'upload') {
      await handleUpload(interaction, guildId, userId);
    } else if (sub === 'modify') {
      await handleModify(interaction, guildId, userId);
    } else {
      await interaction.reply({ content: 'Unknown session subcommand.', ephemeral: true });
    }
  } catch (error) {
    console.error('Error in /session command:', error);
    await logError(error instanceof Error ? error : new Error(String(error)), 'Session Command', false);
    if (interaction.replied || interaction.deferred) {
      await interaction.editReply({ content: '❌ An error occurred while handling your session.' }).catch(() => undefined);
    } else {
      await interaction.reply({ content: '❌ An error occurred while handling your session.', ephemeral: true }).catch(() => undefined);
    }
  }
}

async function handleFinish(
  interaction: ChatInputCommandInteraction,
  guildId: string,
  userId: string,
  userName: string
): Promise<void> {
  await interaction.deferReply();

  const activeSession = await getActiveSession(userId);
  if (!activeSession) {
    await interaction.editReply({ content: "❌ You don't have an active focus session to finish." });
    return;
  }

  const attachment = interaction.options.getAttachment('image');
  let imageUrl: string | undefined;
  if (attachment) {
    if (!isImageAttachment(attachment)) {
      await interaction.editReply({ content: '❌ Please upload a valid image file.' });
      return;
    }
    imageUrl = attachment.url;
  }

  cancelSessionTimeout(guildId, userId);
  const result = await completeSession(interaction.client, guildId, userId, userName, 'finished', imageUrl);
  if (!result) {
    await interaction.editReply({ content: '❌ Could not complete your session. Please try again.' });
    return;
  }

  const durationText = formatDurationLabel(result.durationMinutes);
  await interaction.editReply({
    content: result.discardedNote
      ? `${result.discardedNote}`
      : `✅ Great work! Your focus session of **${durationText}** has been marked as completed.${
          imageUrl ? '\n📸 Progress screenshot saved!' : ''
        }`,
  });
}

async function handleStop(
  interaction: ChatInputCommandInteraction,
  guildId: string,
  userId: string,
  userName: string
): Promise<void> {
  await interaction.deferReply();

  const activeSession = await getActiveSession(userId);
  if (!activeSession) {
    await interaction.editReply({ content: "❌ You don't have an active focus session to stop." });
    return;
  }

  const reason = interaction.options.getString('reason')?.trim() || undefined;
  cancelSessionTimeout(guildId, userId);
  const result = await completeSession(interaction.client, guildId, userId, userName, 'stopped', undefined, reason);
  if (!result) {
    await interaction.editReply({ content: '❌ Could not stop your session. Please try again.' });
    return;
  }

  const durationText = formatDurationLabel(result.durationMinutes);
  const reasonLine = reason ? `\n📝 Reason: ${reason}` : '';
  await interaction.editReply({
    content: result.discardedNote
      ? `${result.discardedNote}${reasonLine}`
      : `⏹️ Your focus session of **${durationText}** has been stopped and marked as unfinished.${reasonLine}`,
  });
}

async function handleBreak(interaction: ChatInputCommandInteraction, userId: string): Promise<void> {
  const activeSession = await getActiveSession(userId);
  if (!activeSession) {
    await interaction.reply({
      content: '❌ You need to be in an active focus session to take a break!',
      ephemeral: true,
    });
    return;
  }

  const db = getDb();
  const lastBreak = await dbGet<{ end_time?: string }>(
    db,
    'SELECT end_time FROM breaks WHERE user_id = ? AND start_time > ? AND end_time IS NOT NULL ORDER BY start_time DESC LIMIT 1',
    [userId, activeSession.join_time]
  );

  const focusStartTime = lastBreak?.end_time ? new Date(lastBreak.end_time) : new Date(activeSession.join_time);
  const focusDurationMinutes = Math.max(0, Math.floor((Date.now() - focusStartTime.getTime()) / (1000 * 60)));

  if (focusDurationMinutes < 5) {
    await interaction.reply({
      content: '❌ You need to focus for at least 5 minutes before taking a break!',
      ephemeral: true,
    });
    return;
  }

  const shortBreak = Math.max(1, Math.floor(focusDurationMinutes * 0.2));
  const longBreak = Math.max(2, Math.floor(focusDurationMinutes * 0.6));

  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('☕ Break Time!')
    .setDescription(`You've focused for **${focusDurationMinutes} minutes**.\nChoose your break duration:`)
    .addFields(
      { name: '⏱️ Short Break (20%)', value: `${shortBreak} minutes`, inline: true },
      { name: '⏱️ Long Break (60%)', value: `${longBreak} minutes`, inline: true },
      { name: '✏️ Custom', value: 'Choose your own duration', inline: true }
    )
    .setFooter({ text: 'Flowmodoro Framework' })
    .setTimestamp();

  const options: Array<{ label: string; description: string; value: string; emoji: string }> = [
    {
      label: `Short Break (${shortBreak} min)`,
      description: '20% of your focus time',
      value: `short_${shortBreak}`,
      emoji: '⚡',
    },
  ];
  if (longBreak !== shortBreak) {
    options.push({
      label: `Long Break (${longBreak} min)`,
      description: '60% of your focus time',
      value: `long_${longBreak}`,
      emoji: '🌙',
    });
  }
  options.push({
    label: 'Custom Duration',
    description: 'Set your own break time',
    value: 'custom',
    emoji: '✏️',
  });

  const row = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('break_duration')
      .setPlaceholder('Select break duration')
      .addOptions(options)
  );

  await interaction.reply({ embeds: [embed], components: [row] });
}

async function handleTask(
  interaction: ChatInputCommandInteraction,
  guildId: string,
  userId: string
): Promise<void> {
  const db = getDb();
  const session = await dbGet<any>(
    db,
    'SELECT * FROM sessions WHERE user_id = ? AND leave_time IS NULL ORDER BY join_time DESC LIMIT 1',
    [userId]
  );
  if (!session) {
    await interaction.reply({
      content: "❌ You don't have an active focus session. Join the focus voice channel first!",
      ephemeral: true,
    });
    return;
  }

  const timezone = await getUserTimeZone(userId, guildId);
  const { start: today, end: tomorrow } = getDayBoundsInTimeZone(new Date(), timezone);
  const events = await getUserTasks(guildId, userId, today, tomorrow);

  if (events.length === 0) {
    await interaction.reply({
      content: '📅 No tasks found for today. Connect Google Calendar with `/calendar add` or Notion with `/notion connect`.',
      ephemeral: true,
    });
    return;
  }

  const options = events.slice(0, 25).map(event => {
    const startTime = event.start;
    const timeStr = formatTimeInTimeZone(startTime, timezone);
    const startMs = startTime.getTime();
    const cleanName = String(event.name).replace(/\|/g, '/');
    // Discord select option values are capped at 100 characters. Keep the full
    // task ID and trim the display name only if necessary.
    const fixedLen = String(event.id).length + String(startMs).length + 2;
    const maxNameLen = Math.max(0, 100 - fixedLen);
    const value = `${event.id}|${startMs}|${cleanName.slice(0, maxNameLen)}`;

    return {
      label: String(event.name).slice(0, 100),
      description: `${timeStr} - ${event.calendarLabel}`.slice(0, 100),
      value: value.slice(0, 100),
    };
  });

  const row = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('select_task')
      .setPlaceholder('Choose a task from your calendar')
      .addOptions(options)
  );

  await interaction.reply({
    content: `📋 **Select Task** (${timezone})\n\nChoose which calendar task you're working on:`,
    components: [row],
  });
}

async function handleUpload(
  interaction: ChatInputCommandInteraction,
  guildId: string,
  userId: string
): Promise<void> {
  await interaction.deferReply();

  const attachment = interaction.options.getAttachment('image', true);
  if (!isImageAttachment(attachment)) {
    await interaction.editReply({ content: '❌ Please upload an image file (PNG, JPG, GIF, etc.).' });
    return;
  }

  const db = getDb();
  const session = await dbGet<any>(
    db,
    `SELECT * FROM sessions
     WHERE user_id = ? AND leave_time IS NOT NULL
     ORDER BY leave_time DESC
     LIMIT 1`,
    [userId]
  );

  if (!session) {
    await interaction.editReply({ content: '❌ No completed sessions found!' });
    return;
  }

  const previousImage = session.completion_image_url;
  await dbRun(db, 'UPDATE sessions SET completion_image_url = ? WHERE id = ?', [attachment.url, session.id]);

  if (session.log_message_id) {
    try {
      const guildConfig = loadConfig().guilds[guildId];
      const logChannelId = guildConfig?.logChannelId;
      if (logChannelId && interaction.guild) {
        let channel: any = interaction.guild.channels.cache.get(logChannelId);
        if (!channel) {
          channel = await interaction.guild.channels.fetch(logChannelId).catch(() => null);
        }
        if (channel?.isTextBased() && 'messages' in channel) {
          const message = await channel.messages.fetch(session.log_message_id);
          if (message.embeds.length > 0) {
            const updatedEmbed = EmbedBuilder.from(message.embeds[0]).setImage(attachment.url);
            await message.edit({ embeds: [updatedEmbed] });
          }
        }
      }
    } catch (error) {
      console.error('Error updating log message with image:', error);
    }
  }

  const duration = typeof session.duration_minutes === 'number'
    ? session.duration_minutes
    : Math.floor((new Date(session.leave_time).getTime() - new Date(session.join_time).getTime()) / 60000);
  const durationText = formatDurationLabel(duration);

  await interaction.editReply({
    content: `📸 Screenshot submitted for session #${session.id} (${durationText})!${
      previousImage && previousImage !== attachment.url ? '\n_Previous image has been replaced._' : ''
    }`,
  });

  console.log(`📸 Image submitted for session #${session.id} by ${interaction.user.username}`);
}

async function handleModify(
  interaction: ChatInputCommandInteraction,
  guildId: string,
  userId: string
): Promise<void> {
  await interaction.deferReply({ ephemeral: true });

  const timeInput = interaction.options.getString('time', true).trim();
  const match = timeInput.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) {
    await interaction.editReply({ content: '❌ Time format is invalid. Please use HH:MM (e.g. 14:30).' });
    return;
  }

  const inputHours = parseInt(match[1], 10);
  const inputMinutes = parseInt(match[2], 10);
  if (inputHours > 23 || inputMinutes > 59) {
    await interaction.editReply({ content: '❌ Time is out of range. Use 00:00–23:59.' });
    return;
  }

  const db = getDb();
  const session = await dbGet<any>(
    db,
    'SELECT * FROM sessions WHERE user_id = ? AND leave_time IS NOT NULL ORDER BY leave_time DESC LIMIT 1',
    [userId]
  );
  if (!session) {
    await interaction.editReply({ content: '❌ No recent completed sessions found.' });
    return;
  }

  const sessionEndTime = new Date(session.leave_time);
  const sessionStartTime = new Date(session.join_time);
  const now = new Date();
  const hoursSince = (now.getTime() - sessionEndTime.getTime()) / (1000 * 60 * 60);
  if (hoursSince > 24) {
    await interaction.editReply({ content: '❌ Can only modify sessions within the last 24 hours.' });
    return;
  }

  const timezone = await getUserTimeZone(userId, guildId);
  const endDateKey = getDateKeyInTimeZone(sessionEndTime, timezone);
  let candidateDateKey = endDateKey;
  let newEndTime = zonedDateTimeToUtcForDateKey(candidateDateKey, inputHours, inputMinutes, timezone);
  if (newEndTime.getTime() > now.getTime()) {
    candidateDateKey = addDaysToDateKey(candidateDateKey, -1);
    newEndTime = zonedDateTimeToUtcForDateKey(candidateDateKey, inputHours, inputMinutes, timezone);
  }

  if (newEndTime.getTime() <= sessionStartTime.getTime()) {
    await interaction.editReply({ content: '❌ New end time cannot be before or equal to the session start time.' });
    return;
  }
  if (newEndTime.getTime() > now.getTime()) {
    await interaction.editReply({ content: '❌ New end time cannot be in the future.' });
    return;
  }

  const newDuration = await getEffectiveSessionDurationMinutes(userId, sessionStartTime, newEndTime);
  if (newDuration <= 0) {
    await interaction.editReply({ content: '❌ New session duration must be at least 1 minute.' });
    return;
  }

  await dbRun(
    db,
    'UPDATE sessions SET leave_time = ?, duration_minutes = ? WHERE id = ?',
    [newEndTime.toISOString(), newDuration, session.id]
  );

  // Best-effort update of the original session log embed.
  try {
    const logChannelId = loadConfig().guilds[guildId]?.logChannelId;
    if (session.log_message_id && logChannelId && interaction.guild) {
      let logChannel: any = interaction.guild.channels.cache.get(logChannelId);
      if (!logChannel) {
        logChannel = await interaction.guild.channels.fetch(logChannelId).catch(() => null);
      }
      if (logChannel?.isTextBased() && 'messages' in logChannel) {
        const message = await logChannel.messages.fetch(session.log_message_id);
        if (message.embeds.length > 0) {
          const embed = EmbedBuilder.from(message.embeds[0]);
          const fields = embed.data.fields || [];
          const durationIdx = fields.findIndex((f: any) => f.name === '⏱️ Duration');
          if (durationIdx >= 0) {
            fields[durationIdx] = { name: '⏱️ Duration', value: formatDurationLabel(newDuration), inline: true };
          }
          const endedIdx = fields.findIndex((f: any) => f.name === '🕐 Ended');
          if (endedIdx >= 0) {
            fields[endedIdx] = {
              name: '🕐 Ended',
              value: `<t:${Math.floor(newEndTime.getTime() / 1000)}:t>`,
              inline: true,
            };
          }
          embed.setFields(fields);
          await message.edit({ embeds: [embed] });
        }
      }
    }
  } catch (error) {
    console.error('Error updating session log embed after modify:', error);
  }

  const oldDuration = Number(session.duration_minutes) || 0;
  const durationChange = newDuration - oldDuration;
  const changeSign = durationChange > 0 ? '+' : '';
  const endTimeChange = Math.floor((newEndTime.getTime() - sessionEndTime.getTime()) / 60000);

  await interaction.editReply({
    content:
      `✅ Session #${session.id} end time adjusted by ${endTimeChange} minutes.\n` +
      `**New session duration**: ${newDuration} minutes (${changeSign}${durationChange} minutes change).\n` +
      `**New end time:** <t:${Math.floor(newEndTime.getTime() / 1000)}:F> (${timezone})`,
  });

  console.log(`📝 User ${userId} modified session #${session.id} to new end time ${newEndTime.toISOString()}`);
}
