import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ButtonInteraction,
  ChatInputCommandInteraction,
  EmbedBuilder,
  ModalBuilder,
  ModalSubmitInteraction,
  PermissionFlagsBits,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
} from 'discord.js';
import { getAuthUrl } from '../services/googleAuth';
import { getDb } from '../database/db';
import { dbGet } from '../database/helpers';
import { buildDailySummaryMessage, sendToSummaryPlace } from '../services/summaryService';
import { buildTextInput } from '../utils/discordComponents';
import { loadConfig, saveConfig } from '../utils/config';
import { setErrorLoggerAdmin } from '../utils/errorLogger';

const PAGE_COUNT = 2;

export const data = new SlashCommandBuilder()
  .setName('config')
  .setDescription('Admin configuration interface (server, AI, and calendar connections)')
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator);

async function buildConfigPage(
  interaction: ChatInputCommandInteraction | ButtonInteraction | ModalSubmitInteraction,
  page: number
): Promise<{ embeds: EmbedBuilder[]; components: Array<ActionRowBuilder<any>> }> {
  const config = loadConfig();
  const guildConfig = interaction.guildId ? config.guilds[interaction.guildId] : undefined;
  const safePage = ((page % PAGE_COUNT) + PAGE_COUNT) % PAGE_COUNT;
  let embed: EmbedBuilder;

  if (safePage === 0) {
    embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle('⚙️ Pact Configuration')
      .addFields(
        {
          name: 'Server & Reminders',
          value: [
            `Task-start reminder delay: ${config.reminderDelayMinutes} min`,
            `Error-log admin: ${config.adminUserId ? `<@${config.adminUserId}>` : 'not set'}`,
            `Focus voice channel: ${guildConfig?.voiceChannelId ? `<#${guildConfig.voiceChannelId}>` : 'not set'}`,
            `Session log channel: ${guildConfig?.logChannelId ? `<#${guildConfig.logChannelId}>` : 'not set'}`,
          ].join('\n'),
        },
        {
          name: 'AI Chatbot',
          value: [
            `Enabled: ${config.ai?.enabled ? 'yes' : 'no'}`,
            `Model: \`${config.ai?.model}\``,
            `Decision model: \`${config.ai?.decisionModel}\``,
            `History limit: ${config.ai?.historyLimit} • Follow-ups: ${config.ai?.followUpMessages}`,
            `Reasoning: ${config.ai?.reasoning} • Max tokens: ${config.ai?.maxTokens}`,
          ].join('\n'),
        },
        {
          name: 'Connections',
          value: `Google calendars: ${Object.keys(guildConfig?.googleCalendar ?? {}).length} • Notion databases: ${Object.keys(guildConfig?.notionCalendar ?? {}).length}\nEveryone's connections are listed on the Connections page; users can also connect their own calendar via \`/settings\`.`,
        }
      )
      .setFooter({ text: `Page 1 / ${PAGE_COUNT} • /config` });
  } else {
    const calendars = Object.entries(guildConfig?.googleCalendar ?? {});
    const notion = Object.entries(guildConfig?.notionCalendar ?? {});
    embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle('📅 Connections')
      .addFields(
        {
          name: 'Google Calendars',
          value: calendars.length
            ? calendars
                .map(([label, cal]) => `**${label}** — <@${cal.userId}>\nCalendar: \`${cal.calendarId}\``)
                .join('\n\n')
                .slice(0, 1024)
            : 'No Google Calendars configured yet. Admins can add one with the Google Calendar button below; users can connect their own in /settings.',
        },
        {
          name: 'Notion Databases',
          value: notion.length
            ? notion
                .map(
                  ([label, cal]) =>
                    `**${label}** — <@${cal.userId}>\nDatabase: \`${cal.databaseId}\` • Date: \`${cal.dateProperty ?? 'auto'}\` • Title: \`${cal.titleProperty ?? 'auto'}\``
                )
                .join('\n\n')
                .slice(0, 1024)
            : 'No Notion databases connected yet. Users connect via `/settings`.',
        }
      )
      .setFooter({ text: `Page 2 / ${PAGE_COUNT} • /config` });
  }

  const rows: Array<ActionRowBuilder<any>> = [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`config_page:${(safePage - 1 + PAGE_COUNT) % PAGE_COUNT}:prev`)
        .setLabel('Previous')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`config_page:${(safePage + 1) % PAGE_COUNT}:next`)
        .setLabel('Next')
        .setStyle(ButtonStyle.Primary)
    ),
  ];

  if (safePage === 0) {
    rows.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('config_edit_server').setLabel('Server & Reminders').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('config_edit_ai').setLabel('AI Chatbot').setStyle(ButtonStyle.Primary)
      )
    );
  } else {
    const calendarButtons = [
      new ButtonBuilder().setCustomId('config_edit_calendar').setLabel('Google Calendar').setStyle(ButtonStyle.Primary),
    ];
    try {
      calendarButtons.push(
        new ButtonBuilder().setLabel('Calendar Auth').setStyle(ButtonStyle.Link).setURL(getAuthUrl()) as any
      );
    } catch {
      // OAuth URL unavailable (missing credentials); omit the link button.
    }
    rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(...calendarButtons));
  }
  return { embeds: [embed], components: rows };
}

