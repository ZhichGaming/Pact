import { AttachmentBuilder, Client, EmbedBuilder } from 'discord.js';
import { getDb } from '../database/db';
import { dbAll, dbRun } from '../database/helpers';
import { isFeatureEnabled } from '../utils/featureFlags';
import {
  addDaysToDateKey,
  getDateKeyInTimeZone,
  getMinutesOfDayInTimeZone,
  getTimeZoneParts,
  normalizeHHMM,
  resolveTimeZone,
  zonedDateTimeToUtcForDateKey,
} from '../utils/timezone';
import { getUserStatsData, round1, standardDeviation } from './statsService';
import { renderDailyActivityChart } from './chartService';
import { getAccountabilityAlertCount, sendDirectMessage } from './accountabilityService';
import { sendToSummaryPlace } from './summaryService';
import {
  buildPlanButtonRow,
  buildSelfRegulationFeedback,
  getLatestPlanBefore,
  recordSelfRegulationPrompt,
} from './selfRegulationService';

type Trend = 'improved' | 'unchanged' | 'declined';

let reviewRunning = false;

export const REVIEW_DAYS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
] as const;

export function parseReviewDay(value?: string | null): string | null {
  const normalized = String(value ?? '').trim().toLowerCase();
  return (REVIEW_DAYS as readonly string[]).includes(normalized) ? normalized : null;
}

export function resolveReviewDay(value?: string | null): string {
  return parseReviewDay(value) ?? 'monday';
}

function resolveThreshold(
  settings: any,
  last7Minutes: number,
  prev7Minutes: number,
  dailyMinutes: number[]
): { tolerance: number; description: string } {
  const mode = settings.productivity_threshold_mode === 'stdev' ? 'stdev' : 'percent';
  if (mode === 'stdev') {
    const rawMultiplier = Number(settings.productivity_threshold_stdev_multiplier);
    const multiplier = Number.isFinite(rawMultiplier) && rawMultiplier > 0 ? rawMultiplier : 1;
    const stdev = standardDeviation(dailyMinutes);
    return {
      tolerance: stdev * multiplier,
      description: `±${multiplier}σ (daily σ = ${round1(stdev)} min)`,
    };
  }
  const percentValue = settings.productivity_threshold_percent;
  const rawPercent = percentValue === null || percentValue === undefined ? NaN : Number(percentValue);
  const percent = Number.isFinite(rawPercent) && rawPercent >= 0 ? rawPercent : 10;
  const averageWeekly = (last7Minutes + prev7Minutes) / 2;
  return {
    tolerance: (averageWeekly * percent) / 100,
    description: `±${round1(percent)}% of average weekly focus`,
  };
}

export function startProductivityReviewScheduler(client: Client): void {
  const runCheck = () => {
    checkAndSendProductivityReviews(client).catch(error => {
      console.error('Error in productivity review scheduler:', error);
    });
  };
  const initial = setTimeout(runCheck, 8_000);
  if (typeof initial.unref === 'function') initial.unref();
  const interval = setInterval(runCheck, 60 * 1000);
  if (typeof interval.unref === 'function') interval.unref();
  console.log('📈 Productivity review scheduler started');
}

