import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ButtonInteraction,
  ChatInputCommandInteraction,
  EmbedBuilder,
  ModalBuilder,
  ModalSubmitInteraction,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuInteraction,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
} from 'discord.js';
import { getDb } from '../database/db';
import { dbAll, dbGet, dbRun } from '../database/helpers';
import { extractNotionDatabaseId, getNotionDatabaseSchema, getNotionToken } from '../services/notionService';
import {
  ensureAccountabilitySettings,
  getAccountabilitySettings,
  isLockdownActive,
  upsertAccountabilitySettings,
} from '../services/accountabilityService';
import { cancelBreakReminder, refreshBreakReminder } from '../services/sessionService';
import { buildTextInput, clip } from '../utils/discordComponents';
import { FEATURE_FLAGS, getUserFeatureFlags, setFeatureEnabled, type FeatureFlagName } from '../utils/featureFlags';
import { loadConfig, saveConfig } from '../utils/config';
import { formatNoteDateTime, parseDurationMinutes } from '../utils/timeParsing';
import { getUserTimeZone, isValidTimeZone, normalizeHHMM } from '../utils/timezone';
import {
  NOTIFICATION_FEATURES,
  getNotificationRoutes,
  parseRouteInput,
  setNotificationRoute,
  type NotificationFeature,
} from '../services/notificationService';
import { getRealityCalendar, setRealityCalendar } from '../services/realityCalendarService';
import {
  clearEnvironmentExamples,
  describeHeartCoherence,
  enableHeartCoherenceHabit,
  ENVIRONMENT_HABIT_KIND,
  envWindowMinutes,
  getEnvironmentHabit,
  getHeartCoherenceHabit,
  getNextDayPrioritizationHabit,
  HEART_COHERENCE_KIND,
  NEXT_DAY_PRIORITIZATION_KIND,
  setEnvironmentMode,
  setEnvironmentWindow,
  setPrebuiltHabitEnabled,
  startEnvExampleCapture,
} from '../services/prebuiltHabitService';
import { parseHabitConfig, parseHHMMToMinutes } from '../services/customHabitService';
import { parseReviewDay, resolveReviewDay } from '../services/productivityReviewService';

const PAGE_COUNT = 4;

export const data = new SlashCommandBuilder()
  .setName('settings')
  .setDescription('Personal settings: basics, summary, delivery, flags, habits, integrations, accountability');

const textField = (id: string, label: string, required = false, value?: string) =>
  new ActionRowBuilder<TextInputBuilder>().addComponents(
    buildTextInput({ id, label, required, value, style: TextInputStyle.Short })
  );

async function getUserSettings(userId: string) {
  return dbGet<any>(getDb(), 'SELECT * FROM user_settings WHERE user_id = ?', [userId]);
}

