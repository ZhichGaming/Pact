import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  SlashCommandBuilder,
} from 'discord.js';
import { getDb } from '../database/db';
import { dbAll, dbGet, dbRun } from '../database/helpers';
import { GACHA_RATES, rollTokens } from '../services/gachaService';
import { formatDateInTimeZone, getUserTimeZone } from '../utils/timezone';

export const data = new SlashCommandBuilder()
  .setName('tokens')
  .setDescription('View your token balance, spend rewards, or simulate gacha rolls')
  .addSubcommand(sub =>
    sub.setName('view').setDescription('View your token balance and submission history')
  )
  .addSubcommand(sub =>
    sub
      .setName('spend')
      .setDescription('Spend your tokens on rewards')
      .addIntegerOption(opt =>
        opt.setName('amount').setDescription('Number of tokens to spend').setRequired(true).setMinValue(1)
      )
      .addStringOption(opt =>
        opt.setName('reason').setDescription('What are you spending tokens on?').setRequired(false).setMaxLength(500)
      )
  )
  .addSubcommand(sub =>
    sub
      .setName('simulate')
      .setDescription('Test gacha roll distribution without animation')
      .addIntegerOption(opt =>
        opt
          .setName('rolls')
          .setDescription('Number of test rolls to perform (default 1)')
          .setRequired(false)
          .setMinValue(1)
          .setMaxValue(10000)
      )
  );

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  try {
    if (!interaction.guildId) {
      await interaction.reply({ content: '❌ This command can only be used in a server!', ephemeral: true });
      return;
    }

    const sub = interaction.options.getSubcommand();
    const userId = interaction.user.id;
    const guildId = interaction.guildId;

    if (sub === 'simulate') {
      await handleSimulate(interaction);
      return;
    }

    await interaction.deferReply();
    if (sub === 'view') {
      await handleView(interaction, userId, guildId);
    } else if (sub === 'spend') {
      await handleSpend(interaction, userId, guildId);
    } else {
      await interaction.editReply({ content: 'Unknown tokens subcommand.' });
    }
  } catch (error) {
    console.error('Error in /tokens command:', error);
    if (interaction.replied || interaction.deferred) {
      await interaction.editReply({ content: '❌ An error occurred while handling tokens.' }).catch(() => undefined);
    } else {
      await interaction.reply({ content: '❌ An error occurred while handling tokens.', ephemeral: true }).catch(() => undefined);
    }
  }
}

async function handleView(
  interaction: ChatInputCommandInteraction,
  userId: string,
  guildId: string
): Promise<void> {
  const db = getDb();
  const timezone = await getUserTimeZone(userId, guildId);

  const tokenData = await dbGet<{ tokens: number }>(
    db,
    'SELECT tokens FROM user_tokens WHERE user_id = ? AND guild_id = ?',
    [userId, guildId]
  );
  const tokens = tokenData?.tokens || 0;

  const stats = await dbGet<any>(
    db,
    `SELECT
       COUNT(*) as total_submissions,
       SUM(CASE WHEN is_late = 0 THEN 1 ELSE 0 END) as on_time_submissions,
       SUM(tokens_earned) as total_tokens_earned
     FROM habit_submissions
     WHERE user_id = ? AND guild_id = ?`,
    [userId, guildId]
  );

  const recentSubmissions = await dbAll<any>(
    db,
    `SELECT submission_time, tokens_earned, is_late
     FROM habit_submissions
     WHERE user_id = ? AND guild_id = ?
     ORDER BY submission_time DESC
     LIMIT 7`,
    [userId, guildId]
  );

  const totalSubmissions = Number(stats?.total_submissions) || 0;
  const onTimeSubmissions = Number(stats?.on_time_submissions) || 0;

  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('🪙 Token Balance')
    .setDescription(`<@${userId}>'s habit tracker stats`)
    .addFields(
      { name: '💰 Current Tokens', value: `**${tokens}** token${tokens !== 1 ? 's' : ''}`, inline: true },
      { name: '📊 Total Earned', value: `${Number(stats?.total_tokens_earned) || 0} tokens`, inline: true },
      { name: '📅 Total Submissions', value: `${totalSubmissions}`, inline: true },
      { name: '✅ On Time', value: `${onTimeSubmissions}`, inline: true },
      { name: '⚠️ Late', value: `${totalSubmissions - onTimeSubmissions}`, inline: true }
    )
    .setTimestamp();

  if (recentSubmissions.length > 0) {
    const historyText = recentSubmissions
      .map(sub => {
        const dateStr = formatDateInTimeZone(sub.submission_time, timezone, { month: 'short', day: 'numeric' });
        const lateIcon = sub.is_late ? '⚠️' : '✅';
        const tokenStr = sub.tokens_earned > 0 ? ` (+${sub.tokens_earned} 🪙)` : '';
        return `${lateIcon} ${dateStr}${tokenStr}`;
      })
      .join('\n');
    embed.addFields({ name: '📜 Recent History', value: historyText, inline: false });
  }

  embed.addFields({
    name: 'ℹ️ Gacha Rates',
    value: GACHA_RATES.map(rate => `${rate.chance}% → ${rate.tokens} token${rate.tokens === 1 ? '' : 's'}`).join('\n'),
    inline: false,
  });

  await interaction.editReply({ embeds: [embed] });
}

