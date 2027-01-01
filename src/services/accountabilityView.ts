import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChatInputCommandInteraction,
  EmbedBuilder,
  SlashCommandBuilder,
  MessageFlags,
} from 'discord.js';
import { getDb } from '../database/db';
import { dbAll, dbGet, dbRun } from '../database/helpers';
import {
  ensureAccountabilitySettings,
  getAccountabilitySettings,
  isLockdownActive,
  upsertAccountabilitySettings,
} from '../services/accountabilityService';
import { getUserTimeZone, normalizeHHMM } from '../utils/timezone';
import { formatNoteDateTime } from '../utils/timeParsing';

function boolLabel(value: boolean): string {
  return value ? 'enabled' : 'disabled';
}

export const data = new SlashCommandBuilder()
  .setName('accountability')
  .setDescription('Link accountability partners and configure notifications')
  .addSubcommand(sub =>
    sub
      .setName('invite')
      .setDescription('Ask another user to be your accountability partner (via DM)')
      .addUserOption(opt =>
        opt.setName('user').setDescription('The user to invite').setRequired(true)
      )
  )
  .addSubcommand(sub => sub.setName('partners').setDescription('Show your accountability partners and pending requests'))
  .addSubcommand(sub =>
    sub
      .setName('remove')
      .setDescription('Remove an accountability partner link')
      .addUserOption(opt =>
        opt.setName('user').setDescription('The partner to remove').setRequired(true)
      )
  )
  .addSubcommand(sub =>
    sub
      .setName('config')
      .setDescription('Configure your accountability conditions')
      .addBooleanOption(opt => opt.setName('enabled').setDescription('Enable or disable accountability notifications').setRequired(false))
      .addIntegerOption(opt =>
        opt
          .setName('completion_threshold')
          .setDescription('Minimum daily task completion percentage (0-100)')
          .setRequired(false)
          .setMinValue(0)
          .setMaxValue(100)
      )
      .addIntegerOption(opt =>
        opt
          .setName('start_grace_minutes')
          .setDescription('Minutes after a task starts before a not-started alert')
          .setRequired(false)
          .setMinValue(0)
          .setMaxValue(1440)
      )
      .addStringOption(opt =>
        opt.setName('daily_check_time').setDescription('Local time for daily completion-rate check (HH:MM, default 20:00)').setRequired(false)
      )
      .addBooleanOption(opt => opt.setName('notify_not_started').setDescription('Notify when a scheduled task has not been started').setRequired(false))
      .addBooleanOption(opt => opt.setName('notify_completion_rate').setDescription('Notify when daily completion rate is below target').setRequired(false))
      .addBooleanOption(opt => opt.setName('notify_habit_missed').setDescription('Notify when a custom habit deadline is missed').setRequired(false))
  )
  .addSubcommand(sub => sub.setName('status').setDescription('Show your accountability settings and partners'));

