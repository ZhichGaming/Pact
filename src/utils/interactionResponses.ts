import { Interaction, MessageFlags } from 'discord.js';

/**
 * Discord error codes for interactions that can no longer be answered:
 * 10062 Unknown interaction, 40060 Interaction has already been acknowledged.
 */
export function isExpiredInteractionError(error: unknown): boolean {
  const candidate = error as any;
  const code = candidate?.code ?? candidate?.rawError?.code;
  return code === 10062 || code === 40060;
}

/**
 * Try to tell the user something went wrong without letting a failed reply
 * (expired token, transient Discord 5xx) escape as an unhandled rejection.
 */
export async function safeErrorReply(interaction: Interaction, content: string): Promise<void> {
  if (!interaction.isRepliable()) return;
  const payload = { content, flags: MessageFlags.Ephemeral } as const;
  try {
    if (interaction.deferred || interaction.replied) {
      await interaction.followUp(payload);
    } else {
      await interaction.reply(payload);
    }
  } catch (error) {
    if (!isExpiredInteractionError(error)) {
      console.warn('Failed to send interaction error reply:', error);
    }
  }
}