async function handleSpend(
  interaction: ChatInputCommandInteraction,
  userId: string,
  guildId: string
): Promise<void> {
  const amount = interaction.options.getInteger('amount', true);
  const reason = interaction.options.getString('reason')?.trim() || 'No reason specified';
  const db = getDb();

  let deducted = false;
  try {
    // Conditional update prevents negative balances and concurrent overspending.
    const updateResult = await dbRun(
      db,
      `UPDATE user_tokens
       SET tokens = tokens - ?, updated_at = datetime('now')
       WHERE user_id = ? AND guild_id = ? AND tokens >= ?`,
      [amount, userId, guildId, amount]
    );
    if (updateResult.changes === 0) {
      const tokenData = await dbGet<{ tokens: number }>(
        db,
        'SELECT tokens FROM user_tokens WHERE user_id = ? AND guild_id = ?',
        [userId, guildId]
      );
      const currentTokens = tokenData?.tokens || 0;
      await interaction.editReply({
        content: `❌ Insufficient tokens! You have **${currentTokens}** token${currentTokens !== 1 ? 's' : ''} but tried to spend **${amount}**.`,
      });
      return;
    }
    deducted = true;
    await dbRun(
      db,
      `INSERT INTO token_spending (user_id, guild_id, amount, reason, spent_at)
       VALUES (?, ?, ?, ?, ?)`,
      [userId, guildId, amount, reason, new Date().toISOString()]
    );
  } catch (error) {
    if (deducted) {
      await dbRun(
        db,
        'UPDATE user_tokens SET tokens = tokens + ?, updated_at = datetime(\'now\') WHERE user_id = ? AND guild_id = ?',
        [amount, userId, guildId]
      ).catch(() => undefined);
    }
    throw error;
  }

  const tokenData = await dbGet<{ tokens: number }>(
    db,
    'SELECT tokens FROM user_tokens WHERE user_id = ? AND guild_id = ?',
    [userId, guildId]
  );
  const newBalance = tokenData?.tokens ?? 0;

  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('💸 Tokens Spent')
    .setDescription(`<@${userId}> spent some tokens!`)
    .addFields(
      { name: '💰 Amount Spent', value: `${amount} token${amount !== 1 ? 's' : ''}`, inline: true },
      { name: '🪙 Remaining', value: `${newBalance} token${newBalance !== 1 ? 's' : ''}`, inline: true },
      { name: '📝 Reason', value: reason, inline: false }
    )
    .setTimestamp();

  await interaction.editReply({ embeds: [embed] });
  console.log(`💸 ${interaction.user.username} spent ${amount} tokens: ${reason}`);
}

async function handleSimulate(interaction: ChatInputCommandInteraction): Promise<void> {
  const numRolls = interaction.options.getInteger('rolls') || 1;
  const counts = new Map<number, number>();
  for (const rate of GACHA_RATES) counts.set(rate.tokens, 0);

  let totalTokens = 0;
  for (let i = 0; i < numRolls; i++) {
    const tokens = rollTokens();
    counts.set(tokens, (counts.get(tokens) || 0) + 1);
    totalTokens += tokens;
  }

  const expectedAverage = GACHA_RATES.reduce((sum, rate) => sum + (rate.tokens * rate.chance) / 100, 0);

  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('🎲 Gacha Simulation Results')
    .setDescription(`Performed **${numRolls}** roll${numRolls !== 1 ? 's' : ''}`)
    .setTimestamp()
    .setFooter({ text: 'Use more rolls for more accurate percentages' });

  for (const rate of GACHA_RATES) {
    const count = counts.get(rate.tokens) || 0;
    embed.addFields({
      name: `${rate.tokens} Token${rate.tokens === 1 ? '' : 's'}`,
      value: `${count} (${((count / numRolls) * 100).toFixed(2)}%)\nExpected: ${rate.chance}%`,
      inline: true,
    });
  }

  embed.addFields({
    name: '📊 Statistics',
    value:
      `Total Tokens: ${totalTokens}\n` +
      `Average per Roll: ${(totalTokens / numRolls).toFixed(3)}\n` +
      `Expected Average: ${expectedAverage.toFixed(3)}`,
    inline: false,
  });

  await interaction.reply({ embeds: [embed], ephemeral: true });
}
