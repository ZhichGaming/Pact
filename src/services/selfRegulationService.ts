import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  Client,
  ModalBuilder,
  ModalSubmitInteraction,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
} from 'discord.js';
import { getDb } from '../database/db';
import { dbAll, dbGet, dbRun } from '../database/helpers';
import { isFeatureEnabled } from '../utils/featureFlags';
import { buildTextInput } from '../utils/discordComponents';
import {
  getDateKeyInTimeZone,
  getMinutesOfDayInTimeZone,
  normalizeHHMM,
  resolveTimeZone,
} from '../utils/timezone';
import { sendToSummaryPlace } from './summaryService';

export interface WeeklyPlan {
  weekStart: string;
  stop: string[];
  start: string[];
  continue: string[];
}

let selfRegulationRunning = false;

export function parsePlanItems(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[\n,;]+/)
        .map(item => item.trim())
        .filter(Boolean)
    )
  );
}

function parseStoredItems(value: string | null | undefined): string[] {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed.filter(item => typeof item === 'string' && item.trim()) : [];
  } catch {
    return [];
  }
}

export function isPlanComplete(plan: WeeklyPlan | null): boolean {
  return Boolean(plan && plan.stop.length > 0 && plan.start.length > 0 && plan.continue.length > 0);
}

export async function getWeeklyPlan(
  userId: string,
  guildId: string,
  planDate: string
): Promise<WeeklyPlan | null> {
  const row = await dbGet<any>(
    getDb(),
    'SELECT * FROM weekly_self_regulation WHERE user_id = ? AND guild_id = ? AND week_start = ?',
    [userId, guildId, planDate]
  );
  if (!row) return null;
  return {
    weekStart: planDate,
    stop: parseStoredItems(row.stop_items),
    start: parseStoredItems(row.start_items),
    continue: parseStoredItems(row.continue_items),
  };
}

export async function getLatestPlanBefore(
  userId: string,
  guildId: string,
  beforeDateKey: string
): Promise<WeeklyPlan | null> {
  const row = await dbGet<any>(
    getDb(),
    `SELECT * FROM weekly_self_regulation
     WHERE user_id = ? AND guild_id = ? AND week_start < ?
     ORDER BY week_start DESC LIMIT 1`,
    [userId, guildId, beforeDateKey]
  );
  if (!row) return null;
  return {
    weekStart: row.week_start,
    stop: parseStoredItems(row.stop_items),
    start: parseStoredItems(row.start_items),
    continue: parseStoredItems(row.continue_items),
  };
}

export async function saveWeeklyPlan(
  userId: string,
  guildId: string,
  planDate: string,
  stop: string[],
  start: string[],
  continueItems: string[]
): Promise<void> {
  if (stop.length === 0 || start.length === 0 || continueItems.length === 0) {
    throw new Error('STOP, START, and CONTINUE each need at least one element.');
  }
  const db = getDb();
  await dbRun(
    db,
    `INSERT INTO weekly_self_regulation
       (user_id, guild_id, week_start, stop_items, start_items, continue_items, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(user_id, guild_id, week_start) DO UPDATE SET
       stop_items = excluded.stop_items,
       start_items = excluded.start_items,
       continue_items = excluded.continue_items,
       updated_at = datetime('now')`,
    [
      userId,
      guildId,
      planDate,
      JSON.stringify(stop),
      JSON.stringify(start),
      JSON.stringify(continueItems),
    ]
  );
  await dbRun(
    db,
    'UPDATE self_regulation_prompts SET pinged = 1 WHERE user_id = ? AND guild_id = ? AND week_start = ?',
    [userId, guildId, planDate]
  );
}

export async function recordSelfRegulationPrompt(
  userId: string,
  guildId: string,
  planDate: string
): Promise<void> {
  await dbRun(
    getDb(),
    `INSERT INTO self_regulation_prompts (user_id, guild_id, week_start, prompted_at, pinged)
     VALUES (?, ?, ?, ?, 0)
     ON CONFLICT(user_id, guild_id, week_start) DO UPDATE SET
       prompted_at = excluded.prompted_at,
       pinged = 0`,
    [userId, guildId, planDate, planDate]
  );
}

