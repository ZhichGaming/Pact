import { Client, Interaction } from 'discord.js';

/**
 * Resolve a user's server display name (nickname) with REST fallback.
 * Works for users not present in the gateway member cache.
 */
export async function resolveDisplayName(
  client: Client,
  guildId: string | null | undefined,
  userId: string
): Promise<string> {
  const guild = guildId ? client.guilds.cache.get(guildId) : null;
  if (guild) {
    let member = guild.members.cache.get(userId);
    if (!member) {
      try {
        member = await guild.members.fetch(userId);
      } catch {
        // Fall through to global user lookup.
      }
    }
    if (member) {
      return member.displayName || member.user.globalName || member.user.username;
    }
  }

  const cached = client.users.cache.get(userId);
  if (cached) return cached.displayName || cached.username;
  try {
    const user = await client.users.fetch(userId);
    return user.displayName || user.username;
  } catch {
    return `User ${userId}`;
  }
}

export function getInteractionDisplayName(interaction: Interaction): string {
  const member = interaction.member as any;
  if (member?.displayName) return member.displayName;
  if (member?.nick) return member.nick;
  const user = interaction.user as any;
  return user?.displayName || user?.username || `User ${interaction.user?.id ?? 'unknown'}`;
}
