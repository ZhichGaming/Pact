import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
  TextChannel,
  MessageFlags,
} from 'discord.js';
import { getDb } from '../database/db';
import { dbGet } from '../database/helpers';
import { buildDailySummaryMessage } from '../services/summaryService';
import { loadConfig, saveConfig } from '../utils/config';
import { shutdownGracefully } from '../utils/lifecycle';
import { setErrorLoggerAdmin } from '../utils/errorLogger';
import { FEATURE_FLAGS, getUserFeatureFlags } from '../utils/featureFlags';

export const data = new SlashCommandBuilder()
  .setName('config')
  .setDescription('View or edit bot configuration (Admin only)')
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  .addSubcommand(sub => sub.setName('show').setDescription('Show current configuration'))
  .addSubcommand(sub =>
    sub
      .setName('ai')
      .setDescription('Edit AI chatbot configuration')
      .addBooleanOption(opt => opt.setName('enabled').setDescription('Enable or disable the AI chatbot').setRequired(false))
      .addStringOption(opt => opt.setName('model').setDescription('Main chat model ID').setRequired(false))
      .addStringOption(opt => opt.setName('decision_model').setDescription('Decision model ID').setRequired(false))
      .addIntegerOption(opt => opt.setName('history_limit').setDescription('Recent messages read (1-100)').setRequired(false).setMinValue(1).setMaxValue(100))
      .addIntegerOption(opt => opt.setName('follow_up_messages').setDescription('Messages considered after a ping (0-100)').setRequired(false).setMinValue(0).setMaxValue(100))
      .addStringOption(opt =>
        opt
          .setName('reasoning')
          .setDescription('Reasoning effort')
          .setRequired(false)
          .addChoices(
            { name: 'Off', value: 'off' },
            { name: 'Low', value: 'low' },
            { name: 'Medium', value: 'medium' },
            { name: 'High', value: 'high' }
          )
      )
      .addIntegerOption(opt => opt.setName('max_tokens').setDescription('Maximum completion tokens (64-8192)').setRequired(false).setMinValue(64).setMaxValue(8192))
  )
  .addSubcommand(sub =>
    sub
      .setName('reminder')
      .setDescription('Edit the task-start voice reminder delay')
      .addIntegerOption(opt => opt.setName('delay_minutes').setDescription('Minutes after task start (0-60)').setRequired(true).setMinValue(0).setMaxValue(60))
  )
  .addSubcommand(sub =>
    sub
      .setName('session-policy')
      .setDescription('Edit valid focus session duration limits')
      .addIntegerOption(opt => opt.setName('min_minutes').setDescription('Minimum valid session minutes').setRequired(false).setMinValue(0).setMaxValue(1440))
      .addIntegerOption(opt => opt.setName('max_minutes').setDescription('Maximum valid session minutes (> min)').setRequired(false).setMinValue(1).setMaxValue(2880))
  )
  .addSubcommand(sub =>
    sub
      .setName('admin')
      .setDescription('Set the Discord user ID that receives error-log DMs')
      .addUserOption(opt => opt.setName('user').setDescription('Admin user').setRequired(true))
  )
  .addSubcommand(sub =>
    sub
      .setName('debug-summary')
      .setDescription('Manually generate a daily summary for testing')
      .addUserOption(opt =>
        opt.setName('user').setDescription('User to generate summary for (leave empty for yourself)').setRequired(false)
      )
  )
  .addSubcommand(sub =>
    sub.setName('shutdown').setDescription('Gracefully shut down the bot')
  );

