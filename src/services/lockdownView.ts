import { ChatInputCommandInteraction, SlashCommandBuilder, MessageFlags } from 'discord.js';
import { getUserTimeZone } from '../utils/timezone';
import { formatNoteDateTime, parseDurationMinutes } from '../utils/timeParsing';
import {
  ensureAccountabilitySettings,
  getAccountabilitySettings,
  isLockdownActive,
  LOCKDOWN_COMPLETION_THRESHOLD,
  LOCKDOWN_START_GRACE_MINUTES,
  upsertAccountabilitySettings,
} from '../services/accountabilityService';

const MAX_LOCKDOWN_MINUTES = 60 * 24 * 30; // 30 days

export const data = new SlashCommandBuilder()
  .setName('lockdown')
  .setDescription('Emergency productivity mode with stricter accountability')
  .addSubcommand(sub =>
    sub
      .setName('start')
      .setDescription('Start lockdown for a set duration')
      .addStringOption(opt =>
        opt
          .setName('duration')
          .setDescription('How long, e.g. 2h, 90m, 1d')
          .setRequired(true)
      )
  )
  .addSubcommand(sub => sub.setName('stop').setDescription('Turn lockdown off'))
  .addSubcommand(sub => sub.setName('status').setDescription('Show lockdown status'));

export async function execute(interaction: ChatInputCommandInteraction, forcedSub?: string): Promise<void> {
  try {
    if (!interaction.guildId) {
      await interaction.reply({ content: 'This command can only be used in a server.', flags: MessageFlags.Ephemeral });
      return;
    }

    const sub = forcedSub ?? interaction.options.getSubcommand();
    const userId = interaction.user.id;
    const guildId = interaction.guildId;
    const timezone = await getUserTimeZone(userId, guildId);

    if (sub === 'start') {
      const settings = await ensureAccountabilitySettings(userId, guildId);
      const durationRaw = interaction.options.getString('duration', true);
      const minutes = parseDurationMinutes(durationRaw);
      if (!minutes || minutes <= 0) {
        await interaction.reply({
          content: 'Invalid duration. Examples: `30m`, `2h`, `90m`, `1d`.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      if (minutes > MAX_LOCKDOWN_MINUTES) {
        await interaction.reply({ content: 'Lockdown duration cannot exceed 30 days.', flags: MessageFlags.Ephemeral });
        return;
      }

      const now = new Date();
      const until = new Date(now.getTime() + minutes * 60 * 1000);
      settings.lockdownStartedAt = now.toISOString();
      settings.lockdownUntil = until.toISOString();
      await upsertAccountabilitySettings(settings);

      await interaction.reply({
        content:
          `Lockdown is now active until ${formatNoteDateTime(until, timezone)}.\n` +
          `Strict conditions: ${LOCKDOWN_COMPLETION_THRESHOLD}% daily completion target and ` +
          `${LOCKDOWN_START_GRACE_MINUTES} minute start grace. ` +
          `Not-started and completion-rate alerts are enforced, and you and your accountability partners will be notified.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (sub === 'stop') {
      const settings = await getAccountabilitySettings(userId, guildId);
      if (!settings || (!settings.lockdownUntil && !settings.lockdownStartedAt)) {
        await interaction.reply({ content: 'Lockdown is already off.', flags: MessageFlags.Ephemeral });
        return;
      }
      settings.lockdownUntil = null;
      settings.lockdownStartedAt = null;
      await upsertAccountabilitySettings(settings);
      await interaction.reply({ content: 'Lockdown stopped. Normal accountability settings apply.', flags: MessageFlags.Ephemeral });
      return;
    }

    if (sub === 'status') {
      const settings = await getAccountabilitySettings(userId, guildId);
      if (!settings || !isLockdownActive(settings)) {
        await interaction.reply({ content: 'Lockdown is off.', flags: MessageFlags.Ephemeral });
        return;
      }
      const until = settings.lockdownUntil
        ? formatNoteDateTime(settings.lockdownUntil, timezone)
        : 'unknown';
      await interaction.reply({
        content:
          `Lockdown is active until ${until}.\n` +
          `Strict rules: ${LOCKDOWN_COMPLETION_THRESHOLD}% daily completion target, ` +
          `${LOCKDOWN_START_GRACE_MINUTES} minute start grace, and core alerts are forced on.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.reply({ content: 'Unknown subcommand.', flags: MessageFlags.Ephemeral });
  } catch (error) {
    console.error('Error in /lockdown command:', error);
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp({ content: 'An error occurred while handling lockdown.', flags: MessageFlags.Ephemeral }).catch(() => undefined);
    } else {
      await interaction.reply({ content: 'An error occurred while handling lockdown.', flags: MessageFlags.Ephemeral });
    }
  }
}
