import { ChatInputCommandInteraction, SlashCommandBuilder, MessageFlags } from 'discord.js';
import { handleFinish } from '../services/sessionView';
import { getInteractionDisplayName } from '../utils/userNames';
import { logError } from '../utils/errorLogger';

export const data = new SlashCommandBuilder()
  .setName('finish')
  .setDescription('Mark your active focus session as completed')
  .addAttachmentOption(opt =>
    opt.setName('image').setDescription('Optional proof screenshot of your completed work').setRequired(false)
  );

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  try {
    if (!interaction.guildId) {
      await interaction.reply({ content: '❌ This command can only be used in a server.', flags: MessageFlags.Ephemeral });
      return;
    }
    await handleFinish(interaction, interaction.guildId, interaction.user.id, getInteractionDisplayName(interaction));
  } catch (error) {
    console.error('Error in /finish command:', error);
    await logError(error instanceof Error ? error : new Error(String(error)), 'Finish Command', false);
    if (interaction.replied || interaction.deferred) {
      await interaction.editReply({ content: '❌ An error occurred while finishing your session.' }).catch(() => undefined);
    } else {
      await interaction.reply({ content: '❌ An error occurred while finishing your session.', flags: MessageFlags.Ephemeral }).catch(() => undefined);
    }
  }
}