export async function execute(interaction: ChatInputCommandInteraction, forcedSub?: string): Promise<void> {
  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const sub = forcedSub ?? interaction.options.getSubcommand();
    const config = loadConfig();

    if (sub === 'show') {
      const ai = config.ai;
      const embed = new EmbedBuilder()
        .setColor(0x5865f2)
        .setTitle('Pact Configuration')
        .addFields(
          {
            name: 'AI Chatbot',
            value: ai
              ? [
                  `Enabled: ${ai.enabled ? 'true' : 'false'}`,
                  `Model: ${ai.model}`,
                  `Decision model: ${ai.decisionModel}`,
                  `History limit: ${ai.historyLimit}`,
                  `Follow-up messages: ${ai.followUpMessages}`,
                  `Reasoning: ${ai.reasoning}`,
                  `Max tokens: ${ai.maxTokens}`,
                ].join('\n')
              : 'not configured',
            inline: false,
          },
          {
            name: 'Reminders & sessions',
            value: [
              `Reminder delay: ${config.reminderDelayMinutes} minute(s)`,
              `Session policy: ${config.sessionPolicy?.minMinutes ?? 10}-${config.sessionPolicy?.maxMinutes ?? 300} minute(s)`,
              `Admin user ID: ${config.adminUserId ?? 'not set'}`,
            ].join('\n'),
            inline: false,
          }
        )
        .setTimestamp();

      const flags = await getUserFeatureFlags(interaction.user.id);
      embed.addFields({
        name: 'Your feature flags',
        value: FEATURE_FLAGS.map(
          flag => `${flag.label}: ${flags[flag.name] ? 'enabled' : 'disabled'}`
        ).join('\n'),
        inline: false,
      });

      await interaction.editReply({ embeds: [embed] });
      return;
    }

    if (sub === 'ai') {
      if (!config.ai) {
        await interaction.editReply({ content: 'AI configuration is missing from config.json.' });
        return;
      }
      const enabled = interaction.options.getBoolean('enabled');
      const model = interaction.options.getString('model');
      const decisionModel = interaction.options.getString('decision_model');
      const historyLimit = interaction.options.getInteger('history_limit');
      const followUpMessages = interaction.options.getInteger('follow_up_messages');
      const reasoning = interaction.options.getString('reasoning');
      const maxTokens = interaction.options.getInteger('max_tokens');

      if (
        enabled === null &&
        model === null &&
        decisionModel === null &&
        historyLimit === null &&
        followUpMessages === null &&
        reasoning === null &&
        maxTokens === null
      ) {
        await interaction.editReply({ content: 'No AI settings were provided.' });
        return;
      }

      if (enabled !== null) config.ai.enabled = enabled;
      if (model !== null && model.trim()) config.ai.model = model.trim();
      if (decisionModel !== null && decisionModel.trim()) config.ai.decisionModel = decisionModel.trim();
      if (historyLimit !== null) config.ai.historyLimit = historyLimit;
      if (followUpMessages !== null) config.ai.followUpMessages = followUpMessages;
      if (reasoning !== null) config.ai.reasoning = reasoning as any;
      if (maxTokens !== null) config.ai.maxTokens = maxTokens;

      saveConfig(config);
      await interaction.editReply({
        content:
          `AI configuration updated.\n` +
          `Enabled: ${config.ai.enabled}\n` +
          `Model: ${config.ai.model}\n` +
          `Decision model: ${config.ai.decisionModel}\n` +
          `History limit: ${config.ai.historyLimit}\n` +
          `Follow-up messages: ${config.ai.followUpMessages}\n` +
          `Reasoning: ${config.ai.reasoning}\n` +
          `Max tokens: ${config.ai.maxTokens}`,
      });
      return;
    }

    if (sub === 'reminder') {
      const delay = interaction.options.getInteger('delay_minutes', true);
      config.reminderDelayMinutes = delay;
      saveConfig(config);
      await interaction.editReply({ content: `Reminder delay updated to ${delay} minute(s).` });
      return;
    }

    if (sub === 'session-policy') {
      const min = interaction.options.getInteger('min_minutes');
      const max = interaction.options.getInteger('max_minutes');
      if (min === null && max === null) {
        await interaction.editReply({ content: 'No session policy values were provided.' });
        return;
      }
      const policy = config.sessionPolicy ?? { minMinutes: 10, maxMinutes: 300 };
      const nextMin = min !== null ? min : policy.minMinutes ?? 10;
      const nextMax = max !== null ? max : policy.maxMinutes ?? 300;
      if (nextMin >= nextMax) {
        await interaction.editReply({ content: 'Max minutes must be greater than min minutes.' });
        return;
      }
      config.sessionPolicy = { minMinutes: nextMin, maxMinutes: nextMax };
      saveConfig(config);
      await interaction.editReply({
        content: `Session policy updated: ${nextMin}-${nextMax} minute(s).`,
      });
      return;
    }

    if (sub === 'admin') {
      const user = interaction.options.getUser('user', true);
      config.adminUserId = user.id;
      saveConfig(config);
      setErrorLoggerAdmin(user.id);
      await interaction.editReply({ content: `Error-log admin user set to <@${user.id}>.` });
      return;
    }

    if (sub === 'debug-summary') {
      if (!interaction.guildId) {
        await interaction.editReply({ content: '❌ This subcommand can only be used in a server.' });
        return;
      }
      await handleDebugSummary(interaction, interaction.guildId);
      return;
    }

    if (sub === 'shutdown') {
      await interaction.editReply({ content: '🛑 Shutting down bot... Goodbye! 👋' });
      console.log(`🛑 Shutdown command issued by ${interaction.user.tag}`);
      setTimeout(() => void shutdownGracefully('config shutdown'), 1000);
      return;
    }

    await interaction.editReply({ content: 'Unknown subcommand.' });
  } catch (error) {
    console.error('Error in /config command:', error);
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content: 'An error occurred while handling configuration.' }).catch(() => undefined);
    } else {
      await interaction.reply({ content: 'An error occurred while handling configuration.', flags: MessageFlags.Ephemeral });
    }
  }
}

