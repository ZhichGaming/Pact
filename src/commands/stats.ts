import {
  SlashCommandBuilder,
  EmbedBuilder,
  ChatInputCommandInteraction,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ButtonInteraction,
  AttachmentBuilder,
  MessageFlags,
} from 'discord.js';
import {
  getCompletionHeatmap,
  getGlobalDailyStatsData,
  getOverallWeeklyData,
  getUserStatsData,
  round1,
  weekdayShort,
  type CompletionHeatmapData,
  type GlobalDailyStatsData,
  type OverallWeeklyData,
  type UserStatsData,
} from '../services/statsService';
import {
  renderCompletionHeatmap,
  renderDailyActivityChart,
  renderGlobalDailyActivityChart,
  renderGlobalDailyAvgSessionChart,
  renderOverallWeeklyChart,
  renderWeeklyTrackingChart,
} from '../services/chartService';
import { formatDateInTimeZone, formatTimeInTimeZone } from '../utils/timezone';
import { resolveDisplayName } from '../utils/userNames';

const PAGE_COUNT = 6;

interface StatsPageContent {
  embeds: EmbedBuilder[];
  files: AttachmentBuilder[];
}

function formatMinutes(minutes: number): string {
  const rounded = Math.max(0, Math.round(minutes));
  if (rounded < 60) return `${rounded} min`;
  const hours = Math.floor(rounded / 60);
  const mins = rounded % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value;
}

function statusEmoji(type?: string): string {
  switch (type) {
    case 'finished': return '✅';
    case 'stopped': return '⏹️';
    case 'break': return '☕';
    case 'timeout': return '⚠️';
    default: return '•';
  }
}

function buildOverviewEmbed(
  targetName: string,
  avatarUrl: string | null,
  data: UserStatsData
): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(`📊 Focus Statistics — ${targetName}`)
    .setDescription(`🌐 Timezone: **${data.timezone}**`)
    .addFields(
      { name: '⏱️ Total Focus Time', value: formatMinutes(data.totalMinutes), inline: true },
      { name: '📈 Sessions', value: `${data.sessionCount}`, inline: true },
      { name: '⚡ Avg Session ± σ', value: `${round1(data.avgMinutes)} ± ${round1(data.stdDevMinutes)} min`, inline: true },
      { name: '✅ Completion Rate', value: `${round1(data.completionRate)}%`, inline: true },
      {
        name: '🥇 Best Day',
        value: data.bestDay ? `${data.bestDay.dateKey} — ${formatMinutes(data.bestDay.minutes)}` : 'No data yet',
        inline: true,
      },
      { name: '🥇 Longest Session', value: `${data.longestMinutes} min`, inline: true },
      { name: '🗓️ Active Days', value: `${data.activeDays}`, inline: true },
      { name: '⚠️ Accountability Alerts', value: `${data.accountabilityAlertsTotal} total`, inline: true },
      { name: '⚠️ Alerts / Active Day', value: `${round1(data.accountabilityAlertsPerActiveDay)}`, inline: true }
    );

  if (avatarUrl) embed.setThumbnail(avatarUrl);
  return embed;
}

function buildActivityChartsPage(data: UserStatsData): StatsPageContent {
  const dailyFile = 'daily-activity.png';
  const weeklyFile = 'weekly-tracking.png';
  const dailyBuffer = renderDailyActivityChart(data.dailySeries);
  const weeklyEntries = data.dailySeries.slice(-7);
  const weeklyBuffer = renderWeeklyTrackingChart(weeklyEntries);
  const weeklyTotal = weeklyEntries.reduce((sum, entry) => sum + entry.minutes, 0);

  const dailyEmbed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('📊 Daily Activity')
    .setDescription('Total focus minutes per day for the last 14 days.')
    .setImage(`attachment://${dailyFile}`);

  const weeklyEmbed = new EmbedBuilder()
    .setColor(0x57f287)
    .setTitle('📅 Weekly Tracking')
    .setDescription(
      `One bar per day — last 7 days.\nThis week: **${formatMinutes(weeklyTotal)}** • Previous 7 days: **${formatMinutes(data.prev7Minutes)}**`
    )
    .setImage(`attachment://${weeklyFile}`);

  return {
    embeds: [dailyEmbed, weeklyEmbed],
    files: [
      new AttachmentBuilder(dailyBuffer, { name: dailyFile }),
      new AttachmentBuilder(weeklyBuffer, { name: weeklyFile }),
    ],
  };
}

