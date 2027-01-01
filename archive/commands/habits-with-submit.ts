import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  SlashCommandBuilder,
} from 'discord.js';
import { getDb } from '../database/db';
import { dbGet, dbRun } from '../database/helpers';
import {
  addHabit,
  completeHabit,
  formatMinutesAsHHMM,
  getActiveHabits,
  getTodayCompletion,
  isHabitSystemEnabled,
  parseHHMMToMinutes,
  removeHabit,
  setHabitSystemEnabled,
} from '../services/customHabitService';
import { animateGachaRoll } from '../services/gachaService';
import { verifyHabitTrackerProof } from '../services/habitDecisionService';
import {
  formatDateInTimeZone,
  formatTimeInTimeZone,
  getDateKeyInTimeZone,
  getDayBoundsInTimeZone,
  getMinutesOfDayInTimeZone,
  getUserTimeZone,
} from '../utils/timezone';

const submittingUsers = new Set<string>();

function isImageAttachment(attachment: { contentType?: string | null; name?: string | null; url: string }): boolean {
  if (attachment.contentType?.startsWith('image/')) return true;
  return /\.(png|jpe?g|gif|webp|bmp)(\?|$)/i.test(attachment.name ?? attachment.url);
}

export const data = new SlashCommandBuilder()
  .setName('habits')
  .setDescription('Daily habit proof submissions, submission times, and your custom habit tracker')
  .addSubcommand(sub =>
    sub
      .setName('submit')
      .setDescription('Submit your daily habit tracker picture for token rewards')
      .addAttachmentOption(opt =>
        opt.setName('image').setDescription('Picture of your completed daily habits').setRequired(true)
      )
  )
  .addSubcommand(sub =>
    sub
      .setName('config')
      .setDescription('Show or configure daily habit submission windows (early bonus / late)')
      .addStringOption(opt =>
        opt.setName('early_time').setDescription('Deadline for early submission with gacha roll (e.g. 09:00)').setRequired(false)
      )
      .addStringOption(opt =>
        opt.setName('late_time').setDescription('Time after which submissions are marked late (e.g. 23:00)').setRequired(false)
      )
  )
  .addSubcommand(sub =>
    sub
      .setName('toggle')
      .setDescription('Enable or disable your custom habit tracker')
      .addBooleanOption(opt =>
        opt.setName('enabled').setDescription('Enable or disable custom habit tracking').setRequired(true)
      )
  )
  .addSubcommand(sub =>
    sub
      .setName('add')
      .setDescription('Add a habit to track')
      .addStringOption(opt =>
        opt.setName('name').setDescription('Habit name').setRequired(true).setMaxLength(100)
      )
      .addStringOption(opt =>
        opt
          .setName('completion_time')
          .setDescription('Optional deadline in your timezone (HH:MM, e.g. 09:00)')
          .setRequired(false)
      )
      .addStringOption(opt =>
        opt.setName('description').setDescription('Optional description').setRequired(false).setMaxLength(500)
      )
  )
  .addSubcommand(sub =>
    sub.setName('list').setDescription("List your custom habits, streaks, and today's status")
  )
  .addSubcommand(sub =>
    sub
      .setName('complete')
      .setDescription('Mark a custom habit complete for today')
      .addIntegerOption(opt =>
        opt.setName('id').setDescription('Habit ID from /habits list').setRequired(true).setMinValue(1)
      )
      .addAttachmentOption(opt =>
        opt.setName('proof').setDescription('Optional proof image (checked by the decision model)').setRequired(false)
      )
  )
  .addSubcommand(sub =>
    sub
      .setName('remove')
      .setDescription('Remove a custom habit')
      .addIntegerOption(opt =>
        opt.setName('id').setDescription('Habit ID from /habits list').setRequired(true).setMinValue(1)
      )
  );

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  try {
    if (!interaction.guildId) {
      await interaction.reply({ content: 'This command can only be used in a server.', ephemeral: true });
      return;
    }

    const sub = interaction.options.getSubcommand();
    const userId = interaction.user.id;
    const guildId = interaction.guildId;

    if (sub === 'submit') {
      const key = `${userId}:${guildId}`;
      if (submittingUsers.has(key)) {
        await interaction.reply({ content: '⏳ Your submission is already being processed.', ephemeral: true });
        return;
      }
      submittingUsers.add(key);
      try {
        await handleSubmit(interaction, userId, guildId);
      } finally {
        submittingUsers.delete(key);
      }
      return;
    }

    if (sub === 'config') {
      await handleConfig(interaction, userId, guildId);
      return;
    }

    if (sub === 'toggle') {
      const enabled = interaction.options.getBoolean('enabled', true);
      await setHabitSystemEnabled(userId, guildId, enabled);
      await interaction.reply({
        content: `Custom habit tracker is now ${enabled ? 'enabled' : 'disabled'}.`,
        ephemeral: true,
      });
      return;
    }

    if (sub === 'add') {
      if (!(await isHabitSystemEnabled(userId, guildId))) {
        await interaction.reply({
          content: 'Custom habit tracker is disabled. Enable it with `/habits toggle enabled:true`.',
          ephemeral: true,
        });
        return;
      }
      const name = interaction.options.getString('name', true).trim();
      if (!name) {
        await interaction.reply({ content: 'Habit name cannot be empty.', ephemeral: true });
        return;
      }
      const description = interaction.options.getString('description')?.trim() || null;
      const timeRaw = interaction.options.getString('completion_time');
      let completionTimeMinutes: number | null = null;
      if (timeRaw) {
        completionTimeMinutes = parseHHMMToMinutes(timeRaw);
        if (completionTimeMinutes === null) {
          await interaction.reply({ content: 'Invalid completion time. Use 24-hour HH:MM, e.g. 09:00.', ephemeral: true });
          return;
        }
      }

      const habitId = await addHabit({ userId, guildId, name, description, completionTimeMinutes });
      const timezone = await getUserTimeZone(userId, guildId);
      const lines = [`Added habit #${habitId}: ${name}`];
      if (completionTimeMinutes !== null) {
        lines.push(
          `Completion time: ${formatMinutesAsHHMM(completionTimeMinutes)} (${timezone}); 5-minute grace time included.`
        );
      } else {
        lines.push('No completion time set — complete it anytime during the day.');
      }
      await interaction.reply({ content: lines.join('\n'), ephemeral: true });
      return;
    }

    if (sub === 'list') {
      const enabled = await isHabitSystemEnabled(userId, guildId);
      const timezone = await getUserTimeZone(userId, guildId);
      const todayKey = getDateKeyInTimeZone(new Date(), timezone);
      const habits = await getActiveHabits(userId, guildId);

      const embed = new EmbedBuilder()
        .setColor(enabled ? 0x5865f2 : 0x747f8d)
        .setTitle('Custom Habits')
        .setDescription(
          habits.length === 0
            ? `No habits yet. Use \`/habits add\` to create one. (${enabled ? 'enabled' : 'disabled'})`
            : `Tracker: ${enabled ? 'enabled' : 'disabled'} • Timezone: ${timezone}`
        )
        .setTimestamp();

      for (const habit of habits) {
        const completion = await getTodayCompletion(habit.id, todayKey);
        let today = 'not done';
        if (completion) {
          if (completion.on_time === null || completion.on_time === undefined) today = 'completed';
          else today = Number(completion.on_time) === 1 ? 'completed on time' : 'completed late';
        }
        const deadline =
          habit.completion_time_minutes !== null && habit.completion_time_minutes !== undefined
            ? ` • due ${formatMinutesAsHHMM(Number(habit.completion_time_minutes))} (+5m grace)`
            : '';
        const lines = [
          `Streak: ${habit.current_streak} • consecutive misses: ${habit.consecutive_misses}${deadline}`,
          `Today: ${today}`,
        ];
        if (habit.description) lines.unshift(habit.description);
        embed.addFields({ name: `#${habit.id} • ${habit.name}`, value: lines.join('\n').slice(0, 1024) });
      }

      await interaction.reply({ embeds: [embed], ephemeral: true });
      return;
    }

    if (sub === 'complete') {
      const habitId = interaction.options.getInteger('id', true);
      const proof = interaction.options.getAttachment('proof');
      if (proof && !isImageAttachment(proof)) {
        await interaction.reply({ content: 'Proof must be an image file.', ephemeral: true });
        return;
      }

      await interaction.deferReply({ ephemeral: true });
      const result = await completeHabit({
        userId,
        guildId,
        habitId,
        attachment: proof ?? null,
      });
      await interaction.editReply({ content: result.message });
      return;
    }

    if (sub === 'remove') {
      const habitId = interaction.options.getInteger('id', true);
      const removed = await removeHabit(userId, guildId, habitId);
      await interaction.reply({
        content: removed ? `Removed habit #${habitId}.` : `Habit #${habitId} was not found.`,
        ephemeral: true,
      });
      return;
    }

    await interaction.reply({ content: 'Unknown subcommand.', ephemeral: true });
  } catch (error) {
    console.error('Error in /habits command:', error);
    if (interaction.replied || interaction.deferred) {
      await interaction.editReply({ content: 'An error occurred while handling habits.' }).catch(() => undefined);
    } else {
      await interaction.reply({ content: 'An error occurred while handling habits.', ephemeral: true }).catch(() => undefined);
    }
  }
}

