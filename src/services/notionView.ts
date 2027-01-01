import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  SlashCommandBuilder,
  MessageFlags,
} from 'discord.js';
import { loadConfig, saveConfig } from '../utils/config';
import {
  extractNotionDatabaseId,
  getNotionDatabaseSchema,
  getNotionToken,
} from '../services/notionService';

export const data = new SlashCommandBuilder()
  .setName('notion')
  .setDescription('Connect a read-only Notion database as your calendar task source')
  .addSubcommand(sub =>
    sub
      .setName('connect')
      .setDescription('Connect a Notion database for your tracked tasks')
      .addStringOption(opt =>
        opt
          .setName('database_id')
          .setDescription('Notion database ID or URL')
          .setRequired(true)
      )
      .addStringOption(opt =>
        opt.setName('label').setDescription('Label for this database (default: default)').setRequired(false)
      )
      .addStringOption(opt =>
        opt.setName('date_property').setDescription('Date property name (auto-detected if omitted)').setRequired(false)
      )
      .addStringOption(opt =>
        opt.setName('title_property').setDescription('Title property name (auto-detected if omitted)').setRequired(false)
      )
  )
  .addSubcommand(sub =>
    sub
      .setName('disconnect')
      .setDescription('Disconnect a Notion database from your account')
      .addStringOption(opt =>
        opt.setName('label').setDescription('Label to disconnect (default: default)').setRequired(false)
      )
  )
  .addSubcommand(sub =>
    sub.setName('list').setDescription('List Notion databases connected in this server')
  );

export async function execute(interaction: ChatInputCommandInteraction, forcedSub?: string): Promise<void> {
  try {
    if (!interaction.guildId) {
      await interaction.reply({ content: 'This command can only be used in a server.', flags: MessageFlags.Ephemeral });
      return;
    }

    const sub = forcedSub ?? interaction.options.getSubcommand();
    const userId = interaction.user.id;
    const guildId = interaction.guildId;

    if (sub === 'connect') {
      if (!getNotionToken()) {
        await interaction.reply({
          content: '❌ `NOTION_API_TOKEN` is not set in .env. Ask an admin to configure the Notion integration first.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const rawId = interaction.options.getString('database_id', true);
      const databaseId = extractNotionDatabaseId(rawId);
      if (!databaseId) {
        await interaction.reply({
          content: '❌ Invalid Notion database ID or URL.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const label = (interaction.options.getString('label') || 'default').trim() || 'default';
      const dateProperty = interaction.options.getString('date_property')?.trim() || undefined;
      const titleProperty = interaction.options.getString('title_property')?.trim() || undefined;

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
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

        const embed = new EmbedBuilder()
          .setColor(0x57f287)
          .setTitle('✅ Notion Calendar Connected')
          .setDescription(
            `Tracked tasks for <@${userId}> will now come from Notion instead of Google Calendar.`
          )
          .addFields(
            { name: 'Label', value: label, inline: true },
            { name: 'Title property', value: schema.titleProperty, inline: true },
            { name: 'Date property', value: schema.dateProperty, inline: true }
          )
          .setFooter({ text: 'Read-only access. Make sure the database is shared with your Notion integration.' });
        await interaction.editReply({ embeds: [embed] });
      } catch (error: any) {
        await interaction.editReply({ content: `❌ Could not connect Notion database: ${error.message}` });
      }
      return;
    }

    if (sub === 'disconnect') {
      const label = (interaction.options.getString('label') || 'default').trim() || 'default';
      const config = loadConfig();
      const connections = config.guilds[guildId]?.notionCalendar;
      const connection = connections?.[label];
      if (!connection || connection.userId !== userId) {
        await interaction.reply({
          content: `❌ No Notion database "${label}" found for you in this server.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      delete connections![label];
      if (Object.keys(connections!).length === 0) {
        delete config.guilds[guildId].notionCalendar;
      }
      saveConfig(config);
      await interaction.reply({
        content: `✅ Disconnected Notion database "${label}". Your tasks will fall back to Google Calendar.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (sub === 'list') {
      const connections = loadConfig().guilds[guildId]?.notionCalendar ?? {};
      const entries = Object.entries(connections);
      if (entries.length === 0) {
        await interaction.reply({
          content: 'No Notion databases connected yet. Use `/settings` to connect a Notion database.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const embed = new EmbedBuilder()
        .setColor(0x5865f2)
        .setTitle('📅 Notion Calendars')
        .setDescription(
          entries
            .map(
              ([label, config]) =>
                `**${label}** — <@${config.userId}>\nDatabase: \`${config.databaseId}\` • Date: \`${config.dateProperty ?? 'auto'}\``
            )
            .join('\n\n')
        );
      await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
      return;
    }

    await interaction.reply({ content: 'Unknown subcommand.', flags: MessageFlags.Ephemeral });
  } catch (error) {
    console.error('Error in /notion command:', error);
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp({ content: 'An error occurred while handling Notion.', flags: MessageFlags.Ephemeral }).catch(() => undefined);
    } else {
      await interaction.reply({ content: 'An error occurred while handling Notion.', flags: MessageFlags.Ephemeral }).catch(() => undefined);
    }
  }
}
