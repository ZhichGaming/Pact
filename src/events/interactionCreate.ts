import {
  Events,
  Interaction,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  ButtonInteraction,
  EmbedBuilder,
  MessageFlags,
} from 'discord.js';
import { handleBreakSelection, startBreak } from '../services/breakService';
import { completeSession, cancelSessionTimeout, handleTimeoutReviewButton, updateSessionLogMessage } from '../services/sessionService';
import { getDb } from '../database/db';
import { dbGet, dbRun } from '../database/helpers';
import { handleStatsPageButton } from '../commands/stats';
import { handlePrioritizationButton, handlePrioritizationSelect } from '../services/prebuiltHabitService';
import { handleStatusPageButton } from '../commands/status';
import { handleConfigButton, handleConfigModal } from '../commands/config';
import { handleSettingsButton, handleSettingsModal, handleSettingsSelectMenu } from '../commands/settings';
import { handleHabitsButton, handleHabitsModal } from '../commands/habits';
import { handleNotesButton, handleNotesModal } from '../commands/notes';
import { handleNoteButton } from '../services/noteService';
import { handleAccountabilityButton } from '../services/accountabilityService';
import { formatTimeInTimeZone, getUserTimeZone } from '../utils/timezone';
import { getInteractionDisplayName } from '../utils/userNames';
import { handleWeeklyPlanButton, handleWeeklyPlanModal } from '../services/selfRegulationService';
import { isExpiredInteractionError, safeErrorReply } from '../utils/interactionResponses';

export const name = Events.InteractionCreate;

export async function execute(interaction: Interaction): Promise<void> {
  if (interaction.isChatInputCommand()) {
    const command = (interaction.client as any).commands.get(interaction.commandName);

    if (!command) {
      console.error(`No command matching ${interaction.commandName} was found.`);
      return;
    }

    try {
      await command.execute(interaction);
    } catch (error) {
      console.error(`Error executing ${interaction.commandName}:`, error);
      if (!isExpiredInteractionError(error)) {
        await safeErrorReply(interaction, 'There was an error while executing this command!');
      }
    }
    return;
  }

  if (interaction.isAutocomplete()) {
    const command = (interaction.client as any).commands.get(interaction.commandName);
    if (command?.autocomplete) {
      try {
        await command.autocomplete(interaction);
      } catch (error) {
        console.error(`Error in ${interaction.commandName} autocomplete:`, error);
      }
    }
    return;
  }

  try {
    if (interaction.isStringSelectMenu()) {
      if (interaction.customId === 'break_duration') {
        await handleBreakSelection(interaction);
      } else if (interaction.customId === 'select_task') {
        await handleTaskSelection(interaction);
      } else if (interaction.customId === 'settings_flags_select' || interaction.customId === 'settings_prebuilt_select') {
        await handleSettingsSelectMenu(interaction);
      } else if (interaction.customId.startsWith('prioritize_task:')) {
        await handlePrioritizationSelect(interaction);
      }
    } else if (interaction.isModalSubmit()) {
      if (interaction.customId === 'custom_break_modal') {
        await handleCustomBreakModal(interaction);
      } else if (interaction.customId.startsWith('weekly_plan_modal:')) {
        await handleWeeklyPlanModal(interaction);
      } else if (interaction.customId.startsWith('config_')) {
        await handleConfigModal(interaction);
      } else if (interaction.customId.startsWith('settings_')) {
        await handleSettingsModal(interaction);
      } else if (interaction.customId.startsWith('habits_')) {
        await handleHabitsModal(interaction);
      } else if (interaction.customId.startsWith('notes_')) {
        await handleNotesModal(interaction);
      }
    } else if (interaction.isButton()) {
      if (interaction.customId.startsWith('prioritize_none:')) {
        await handlePrioritizationButton(interaction);
      } else if (interaction.customId.startsWith('timeout_review:')) {
        await handleTimeoutReviewButton(interaction);
      } else if (interaction.customId.startsWith('session_')) {
        await handleSessionButton(interaction);
      } else if (interaction.customId.startsWith('status_')) {
        await handleStatusPageButton(interaction);
      } else if (interaction.customId.startsWith('config_')) {
        await handleConfigButton(interaction);
      } else if (interaction.customId.startsWith('settings_')) {
        await handleSettingsButton(interaction);
      } else if (interaction.customId.startsWith('habits_')) {
        await handleHabitsButton(interaction);
      } else if (interaction.customId.startsWith('notes_')) {
        await handleNotesButton(interaction);
      } else if (interaction.customId.startsWith('stats:')) {
        await handleStatsPageButton(interaction);
      } else if (interaction.customId.startsWith('note:')) {
        await handleNoteButton(interaction);
      } else if (interaction.customId.startsWith('acct:')) {
        await handleAccountabilityButton(interaction);
      } else if (interaction.customId.startsWith('weekly_plan:')) {
        await handleWeeklyPlanButton(interaction);
      }
    }
  } catch (error) {
    console.error('Error handling interaction component:', error);
    if (!isExpiredInteractionError(error)) {
      await safeErrorReply(interaction, '❌ Something went wrong while handling that action.');
    }
  }
}