async function handleDebugSummary(
  interaction: ChatInputCommandInteraction,
  guildId: string
): Promise<void> {
  const targetUser = interaction.options.getUser('user') || interaction.user;
  const userId = targetUser.id;
  const db = getDb();
  const userSettings = await dbGet<any>(
    db,
    'SELECT * FROM user_settings WHERE user_id = ?',
    [userId]
  );

  const settings = {
    ...(userSettings ?? {}),
    user_id: userId,
    guild_id: guildId,
    timezone: userSettings?.timezone ?? 'UTC',
    dm_summary_enabled: userSettings?.dm_summary_enabled ?? 0,
  };

  const message = await buildDailySummaryMessage(settings, { debug: true });
  const debugContent = `<@${userId}> (Debug summary requested by <@${interaction.user.id}>)`;
  const dmEnabled = Boolean(
    Number(userSettings?.dm_summary_enabled) || userSettings?.dm_summary_enabled === true
  );
  const summaryChannelId = userSettings?.personal_channel_id || userSettings?.daily_summary_channel_id;

  if (dmEnabled) {
    try {
      const user = await interaction.client.users.fetch(userId);
      await user.send({ content: debugContent, embeds: message.embeds, files: message.files });
      await interaction.editReply({ content: `✅ Debug summary sent via DM for <@${userId}>` });
      console.log(`🐛 Debug summary sent via DM for ${userId} by ${interaction.user.id}`);
      return;
    } catch (dmError) {
      console.error(`Failed to DM debug summary to ${userId}:`, dmError);
      if (!summaryChannelId) {
        await interaction.editReply({
          content: `❌ Could not DM <@${userId}>. They may have DMs disabled.`,
        });
        return;
      }
    }
  }

  if (!summaryChannelId) {
    await interaction.editReply({
      content: `Debug summary for <@${userId}> (no summary channel configured):`,
      embeds: message.embeds,
      files: message.files,
    });
    return;
  }

  const guild = interaction.guild;
  if (!guild) {
    await interaction.editReply({ content: '❌ Could not find the server.' });
    return;
  }

  let channel: any = guild.channels.cache.get(summaryChannelId);
  if (!channel) {
    channel = await guild.channels.fetch(summaryChannelId).catch(() => null);
  }
  if (!channel || !channel.isTextBased() || !('send' in channel)) {
    await interaction.editReply({ content: '❌ Could not find the configured summary channel.' });
    return;
  }

  await (channel as TextChannel).send({
    content: debugContent,
    embeds: message.embeds,
    files: message.files,
  });
  await interaction.editReply({ content: `✅ Debug summary sent to <#${channel.id}> for <@${userId}>` });
  console.log(`🐛 Debug summary sent for ${userId} by ${interaction.user.id}`);
}
