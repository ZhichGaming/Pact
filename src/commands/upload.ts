import { ChatInputCommandInteraction, SlashCommandBuilder, MessageFlags } from 'discord.js';
import { handleUpload } from '../services/sessionView';
import { logError } from '../utils/errorLogger';

export const data = new SlashCommandBuilder()
  .setName('upload')
  .setDescription('Add or replace a screenshot for your most recent completed session')
  .addAttachmentOption(opt =>
    opt.setName('image').setDescription('Screenshot of your completed work').setRequired(true)
  );

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  try {
    if (!interaction.guildId) {
      await interaction.reply({ content: '❌ This command can only be used in a server.', flags: MessageFlags.Ephemeral });
      return;
    }
    await handleUpload(interaction, interaction.guildId, interaction.user.id);
  } catch (error) {
    console.error('Error in /upload command:', error);
    await logError(error instanceof Error ? error : new Error(String(error)), 'Upload Command', false);
    if (interaction.replied || interaction.deferred) {
      await interaction.editReply({ content: '❌ An error occurred while uploading your screenshot.' }).catch(() => undefined);
    } else {
      await interaction.reply({ content: '❌ An error occurred while uploading your screenshot.', flags: MessageFlags.Ephemeral }).catch(() => undefined);
    }
  }
}