async function handleSessionButton(interaction: ButtonInteraction): Promise<void> {
  try {
    // Defer reply immediately to prevent timeout (Discord requires response within 3 seconds)
    await interaction.deferReply();

    const [, action, sessionIdStr] = interaction.customId.split('_');
    const sessionId = parseInt(sessionIdStr, 10);

    const db = getDb();
    const session = await dbGet<any>(db, 'SELECT * FROM sessions WHERE id = ?', [sessionId]);

    if (!session) {
      await interaction.editReply({ content: '❌ Session not found.' });
      return;
    }

    const guildId = session.guild_id || interaction.guildId || 'dm';

    if (session.user_id !== interaction.user.id) {
      await interaction.editReply({ content: '❌ This is not your session!' });
      return;
    }

    if (session.leave_time) {
      await interaction.editReply({ content: '❌ This session has already ended.' });
      return;
    }

    cancelSessionTimeout(guildId, interaction.user.id);

    if (action === 'finish') {
      const result = await completeSession(
        interaction.client,
        guildId,
        interaction.user.id,
        getInteractionDisplayName(interaction),
        'finished'
      );
      await interaction.editReply({
        content:
          `✅ Session marked as completed${result ? ` (${result.durationMinutes}m)` : ''}! ` +
          (interaction.guildId ? 'Use `/upload` to add a screenshot if you have one.' : ''),
      });
    } else if (action === 'stop') {
      const result = await completeSession(
        interaction.client,
        guildId,
        interaction.user.id,
        getInteractionDisplayName(interaction),
        'stopped'
      );
      await interaction.editReply({
        content: `⏹️ Session marked as stopped (unfinished)${result ? ` (${result.durationMinutes}m)` : ''}.`,
      });
    } else if (action === 'break') {
      const lastBreak = await dbGet<{ end_time?: string }>(
        db,
        'SELECT end_time FROM breaks WHERE user_id = ? AND start_time > ? AND end_time IS NOT NULL ORDER BY start_time DESC LIMIT 1',
        [interaction.user.id, session.join_time]
      );

      const focusStartTime = lastBreak?.end_time ? new Date(lastBreak.end_time) : new Date(session.join_time);
      const focusDuration = Math.max(0, Math.floor((Date.now() - focusStartTime.getTime()) / (1000 * 60)));
      const shortBreak = Math.max(1, Math.floor(focusDuration * 0.2));
      const longBreak = Math.max(2, Math.floor(focusDuration * 0.6));

      const options: Array<{ label: string; description: string; value: string }> = [];
      options.push({
        label: `Short Break (${shortBreak} min)`,
        description: '20% of your focus time (Flowmodoro)',
        value: `short_${shortBreak}`,
      });
      if (longBreak !== shortBreak) {
        options.push({
          label: `Long Break (${longBreak} min)`,
          description: '60% of your focus time (Flowmodoro)',
          value: `long_${longBreak}`,
        });
      }
      options.push({
        label: 'Custom Duration',
        description: 'Choose your own break time',
        value: 'custom',
      });

      const row = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId('break_duration')
          .setPlaceholder('Select break duration')
          .addOptions(options)
      );

      await interaction.editReply({
        content: `☕ **Break Time!**\n\nYou focused for **${focusDuration} minutes**. Choose your break duration:`,
        components: [row],
      });
    }
  } catch (error) {
    console.error('Error handling session button:', error);
    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({ content: '❌ An error occurred.' });
      } else {
        await interaction.reply({ content: '❌ An error occurred.', flags: MessageFlags.Ephemeral });
      }
    } catch (replyError) {
      console.error('Failed to send error message:', replyError);
    }
  }
}