function buildOverallAndHeatmapPage(
  overall: OverallWeeklyData,
  heatmap: CompletionHeatmapData
): StatsPageContent {
  const embeds: EmbedBuilder[] = [];
  const files: AttachmentBuilder[] = [];

  if (overall.weeks.length > 0) {
    const overallFile = 'overall-weekly.png';
    const overallBuffer = renderOverallWeeklyChart(overall.weeks);
    files.push(new AttachmentBuilder(overallBuffer, { name: overallFile }));

    const shown = overall.weeks.length;
    const shownText = overall.allWeekCount > shown
      ? `Showing the most recent ${shown} of ${overall.allWeekCount} weeks.`
      : `Showing all ${shown} recorded week${shown === 1 ? '' : 's'}.`;

    embeds.push(
      new EmbedBuilder()
        .setColor(0x5865f2)
        .setTitle('📈 Overall Tracking — Weekly Focus ± σ')
        .setDescription(
          `Each bar is the focus duration of one week (Monday–Sunday, ${overall.timezone}).\n` +
          `Error bars show ±1σ of session lengths within that week. ${shownText}`
        )
        .setImage(`attachment://${overallFile}`)
    );
  } else {
    embeds.push(
      new EmbedBuilder()
        .setColor(0x5865f2)
        .setTitle('📈 Overall Tracking — Weekly Focus ± σ')
        .setDescription('No valid focus sessions recorded yet.')
    );
  }

  const heatmapFile = 'completion-heatmap.png';
  const heatmapBuffer = renderCompletionHeatmap(heatmap);
  files.push(new AttachmentBuilder(heatmapBuffer, { name: heatmapFile }));

  const sourceText = heatmap.source === 'calendar'
    ? 'Based on scheduled tasks.'
    : heatmap.source === 'sessions'
      ? 'No calendar events found — based on session history.'
      : 'No scheduled tasks or sessions found in this period.';

  const avgText = heatmap.averageRate !== null
    ? ` Average completion: **${round1(heatmap.averageRate * 100)}%** (${heatmap.totalTasks} task${heatmap.totalTasks === 1 ? '' : 's'}).`
    : '';

  embeds.push(
    new EmbedBuilder()
      .setColor(0x57f287)
      .setTitle('🗓️ Daily Completion Heat Map')
      .setDescription(
        'Score per day: **completed on time = 1**, **late or unfinished = 0.5**, **missed = 0**. ' +
        `Color goes from red (0%) → yellow (50%) → green (100%).${avgText}\n${sourceText}`
      )
      .setImage(`attachment://${heatmapFile}`)
  );

  return { embeds, files };
}

function buildRecordsEmbed(data: UserStatsData): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(0xfee75c)
    .setTitle('🏁 Session Outcomes & Records');
  const total = data.sessionCount;

  const pct = (count: number) => (total > 0 ? `${round1((count / total) * 100)}%` : '0%');
  const completionLines = [
    `✅ Finished: ${data.completionCounts.finished} (${pct(data.completionCounts.finished)})`,
    `⏹️ Stopped: ${data.completionCounts.stopped} (${pct(data.completionCounts.stopped)})`,
    `☕ Ended by break: ${data.completionCounts.break} (${pct(data.completionCounts.break)})`,
    `⚠️ Timed out: ${data.completionCounts.timeout} (${pct(data.completionCounts.timeout)})`,
  ];
  if (data.completionCounts.other > 0) {
    completionLines.push(`• Other: ${data.completionCounts.other} (${pct(data.completionCounts.other)})`);
  }

  embed.addFields(
    { name: '🏁 Session Outcomes', value: completionLines.join('\n'), inline: false },
    {
      name: '📋 Top Tasks',
      value: data.topTasks.length > 0
        ? data.topTasks
            .map((t, i) => `${i + 1}. ${truncate(t.name, 40)} — ${formatMinutes(t.minutes)} (${t.sessions} session${t.sessions === 1 ? '' : 's'})`)
            .join('\n')
        : 'No task-linked sessions yet.',
      inline: false,
    },
    { name: '⏱️ Longest Valid Session', value: `${data.longestMinutes} min`, inline: true },
    { name: '⏱️ Shortest Valid Session', value: total > 0 ? `${data.shortestMinutes} min` : '—', inline: true },
    { name: '☕ Total Break Time', value: formatMinutes(data.totalBreakMinutes), inline: true },
    { name: '☕ Avg Break', value: `${round1(data.avgBreakMinutes)} min`, inline: true }
  );

  return embed;
}