export function buildPlanButtonRow(guildId: string, planDate: string): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`weekly_plan:${guildId}:${planDate}`)
      .setLabel('Set STOP / START / CONTINUE')
      .setStyle(ButtonStyle.Primary)
  );
}

export function buildPlanModal(
  guildId: string,
  planDate: string,
  existingPlan?: WeeklyPlan | null
): ModalBuilder {
  const modal = new ModalBuilder()
    .setCustomId(`weekly_plan_modal:${guildId}:${planDate}`)
    .setTitle('Weekly STOP / START / CONTINUE');

  const field = (
    id: string,
    label: string,
    placeholder: string,
    value?: string[]
  ): ActionRowBuilder<TextInputBuilder> => {
    const input = buildTextInput({
      id,
      label,
      placeholder,
      style: TextInputStyle.Paragraph,
      required: true,
      maxLength: 500,
      value: value && value.length > 0 ? value.join('; ') : undefined,
    });
    return new ActionRowBuilder<TextInputBuilder>().addComponents(input);
  };

  modal.addComponents(
    field('stop', 'STOP (what to stop doing)', 'e.g. late-night scrolling; skipping breaks', existingPlan?.stop),
    field('start', 'START (what to start doing)', 'e.g. start with the hardest task', existingPlan?.start),
    field('continue', 'CONTINUE (what to keep doing)', 'e.g. daily 2h focus block', existingPlan?.continue)
  );
  return modal;
}

export async function handleWeeklyPlanButton(interaction: ButtonInteraction): Promise<void> {
  try {
    const [, guildId, planDate] = interaction.customId.split(':');
    if (!guildId || !planDate || !/^\d{4}-\d{2}-\d{2}$/.test(planDate)) {
      await interaction.reply({ content: '❌ Invalid weekly review reference.', flags: MessageFlags.Ephemeral });
      return;
    }
    const existing = await getWeeklyPlan(interaction.user.id, guildId, planDate);
    await interaction.showModal(buildPlanModal(guildId, planDate, existing));
  } catch (error) {
    console.error('Error opening weekly plan modal:', error);
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({ content: '❌ Could not open the STOP / START / CONTINUE form.', flags: MessageFlags.Ephemeral }).catch(() => undefined);
    }
  }
}