async function handleCustomBreakModal(interaction: any): Promise<void> {
  try {
    const breakMinutes = parseInt(interaction.fields.getTextInputValue('break_minutes'), 10);

    if (isNaN(breakMinutes) || breakMinutes <= 0 || breakMinutes > 999) {
      await interaction.reply({
        content: '❌ Please enter a valid number between 1 and 999 minutes.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (!interaction.guildId && interaction.guild) {
      await interaction.reply({ content: '❌ This can only be used in a server.', flags: MessageFlags.Ephemeral });
      return;
    }

    const userId = interaction.user.id;
    const userName = getInteractionDisplayName(interaction);
    const db = getDb();

    const session = await dbGet<any>(
      db,
      'SELECT * FROM sessions WHERE user_id = ? AND leave_time IS NULL ORDER BY join_time DESC LIMIT 1',
      [userId]
    );

    if (!session) {
      await interaction.reply({ content: '❌ No active session found!', flags: MessageFlags.Ephemeral });
      return;
    }

    const lastBreak = await dbGet<{ end_time?: string }>(
      db,
      'SELECT end_time FROM breaks WHERE user_id = ? AND start_time > ? AND end_time IS NOT NULL ORDER BY start_time DESC LIMIT 1',
      [userId, session.join_time]
    );

    const focusStartTime = lastBreak?.end_time ? new Date(lastBreak.end_time) : new Date(session.join_time);
    const focusDuration = Math.max(0, Math.floor((Date.now() - focusStartTime.getTime()) / (1000 * 60)));

    const breakEndTime = await startBreak(
      interaction.client,
      session.guild_id || interaction.guildId || 'dm',
      userId,
      userName,
      focusDuration,
      breakMinutes,
      'custom'
    );

    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle('☕ Break Started')
      .setDescription('Enjoy your custom break!')
      .addFields(
        { name: '⏱️ Focus Duration', value: `${focusDuration} minutes`, inline: true },
        { name: '☕ Break Duration', value: `${breakMinutes} minutes`, inline: true },
        { name: '⏰ Return By', value: `<t:${Math.floor(breakEndTime.getTime() / 1000)}:t>`, inline: true }
      )
      .setFooter({ text: 'Return to the voice channel before time runs out!' })
      .setTimestamp();

    await interaction.reply({ embeds: [embed] });
  } catch (error) {
    console.error('Error handling custom break modal:', error);
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({
        content: '❌ An error occurred while starting your break.',
        flags: MessageFlags.Ephemeral,
      }).catch(() => undefined);
    }
  }
}

async function handleTaskSelection(interaction: any): Promise<void> {
  try {
    const userId = interaction.user.id;
    const guildId = interaction.guildId as string | undefined;
    const selectedValue: string = interaction.values[0];

    // New format: "<eventId>|<epochMs>|<taskName>"
    // Legacy format: "<eventId>|<taskName>|<isoStart>"
    const parts = selectedValue.split('|');
    let taskId: string;
    let taskName: string;
    let startMs: number;

    if (parts.length >= 3 && /^\d+$/.test(parts[1])) {
      taskId = parts[0];
      startMs = parseInt(parts[1], 10);
      taskName = parts.slice(2).join('|');
    } else if (parts.length >= 3) {
      taskId = parts[0];
      taskName = parts[1];
      startMs = Date.parse(parts.slice(2).join('|'));
    } else {
      taskId = parts[0] || '';
      taskName = parts[1] || 'Untitled';
      startMs = NaN;
    }

    if (!taskId || !Number.isFinite(startMs)) {
      await interaction.update({
        content: '❌ This task list is outdated. Please run `/link` again.',
        components: [],
      });
      return;
    }

    const db = getDb();
    const session = await dbGet<any>(
      db,
      'SELECT * FROM sessions WHERE user_id = ? AND leave_time IS NULL ORDER BY join_time DESC LIMIT 1',
      [userId]
    );

    if (!session) {
      await interaction.update({ content: '❌ No active session found!', components: [] });
      return;
    }

    const taskStartISO = new Date(startMs).toISOString();
    await dbRun(
      db,
      `UPDATE sessions
       SET task_id = ?, task_name = ?, task_start_time = ?
       WHERE id = ?`,
      [taskId, taskName, taskStartISO, session.id]
    );

    const timezone = await getUserTimeZone(userId, guildId);
    const timeStr = formatTimeInTimeZone(new Date(startMs), timezone);

    await interaction.update({
      content: `✅ **Task Linked!**\n\nYour session is now associated with:\n📋 **${taskName}**\n🕐 Scheduled for ${timeStr}`,
      components: [],
    });

    // Update the session log message to show the linked task
    if (session.log_message_id && guildId) {
      try {
        await updateSessionLogMessage(interaction.client, guildId, session, embed => {
          const existingFields = embed.data.fields || [];
          const taskFieldIndex = existingFields.findIndex((f: any) => f.name === '📋 Current Task');
          const taskField = {
            name: '📋 Current Task',
            value: `${taskName} (${timeStr})`,
            inline: false,
          };
          if (taskFieldIndex >= 0) existingFields[taskFieldIndex] = taskField;
          else existingFields.push(taskField);
          embed.setFields(existingFields);
        });
      } catch (error) {
        console.error('Error updating session message:', error);
      }
    }

    console.log(`📋 Linked session for ${interaction.user.username} to task: ${taskName}`);
  } catch (error) {
    console.error('Error handling task selection:', error);
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({
        content: '❌ An error occurred while linking the task.',
        flags: MessageFlags.Ephemeral,
      });
    }
  }
}