function buildRecentEmbed(data: UserStatsData): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(0xeb459e)
    .setTitle('📋 Recent Sessions');

  if (data.recentSessions.length === 0) {
    embed.setDescription('No valid focus sessions recorded yet.');
    return embed;
  }

  const lines = data.recentSessions.map(session => {
    const date = formatDateInTimeZone(session.join_time, data.timezone, { month: 'short', day: 'numeric' });
    const time = formatTimeInTimeZone(session.join_time, data.timezone);
    const task = session.task_name ? ` — ${truncate(session.task_name, 28)}` : '';
    return `${statusEmoji(session.completion_type)} ${date} ${time} · ${session.duration_minutes}m${task}`;
  });

  embed.addFields({
    name: '📋 Recent Valid Sessions (local time)',
    value: `\`\`\`\n${lines.join('\n')}\n\`\`\``,
    inline: false,
  });

  return embed;
}

function buildGlobalPage(global: GlobalDailyStatsData): StatsPageContent {
  const summaryEmbed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(`🌍 Global Daily Stats — last ${global.days} days`)
    .setDescription('Across all users in this bot. Daily buckets are UTC-based.');

  if (global.totalSessions === 0) {
    summaryEmbed.addFields({ name: 'No data', value: 'No valid global focus sessions in this period.', inline: false });
    return { embeds: [summaryEmbed], files: [] };
  }

  summaryEmbed.addFields(
    { name: '👥 Users', value: `${global.uniqueUsers}`, inline: true },
    { name: '📈 Sessions', value: `${global.totalSessions}`, inline: true },
    { name: '⏱️ Total Focus', value: formatMinutes(global.totalMinutes), inline: true },
    { name: '✅ Completion Rate', value: `${round1(global.completionRate)}%`, inline: true },
    { name: '📅 Active Days', value: `${global.activeDays} / ${global.days}`, inline: true },
    { name: '⚡ Avg Session ± σ', value: `${round1(global.avgSessionMinutes)} ± ${round1(global.stdDevSessionMinutes)} min`, inline: true },
    { name: '📊 Daily Avg Focus ± σ', value: `${round1(global.dailyAvgFocus)} ± ${round1(global.dailyStdFocus)} min/day`, inline: true },
    { name: '📈 Sessions / Day ± σ', value: `${round1(global.dailyAvgSessions)} ± ${round1(global.dailyStdSessions)}`, inline: true },
    { name: '👥 Active Users / Day ± σ', value: `${round1(global.dailyAvgActiveUsers)} ± ${round1(global.dailyStdActiveUsers)}`, inline: true }
  );

  const activityFile = 'global-daily-activity.png';
  const avgFile = 'global-daily-avg-session.png';
  const activityBuffer = renderGlobalDailyActivityChart(global.recentDailySeries);
  const avgBuffer = renderGlobalDailyAvgSessionChart(global.recentDailySeries);

  const activityEmbed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('🌍 Global Daily Activity')
    .setDescription('Total focus minutes across all users per day (last 14 days).')
    .setImage(`attachment://${activityFile}`);

  const avgEmbed = new EmbedBuilder()
    .setColor(0x57f287)
    .setTitle('🌍 Global Daily Avg Session ± σ')
    .setDescription('Average session duration per day; error bars show ±1σ of session durations.')
    .setImage(`attachment://${avgFile}`);

  return {
    embeds: [summaryEmbed, activityEmbed, avgEmbed],
    files: [
      new AttachmentBuilder(activityBuffer, { name: activityFile }),
      new AttachmentBuilder(avgBuffer, { name: avgFile }),
    ],
  };
}

async function buildStatsPage(
  page: number,
  targetId: string,
  targetName: string,
  avatarUrl: string | null,
  days: number,
  guildId?: string
): Promise<StatsPageContent> {
  switch (page) {
    case 0: {
      const data = await getUserStatsData(targetId, guildId);
      return { embeds: [buildOverviewEmbed(targetName, avatarUrl, data)], files: [] };
    }
    case 1: {
      const data = await getUserStatsData(targetId, guildId);
      return buildActivityChartsPage(data);
    }
    case 2: {
      const [overall, heatmap] = await Promise.all([
        getOverallWeeklyData(targetId, guildId, 12),
        getCompletionHeatmap(targetId, guildId, 12),
      ]);
      return buildOverallAndHeatmapPage(overall, heatmap);
    }
    case 3: {
      const data = await getUserStatsData(targetId, guildId);
      return { embeds: [buildRecordsEmbed(data)], files: [] };
    }
    case 4: {
      const data = await getUserStatsData(targetId, guildId);
      return { embeds: [buildRecentEmbed(data)], files: [] };
    }
    case 5:
    default: {
      const global = await getGlobalDailyStatsData(days);
      return buildGlobalPage(global);
    }
  }
}