async function resolveChannelByName(
  interaction: ButtonInteraction | ModalSubmitInteraction,
  input: string
): Promise<string | null> {
  const guild = interaction.guild;
  if (!guild) return null;
  const cleaned = input.trim().replace(/^<#(\d+)>$/, '$1').replace(/^#/, '').toLowerCase();
  if (!cleaned) return null;
  if (/^\d+$/.test(cleaned)) {
    const byId = guild.channels.cache.get(cleaned) || (await guild.channels.fetch(cleaned).catch(() => null));
    if (byId) return byId.id;
  }
  const match = (list: any[]) =>
    list.find(ch => ch && ch.name && ch.name.toLowerCase() === cleaned) ||
    list.find(ch => ch && ch.name && ch.name.toLowerCase().includes(cleaned));
  const cached = match(Array.from(guild.channels.cache.values()) as any[]);
  if (cached) return cached.id;
  try {
    const active = await guild.channels.fetchActiveThreads();
    const thread = match(Array.from(active.threads.values()) as any[]);
    if (thread) return thread.id;
  } catch {}
  return null;
}

async function resolveVoiceChannelByName(
  interaction: ButtonInteraction | ModalSubmitInteraction,
  input: string
): Promise<string | null> {
  const id = await resolveChannelByName(interaction, input);
  if (!id) return null;
  const guild = interaction.guild;
  const channel = guild?.channels.cache.get(id) ?? (await guild?.channels.fetch(id).catch(() => null));
  if (!channel || !channel.isVoiceBased()) return null;
  return id;
}

async function buildAccountabilityPage(userId: string, guildId: string): Promise<EmbedBuilder> {
  const db = getDb();
  const timezone = await getUserTimeZone(userId, guildId);
  const settings = await getAccountabilitySettings(userId, guildId);
  const links = await dbAll<any>(
    db,
    `SELECT * FROM accountability_links WHERE (user_id = ? OR partner_user_id = ?) AND status IN ('pending', 'accepted')`,
    [userId, userId]
  );
  const accepted = new Set<string>();
  const incoming: string[] = [];
  const outgoing: string[] = [];
  for (const link of links) {
    if (link.status === 'accepted') accepted.add(link.user_id === userId ? link.partner_user_id : link.user_id);
    else if (link.partner_user_id === userId) incoming.push(link.user_id);
    else outgoing.push(link.partner_user_id);
  }
  const lockdownActive = settings ? isLockdownActive(settings) : false;
  return new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('🤝 Accountability, Lockdown & Invites')
    .setDescription('Use the buttons below to invite/remove partners, edit settings, or toggle lockdown.')
    .addFields(
      { name: 'Partners', value: accepted.size ? Array.from(accepted).map(id => `<@${id}>`).join(', ') : 'None' },
      {
        name: 'Pending',
        value: [
          incoming.length ? `Incoming: ${incoming.map(id => `<@${id}>`).join(', ')}` : null,
          outgoing.length ? `Outgoing: ${outgoing.map(id => `<@${id}>`).join(', ')}` : null,
        ].filter(Boolean).join('\n') || 'None',
      },
      {
        name: 'Settings',
        value: settings
          ? [
              `Enabled: ${settings.enabled ? 'yes' : 'no'}`,
              `Completion target: ${settings.completionThreshold}%`,
              `Start grace: ${settings.startGraceMinutes} min`,
              `Daily check: ${settings.dailyCheckTime} (${timezone})`,
              `Not-started alerts: ${settings.notStartedEnabled ? 'on' : 'off'}`,
              `Completion alerts: ${settings.completionRateEnabled ? 'on' : 'off'}`,
              `Habit missed alerts: ${settings.habitMissedEnabled ? 'on' : 'off'}`,
            ].join('\n')
          : 'Not configured yet — use the Settings button.',
      },
      {
        name: 'Lockdown',
        value: lockdownActive && settings?.lockdownUntil
          ? `Active until ${formatNoteDateTime(settings.lockdownUntil, timezone)}`
          : 'Off',
      }
    )
    .setTimestamp();
}

async function resolvePartnerMatches(
  interaction: ButtonInteraction | ModalSubmitInteraction,
  input: string,
  candidateIds: string[] = []
): Promise<string[]> {
  const cleaned = input.trim().replace(/^<@!?(\d+)>$/, '$1');
  if (!cleaned) return [];
  if (/^\d{15,25}$/.test(cleaned)) return [cleaned];
  const query = cleaned.replace(/^@/, '').toLowerCase();
  const matches = (user: { id: string; username: string; globalName?: string | null }, displayName?: string | null) =>
    [user.username, user.globalName, displayName]
      .filter((name): name is string => Boolean(name))
      .some(name => name.toLowerCase() === query);
  const found = new Set<string>();
  for (const id of candidateIds) {
    const user = await interaction.client.users.fetch(id).catch(() => null);
    if (user && !user.bot && matches(user)) found.add(user.id);
  }
  const guild = interaction.guild;
  if (guild) {
    const members = await guild.members.fetch({ query, limit: 25 }).catch(() => null);
    if (members) {
      for (const member of members.values()) {
        if (!member.user.bot && matches(member.user, member.displayName)) found.add(member.user.id);
      }
    }
  }
  return Array.from(found);
}

function ambiguousPartnerReply(ids: string[]): string {
  const list = ids.slice(0, 10).map(id => `<@${id}>`).join(', ');
  return `Multiple users matched: ${list}. Please use their Discord ID.`;
}

export async function buildSettingsPage(
  interaction:
    | ChatInputCommandInteraction
    | ButtonInteraction
    | ModalSubmitInteraction
    | StringSelectMenuInteraction,
  userId: string,
  page: number
): Promise<{ embeds: EmbedBuilder[]; components: Array<ActionRowBuilder<any>> }> {
  const safePage = ((page % PAGE_COUNT) + PAGE_COUNT) % PAGE_COUNT;
  const settings = await getUserSettings(userId);
  const configGuildId = interaction.guildId ?? settings?.guild_id;
  const guildConfig = configGuildId ? loadConfig().guilds[configGuildId] : undefined;
  const rows: Array<ActionRowBuilder<any>> = [];
  let embed: EmbedBuilder;

  if (safePage === 0) {
    const breakReminderEnabled =
      settings?.break_reminder_enabled === undefined ? true : Boolean(Number(settings.break_reminder_enabled));
    const routes = await getNotificationRoutes(userId);
    const routeSummary = NOTIFICATION_FEATURES.map(({ key, label }) => {
      const route = routes[key];
      return `${label}: ${route.mode === 'dm' ? 'DM' : route.channelId ? `<#${route.channelId}>` : 'not set'}`;
    }).join('\n');
    const myCalendars = Object.entries(guildConfig?.googleCalendar ?? {}).filter(([, cal]) => cal.userId === userId);
    embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle('⚙️ Personal Settings')
      .addFields(
        { name: 'Timezone', value: settings?.timezone || 'UTC', inline: true },
        {
          name: 'Daily summary',
          value: settings?.daily_summary_time ? `${settings.daily_summary_time} (timezone above)` : 'not configured',
          inline: true,
        },
        {
          name: 'Google Calendar',
          value: myCalendars.length
            ? myCalendars.map(([label, cal]) => `**${label}**: \`${cal.calendarId}\``).join('\n').slice(0, 1024)
            : 'not connected — use the Google Calendar button below',
          inline: false,
        },
        { name: 'Notification delivery', value: routeSummary.slice(0, 1024), inline: false },
        {
          name: 'Break reminder & productivity',
          value: [
            `Break reminder: ${breakReminderEnabled ? 'On' : 'Off'}`,
            `Weekly review day: ${resolveReviewDay(settings?.productivity_review_day).replace(/^./, c => c.toUpperCase())}`,
            `Productivity threshold: ${settings?.productivity_threshold_mode === 'stdev' ? 'stdev' : 'percent'} • ` +
              `${settings?.productivity_threshold_percent ?? 10}% • x${settings?.productivity_threshold_stdev_multiplier ?? 1}`,
          ].join('\n'),
          inline: false,
        }
      )
      .setFooter({ text: `Page 1 / ${PAGE_COUNT} • /settings` });
  } else if (safePage === 1) {
    const flags = await getUserFeatureFlags(userId);
    const heart = await getHeartCoherenceHabit(userId, interaction.guildId ?? settings?.guild_id ?? '');
    const env = await getEnvironmentHabit(userId, interaction.guildId ?? settings?.guild_id ?? '');
    const prioritization = await getNextDayPrioritizationHabit(userId, interaction.guildId ?? settings?.guild_id ?? '');
    const envConfig = env ? parseHabitConfig(env) : null;
    const prebuiltLines: string[] = [];
    if (flags.habitTrackingEnabled) {
      prebuiltLines.push(
        `**Heart coherence**: ${heart ? describeHeartCoherence(heart) : 'off — toggle it in the prebuilt habits dropdown'}`
      );
      prebuiltLines.push(
        `**Environment optimization**: ${
          env
            ? `Mode: ${envConfig?.mode === 'every' ? 'every session' : 'first session of the day'} • ` +
              `Examples: ${(envConfig?.examples ?? []).length} • Window: ${envWindowMinutes((envConfig as any) ?? { mode: 'daily', examples: [] })}m`
            : 'off — toggle it in the prebuilt habits dropdown'
        }`
      );
      prebuiltLines.push(
        `**Next day prioritization**: ${prioritization ? 'on — asked alongside the daily summary' : 'off — toggle it in the prebuilt habits dropdown'}`
      );
    }
    embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle('🚩 Feature Flags & Prebuilt Habits')
      .setDescription(
        FEATURE_FLAGS.map(flag => `${flags[flag.name] ? '✅' : '⛔'} **${flag.label}** — ${flag.description}`).join('\n') +
          '\n\nSelect the flags you want enabled in the dropdown below.' +
          (prebuiltLines.length ? `\n\n${prebuiltLines.join('\n')}` : '') +
          '\n\n_Prebuilt habits are per server and available when the Habit tracker flag is enabled._'
      )
      .setFooter({ text: `Page 2 / ${PAGE_COUNT} • /settings` });
  } else if (safePage === 3) {
    const notion = Object.entries(guildConfig?.notionCalendar ?? {});
    const reality = await getRealityCalendar(userId);
    embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle('🗓️ Integrations')
      .addFields(
        {
          name: 'Notion databases',
          value: notion.length
            ? notion
                .map(
                  ([label, cal]) =>
                    `**${label}** — <@${cal.userId}>\nDatabase: \`${cal.databaseId}\` • Date: \`${cal.dateProperty ?? 'auto'}\``
                )
                .join('\n\n')
                .slice(0, 1024)
            : 'No Notion databases connected yet.',
        },
        {
          name: 'Reality calendar',
          value: reality?.calendar_id ? `\`${reality.calendar_id}\`` : 'not linked',
        }
      )
      .setFooter({ text: `Page 4 / ${PAGE_COUNT} • /settings` });
  } else {
    const acctGuildId = interaction.guildId ?? settings?.guild_id ?? 'dm';
    embed = await buildAccountabilityPage(userId, acctGuildId);
    embed.setFooter({ text: `Page 3 / ${PAGE_COUNT} • /settings` });
  }

  if (safePage === 1) {
    const flags = await getUserFeatureFlags(userId);
    rows.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId('settings_flags_select')
          .setPlaceholder('Select enabled feature flags')
          .setMinValues(0)
          .setMaxValues(FEATURE_FLAGS.length)
          .addOptions(
            FEATURE_FLAGS.map(flag => ({
              label: clip(`${flags[flag.name] ? '✅' : '⛔'} ${flag.label}`, 100),
              description: clip(flag.description, 100),
              value: flag.name,
              default: flags[flag.name],
            }))
          )
      )
    );
    if (flags.habitTrackingEnabled) {
      const guildId = interaction.guildId ?? settings?.guild_id ?? '';
      const heart = await getHeartCoherenceHabit(userId, guildId);
      const env = await getEnvironmentHabit(userId, guildId);
      const prioritization = await getNextDayPrioritizationHabit(userId, guildId);
      rows.push(
        new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId('settings_prebuilt_select')
            .setPlaceholder('Select enabled prebuilt habits')
            .setMinValues(0)
            .setMaxValues(3)
            .addOptions(
              {
                label: clip(`${heart ? '✅' : '⛔'} Heart coherence`, 100),
                description: clip('Voice-channel heart coherence session with mp3', 100),
                value: HEART_COHERENCE_KIND,
                default: Boolean(heart),
              },
              {
                label: clip(`${env ? '✅' : '⛔'} Environment optimization`, 100),
                description: clip('Photo check of your workspace before sessions', 100),
                value: ENVIRONMENT_HABIT_KIND,
                default: Boolean(env),
              },
              {
                label: clip(`${prioritization ? '✅' : '⛔'} Next day prioritization`, 100),
                description: clip('Pick tomorrow\'s most important task with the daily summary', 100),
                value: NEXT_DAY_PRIORITIZATION_KIND,
                default: Boolean(prioritization),
              }
            )
        )
      );
    }
  }

  rows.push(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`settings_page:${userId}:${(safePage - 1 + PAGE_COUNT) % PAGE_COUNT}`)
        .setLabel('Previous')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`settings_page:${userId}:${(safePage + 1) % PAGE_COUNT}`)
        .setLabel('Next')
        .setStyle(ButtonStyle.Primary)
    )
  );

  if (safePage === 0) {
    rows.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('settings_edit_basics').setLabel('Basics').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('settings_edit_summary').setLabel('Summary & Productivity').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('settings_edit_delivery').setLabel('Delivery').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('settings_edit_gcal').setLabel('Google Calendar').setStyle(ButtonStyle.Primary)
      )
    );
  } else if (safePage === 1) {
    const flags = await getUserFeatureFlags(userId);
    const prebuiltButtons: ButtonBuilder[] = [];
    if (flags.habitTrackingEnabled) {
      const guildId = interaction.guildId ?? settings?.guild_id ?? '';
      const heart = await getHeartCoherenceHabit(userId, guildId);
      const env = await getEnvironmentHabit(userId, guildId);
      if (heart) {
        prebuiltButtons.push(
          new ButtonBuilder().setCustomId('settings_edit_heart').setLabel('Heart coherence').setStyle(ButtonStyle.Primary)
        );
      }
      if (env) {
        prebuiltButtons.push(
          new ButtonBuilder().setCustomId('settings_edit_env').setLabel('Environment').setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId('settings_add_env_example').setLabel('Add example photo').setStyle(ButtonStyle.Success)
        );
      }
    }
    if (prebuiltButtons.length) {
      rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(...prebuiltButtons));
    }
  } else if (safePage === 3) {
    rows.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('settings_edit_notion').setLabel('Notion').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('settings_edit_reality').setLabel('Reality Calendar').setStyle(ButtonStyle.Primary)
      )
    );
  } else {
    rows.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('settings_invite').setLabel('Invite Partner').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('settings_remove_partner').setLabel('Remove Partner').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('settings_acct_settings').setLabel('Settings').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('settings_acct_alerts').setLabel('Alerts').setStyle(ButtonStyle.Primary)
      ),
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('settings_lockdown_start').setLabel('Start Lockdown').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('settings_lockdown_stop').setLabel('Stop Lockdown').setStyle(ButtonStyle.Secondary)
      )
    );
  }

  return { embeds: [embed], components: rows };
}

