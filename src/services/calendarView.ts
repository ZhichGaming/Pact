import {
  SlashCommandBuilder,
  ChatInputCommandInteraction,
  PermissionFlagsBits,
  EmbedBuilder,
  MessageFlags,
} from 'discord.js';
import { loadConfig, saveConfig } from '../utils/config';
import { getAuthUrl } from '../services/googleAuth';
import { resolveDisplayName } from '../utils/userNames';

function isPlaceholderCalendarId(value?: string | null): boolean {
  if (!value) return true;

  const normalized = value.trim().toLowerCase();
  return normalized === ''
    || normalized.includes('example')
    || normalized.includes('placeholder')
    || normalized.includes('voice_channel_id')
    || normalized.includes('discord_user_id')
    || normalized.includes('user1_')
    || normalized.includes('calendar_id');
}

export const data = new SlashCommandBuilder()
  .setName('calendar')
  .setDescription('Manage Google Calendar integration')
  .addSubcommand(subcommand =>
    subcommand
      .setName('add')
      .setDescription('Link a Google Calendar to a Discord user')
      .addStringOption(option =>
        option
          .setName('calendar_id')
          .setDescription('Google Calendar ID (e.g., example@group.calendar.google.com)')
          .setRequired(true)
      )
      .addUserOption(option =>
        option
          .setName('user')
          .setDescription('Discord user to link this calendar to')
          .setRequired(true)
      )
      .addStringOption(option =>
        option
          .setName('label')
          .setDescription('Label for this calendar (e.g., "work", "personal")')
          .setRequired(false)
      )
  )
  .addSubcommand(subcommand =>
    subcommand
      .setName('remove')
      .setDescription('Unlink a calendar from a user')
      .addUserOption(option =>
        option
          .setName('user')
          .setDescription('Discord user to unlink calendar from')
          .setRequired(true)
      )
      .addStringOption(option =>
        option
          .setName('label')
          .setDescription('Calendar label to remove')
          .setRequired(true)
      )
  )
  .addSubcommand(subcommand =>
    subcommand
      .setName('list')
      .setDescription('List all configured calendars for this server')
  )
  .addSubcommand(subcommand =>
    subcommand
      .setName('auth')
      .setDescription('Get Google Calendar authorization URL (Admin only)')
  )
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator);

export async function execute(interaction: ChatInputCommandInteraction, forcedSub?: string): Promise<void> {
  const subcommand = forcedSub ?? interaction.options.getSubcommand();

  try {
    if (subcommand === 'auth') {
      await handleAuth(interaction);
    } else if (subcommand === 'add') {
      await handleAdd(interaction);
    } else if (subcommand === 'remove') {
      await handleRemove(interaction);
    } else if (subcommand === 'list') {
      await handleList(interaction);
    }
  } catch (error) {
    console.error('Error executing calendar command:', error);
    await interaction.reply({
      content: '❌ An error occurred while processing the calendar command.',
      flags: MessageFlags.Ephemeral,
    });
  }
}

async function handleAuth(interaction: ChatInputCommandInteraction): Promise<void> {
  try {
    const authUrl = getAuthUrl();
    
    const embed = new EmbedBuilder()
      .setColor(0x4285f4)
      .setTitle('🔐 Google Calendar Authorization')
      .setDescription(
        'To enable calendar integration, you need to authorize the bot to access Google Calendar.\n\n' +
        '**Steps:**\n' +
        '1. Click the link below\n' +
        '2. Sign in with your Google account\n' +
        '3. Grant the requested permissions\n' +
        '4. Copy the authorization code\n' +
        '5. Run the bot setup script with the code'
      )
      .addFields({
        name: '🔗 Authorization URL',
        value: `[Click here to authorize](${authUrl})`,
      })
      .setFooter({ text: 'This only needs to be done once' });

    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  } catch (error: any) {
    await interaction.reply({
      content: `❌ Error generating auth URL: ${error.message}\n\nMake sure \`credentials.json\` exists in the project root.`,
      flags: MessageFlags.Ephemeral,
    });
  }
}

async function handleAdd(interaction: ChatInputCommandInteraction): Promise<void> {
  if (!interaction.guildId) {
    await interaction.reply({
      content: '❌ This command can only be used in a server!',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const calendarId = interaction.options.getString('calendar_id', true);
  const user = interaction.options.getUser('user', true);
  const label = interaction.options.getString('label') || 'default';

  if (isPlaceholderCalendarId(calendarId)) {
    await interaction.reply({
      content: '❌ Please provide a real Google Calendar ID (for example, an email address like name@group.calendar.google.com).',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const config = loadConfig();

  // Initialize guild config if needed
  if (!config.guilds[interaction.guildId]) {
    config.guilds[interaction.guildId] = {};
  }
  if (!config.guilds[interaction.guildId].googleCalendar) {
    config.guilds[interaction.guildId].googleCalendar = {};
  }

  // Add calendar
  config.guilds[interaction.guildId].googleCalendar![label] = {
    calendarId,
    userId: user.id,
  };

  saveConfig(config);

  const embed = new EmbedBuilder()
    .setColor(0x57f287)
    .setTitle('✅ Calendar Linked')
    .addFields(
      { name: 'User', value: `<@${user.id}>`, inline: true },
      { name: 'Label', value: label, inline: true },
      { name: 'Calendar ID', value: calendarId, inline: false }
    )
    .setFooter({ text: 'The bot will now monitor this calendar for scheduled tasks' });

  await interaction.reply({ embeds: [embed] });
}

async function handleRemove(interaction: ChatInputCommandInteraction): Promise<void> {
  if (!interaction.guildId) {
    await interaction.reply({
      content: '❌ This command can only be used in a server!',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const user = interaction.options.getUser('user', true);
  const label = interaction.options.getString('label', true);

  const config = loadConfig();
  const calendar = config.guilds[interaction.guildId]?.googleCalendar?.[label];

  // Check if calendar exists and belongs to the specified user
  if (!calendar || calendar.userId !== user.id) {
    const displayName = await resolveDisplayName(interaction.client, interaction.guildId, user.id);
    await interaction.reply({
      content: `❌ No calendar found with label "${label}" for ${displayName}.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // Remove calendar
  delete config.guilds[interaction.guildId].googleCalendar![label];

  // Clean up empty objects
  if (Object.keys(config.guilds[interaction.guildId].googleCalendar!).length === 0) {
    delete config.guilds[interaction.guildId].googleCalendar;
  }

  saveConfig(config);

  await interaction.reply({
    content: `✅ Removed calendar "${label}" for <@${user.id}>`,
  });
}

async function handleList(interaction: ChatInputCommandInteraction): Promise<void> {
  if (!interaction.guildId) {
    await interaction.reply({
      content: '❌ This command can only be used in a server!',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const config = loadConfig();
  const guildConfig = config.guilds[interaction.guildId];
  if (!guildConfig?.googleCalendar || Object.keys(guildConfig.googleCalendar).length === 0) {
    await interaction.reply({
      content: '📅 No calendars configured for this server yet.\n\nUse `/config` to link a calendar.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('📅 Configured Calendars')
    .setDescription('Calendars linked to Discord users in this server:');

  for (const [label, calConfig] of Object.entries(guildConfig.googleCalendar)) {
    embed.addFields({
      name: `📋 ${label}`,
      value: `User: <@${calConfig.userId}>\nCalendar: \`${calConfig.calendarId}\``,
      inline: false,
    });
  }

  await interaction.reply({ embeds: [embed] });
}