function buildComponents(
  targetId: string,
  invokerId: string,
  days: number,
  page: number
): ActionRowBuilder<ButtonBuilder> {
  const prevButton = new ButtonBuilder()
    .setCustomId(`stats:${targetId}:${invokerId}:${days}:${page - 1}`)
    .setLabel('Previous')
    .setEmoji('◀️')
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(page <= 0);

  const nextButton = new ButtonBuilder()
    .setCustomId(`stats:${targetId}:${invokerId}:${days}:${page + 1}`)
    .setLabel('Next')
    .setEmoji('▶️')
    .setStyle(ButtonStyle.Primary)
    .setDisabled(page >= PAGE_COUNT - 1);

  return new ActionRowBuilder<ButtonBuilder>().addComponents(prevButton, nextButton);
}

function applyFooter(embeds: EmbedBuilder[], page: number): void {
  if (embeds.length === 0) return;
  const target = embeds[embeds.length - 1];
  target.setFooter({ text: `Page ${page + 1} / ${PAGE_COUNT} • Use the buttons below to scroll` }).setTimestamp();
}

export const data = new SlashCommandBuilder()
  .setName('stats')
  .setDescription('View your focus statistics and session history')
  .addUserOption(option =>
    option
      .setName('user')
      .setDescription('User to view stats for (defaults to yourself)')
      .setRequired(false)
  )
  .addIntegerOption(option =>
    option
      .setName('days')
      .setDescription('Days for global stats (default 30)')
      .setRequired(false)
      .setMinValue(7)
      .setMaxValue(90)
  );

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  try {
    await interaction.deferReply();

    const targetUser = interaction.options.getUser('user') || interaction.user;
    const days = interaction.options.getInteger('days') || 30;

    const displayName = await resolveDisplayName(interaction.client, interaction.guildId, targetUser.id);
    const page = await buildStatsPage(
      0,
      targetUser.id,
      displayName,
      targetUser.displayAvatarURL(),
      days,
      interaction.guildId || undefined
    );
    applyFooter(page.embeds, 0);

    await interaction.editReply({
      embeds: page.embeds,
      files: page.files,
      components: [buildComponents(targetUser.id, interaction.user.id, days, 0)],
    });
  } catch (error) {
    console.error('Error executing stats command:', error);
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content: '❌ An error occurred while fetching statistics.' }).catch(() => undefined);
    } else {
      await interaction.reply({
        content: '❌ An error occurred while fetching statistics.',
        flags: MessageFlags.Ephemeral,
      });
    }
  }
}

export async function handleStatsPageButton(interaction: ButtonInteraction): Promise<void> {
  try {
    const parts = interaction.customId.split(':');
    const [, targetId, invokerId, daysRaw, pageRaw] = parts;
    const days = Math.min(Math.max(parseInt(daysRaw, 10) || 30, 7), 90);
    const requestedPage = parseInt(pageRaw, 10);
    const pageNumber = Math.min(Math.max(Number.isFinite(requestedPage) ? requestedPage : 0, 0), PAGE_COUNT - 1);

    if (interaction.user.id !== invokerId && interaction.user.id !== targetId) {
      await interaction.reply({
        content: '❌ Only the user who opened this statistics page can navigate it.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferUpdate();

    let targetUser = interaction.client.users.cache.get(targetId) || null;
    if (!targetUser) {
      targetUser = await interaction.client.users.fetch(targetId).catch(() => null);
    }
    const name = await resolveDisplayName(interaction.client, interaction.guildId, targetId);
    const avatarUrl = targetUser?.displayAvatarURL() || null;

    const page = await buildStatsPage(
      pageNumber,
      targetId,
      name,
      avatarUrl,
      days,
      interaction.guildId || undefined
    );
    applyFooter(page.embeds, pageNumber);

    await interaction.editReply({
      embeds: page.embeds,
      files: page.files,
      components: [buildComponents(targetId, invokerId, days, pageNumber)],
    });
  } catch (error) {
    console.error('Error handling stats page button:', error);
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content: '❌ Failed to load statistics page.' }).catch(() => undefined);
    } else {
      await interaction.reply({ content: '❌ Failed to load statistics page.', flags: MessageFlags.Ephemeral });
    }
  }
}