async function checkAndSendProductivityReviews(client: Client): Promise<void> {
  if (reviewRunning) return;
  reviewRunning = true;

  try {
    const db = getDb();
    const now = new Date();
    const users = await dbAll<any>(db, 'SELECT * FROM user_settings');

    for (const settings of users) {
      try {
        const guildId = settings.guild_id as string;
        if (!guildId || !(await isFeatureEnabled(settings.user_id, 'productivityReviewEnabled'))) continue;

        const timezone = resolveTimeZone(settings.timezone);
        const todayKey = getDateKeyInTimeZone(now, timezone);
        const currentMinutes = getMinutesOfDayInTimeZone(now, timezone);
        const reviewTime = normalizeHHMM(settings.daily_summary_time) ?? '20:00';
        const [rh, rm] = reviewTime.split(':').map(Number);
        if (currentMinutes < rh * 60 + rm) continue;

        const reviewDay = resolveReviewDay(settings.productivity_review_day);
        const weekday = REVIEW_DAYS[getTimeZoneParts(now, timezone).weekday];
        if (weekday !== reviewDay) continue;

        const lastReview = settings.last_productivity_review_date as string | undefined;
        if (lastReview === todayKey) continue;

        const stats = await getUserStatsData(settings.user_id, settings.guild_id);
        const saveReviewDate = () =>
          dbRun(
            db,
            'UPDATE user_settings SET last_productivity_review_date = ?, updated_at = datetime(\'now\') WHERE user_id = ?',
            [todayKey, settings.user_id]
          ).catch(error => console.error('Failed to save productivity review date:', error));

        if (stats.sessionCount === 0) {
          await saveReviewDate();
          continue;
        }

        const last7 = stats.dailySeries.slice(-7);
        const prev7 = stats.dailySeries.slice(0, 7);
        const sum = (entries: typeof last7, key: 'minutes' | 'sessions') =>
          entries.reduce((acc, entry) => acc + entry[key], 0);
        const last7Minutes = sum(last7, 'minutes');
        const prev7Minutes = sum(prev7, 'minutes');
        const last7Sessions = sum(last7, 'sessions');
        const prev7Sessions = sum(prev7, 'sessions');
        const last7ActiveDays = last7.filter(entry => entry.minutes > 0).length;
        const prev7ActiveDays = prev7.filter(entry => entry.minutes > 0).length;
        const last7AvgSession = last7Sessions > 0 ? last7Minutes / last7Sessions : 0;
        const prev7AvgSession = prev7Sessions > 0 ? prev7Minutes / prev7Sessions : 0;
        const last7Start = zonedDateTimeToUtcForDateKey(last7[0].dateKey, 0, 0, timezone);
        const prev7Start = zonedDateTimeToUtcForDateKey(prev7[0].dateKey, 0, 0, timezone);
        const tomorrowStart = zonedDateTimeToUtcForDateKey(addDaysToDateKey(todayKey, 1), 0, 0, timezone);
        const [last7Alerts, prev7Alerts] = await Promise.all([
          getAccountabilityAlertCount(settings.user_id, last7Start, tomorrowStart),
          getAccountabilityAlertCount(settings.user_id, prev7Start, last7Start),
        ]);

        const diff = last7Minutes - prev7Minutes;
        const threshold = resolveThreshold(
          settings,
          last7Minutes,
          prev7Minutes,
          stats.dailySeries.map(entry => entry.minutes)
        );
        const trend: Trend =
          diff > threshold.tolerance
            ? 'improved'
            : diff < -threshold.tolerance
              ? 'declined'
              : 'unchanged';

        const selfRegEnabled = await isFeatureEnabled(settings.user_id, 'selfRegulationEnabled');
        let selfRegulationField: { name: string; value: string; inline: boolean } | null = null;
        let components: any[] = [];
        if (selfRegEnabled) {
          const previousPlan = await getLatestPlanBefore(settings.user_id, guildId, todayKey);
          const feedback = buildSelfRegulationFeedback(previousPlan, trend);
          selfRegulationField = {
            name: 'STOP / START / CONTINUE',
            value:
              `${feedback}\n\nSet your next plan with the button below. Each section needs at least one element, or you will be pinged tomorrow.`
                .slice(0, 1024),
            inline: false,
          };
          components = [buildPlanButtonRow(guildId, todayKey)];
        }

        const statsFields = [
          {
            name: 'Focus minutes',
            value: `Last 7 days: ${last7Minutes} • Previous 7 days: ${prev7Minutes} (${diff >= 0 ? '+' : ''}${diff})`,
            inline: false,
          },
          {
            name: 'Avg session',
            value: `Last 7 days: ${round1(last7AvgSession)} min • Previous 7 days: ${round1(prev7AvgSession)} min`,
            inline: false,
          },
          {
            name: 'Sessions',
            value: `Last 7 days: ${last7Sessions} • Previous 7 days: ${prev7Sessions}`,
            inline: false,
          },
          {
            name: 'Active days',
            value: `Last 7 days: ${last7ActiveDays} • Previous 7 days: ${prev7ActiveDays}`,
            inline: false,
          },
          {
            name: 'Accountability alerts',
            value: `Last 7 days: ${last7Alerts} • Previous 7 days: ${prev7Alerts}`,
            inline: false,
          },
        ];
        const fields = selfRegulationField ? [...statsFields, selfRegulationField] : statsFields;
        const mention = `<@${settings.user_id}>`;

        if (trend === 'improved') {
          const chart = renderDailyActivityChart(stats.dailySeries);
          const filename = 'productivity-improvement.png';
          const embed = new EmbedBuilder()
            .setColor(0x57f287)
            .setTitle('Productivity improved')
            .setDescription(
              `${mention} your productivity improved over the last 7 days ` +
                `(threshold: ${threshold.description}). Keep it up.`
            )
            .addFields(fields)
            .setImage(`attachment://${filename}`)
            .setTimestamp();

          const sent = await sendToSummaryPlace(
            client,
            settings,
            {
              embeds: [embed],
              files: [new AttachmentBuilder(chart, { name: filename })],
              components,
            },
            mention
          );
          if (!sent) console.error(`Failed to deliver productivity review to ${settings.user_id}`);
        } else if (trend === 'unchanged') {
          const embed = new EmbedBuilder()
            .setColor(0xfaa61a)
            .setTitle('Productivity relatively unchanged')
            .setDescription(
              `${mention} your productivity stayed within the neutral band over the last 7 days ` +
                `(threshold: ${threshold.description}).`
            )
            .addFields(fields)
            .setTimestamp();

          const sent = await sendToSummaryPlace(
            client,
            settings,
            { embeds: [embed], components },
            mention
          );
          if (!sent) console.error(`Failed to deliver productivity review to ${settings.user_id}`);
        } else {
          const embed = new EmbedBuilder()
            .setColor(0xed4245)
            .setTitle('Productivity declined')
            .setDescription(
              `${mention} recent productivity declined compared with the previous week ` +
                `(threshold: ${threshold.description}).\n` +
                'Suggested action: start a lockdown from `/settings` → Accountability (Start Lockdown) and refocus on the next scheduled task.'
            )
            .addFields(fields)
            .setTimestamp();

          const sent = await sendToSummaryPlace(
            client,
            settings,
            { embeds: [embed], components },
            mention
          );
          if (!sent) console.error(`Failed to deliver productivity review to ${settings.user_id}`);

          const partners = await dbAll<{ partner_user_id: string }>(
            db,
            `SELECT DISTINCT partner_user_id FROM accountability_links
             WHERE user_id = ? AND status = 'accepted'`,
            [settings.user_id]
          );
          const partnerContent =
            `⚠️ Focus reminder for ${mention}: recent productivity has declined compared with the previous week ` +
            `(threshold: ${threshold.description}).\n` +
            `Focus minutes: ${prev7Minutes} -> ${last7Minutes}\n` +
            `Avg session: ${round1(prev7AvgSession)} -> ${round1(last7AvgSession)} min\n` +
            `Sessions: ${prev7Sessions} -> ${last7Sessions}\n` +
            `Active days: ${prev7ActiveDays} -> ${last7ActiveDays}\n` +
            `Accountability alerts: ${prev7Alerts} -> ${last7Alerts}\n` +
            `Suggested action: start a lockdown from \`/settings\` → Accountability (Start Lockdown) and refocus on the next scheduled task.`;
          for (const partner of Array.from(new Set(partners.map(p => p.partner_user_id)))) {
            await sendDirectMessage(client, partner, partnerContent);
          }
        }

        if (selfRegEnabled) {
          await recordSelfRegulationPrompt(settings.user_id, guildId, todayKey);
        }

        await saveReviewDate();
      } catch (error) {
        console.error(`Error processing productivity review for ${settings.user_id}:`, error);
      }
    }
  } catch (error) {
    console.error('Error in productivity review scheduler:', error);
  } finally {
    reviewRunning = false;
  }
}
