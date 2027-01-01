import {
  SlashCommandBuilder,
  ChatInputCommandInteraction,
  PermissionFlagsBits,
  ChannelType,
  MessageFlags,
} from 'discord.js';
import { loadConfig, saveConfig } from '../utils/config';

export const data = new SlashCommandBuilder()
  .setName('setup')
  .setDescription('Configure the Pact bot for this server')
  .addChannelOption(option =>
    option
      .setName('voice_channel')
      .setDescription('The voice channel to monitor for focus sessions')
      .addChannelTypes(ChannelType.GuildVoice)
      .setRequired(true)
  )
  .addChannelOption(option =>
    option
      .setName('log_channel')
      .setDescription('Text channel or thread for session logs (leave empty to use current channel/thread)')
      .addChannelTypes(
        ChannelType.GuildText,
        ChannelType.GuildAnnouncement,
        ChannelType.AnnouncementThread,
        ChannelType.PublicThread,
        ChannelType.PrivateThread
      )
      .setRequired(false)
  )
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator);

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  try {
    if (!interaction.guildId) {
      await interaction.reply({
        content: '❌ This command can only be used in a server!',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const voiceChannel = interaction.options.getChannel('voice_channel', true);
    const logChannel = interaction.options.getChannel('log_channel') ?? interaction.channel;
    if (!logChannel || !('id' in logChannel)) {
      await interaction.reply({
        content: '❌ Could not determine a log channel. Provide one or run `/config` in a channel/thread.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const config = loadConfig();

    // Update guild config
    if (!config.guilds[interaction.guildId]) {
      config.guilds[interaction.guildId] = {};
    }
    config.guilds[interaction.guildId].voiceChannelId = voiceChannel.id;
    config.guilds[interaction.guildId].logChannelId = logChannel.id;

    saveConfig(config);

    await interaction.reply({
      content: `✅ Successfully configured!\n\n🎤 **Focus Channel:** ${voiceChannel}\n📋 **Log Channel:** ${logChannel}\n\nI'll now monitor the voice channel and log all focus sessions!`,
    });
  } catch (error) {
    console.error('Error executing setup command:', error);
    await interaction.reply({
      content: '❌ An error occurred while configuring the bot.',
      flags: MessageFlags.Ephemeral,
    });
  }
}
