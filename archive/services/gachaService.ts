import { ChatInputCommandInteraction } from 'discord.js';

export interface GachaRate {
  tokens: number;
  chance: number;
}

// 65% 0 tokens, 25% 1 token, 9.4% 2 tokens, 0.6% 10 tokens
export const GACHA_RATES: GachaRate[] = [
  { tokens: 0, chance: 65 },
  { tokens: 1, chance: 25 },
  { tokens: 2, chance: 9.4 },
  { tokens: 10, chance: 0.6 },
];

export function rollTokens(): number {
  const rand = Math.random() * 100;
  if (rand < 65) return 0;
  if (rand < 90) return 1;
  if (rand < 99.4) return 2;
  return 10;
}

/**
 * Animated gacha roll shown in the /habits submit interaction reply.
 */
export async function animateGachaRoll(interaction: ChatInputCommandInteraction): Promise<number> {
  const tokens = rollTokens();

  const openingFrames = ['🎰 Rolling...', '🎲 Rolling...', '🎯 Rolling...'];
  for (const frame of openingFrames) {
    await interaction.editReply({ content: frame });
    await new Promise(resolve => setTimeout(resolve, 400));
  }

  let endingFrames: string[] = [];
  if (tokens === 0) {
    endingFrames = ['💨 Rolling...', '😅 Rolling...'];
  } else if (tokens === 1) {
    endingFrames = ['✨ Rolling...', '💫 Rolling...', '⭐ Almost...'];
  } else if (tokens === 2) {
    endingFrames = ['✨ Rolling...', '💫 Rolling...', '⭐ Rolling...', '🌟 Getting close...', '✨ So close...'];
  } else if (tokens === 10) {
    endingFrames = [
      '✨ Rolling...',
      '💫 Rolling...',
      '⭐ Rolling...',
      '🌟 Rolling...',
      "💥 Something's happening...",
      '🔥 Getting intense...',
      '⚡ Almost there...',
      '🎆 HERE IT COMES...',
      '🌈 JACKPOT!!!',
    ];
  }

  for (const frame of endingFrames) {
    await interaction.editReply({ content: frame });
    await new Promise(resolve => setTimeout(resolve, tokens >= 10 ? 500 : 400));
  }

  return tokens;
}