const textField = (id: string, label: string, required = false, value?: string) =>
  new ActionRowBuilder<TextInputBuilder>().addComponents(
    buildTextInput({ id, label, required, value, style: TextInputStyle.Short })
  );

export async function handleConfigButton(interaction: ButtonInteraction): Promise<void> {
  if (interaction.customId.startsWith('config_page:')) {
    await interaction.update(await buildConfigPage(interaction, Number(interaction.customId.split(':')[1]) || 0));
    return;
  }
  const config = loadConfig();
  const modal = new ModalBuilder();
  if (interaction.customId === 'config_edit_server') {
    const guild = interaction.guildId ? config.guilds[interaction.guildId] : undefined;
    modal.setCustomId('config_server_modal').setTitle('Server & Reminders');
    modal.addComponents(
      textField('delay_minutes', 'Reminder delay minutes after task start (0-60)', true, String(config.reminderDelayMinutes)),
      textField('admin_user', 'Error-log admin user ID (blank keep, none clear)', false, config.adminUserId ?? ''),
      textField('voice_channel', 'Focus voice channel ID (blank keep)', false, guild?.voiceChannelId ?? ''),
      textField('log_channel', 'Session log channel/thread ID (blank keep)', false, guild?.logChannelId ?? ''),
      textField('debug_summary_user', 'Send debug summary to user ID (optional)', false)
    );
  } else if (interaction.customId === 'config_edit_ai') {
    modal.setCustomId('config_ai_modal').setTitle('Edit AI Chatbot');
    modal.addComponents(
      textField('enabled', 'Enabled (true/false)', true, String(Boolean(config.ai?.enabled))),
      textField('model', 'Main model', false, config.ai?.model),
      textField('decision_model', 'Decision model', false, config.ai?.decisionModel),
      textField('history_limit', 'History limit (1-100)', false, String(config.ai?.historyLimit ?? 10)),
      textField('follow_up_messages', 'Follow-up messages (0-100)', false, String(config.ai?.followUpMessages ?? 10))
    );
  } else if (interaction.customId === 'config_edit_calendar') {
    modal.setCustomId('config_calendar_modal').setTitle('Admin: Add or Remove User Google Calendar');
    modal.addComponents(
      textField('action', 'Action: add or remove', true, 'add'),
      textField('label', 'Calendar label', true, 'default'),
      textField('calendar_id', 'Google Calendar ID (for add)', false),
      textField('user_id', 'User ID (for add)', false)
    );
  } else {
    await interaction.reply({ content: 'Unknown config action.', flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.showModal(modal);
}

async function sendDebugSummary(interaction: ModalSubmitInteraction, targetId: string): Promise<void> {
  const guildId = interaction.guildId;
  const userSettings = await dbGet<any>(getDb(), 'SELECT * FROM user_settings WHERE user_id = ?', [targetId]);
  const settings = {
    ...(userSettings ?? {}),
    user_id: targetId,
    guild_id: guildId,
    timezone: userSettings?.timezone ?? 'UTC',
    dm_summary_enabled: userSettings?.dm_summary_enabled ?? 0,
  };
  const message = await buildDailySummaryMessage(settings, { debug: true });
  const sent = await sendToSummaryPlace(
    interaction.client,
    settings,
    { embeds: message.embeds, files: message.files },
    `<@${targetId}> (Debug summary requested by <@${interaction.user.id}>)`
  );
  console.log(sent ? `✅ Sent debug summary for ${targetId}` : `❌ Could not deliver debug summary for ${targetId}`);
}

export async function handleConfigModal(interaction: ModalSubmitInteraction): Promise<void> {
  const config = loadConfig();
  const guildId = interaction.guildId;
  const field = (id: string) => interaction.fields.getTextInputValue(id).trim();

  if (interaction.customId === 'config_server_modal') {
    const delay = Number(field('delay_minutes'));
    if (!Number.isFinite(delay) || delay < 0 || delay > 60) {
      await interaction.reply({ content: '❌ Delay must be 0-60 minutes.', flags: MessageFlags.Ephemeral });
      return;
    }

    const adminRaw = field('admin_user');
    if (adminRaw && !/^\d+$/.test(adminRaw) && !/^none$/i.test(adminRaw)) {
      await interaction.reply({ content: '❌ Invalid admin user ID.', flags: MessageFlags.Ephemeral });
      return;
    }

    const cleanId = (value: string) => value.replace(/^<#(\d+)>$/, '$1');
    const voice = cleanId(field('voice_channel'));
    const log = cleanId(field('log_channel'));
    if ((voice || log) && !guildId) {
      await interaction.reply({ content: '❌ Channel setup requires a server.', flags: MessageFlags.Ephemeral });
      return;
    }
    const guild = interaction.guild;
    for (const [name, value] of [['voice', voice], ['log', log]] as const) {
      if (!value) continue;
      if (!/^\d+$/.test(value)) {
        await interaction.reply({ content: `❌ Invalid ${name} channel ID.`, flags: MessageFlags.Ephemeral });
        return;
      }
      const channel = guild?.channels.cache.get(value) ?? (await guild?.channels.fetch(value).catch(() => null));
      if (!channel) {
        await interaction.reply({ content: `❌ ${name === 'voice' ? 'Voice' : 'Log'} channel not found in this server.`, flags: MessageFlags.Ephemeral });
        return;
      }
    }

    config.reminderDelayMinutes = Math.floor(delay);
    if (/^none$/i.test(adminRaw)) {
      delete config.adminUserId;
      setErrorLoggerAdmin(undefined);
    } else if (adminRaw) {
      config.adminUserId = adminRaw;
      setErrorLoggerAdmin(adminRaw);
    }
    if (guildId && (voice || log)) {
      if (!config.guilds[guildId]) config.guilds[guildId] = {};
      if (voice) config.guilds[guildId].voiceChannelId = voice;
      if (log) config.guilds[guildId].logChannelId = log;
    }
    saveConfig(config);

    const debugTarget = field('debug_summary_user');
    if (debugTarget && !/^\d+$/.test(debugTarget)) {
      await interaction.reply({ content: '✅ Server configuration updated. ❌ Debug summary skipped: invalid user ID.', flags: MessageFlags.Ephemeral });
      return;
    }
    if (debugTarget) await sendDebugSummary(interaction, debugTarget);

    await interaction.reply({
      content:
        `✅ Server configuration updated.\nReminder delay: ${config.reminderDelayMinutes} min • ` +
        `Admin: ${config.adminUserId ? `<@${config.adminUserId}>` : 'not set'}` +
        (debugTarget ? `\n📨 Debug summary sent to <@${debugTarget}>.` : ''),
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (interaction.customId === 'config_ai_modal') {
    const ai: any = config.ai ?? (config.ai = {} as any);
    const enabledRaw = field('enabled').toLowerCase();
    if (enabledRaw === 'true' || enabledRaw === 'false') ai.enabled = enabledRaw === 'true';
    const model = field('model');
    const decision = field('decision_model');
    const history = Number(field('history_limit'));
    const followUp = Number(field('follow_up_messages'));
    if (model) ai.model = model;
    if (decision) ai.decisionModel = decision;
    if (Number.isFinite(history) && history >= 1) ai.historyLimit = Math.min(100, Math.floor(history));
    if (Number.isFinite(followUp) && followUp >= 0) ai.followUpMessages = Math.min(100, Math.floor(followUp));
    saveConfig(config);
    await interaction.reply({ content: '✅ AI configuration updated.', flags: MessageFlags.Ephemeral });
    return;
  }

  if (interaction.customId === 'config_calendar_modal') {
    if (!guildId) {
      await interaction.reply({ content: '❌ Server-only.', flags: MessageFlags.Ephemeral });
      return;
    }
    const action = field('action').toLowerCase();
    const label = field('label') || 'default';
    if (!config.guilds[guildId]) config.guilds[guildId] = {};
    if (action === 'remove') {
      const calendars = config.guilds[guildId].googleCalendar;
      if (calendars?.[label]) {
        delete calendars[label];
        if (Object.keys(calendars).length === 0) delete config.guilds[guildId].googleCalendar;
        saveConfig(config);
        await interaction.reply({ content: `✅ Removed calendar "${label}".`, flags: MessageFlags.Ephemeral });
      } else {
        await interaction.reply({ content: `❌ No calendar "${label}" found.`, flags: MessageFlags.Ephemeral });
      }
      return;
    }
    const calendarId = field('calendar_id');
    const userId = field('user_id');
    if (action !== 'add' || !calendarId || !/^\d+$/.test(userId)) {
      await interaction.reply({ content: '❌ For add, provide calendar_id and numeric user_id.', flags: MessageFlags.Ephemeral });
      return;
    }
    if (!config.guilds[guildId].googleCalendar) config.guilds[guildId].googleCalendar = {};
    config.guilds[guildId].googleCalendar![label] = { calendarId, userId };
    saveConfig(config);
    await interaction.reply({ content: `✅ Added calendar "${label}" for <@${userId}>.`, flags: MessageFlags.Ephemeral });
    return;
  }

  await interaction.reply({
    content: '❌ This configuration form is outdated. Reopen `/config`.',
    flags: MessageFlags.Ephemeral,
  }).catch(() => undefined);
}

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await interaction.editReply(await buildConfigPage(interaction, 0));
  } catch (error) {
    console.error('Error in /config command:', error);
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content: '❌ An error occurred while handling configuration.' }).catch(() => undefined);
    } else {
      await interaction.reply({ content: '❌ An error occurred while handling configuration.', flags: MessageFlags.Ephemeral }).catch(() => undefined);
    }
  }
}
