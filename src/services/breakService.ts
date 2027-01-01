import {
  StringSelectMenuInteraction,
  EmbedBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
  Client,
  MessageFlags,
} from 'discord.js';
import { getDb } from '../database/db';
import { dbGet } from '../database/helpers';
import { logBreakStart } from '../database/queries';
import { cancelSessionTimeout, scheduleBreakEnd, updateBreakStatus } from './sessionService';
import { getInteractionDisplayName } from '../utils/userNames';
import { buildTextInput } from '../utils/discordComponents';
import { promptBreakReason } from './breakReasonService';

/**
 * Shared break-start flow used by both the select menu and the custom modal.
 * Logs the break, keeps the current focus session open, cancels pending
 * session timeouts and schedules the break reminder/timeout.
 */
export async function startBreak(
  client: Client,
  guildId: string,
  userId: string,
  userName: string,
  focusDuration: number,
  breakDuration: number,
  breakType: string
): Promise<Date> {
  await logBreakStart(userId, userName, focusDuration, breakDuration, breakType);

  const breakEndTime = new Date(Date.now() + breakDuration * 60 * 1000);
  cancelSessionTimeout(guildId, userId);

  await updateBreakStatus(client, guildId, userId, breakDuration, breakEndTime);
  scheduleBreakEnd(client, guildId, userId, userName, breakDuration);
  // Don't block the interaction reply on the reason prompt.
  void promptBreakReason(client, guildId, userId).catch(error =>
    console.error('Error prompting for break reason:', error)
  );

  return breakEndTime;
}

export async function handleBreakSelection(interaction: StringSelectMenuInteraction): Promise<void> {
  try {
    const selectedValue = interaction.values[0];

    // Custom duration (both "custom" and legacy "custom_<focus>" values)
    if (selectedValue === 'custom' || selectedValue.startsWith('custom_')) {
      const modal = new ModalBuilder()
        .setCustomId('custom_break_modal')
        .setTitle('Custom Break Duration');

      const durationInput = buildTextInput({
        id: 'break_minutes',
        label: 'How many minutes do you need?',
        style: TextInputStyle.Short,
        placeholder: 'Enter number of minutes (e.g., 15)',
        required: true,
        minLength: 1,
        maxLength: 3,
      });

      const row = new ActionRowBuilder<TextInputBuilder>().addComponents(durationInput);
      modal.addComponents(row);

      await interaction.showModal(modal);
      return;
    }

    // Support both "short_5" and legacy "short_<focus>_5" value formats
    const parts = selectedValue.split('_');
    const breakType = parts[0];
    const durationPart = parts.length >= 3 ? parts[2] : parts[1];
    const breakDuration = parseInt(durationPart, 10);

    if (
      (breakType !== 'short' && breakType !== 'long') ||
      isNaN(breakDuration) ||
      breakDuration <= 0 ||
      breakDuration > 999
    ) {
      await interaction.reply({
        content: '❌ Invalid break duration!',
        flags: MessageFlags.Ephemeral,
      });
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
      await interaction.reply({
        content: '❌ No active session found!',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const guildId = session.guild_id || interaction.guildId || 'dm';

    const lastBreak = await dbGet<{ end_time?: string }>(
      db,
      'SELECT end_time FROM breaks WHERE user_id = ? AND start_time > ? AND end_time IS NOT NULL ORDER BY start_time DESC LIMIT 1',
      [userId, session.join_time]
    );

    const focusStartTime = lastBreak?.end_time ? new Date(lastBreak.end_time) : new Date(session.join_time);
    const focusDuration = Math.max(0, Math.floor((Date.now() - focusStartTime.getTime()) / (1000 * 60)));

    const breakEndTime = await startBreak(
      interaction.client,
      guildId,
      userId,
      userName,
      focusDuration,
      breakDuration,
      breakType
    );

    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle('☕ Break Started')
      .setDescription(`Enjoy your ${breakType} break!`)
      .addFields(
        { name: '⏱️ Focus Duration', value: `${focusDuration} minutes`, inline: true },
        { name: '☕ Break Duration', value: `${breakDuration} minutes`, inline: true },
        { name: '⏰ Return By', value: `<t:${Math.floor(breakEndTime.getTime() / 1000)}:t>`, inline: true }
      )
      .setFooter({ text: 'Return to the voice channel before time runs out!' })
      .setTimestamp();

    await interaction.update({
      embeds: [embed],
      components: [],
    });
  } catch (error) {
    console.error('Error handling break selection:', error);
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({
        content: '❌ An error occurred while starting your break.',
        flags: MessageFlags.Ephemeral,
      }).catch(() => undefined);
    }
  }
}
