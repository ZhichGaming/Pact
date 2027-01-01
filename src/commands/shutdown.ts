import { ChatInputCommandInteraction, PermissionFlagsBits, SlashCommandBuilder, MessageFlags } from 'discord.js';
import { shutdownGracefully } from '../utils/lifecycle';

export const data = new SlashCommandBuilder()
  .setName('shutdown')
  .setDescription('Gracefully shut down the bot')
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator);

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  try {
    await interaction.reply({ content: '🛑 Shutting down bot... Goodbye! 👋', flags: MessageFlags.Ephemeral });
  } catch (error) {
    // Still shut down even if Discord could not deliver the acknowledgement.
    console.warn('Could not reply to /shutdown interaction:', error);
  }
  console.log(`🛑 Shutdown command issued by ${interaction.user.tag}`);
  setTimeout(() => void shutdownGracefully('shutdown command'), 1000);
}