export async function execute(interaction: ChatInputCommandInteraction, forcedSub?: string): Promise<void> {
  try {
    if (!interaction.guildId) {
      await interaction.reply({ content: 'This command can only be used in a server.', flags: MessageFlags.Ephemeral });
      return;
    }

    const sub = forcedSub ?? interaction.options.getSubcommand();
    const db = getDb();
    const userId = interaction.user.id;
    const guildId = interaction.guildId;

    if (sub === 'invite') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const target = interaction.options.getUser('user', true);
      if (target.bot) {
        await interaction.editReply({ content: 'You cannot invite a bot.' });
        return;
      }
      if (target.id === userId) {
        await interaction.editReply({ content: 'You cannot invite yourself.' });
        return;
      }

      const existing = await dbGet<any>(
        db,
        `SELECT * FROM accountability_links
         WHERE status = 'accepted'
           AND ((user_id = ? AND partner_user_id = ?) OR (user_id = ? AND partner_user_id = ?))`,
        [userId, target.id, target.id, userId]
      );
      if (existing) {
        await interaction.editReply({ content: `<@${target.id}> is already your accountability partner.` });
        return;
      }

      const nowIso = new Date().toISOString();
      await dbRun(
        db,
        `INSERT INTO accountability_links
         (user_id, partner_user_id, requested_by, guild_id, status, created_at, accepted_at)
         VALUES (?, ?, ?, ?, 'pending', ?, NULL)
         ON CONFLICT(user_id, partner_user_id) DO UPDATE SET
           requested_by = excluded.requested_by,
           guild_id = excluded.guild_id,
           status = 'pending',
           created_at = excluded.created_at,
           accepted_at = NULL`,
        [userId, target.id, userId, guildId, nowIso]
      );
      const link = await dbGet<{ id: number }>(
        db,
        'SELECT id FROM accountability_links WHERE user_id = ? AND partner_user_id = ?',
        [userId, target.id]
      );
      if (!link) {
        await interaction.editReply({ content: 'Failed to create the accountability request.' });
        return;
      }

      const guildName = interaction.guild?.name ?? 'this server';
      const embed = new EmbedBuilder()
        .setColor(0x5865f2)
        .setTitle('Accountability partner request')
        .setDescription(
          `<@${userId}> wants you to be their accountability partner in **${guildName}**.\n\n` +
            'If you accept, you will both get DM notifications when accountability conditions are triggered.'
        );
      const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`acct:accept:${link.id}`)
          .setLabel('Accept')
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId(`acct:decline:${link.id}`)
          .setLabel('Decline')
          .setStyle(ButtonStyle.Danger)
      );

      try {
        const targetUser = await interaction.client.users.fetch(target.id);
        await targetUser.send({ embeds: [embed], components: [buttons] });
      } catch (error) {
        await dbRun(db, 'DELETE FROM accountability_links WHERE id = ?', [link.id]);
        await interaction.editReply({
          content: `Could not DM <@${target.id}>. They need to allow direct messages from server members.`,
        });
        return;
      }

      await ensureAccountabilitySettings(userId, guildId);
      await interaction.editReply({ content: `Sent an accountability partner request to <@${target.id}>.` });
      return;
    }

    if (sub === 'partners') {
      const rows = await dbAll<any>(
        db,
        `SELECT * FROM accountability_links
         WHERE (user_id = ? OR partner_user_id = ?)
           AND status IN ('pending', 'accepted')`,
        [userId, userId]
      );
      const accepted = new Set<string>();
      const incoming: string[] = [];
      const outgoing: string[] = [];
      for (const row of rows) {
        if (row.status === 'accepted') {
          accepted.add(row.user_id === userId ? row.partner_user_id : row.user_id);
        } else if (row.partner_user_id === userId) {
          incoming.push(row.user_id);
        } else if (row.user_id === userId) {
          outgoing.push(row.partner_user_id);
        }
      }
      const lines = [
        `Partners: ${accepted.size > 0 ? Array.from(accepted).map(id => `<@${id}>`).join(', ') : 'none'}`,
        `Incoming requests: ${incoming.length > 0 ? incoming.map(id => `<@${id}>`).join(', ') : 'none'}`,
        `Outgoing requests: ${outgoing.length > 0 ? outgoing.map(id => `<@${id}>`).join(', ') : 'none'}`,
      ];
      await interaction.reply({ content: lines.join('\n'), flags: MessageFlags.Ephemeral });
      return;
    }

    if (sub === 'remove') {
      const target = interaction.options.getUser('user', true);
      const result = await dbRun(
        db,
        `DELETE FROM accountability_links
         WHERE (user_id = ? AND partner_user_id = ?)
            OR (user_id = ? AND partner_user_id = ?)`,
        [userId, target.id, target.id, userId]
      );
      await interaction.reply({
        content:
          result.changes > 0
            ? `Removed accountability link with <@${target.id}>.`
            : `No accountability link with <@${target.id}> was found.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (sub === 'config') {
      const settings = await ensureAccountabilitySettings(userId, guildId);
      const enabled = interaction.options.getBoolean('enabled');
      const threshold = interaction.options.getInteger('completion_threshold');
      const grace = interaction.options.getInteger('start_grace_minutes');
      const dailyCheckRaw = interaction.options.getString('daily_check_time');
      const notifyNotStarted = interaction.options.getBoolean('notify_not_started');
      const notifyCompletion = interaction.options.getBoolean('notify_completion_rate');
      const notifyHabit = interaction.options.getBoolean('notify_habit_missed');

      if (dailyCheckRaw !== null) {
        const normalized = normalizeHHMM(dailyCheckRaw);
        if (!normalized) {
          await interaction.reply({ content: 'Invalid daily check time. Use HH:MM (e.g. 20:00).', flags: MessageFlags.Ephemeral });
          return;
        }
        settings.dailyCheckTime = normalized;
      }
      if (enabled !== null) settings.enabled = enabled;
      if (threshold !== null) settings.completionThreshold = threshold;
      if (grace !== null) settings.startGraceMinutes = grace;
      if (notifyNotStarted !== null) settings.notStartedEnabled = notifyNotStarted;
      if (notifyCompletion !== null) settings.completionRateEnabled = notifyCompletion;
      if (notifyHabit !== null) settings.habitMissedEnabled = notifyHabit;

      await upsertAccountabilitySettings(settings);
      await interaction.reply({
        content:
          `Accountability settings updated.\n` +
          `Enabled: ${boolLabel(settings.enabled)}\n` +
          `Completion target: ${settings.completionThreshold}%\n` +
          `Start grace: ${settings.startGraceMinutes} minute(s)\n` +
          `Daily check: ${settings.dailyCheckTime}\n` +
          `Not-started alerts: ${boolLabel(settings.notStartedEnabled)}\n` +
          `Completion-rate alerts: ${boolLabel(settings.completionRateEnabled)}\n` +
          `Habit-missed alerts: ${boolLabel(settings.habitMissedEnabled)}`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (sub === 'status') {
      const settings = await getAccountabilitySettings(userId, guildId);
      if (!settings) {
        await interaction.reply({
          content: 'Accountability is not configured yet. Use the accountability buttons on `/settings` to configure it or invite a partner.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const timezone = await getUserTimeZone(userId, guildId);
      const lockdownActive = isLockdownActive(settings);
      const partnerRows = await dbAll<{ partner_user_id: string }>(
        db,
        `SELECT partner_user_id FROM accountability_links WHERE user_id = ? AND status = 'accepted'`,
        [userId]
      );
      const lines = [
        `Enabled: ${boolLabel(settings.enabled)}`,
        `Partners: ${partnerRows.length > 0 ? partnerRows.map(row => `<@${row.partner_user_id}>`).join(', ') : 'none'}`,
        `Completion target: ${settings.completionThreshold}%`,
        `Start grace: ${settings.startGraceMinutes} minute(s)`,
        `Daily check: ${settings.dailyCheckTime} (${timezone})`,
        `Not-started alerts: ${boolLabel(settings.notStartedEnabled)}`,
        `Completion-rate alerts: ${boolLabel(settings.completionRateEnabled)}`,
        `Habit-missed alerts: ${boolLabel(settings.habitMissedEnabled)}`,
        `Lockdown: ${
          lockdownActive && settings.lockdownUntil
            ? `active until ${formatNoteDateTime(settings.lockdownUntil, timezone)}`
            : 'off'
        }`,
      ];
      await interaction.reply({ content: lines.join('\n'), flags: MessageFlags.Ephemeral });
      return;
    }

    await interaction.reply({ content: 'Unknown subcommand.', flags: MessageFlags.Ephemeral });
  } catch (error) {
    console.error('Error in /accountability command:', error);
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp({ content: 'An error occurred while handling accountability.', flags: MessageFlags.Ephemeral }).catch(() => undefined);
    } else {
      await interaction.reply({ content: 'An error occurred while handling accountability.', flags: MessageFlags.Ephemeral });
    }
  }
}