async function handleSubmit(
  interaction: ChatInputCommandInteraction,
  userId: string,
  guildId: string
): Promise<void> {
  const attachment = interaction.options.getAttachment('image', true);
  if (!isImageAttachment(attachment)) {
    await interaction.reply({ content: '❌ Please upload a valid image file.', ephemeral: true });
    return;
  }

  await interaction.deferReply();
  const db = getDb();
  const settings = await dbGet<any>(
    db,
    'SELECT * FROM habit_settings WHERE user_id = ? AND guild_id = ?',
    [userId, guildId]
  );

  const now = new Date();
  const timezone = await getUserTimeZone(userId, guildId);
  const { start: todayStart, end: todayEnd } = getDayBoundsInTimeZone(now, timezone);

  const existingSubmission = await dbGet<any>(
    db,
    'SELECT id FROM habit_submissions WHERE user_id = ? AND guild_id = ? AND submission_time >= ? AND submission_time < ? LIMIT 1',
    [userId, guildId, todayStart.toISOString(), todayEnd.toISOString()]
  );
  if (existingSubmission) {
    await interaction.editReply({ content: "❌ You've already submitted your habit tracker today!" });
    return;
  }

  // Optional proof verification through the OpenRouter decision model.
  // Fails open if the decision model is unavailable so tracking still works.
  const proofCheck = await verifyHabitTrackerProof(attachment);
  if (proofCheck.valid === false) {
    await interaction.editReply({
      content:
        'The decision model could not verify that image as a habit tracker proof. Please upload a clearer screenshot or image of your completed habits.',
    });
    return;
  }

  let isEarly = false;
  let isLate = false;
  let hasConfiguredWindow = false;
  let tokensEarned = 0;

  if (settings) {
    const currentTime = getMinutesOfDayInTimeZone(now, timezone);
    const earlyMinutes = settings.early_time_minutes;
    const lateMinutes = settings.late_time_minutes;

    if (earlyMinutes !== null && earlyMinutes !== undefined) {
      hasConfiguredWindow = true;
      isEarly = currentTime <= Number(earlyMinutes) + 5;
    }
    if (lateMinutes !== null && lateMinutes !== undefined) {
      hasConfiguredWindow = true;
      isLate = currentTime > Number(lateMinutes) + 5;
    }
  }

  if (isEarly) {
    tokensEarned = await animateGachaRoll(interaction);
  }

  await dbRun(
    db,
    `INSERT INTO habit_submissions
     (user_id, guild_id, submission_time, image_url, tokens_earned, is_late)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [userId, guildId, now.toISOString(), attachment.url, tokensEarned, isLate ? 1 : 0]
  );

  if (tokensEarned > 0) {
    await dbRun(
      db,
      `INSERT INTO user_tokens (user_id, guild_id, tokens, updated_at)
       VALUES (?, ?, ?, datetime('now'))
       ON CONFLICT(user_id, guild_id)
       DO UPDATE SET tokens = tokens + ?, updated_at = datetime('now')`,
      [userId, guildId, tokensEarned, tokensEarned]
    );
  }

  const tokenBalance = await dbGet<{ tokens: number }>(
    db,
    'SELECT tokens FROM user_tokens WHERE user_id = ? AND guild_id = ?',
    [userId, guildId]
  );

  const embed = new EmbedBuilder()
    .setColor(isLate ? 0xfee75c : 0x57f287)
    .setTitle(isLate ? '📸 Daily Habits Submitted (Late)' : '✅ Daily Habits Submitted')
    .setDescription(`<@${userId}> submitted their daily habit tracker!`)
    .setImage(attachment.url)
    .addFields(
      { name: '📅 Date', value: formatDateInTimeZone(now, timezone), inline: true },
      { name: '⏰ Time', value: formatTimeInTimeZone(now, timezone), inline: true },
      { name: '🌐 Timezone', value: timezone, inline: true }
    )
    .setTimestamp();

  if (isEarly && tokensEarned > 0) {
    embed.addFields({
      name: '🎉 Gacha Result',
      value: `You earned **${tokensEarned}** token${tokensEarned > 1 ? 's' : ''}!`,
      inline: false,
    });
  } else if (isEarly && tokensEarned === 0) {
    embed.addFields({
      name: '😅 Gacha Result',
      value: 'No tokens this time... Better luck tomorrow!',
      inline: false,
    });
  } else if (!isEarly && !isLate && hasConfiguredWindow) {
    embed.addFields({
      name: 'ℹ️ Gacha Status',
      value: 'Submitted on time, but past the early bonus window. No gacha roll available.',
      inline: false,
    });
  }

  if (tokenBalance) {
    embed.addFields({
      name: '🪙 Token Balance',
      value: `${tokenBalance.tokens} token${tokenBalance.tokens !== 1 ? 's' : ''}`,
      inline: true,
    });
  }

  await interaction.editReply({ embeds: [embed], content: '' });
  console.log(`📸 ${interaction.user.username} submitted habit tracker (${tokensEarned} tokens earned)`);
}

async function handleConfig(
  interaction: ChatInputCommandInteraction,
  userId: string,
  guildId: string
): Promise<void> {
  const earlyTimeStr = interaction.options.getString('early_time');
  const lateTimeStr = interaction.options.getString('late_time');
  const db = getDb();
  const timezone = await getUserTimeZone(userId, guildId);
  const settings = await dbGet<any>(
    db,
    'SELECT * FROM habit_settings WHERE user_id = ? AND guild_id = ?',
    [userId, guildId]
  );

  if (!earlyTimeStr && !lateTimeStr) {
    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle('⚙️ Habit Submission Settings')
      .setDescription('Your current daily habit submission configuration:');

    const early = settings?.early_time_minutes;
    const late = settings?.late_time_minutes;

    if (early !== null && early !== undefined) {
      embed.addFields({
        name: '🌅 Early Submission Time',
        value: `Before ${formatMinutesAsHHMM(Number(early))} (+5m grace) → Gacha roll enabled`,
        inline: false,
      });
    }
    if (late !== null && late !== undefined) {
      embed.addFields({
        name: '🌙 Late Submission Time',
        value: `After ${formatMinutesAsHHMM(Number(late))} (+5m grace) → Marked as late`,
        inline: false,
      });
    }
    if ((early === null || early === undefined) && (late === null || late === undefined)) {
      embed.setDescription(
        'No habit submission times configured yet. Use `/habits config early_time:09:00 late_time:23:00` to set them.'
      );
    }

    embed.addFields(
      { name: '🌐 Timezone', value: `${timezone} (change with \`/settings timezone\`)`, inline: false },
      {
        name: 'ℹ️ How it works',
        value:
          '• Submit **before early time + 5m grace** → Gacha roll for tokens\n' +
          '• Submit **after late time + 5m grace** → Submission marked as late\n' +
          '• Submit **between windows** → Regular submission (no gacha)',
        inline: false,
      }
    );

    await interaction.reply({ embeds: [embed], ephemeral: true });
    return;
  }

  let earlyMinutes: number | null = null;
  let lateMinutes: number | null = null;

  if (earlyTimeStr) {
    earlyMinutes = parseHHMMToMinutes(earlyTimeStr);
    if (earlyMinutes === null) {
      await interaction.reply({
        content: '❌ Invalid early time format. Use HH:MM (e.g. 09:00).',
        ephemeral: true,
      });
      return;
    }
  }
  if (lateTimeStr) {
    lateMinutes = parseHHMMToMinutes(lateTimeStr);
    if (lateMinutes === null) {
      await interaction.reply({
        content: '❌ Invalid late time format. Use HH:MM (e.g. 23:00).',
        ephemeral: true,
      });
      return;
    }
  }

  const finalEarly = earlyMinutes !== null ? earlyMinutes : settings?.early_time_minutes ?? null;
  const finalLate = lateMinutes !== null ? lateMinutes : settings?.late_time_minutes ?? null;

  if (finalEarly !== null && finalLate !== null && Number(finalEarly) >= Number(finalLate)) {
    await interaction.reply({
      content: '❌ Early time must be before late time!',
      ephemeral: true,
    });
    return;
  }

  await dbRun(
    db,
    `INSERT INTO habit_settings (user_id, guild_id, early_time_minutes, late_time_minutes, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(user_id, guild_id) DO UPDATE SET
       early_time_minutes = excluded.early_time_minutes,
       late_time_minutes = excluded.late_time_minutes,
       updated_at = datetime('now')`,
    [userId, guildId, finalEarly, finalLate]
  );

  const lines = [`✅ Habit submission settings saved (${timezone}):`];
  if (finalEarly !== null) {
    lines.push(`🌅 Early: before ${formatMinutesAsHHMM(Number(finalEarly))} (+5m grace) → gacha roll`);
  }
  if (finalLate !== null) {
    lines.push(`🌙 Late: after ${formatMinutesAsHHMM(Number(finalLate))} (+5m grace) → marked late`);
  }
  await interaction.reply({ content: lines.join('\n'), ephemeral: true });
  console.log(`⚙️ ${interaction.user.username} updated habit settings`);
}