export async function handleSettingsButton(interaction: ButtonInteraction): Promise<void> {
  const userId = interaction.user.id;
  if (interaction.customId.startsWith('settings_page:')) {
    const [, targetId, pageRaw] = interaction.customId.split(':');
    await interaction.update(await buildSettingsPage(interaction, targetId, Number(pageRaw) || 0));
    return;
  }

  if (interaction.customId === 'settings_add_env_example') {
    if (!interaction.guildId) {
      await interaction.reply({ content: '❌ Use this in a server.', flags: MessageFlags.Ephemeral });
      return;
    }
    const flags = await getUserFeatureFlags(userId);
    if (!flags.habitTrackingEnabled || !(await getEnvironmentHabit(userId, interaction.guildId))) {
      await interaction.reply({ content: '❌ Enable the **Habit tracker** flag and the Environment optimization habit first.', flags: MessageFlags.Ephemeral });
      return;
    }
    await startEnvExampleCapture(userId, interaction.guildId);
    await interaction.reply({
      content:
        '📷 Send a photo of your optimized working environment in your next message. ' +
        'Put optional AI instructions (e.g. "no phones visible, water bottle nearby") in the message text as the caption. ' +
        'Type `cancel` to stop.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (interaction.customId === 'settings_lockdown_stop') {
    const settingsRow = await getUserSettings(userId);
    const acctGuildId = interaction.guildId ?? settingsRow?.guild_id ?? 'dm';
    const acctSettings = await getAccountabilitySettings(userId, acctGuildId);
    if (!acctSettings || (!acctSettings.lockdownUntil && !acctSettings.lockdownStartedAt)) {
      await interaction.reply({ content: 'Lockdown is already off.', flags: MessageFlags.Ephemeral });
      return;
    }
    acctSettings.lockdownUntil = null;
    acctSettings.lockdownStartedAt = null;
    await upsertAccountabilitySettings(acctSettings);
    await interaction.update(await buildSettingsPage(interaction, userId, 2));
    return;
  }

  const settings = await getUserSettings(userId);
  const modal = new ModalBuilder();

  if (interaction.customId === 'settings_edit_basics') {
    modal.setCustomId('settings_basics_modal').setTitle('Basics');
    modal.addComponents(
      textField('timezone', 'IANA timezone (e.g. America/New_York)', false, settings?.timezone || 'UTC'),
      textField('break_reminder', 'Hourly break reminder (true/false)', false, settings?.break_reminder_enabled === undefined ? 'true' : String(Boolean(Number(settings.break_reminder_enabled))))
    );
  } else if (interaction.customId === 'settings_edit_summary') {
    modal.setCustomId('settings_summary_modal').setTitle('Summary & Productivity');
    modal.addComponents(
      textField('time', 'Daily summary time HH:MM (blank keeps current)', false, settings?.daily_summary_time || '18:00'),
      textField('mode', 'Productivity threshold mode (percent/stdev)', false, settings?.productivity_threshold_mode || 'percent'),
      textField('percent', 'Productivity percent threshold (default 10)', false, String(settings?.productivity_threshold_percent ?? 10)),
      textField('stdev_multiplier', 'Productivity stdev multiplier (default 1)', false, String(settings?.productivity_threshold_stdev_multiplier ?? 1)),
      textField('review_day', 'Weekly review day (Monday-Sunday)', false, resolveReviewDay(settings?.productivity_review_day))
    );
  } else if (interaction.customId === 'settings_edit_delivery') {
    const routes = await getNotificationRoutes(userId);
    const current = (key: NotificationFeature) => {
      const route = routes[key];
      return route.mode === 'dm' ? 'dm' : route.channelId ?? '';
    };
    modal.setCustomId('settings_delivery_modal').setTitle('Notification Delivery');
    modal.addComponents(
      textField('daily_summary', 'Daily summary: dm or channel/thread', false, current('daily_summary')),
      textField('break_reminder', 'Break reminders: dm or channel/thread', false, current('break_reminder')),
      textField('session', 'Focus interface: dm or channel/thread', false, current('session')),
      textField('calendar', 'Calendar notices: dm or channel/thread', false, current('calendar'))
    );
  } else if (interaction.customId === 'settings_edit_notion') {
    modal.setCustomId('settings_notion_modal').setTitle('Notion Database');
    modal.addComponents(
      textField('label', 'Label (default: default)', false, 'default'),
      textField('database_id', 'Database ID or URL (leave empty to disconnect)', false),
      textField('date_property', 'Date property (optional)', false),
      textField('title_property', 'Title property (optional)', false)
    );
  } else if (interaction.customId === 'settings_edit_reality') {
    const reality = await getRealityCalendar(userId);
    modal.setCustomId('settings_reality_modal').setTitle('Reality Calendar');
    modal.addComponents(
      textField('calendar_id', 'Calendar ID (blank to unlink)', false, reality?.calendar_id ?? '')
    );
  } else if (interaction.customId === 'settings_edit_gcal') {
    const targetGuildId = interaction.guildId ?? settings?.guild_id;
    const ownCalendars = targetGuildId
      ? Object.entries(loadConfig().guilds[targetGuildId]?.googleCalendar ?? {}).filter(([, cal]) => cal.userId === userId)
      : [];
    const primary = ownCalendars.find(([label]) => label === 'default') ?? ownCalendars[0];
    modal.setCustomId('settings_gcal_modal').setTitle('Google Calendar');
    modal.addComponents(
      textField('label', 'Calendar label (blank = default)', false, primary?.[0] ?? 'default'),
      textField('calendar_id', 'Google Calendar ID (blank disconnects)', false, primary?.[1].calendarId ?? '')
    );
  } else if (interaction.customId === 'settings_edit_heart') {
    const guildId = interaction.guildId ?? settings?.guild_id;
    const habit = guildId ? await getHeartCoherenceHabit(userId, guildId) : undefined;
    const config = habit ? parseHabitConfig(habit) : {};
    const time = habit?.completion_time_minutes;
    modal.setCustomId('settings_heart_modal').setTitle('Heart Coherence Habit');
    modal.addComponents(
      textField('time', 'Join time HH:MM (in your timezone)', true, time !== null && time !== undefined ? `${String(Math.floor(Number(time) / 60)).padStart(2, '0')}:${String(Number(time) % 60).padStart(2, '0')}` : '07:00'),
      textField('channel', 'Voice channel name or ID', true, config.voiceChannelId ? `<#${config.voiceChannelId}>` : ''),
      textField('mp3', 'Play mp3 (true/false)', false, config.playMp3 === false ? 'false' : 'true'),
      textField('window', 'Join window in minutes (default 60)', false, String(config.windowMinutes ?? 60))
    );
  } else if (interaction.customId === 'settings_edit_env') {
    const guildId = interaction.guildId ?? settings?.guild_id;
    const habit = guildId ? await getEnvironmentHabit(userId, guildId) : undefined;
    const config = habit ? (parseHabitConfig(habit) as any) : {};
    modal.setCustomId('settings_env_modal').setTitle('Environment Optimization Habit');
    modal.addComponents(
      textField('mode', 'Mode: every or daily', false, config.mode === 'every' ? 'every' : 'daily'),
      textField('window', 'Minutes to submit the photo (default 10)', false, String(config.windowMinutes ?? envWindowMinutes({ mode: 'daily', examples: [] }))),
      textField('clear_examples', 'Clear example photos (true/false)', false, 'false')
    );
  } else if (interaction.customId === 'settings_invite') {
    modal.setCustomId('settings_invite_modal').setTitle('Invite Accountability Partner');
    modal.addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        buildTextInput({ id: 'user_id', label: 'Partner Discord name or ID', required: true, style: TextInputStyle.Short })
      )
    );
  } else if (interaction.customId === 'settings_remove_partner') {
    modal.setCustomId('settings_remove_partner_modal').setTitle('Remove Accountability Partner');
    modal.addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        buildTextInput({ id: 'user_id', label: 'Partner Discord name or ID', required: true, style: TextInputStyle.Short })
      )
    );
  } else if (interaction.customId === 'settings_acct_settings') {
    const acctGuildId = interaction.guildId ?? settings?.guild_id ?? 'dm';
    const acctSettings = await ensureAccountabilitySettings(userId, acctGuildId);
    modal.setCustomId('settings_acct_modal').setTitle('Accountability Settings');
    const field = (id: string, label: string, value: string, required = false) =>
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        buildTextInput({ id, label, value, required, style: TextInputStyle.Short })
      );
    modal.addComponents(
      field('enabled', 'Enabled (true/false)', String(acctSettings.enabled)),
      field('threshold', 'Completion threshold (0-100)', String(acctSettings.completionThreshold)),
      field('grace', 'Start grace minutes', String(acctSettings.startGraceMinutes)),
      field('daily_check', 'Daily check time (HH:MM)', acctSettings.dailyCheckTime)
    );
  } else if (interaction.customId === 'settings_acct_alerts') {
    const acctGuildId = interaction.guildId ?? settings?.guild_id ?? 'dm';
    const acctSettings = await ensureAccountabilitySettings(userId, acctGuildId);
    modal.setCustomId('settings_alerts_modal').setTitle('Accountability Alerts');
    const field = (id: string, label: string, value: string) =>
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        buildTextInput({ id, label, value, required: true, style: TextInputStyle.Short })
      );
    modal.addComponents(
      field('not_started', 'Not-started alerts (true/false)', String(acctSettings.notStartedEnabled)),
      field('completion_rate', 'Completion alerts (true/false)', String(acctSettings.completionRateEnabled)),
      field('habit_missed', 'Habit missed alerts (true/false)', String(acctSettings.habitMissedEnabled))
    );
  } else if (interaction.customId === 'settings_lockdown_start') {
    modal.setCustomId('settings_lockdown_modal').setTitle('Start Lockdown');
    modal.addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        buildTextInput({ id: 'duration', label: 'Duration (e.g. 2h, 90m, 1d)', required: true, style: TextInputStyle.Short })
      )
    );
  } else {
    await interaction.reply({ content: 'Unknown settings action.', flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.showModal(modal);
}

export async function handleSettingsSelectMenu(interaction: StringSelectMenuInteraction): Promise<void> {
  if (interaction.customId !== 'settings_flags_select' && interaction.customId !== 'settings_prebuilt_select') return;
  const userId = interaction.user.id;
  const selected = new Set(interaction.values);
  const settings = await getUserSettings(userId);
  const guildId = interaction.guildId ?? settings?.guild_id ?? null;

  if (interaction.customId === 'settings_prebuilt_select') {
    if (!guildId) {
      await interaction.reply({ content: '❌ Prebuilt habits are configured inside a server.', flags: MessageFlags.Ephemeral });
      return;
    }
    await setPrebuiltHabitEnabled(userId, guildId, HEART_COHERENCE_KIND, selected.has(HEART_COHERENCE_KIND));
    await setPrebuiltHabitEnabled(userId, guildId, ENVIRONMENT_HABIT_KIND, selected.has(ENVIRONMENT_HABIT_KIND));
    await setPrebuiltHabitEnabled(userId, guildId, NEXT_DAY_PRIORITIZATION_KIND, selected.has(NEXT_DAY_PRIORITIZATION_KIND));
    await interaction.update(await buildSettingsPage(interaction, userId, 1));
    return;
  }

  const flags = await getUserFeatureFlags(userId);
  for (const flag of FEATURE_FLAGS) {
    const next = selected.has(flag.name);
    if (next === flags[flag.name]) continue;
    await setFeatureEnabled(userId, flag.name, next);
  }
  await interaction.update(await buildSettingsPage(interaction, userId, 1));
}

export async function handleSettingsModal(interaction: ModalSubmitInteraction): Promise<void> {
  const userId = interaction.user.id;
  const guildId = interaction.guildId;
  const db = getDb();
  const field = (id: string) => interaction.fields.getTextInputValue(id).trim();

  if (interaction.customId === 'settings_basics_modal') {
    const current = await getUserSettings(userId);
    const timezoneRaw = field('timezone');
    if (timezoneRaw && !isValidTimeZone(timezoneRaw)) {
      await interaction.reply({ content: '❌ Invalid IANA timezone.', flags: MessageFlags.Ephemeral });
      return;
    }
    const timezone = timezoneRaw || current?.timezone || 'UTC';

    const breakRaw = field('break_reminder').toLowerCase();
    if (breakRaw && breakRaw !== 'true' && breakRaw !== 'false') {
      await interaction.reply({ content: '❌ Break reminder must be `true` or `false`.', flags: MessageFlags.Ephemeral });
      return;
    }
    const previousBreak =
      current?.break_reminder_enabled === undefined ? true : Boolean(Number(current.break_reminder_enabled));
    const breakEnabled = breakRaw ? breakRaw === 'true' : previousBreak;

    await dbRun(
      db,
      `INSERT INTO user_settings (user_id, guild_id, timezone, break_reminder_enabled, updated_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(user_id) DO UPDATE SET
         guild_id = COALESCE(excluded.guild_id, user_settings.guild_id),
         timezone = excluded.timezone,
         break_reminder_enabled = excluded.break_reminder_enabled,
         updated_at = datetime('now')`,
      [userId, guildId ?? current?.guild_id ?? 'dm', timezone, breakEnabled ? 1 : 0]
    );

    if (breakEnabled !== previousBreak) {
      if (breakEnabled && guildId) await refreshBreakReminder(interaction.client, guildId, userId);
      else if (!breakEnabled) cancelBreakReminder(userId);
    }

    await interaction.reply({
      content: `✅ Basics updated.\nTimezone: ${timezone}\nBreak reminder: ${breakEnabled ? 'on' : 'off'}`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (interaction.customId === 'settings_summary_modal') {
    const current = await getUserSettings(userId);
    const timeRaw = field('time');
    const time = timeRaw ? normalizeHHMM(timeRaw) : normalizeHHMM(current?.daily_summary_time);
    if (!time) {
      await interaction.reply({ content: '❌ Invalid time. Use HH:MM.', flags: MessageFlags.Ephemeral });
      return;
    }
    const modeRaw = field('mode').toLowerCase();
    if (modeRaw && modeRaw !== 'percent' && modeRaw !== 'stdev') {
      await interaction.reply({ content: '❌ Mode must be `percent` or `stdev`.', flags: MessageFlags.Ephemeral });
      return;
    }
    const mode = modeRaw || (current?.productivity_threshold_mode === 'stdev' ? 'stdev' : 'percent');
    const percentRaw = field('percent');
    const multiplierRaw = field('stdev_multiplier');
    const percent = Number(percentRaw);
    const multiplier = Number(multiplierRaw);
    if (
      (percentRaw && (!Number.isFinite(percent) || percent <= 0)) ||
      (multiplierRaw && (!Number.isFinite(multiplier) || multiplier <= 0))
    ) {
      await interaction.reply({ content: '❌ Threshold values must be positive numbers.', flags: MessageFlags.Ephemeral });
      return;
    }
    const nextPercent = percentRaw ? percent : Number(current?.productivity_threshold_percent ?? 10);
    const nextMultiplier = multiplierRaw ? multiplier : Number(current?.productivity_threshold_stdev_multiplier ?? 1);
    const reviewDayRaw = field('review_day');
    const parsedReviewDay = parseReviewDay(reviewDayRaw);
    if (reviewDayRaw && !parsedReviewDay) {
      await interaction.reply({ content: '❌ Review day must be a weekday name (Monday-Sunday).', flags: MessageFlags.Ephemeral });
      return;
    }
    const reviewDay = parsedReviewDay ?? resolveReviewDay(current?.productivity_review_day);

    await dbRun(
      db,
      `INSERT INTO user_settings
         (user_id, guild_id, daily_summary_time, productivity_review_day, productivity_threshold_mode,
          productivity_threshold_percent, productivity_threshold_stdev_multiplier, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(user_id) DO UPDATE SET
         guild_id = COALESCE(excluded.guild_id, user_settings.guild_id),
         daily_summary_time = excluded.daily_summary_time,
         productivity_review_day = excluded.productivity_review_day,
         productivity_threshold_mode = excluded.productivity_threshold_mode,
         productivity_threshold_percent = excluded.productivity_threshold_percent,
         productivity_threshold_stdev_multiplier = excluded.productivity_threshold_stdev_multiplier,
         updated_at = datetime('now')`,
      [userId, guildId ?? current?.guild_id ?? 'dm', time, reviewDay, mode, nextPercent, nextMultiplier]
    );

    await interaction.reply({
      content:
        `✅ Summary & productivity updated.\nTime: ${time}\n` +
        `Productivity: ${mode}, ${nextPercent}%, x${nextMultiplier}\n` +
        `Weekly review day: ${reviewDay.replace(/^./, c => c.toUpperCase())}`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (interaction.customId === 'settings_delivery_modal') {
    const pending: Array<{ key: NotificationFeature; mode: 'dm' | 'channel'; channelId: string | null; text: string }> = [];
    for (const { key, label } of NOTIFICATION_FEATURES) {
      const parsed = parseRouteInput(field(key));
      if (!parsed) continue;
      if (parsed.mode === 'dm') {
        pending.push({ key, mode: 'dm', channelId: null, text: `${label}: DM` });
        continue;
      }
      const channelId = await resolveChannelByName(interaction, parsed.channel!);
      if (!channelId) {
        await interaction.reply({ content: `❌ Channel or thread for ${label} not found: ${parsed.channel}`, flags: MessageFlags.Ephemeral });
        return;
      }
      pending.push({ key, mode: 'channel', channelId, text: `${label}: <#${channelId}>` });
    }
    for (const item of pending) {
      await setNotificationRoute(userId, item.key, item.mode, item.channelId);
    }
    await interaction.reply({
      content: pending.length ? `✅ Notification delivery updated:\n${pending.map(p => p.text).join('\n')}` : 'No routes changed.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (interaction.customId === 'settings_reality_modal') {
    const calendarId = field('calendar_id');
    await setRealityCalendar(userId, guildId ?? 'dm', calendarId || null);
    await interaction.reply({
      content: calendarId
        ? `✅ Reality calendar set to \`${calendarId}\`.`
        : '✅ Reality calendar unlinked.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (interaction.customId === 'settings_heart_modal') {
    if (!guildId) {
      await interaction.reply({ content: '❌ Prebuilt habits are configured inside a server.', flags: MessageFlags.Ephemeral });
      return;
    }
    const flags = await getUserFeatureFlags(userId);
    if (!flags.habitTrackingEnabled) {
      await interaction.reply({ content: '❌ Enable the Habit tracker flag first.', flags: MessageFlags.Ephemeral });
      return;
    }
    const timeMinutes = parseHHMMToMinutes(field('time'));
    if (timeMinutes === null) {
      await interaction.reply({ content: '❌ Invalid time. Use 24h HH:MM, e.g. 07:30.', flags: MessageFlags.Ephemeral });
      return;
    }
    const voiceChannelId = await resolveVoiceChannelByName(interaction, field('channel'));
    if (!voiceChannelId) {
      await interaction.reply({ content: '❌ Voice channel not found. Use its name or ID.', flags: MessageFlags.Ephemeral });
      return;
    }
    const mp3Raw = field('mp3').toLowerCase();
    if (mp3Raw && mp3Raw !== 'true' && mp3Raw !== 'false') {
      await interaction.reply({ content: '❌ MP3 must be `true` or `false`.', flags: MessageFlags.Ephemeral });
      return;
    }
    const windowRaw = field('window');
    const windowMinutes = windowRaw ? Number(windowRaw) : undefined;
    if (windowRaw && (!Number.isFinite(windowMinutes) || Number(windowMinutes) <= 0)) {
      await interaction.reply({ content: '❌ Window must be a positive number of minutes.', flags: MessageFlags.Ephemeral });
      return;
    }
    const habit = await enableHeartCoherenceHabit(userId, guildId, {
      timeMinutes,
      voiceChannelId,
      playMp3: mp3Raw ? mp3Raw === 'true' : undefined,
      windowMinutes: windowMinutes ? Math.floor(windowMinutes) : undefined,
    });
    await interaction.reply({ content: `✅ Heart coherence habit updated.\n${describeHeartCoherence(habit)}`, flags: MessageFlags.Ephemeral });
    return;
  }

  if (interaction.customId === 'settings_env_modal') {
    if (!guildId) {
      await interaction.reply({ content: '❌ Prebuilt habits are configured inside a server.', flags: MessageFlags.Ephemeral });
      return;
    }
    const flags = await getUserFeatureFlags(userId);
    if (!flags.habitTrackingEnabled) {
      await interaction.reply({ content: '❌ Enable the Habit tracker flag first.', flags: MessageFlags.Ephemeral });
      return;
    }
    const modeRaw = field('mode').toLowerCase();
    if (modeRaw && modeRaw !== 'every' && modeRaw !== 'daily') {
      await interaction.reply({ content: '❌ Mode must be `every` or `daily`.', flags: MessageFlags.Ephemeral });
      return;
    }
    const windowRaw = field('window');
    const windowMinutes = windowRaw ? Number(windowRaw) : undefined;
    if (windowRaw && (!Number.isFinite(windowMinutes) || Number(windowMinutes) <= 0)) {
      await interaction.reply({ content: '❌ Window must be a positive number of minutes.', flags: MessageFlags.Ephemeral });
      return;
    }
    const clearRaw = field('clear_examples').toLowerCase();
    if (clearRaw && clearRaw !== 'true' && clearRaw !== 'false') {
      await interaction.reply({ content: '❌ Clear examples must be `true` or `false`.', flags: MessageFlags.Ephemeral });
      return;
    }
    if (modeRaw) await setEnvironmentMode(userId, guildId, modeRaw === 'every' ? 'every' : 'daily');
    if (windowMinutes) await setEnvironmentWindow(userId, guildId, Math.floor(windowMinutes));
    if (clearRaw === 'true') await clearEnvironmentExamples(userId, guildId);
    const habit = await getEnvironmentHabit(userId, guildId);
    const config = habit ? (parseHabitConfig(habit) as any) : {};
    await interaction.reply({
      content:
        `✅ Environment habit updated.\nMode: ${config.mode === 'every' ? 'every session' : 'first session of the day'} • ` +
        `Examples: ${(config.examples ?? []).length} • Window: ${envWindowMinutes({ mode: 'daily', examples: [], windowMinutes: config.windowMinutes })}m`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (interaction.customId === 'settings_notion_modal') {
    if (!guildId) {
      await interaction.reply({ content: '❌ Server-only.', flags: MessageFlags.Ephemeral });
      return;
    }
    if (!getNotionToken()) {
      await interaction.reply({ content: '❌ `NOTION_API_TOKEN` is not set in .env.', flags: MessageFlags.Ephemeral });
      return;
    }
    const label = field('label') || 'default';
    const databaseRaw = field('database_id');

    if (!databaseRaw) {
      const config = loadConfig();
      const connections = config.guilds[guildId]?.notionCalendar;
      const connection = connections?.[label];
      if (!connection || connection.userId !== userId) {
        await interaction.reply({ content: `❌ No Notion database "${label}" found for you.`, flags: MessageFlags.Ephemeral });
        return;
      }
      delete connections![label];
      if (Object.keys(connections!).length === 0) delete config.guilds[guildId].notionCalendar;
      saveConfig(config);
      await interaction.reply({ content: `✅ Disconnected Notion database "${label}".`, flags: MessageFlags.Ephemeral });
      return;
    }

    const databaseId = extractNotionDatabaseId(databaseRaw);
    if (!databaseId) {
      await interaction.reply({ content: '❌ Invalid Notion database ID or URL.', flags: MessageFlags.Ephemeral });
      return;
    }
    const dateProperty = field('date_property') || undefined;
    const titleProperty = field('title_property') || undefined;
    try {
      const schema = await getNotionDatabaseSchema(databaseId, { dateProperty, titleProperty });
      const config = loadConfig();
      if (!config.guilds[guildId]) config.guilds[guildId] = {};
      if (!config.guilds[guildId].notionCalendar) config.guilds[guildId].notionCalendar = {};
      config.guilds[guildId].notionCalendar![label] = {
        databaseId,
        userId,
        dateProperty: schema.dateProperty,
        titleProperty: schema.titleProperty,
      };
      saveConfig(config);
      await interaction.reply({ content: `✅ Connected Notion database "${label}".`, flags: MessageFlags.Ephemeral });
    } catch (error: any) {
      await interaction.reply({ content: `❌ Could not connect Notion database: ${error.message}`, flags: MessageFlags.Ephemeral });
    }
    return;
  }

  if (interaction.customId === 'settings_gcal_modal') {
    const current = await getUserSettings(userId);
    const targetGuildId = guildId ?? current?.guild_id;
    if (!targetGuildId) {
      await interaction.reply({ content: '❌ Google Calendar setup requires a server or existing settings.', flags: MessageFlags.Ephemeral });
      return;
    }
    const label = field('label') || 'default';
    const calendarId = field('calendar_id');
    const cfg = loadConfig();
    if (!cfg.guilds[targetGuildId]) cfg.guilds[targetGuildId] = {};
    const calendars = cfg.guilds[targetGuildId].googleCalendar ?? {};
    const existing = calendars[label];
    if (!calendarId) {
      if (!existing || existing.userId !== userId) {
        await interaction.reply({ content: `❌ You have no Google Calendar "${label}" connected.`, flags: MessageFlags.Ephemeral });
        return;
      }
      delete calendars[label];
      if (Object.keys(calendars).length === 0) delete cfg.guilds[targetGuildId].googleCalendar;
      saveConfig(cfg);
      await interaction.reply({ content: `✅ Disconnected your Google Calendar "${label}".`, flags: MessageFlags.Ephemeral });
      return;
    }
    if (existing && existing.userId !== userId) {
      await interaction.reply({ content: `❌ Calendar label "${label}" is already used by another user. Choose a different label.`, flags: MessageFlags.Ephemeral });
      return;
    }
    if (!cfg.guilds[targetGuildId].googleCalendar) cfg.guilds[targetGuildId].googleCalendar = {};
    cfg.guilds[targetGuildId].googleCalendar![label] = { calendarId, userId };
    saveConfig(cfg);
    await interaction.reply({ content: `✅ Connected your Google Calendar "${label}": \`${calendarId}\`.`, flags: MessageFlags.Ephemeral });
    return;
  }

  if (interaction.customId === 'settings_invite_modal') {
    if (!guildId) {
      await interaction.reply({ content: '❌ Accountability partners are managed inside a server.', flags: MessageFlags.Ephemeral });
      return;
    }
    const matches = await resolvePartnerMatches(interaction, interaction.fields.getTextInputValue('user_id'));
    if (matches.length > 1) {
      await interaction.reply({ content: ambiguousPartnerReply(matches), flags: MessageFlags.Ephemeral });
      return;
    }
    const targetId = matches[0];
    const target = targetId ? await interaction.client.users.fetch(targetId).catch(() => null) : null;
    if (!target || target.bot || target.id === userId) {
      await interaction.reply({ content: 'Could not find that user by name or ID in this server.', flags: MessageFlags.Ephemeral });
      return;
    }
    const existing = await dbGet<any>(
      db,
      `SELECT * FROM accountability_links WHERE status = 'accepted' AND ((user_id = ? AND partner_user_id = ?) OR (user_id = ? AND partner_user_id = ?))`,
      [userId, target.id, target.id, userId]
    );
    if (existing) {
      await interaction.reply({ content: `<@${target.id}> is already your accountability partner.`, flags: MessageFlags.Ephemeral });
      return;
    }
    const nowIso = new Date().toISOString();
    await dbRun(
      db,
      `INSERT INTO accountability_links (user_id, partner_user_id, requested_by, guild_id, status, created_at, accepted_at)
       VALUES (?, ?, ?, ?, 'pending', ?, NULL)
       ON CONFLICT(user_id, partner_user_id) DO UPDATE SET requested_by = excluded.requested_by, guild_id = excluded.guild_id, status = 'pending', created_at = excluded.created_at, accepted_at = NULL`,
      [userId, target.id, userId, guildId, nowIso]
    );
    const link = await dbGet<{ id: number }>(db, 'SELECT id FROM accountability_links WHERE user_id = ? AND partner_user_id = ?', [userId, target.id]);
    if (!link) return;
    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle('Accountability partner request')
      .setDescription(`<@${userId}> wants you to be their accountability partner in **${interaction.guild?.name ?? 'this server'}**.`);
    const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`acct:accept:${link.id}`).setLabel('Accept').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`acct:decline:${link.id}`).setLabel('Decline').setStyle(ButtonStyle.Danger)
    );
    try {
      await target.send({ embeds: [embed], components: [buttons] });
    } catch {
      await dbRun(db, 'DELETE FROM accountability_links WHERE id = ?', [link.id]);
      await interaction.reply({ content: `Could not DM <@${target.id}>. They need to allow DMs.`, flags: MessageFlags.Ephemeral });
      return;
    }
    await ensureAccountabilitySettings(userId, guildId);
    await interaction.reply({ content: `Sent an accountability partner request to <@${target.id}>.`, flags: MessageFlags.Ephemeral });
    return;
  }

  if (interaction.customId === 'settings_remove_partner_modal') {
    const links = await dbAll<any>(db, 'SELECT user_id, partner_user_id FROM accountability_links WHERE user_id = ? OR partner_user_id = ?', [userId, userId]);
    const candidates = Array.from(new Set(links.flatMap(l => [l.user_id, l.partner_user_id]).filter(id => id !== userId)));
    const matches = await resolvePartnerMatches(interaction, interaction.fields.getTextInputValue('user_id'), candidates);
    if (matches.length > 1) {
      await interaction.reply({ content: ambiguousPartnerReply(matches), flags: MessageFlags.Ephemeral });
      return;
    }
    const targetId = matches[0];
    if (!targetId) {
      await interaction.reply({ content: 'Could not find an accountability partner with that name or ID.', flags: MessageFlags.Ephemeral });
      return;
    }
    const result = await dbRun(
      db,
      `DELETE FROM accountability_links WHERE (user_id = ? AND partner_user_id = ?) OR (user_id = ? AND partner_user_id = ?)`,
      [userId, targetId, targetId, userId]
    );
    await interaction.reply({
      content: result.changes > 0 ? `Removed accountability link with <@${targetId}>.` : 'No link found.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (interaction.customId === 'settings_acct_modal') {
    const acctGuildId = guildId ?? 'dm';
    const settings = await ensureAccountabilitySettings(userId, acctGuildId);
    const enabled = interaction.fields.getTextInputValue('enabled').trim().toLowerCase();
    const thresholdRaw = interaction.fields.getTextInputValue('threshold').trim();
    const graceRaw = interaction.fields.getTextInputValue('grace').trim();
    const threshold = Number(thresholdRaw);
    const grace = Number(graceRaw);
    const dailyCheck = normalizeHHMM(interaction.fields.getTextInputValue('daily_check'));
    if (!dailyCheck) {
      await interaction.reply({ content: 'Invalid daily check time. Use HH:MM.', flags: MessageFlags.Ephemeral });
      return;
    }
    if (enabled !== 'true' && enabled !== 'false') {
      await interaction.reply({ content: 'Enabled must be `true` or `false`.', flags: MessageFlags.Ephemeral });
      return;
    }
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) {
      await interaction.reply({ content: 'Completion threshold must be a number from 0 to 100.', flags: MessageFlags.Ephemeral });
      return;
    }
    if (!Number.isFinite(grace) || grace < 0) {
      await interaction.reply({ content: 'Start grace must be a non-negative number of minutes.', flags: MessageFlags.Ephemeral });
      return;
    }
    settings.enabled = enabled === 'true';
    settings.completionThreshold = threshold;
    settings.startGraceMinutes = grace;
    settings.dailyCheckTime = dailyCheck;
    await upsertAccountabilitySettings(settings);
    await interaction.reply({ content: 'Accountability settings updated.', flags: MessageFlags.Ephemeral });
    return;
  }

  if (interaction.customId === 'settings_alerts_modal') {
    const acctGuildId = guildId ?? 'dm';
    const settings = await ensureAccountabilitySettings(userId, acctGuildId);
    const parseFlag = (id: string): boolean | null => {
      const value = interaction.fields.getTextInputValue(id).trim().toLowerCase();
      if (value === 'true') return true;
      if (value === 'false') return false;
      return null;
    };
    const notStarted = parseFlag('not_started');
    const completion = parseFlag('completion_rate');
    const habitMissed = parseFlag('habit_missed');
    if (notStarted === null || completion === null || habitMissed === null) {
      await interaction.reply({ content: 'Each alert toggle must be `true` or `false`.', flags: MessageFlags.Ephemeral });
      return;
    }
    settings.notStartedEnabled = notStarted;
    settings.completionRateEnabled = completion;
    settings.habitMissedEnabled = habitMissed;
    await upsertAccountabilitySettings(settings);
    await interaction.reply({
      content: `Accountability alerts updated.\nNot-started: ${notStarted}\nCompletion: ${completion}\nHabit missed: ${habitMissed}`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (interaction.customId === 'settings_lockdown_modal') {
    const minutes = parseDurationMinutes(interaction.fields.getTextInputValue('duration'));
    if (!minutes || minutes <= 0 || minutes > 60 * 24 * 30) {
      await interaction.reply({ content: 'Invalid duration. Examples: `30m`, `2h`, `90m`, `1d` (max 30 days).', flags: MessageFlags.Ephemeral });
      return;
    }
    const acctGuildId = guildId ?? 'dm';
    const settings = await ensureAccountabilitySettings(userId, acctGuildId);
    const now = new Date();
    settings.lockdownStartedAt = now.toISOString();
    settings.lockdownUntil = new Date(now.getTime() + minutes * 60 * 1000).toISOString();
    await upsertAccountabilitySettings(settings);
    await interaction.reply({ content: 'Lockdown started.', flags: MessageFlags.Ephemeral });
    return;
  }

  await interaction.reply({
    content: '❌ This settings form is outdated. Reopen `/settings`.',
    flags: MessageFlags.Ephemeral,
  }).catch(() => undefined);
}

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await interaction.editReply(await buildSettingsPage(interaction, interaction.user.id, 0));
  } catch (error) {
    console.error('Error in /settings command:', error);
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content: '❌ An error occurred while loading settings.' }).catch(() => undefined);
    } else {
      await interaction.reply({ content: '❌ An error occurred while loading settings.', flags: MessageFlags.Ephemeral }).catch(() => undefined);
    }
  }
}