export async function handleWeeklyPlanModal(interaction: ModalSubmitInteraction): Promise<void> {
  try {
    const [, guildId, planDate] = interaction.customId.split(':');
    if (!guildId || !planDate || !/^\d{4}-\d{2}-\d{2}$/.test(planDate)) {
      await interaction.reply({ content: '❌ Invalid weekly plan submission.', flags: MessageFlags.Ephemeral });
      return;
    }
    const stop = parsePlanItems(interaction.fields.getTextInputValue('stop'));
    const start = parsePlanItems(interaction.fields.getTextInputValue('start'));
    const continueItems = parsePlanItems(interaction.fields.getTextInputValue('continue'));
    const missing = [
      stop.length === 0 ? 'STOP' : null,
      start.length === 0 ? 'START' : null,
      continueItems.length === 0 ? 'CONTINUE' : null,
    ].filter(Boolean);
    if (missing.length > 0) {
      await interaction.reply({
        content: `❌ Each section needs at least one element. Missing: ${missing.join(', ')}.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await saveWeeklyPlan(interaction.user.id, guildId, planDate, stop, start, continueItems);
    await interaction.reply({
      content:
        `✅ STOP / START / CONTINUE saved for ${planDate}:\n` +
        `🛑 STOP: ${stop.join('; ')}\n` +
        `▶️ START: ${start.join('; ')}\n` +
        `🔁 CONTINUE: ${continueItems.join('; ')}`,
      flags: MessageFlags.Ephemeral,
    });
  } catch (error) {
    console.error('Error saving weekly plan:', error);
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({ content: '❌ Could not save your STOP / START / CONTINUE plan.', flags: MessageFlags.Ephemeral }).catch(() => undefined);
    }
  }
}

export function buildSelfRegulationFeedback(
  plan: WeeklyPlan | null,
  trend: 'improved' | 'unchanged' | 'declined'
): string {
  if (!isPlanComplete(plan)) {
    return 'No STOP / START / CONTINUE plan was recorded for the last period. Set one below to guide the next week.';
  }
  const planLines =
    `STOP: ${plan!.stop.join('; ')}\n` +
    `START: ${plan!.start.join('; ')}\n` +
    `CONTINUE: ${plan!.continue.join('; ')}`;
  if (trend === 'declined') {
    return (
      `Your last plan:\n${planLines}\n\n` +
      'Productivity went down this period. Did you manage to avoid your STOP items? Did you follow through on your START items? Which one was hardest to keep up?'
    );
  }
  if (trend === 'unchanged') {
    return (
      `Your last plan:\n${planLines}\n\n` +
      'Productivity stayed steady. Which STOP / START / CONTINUE items helped you stay consistent, and what could you adjust next week?'
    );
  }
  return (
    `Your last plan:\n${planLines}\n\n` +
    'Nice improvement. Which of your STOP / START / CONTINUE items do you think contributed the most?'
  );
}

export function startSelfRegulationScheduler(client: Client): void {
  const runCheck = () => {
    checkSelfRegulationPrompts(client).catch(error => {
      console.error('Error in self-regulation scheduler:', error);
    });
  };
  const initial = setTimeout(runCheck, 10_000);
  if (typeof initial.unref === 'function') initial.unref();
  const interval = setInterval(runCheck, 60 * 1000);
  if (typeof interval.unref === 'function') interval.unref();
  console.log('📝 Self-regulation scheduler started');
}

async function checkSelfRegulationPrompts(client: Client): Promise<void> {
  if (selfRegulationRunning) return;
  selfRegulationRunning = true;

  try {
    const db = getDb();
    const now = new Date();
    const prompts = await dbAll<any>(db, 'SELECT * FROM self_regulation_prompts WHERE pinged = 0');

    for (const prompt of prompts) {
      try {
        const userId = prompt.user_id as string;
        const guildId = prompt.guild_id as string;
        const planDate = String(prompt.week_start);
        if (!userId || !guildId) continue;
        if (!(await isFeatureEnabled(userId, 'selfRegulationEnabled'))) continue;

        const plan = await getWeeklyPlan(userId, guildId, planDate);
        if (isPlanComplete(plan)) {
          await dbRun(
            db,
            'UPDATE self_regulation_prompts SET pinged = 1 WHERE user_id = ? AND guild_id = ? AND week_start = ?',
            [userId, guildId, planDate]
          );
          continue;
        }

        const settings = await dbGet<any>(
          db,
          'SELECT * FROM user_settings WHERE user_id = ? AND guild_id = ?',
          [userId, guildId]
        );
        if (!settings) continue;

        const timezone = resolveTimeZone(settings.timezone);
        const dateKey = getDateKeyInTimeZone(now, timezone);
        if (dateKey <= String(prompt.prompted_at)) continue;

        const checkTime = normalizeHHMM(settings.daily_summary_time) ?? '09:00';
        const [h, m] = checkTime.split(':').map(Number);
        if (getMinutesOfDayInTimeZone(now, timezone) < h * 60 + m) continue;

        const sent = await sendToSummaryPlace(
          client,
          settings,
          {
            content:
              `⏰ <@${userId}> You still haven't set your STOP / START / CONTINUE plan. ` +
              'Use the button below; each section needs at least one element.',
            components: [buildPlanButtonRow(guildId, planDate)],
          },
          `⏰ <@${userId}> You still haven't set your STOP / START / CONTINUE plan. Use the button below; each section needs at least one element.`
        );
        if (!sent) {
          console.error(`Failed to send self-regulation ping to ${userId}`);
          continue;
        }
        await dbRun(
          db,
          'UPDATE self_regulation_prompts SET pinged = 1 WHERE user_id = ? AND guild_id = ? AND week_start = ?',
          [userId, guildId, planDate]
        );
      } catch (error) {
        console.error(`Error checking self-regulation prompt for ${prompt.user_id}:`, error);
      }
    }
  } catch (error) {
    console.error('Error in self-regulation scheduler:', error);
  } finally {
    selfRegulationRunning = false;
  }
}
