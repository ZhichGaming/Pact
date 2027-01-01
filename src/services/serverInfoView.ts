import { ChatInputCommandInteraction, EmbedBuilder, SlashCommandBuilder, MessageFlags } from 'discord.js';
import { formatDateInTimeZone } from '../utils/timezone';

export const data = new SlashCommandBuilder()
  .setName('server-info')
  .setDescription('Show information about this Discord server and the bot permissions');

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  try {
    if (!interaction.guild) {
      await interaction.reply({ content: 'This command can only be used in a server.', flags: MessageFlags.Ephemeral });
      return;
    }

    const guild = interaction.guild;
    const owner = await guild.fetchOwner().catch(() => null);
    const memberCount = guild.memberCount ?? guild.members.cache.size;
    const channelCount = guild.channels.cache.size;
    const roleCount = guild.roles.cache.size;
    const botPermissions = interaction.appPermissions
      ? interaction.appPermissions.toArray().slice(0, 25).join(', ') || 'none'
      : 'unknown';

    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle('Server Information')
      .setDescription(`Information for **${guild.name}**`)
      .addFields(
        { name: 'Server ID', value: guild.id, inline: true },
        { name: 'Owner', value: owner ? `<@${owner.id}>` : 'unknown', inline: true },
        { name: 'Members', value: String(memberCount), inline: true },
        { name: 'Channels', value: String(channelCount), inline: true },
        { name: 'Roles', value: String(roleCount), inline: true },
        {
          name: 'Created',
          value: formatDateInTimeZone(guild.createdAt, 'UTC', {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
          }),
          inline: true,
        },
        { name: 'Bot permissions in this channel', value: botPermissions.slice(0, 1024), inline: false }
      )
      .setTimestamp();

    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  } catch (error) {
    console.error('Error in /server-info command:', error);
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp({ content: 'An error occurred while reading server information.', flags: MessageFlags.Ephemeral }).catch(() => undefined);
    } else {
      await interaction.reply({ content: 'An error occurred while reading server information.', flags: MessageFlags.Ephemeral });
    }
  }
}
