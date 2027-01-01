import fs from 'fs';
import path from 'path';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Client, Guild, Message, MessageFlags, StringSelectMenuBuilder, VoiceChannel, type ButtonInteraction, type StringSelectMenuInteraction } from 'discord.js';
import {
  AudioPlayerStatus,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
  type AudioPlayer,
  type VoiceConnection,
} from '@discordjs/voice';
import { getDb } from '../database/db';
import { dbAll, dbGet, dbRun } from '../database/helpers';
import {
  ensurePrebuiltHabit,
  formatMinutesAsHHMM,
  getHabitByKind,
  getTodayCompletion,
  isHabitSystemEnabled,
  parseHabitConfig,
  recordHabitOutcome,
  updateHabitConfig,
  type HabitRow,
} from './customHabitService';
import { evaluateEnvironmentPhoto } from './habitDecisionService';
import { sendNotification } from './notificationService';
import { getUserTasks } from './taskService';
import {
  addDaysToDateKey,
  formatTimeInTimeZone,
  getDateKeyInTimeZone,
  getDayBoundsInTimeZone,
  getMinutesOfDayInTimeZone,
  getUserTimeZone,
  zonedDateTimeToUtcForDateKey,
} from '../utils/timezone';

export const HEART_COHERENCE_KIND = 'heart_coherence';
export const ENVIRONMENT_HABIT_KIND = 'environment_optimization';
export const NEXT_DAY_PRIORITIZATION_KIND = 'next_day_prioritization';
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
export const HEART_COHERENCE_MP3 =
  process.env.HEART_COHERENCE_MP3_PATH || path.join(PROJECT_ROOT, 'assets', 'heart-coherence.mp3');
const ENV_EXAMPLES_DIR = path.join(PROJECT_ROOT, 'assets', 'env-examples');
export const DEFAULT_ENV_WINDOW_MINUTES = 10;
export const DEFAULT_HEART_WINDOW_MINUTES = 60;
const MAX_EXAMPLE_BYTES = 10 * 1024 * 1024;

// ---------------------------------------------------------------- heart coherence

export interface HeartCoherenceConfig {
  voiceChannelId?: string;
  playMp3?: boolean;
  windowMinutes?: number;
}

export function heartWindowMinutes(config: HeartCoherenceConfig): number {
  const value = Number(config.windowMinutes);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : DEFAULT_HEART_WINDOW_MINUTES;
}

async function getPrebuiltHabitAnyStatus(
  userId: string,
  guildId: string,
  kind: string
): Promise<HabitRow | undefined> {
  return dbGet<HabitRow>(
    getDb(),
    'SELECT * FROM habit_definitions WHERE user_id = ? AND guild_id = ? AND kind = ? LIMIT 1',
    [userId, guildId, kind]
  );
}

export async function enableHeartCoherenceHabit(
  userId: string,
  guildId: string,
  options: { timeMinutes?: number | null; voiceChannelId?: string | null; playMp3?: boolean; windowMinutes?: number } = {}
): Promise<HabitRow> {
  const existing = await getPrebuiltHabitAnyStatus(userId, guildId, HEART_COHERENCE_KIND);
  const existingConfig = existing ? (parseHabitConfig(existing) as HeartCoherenceConfig) : {};
  const config: HeartCoherenceConfig = {
    voiceChannelId: options.voiceChannelId ?? existingConfig.voiceChannelId,
    playMp3: options.playMp3 ?? existingConfig.playMp3 ?? true,
    windowMinutes: options.windowMinutes ?? existingConfig.windowMinutes,
  };
  const timeMinutes = options.timeMinutes !== undefined
    ? options.timeMinutes
    : existing?.completion_time_minutes ?? null;
  await ensurePrebuiltHabit({
    userId,
    guildId,
    kind: HEART_COHERENCE_KIND,
    name: 'Heart coherence',
    description: 'Join the designated voice channel at the set time for a heart coherence session.',
    completionTimeMinutes: timeMinutes,
    config: config as Record<string, any>,
  });
  return (await getHabitByKind(userId, guildId, HEART_COHERENCE_KIND))!;
}

export async function getHeartCoherenceHabit(userId: string, guildId: string): Promise<HabitRow | undefined> {
  return getHabitByKind(userId, guildId, HEART_COHERENCE_KIND);
}

// -------------------------------------------------------------- environment habit

export type EnvironmentMode = 'every' | 'daily';
export interface EnvironmentConfig {
  mode: EnvironmentMode;
  examples: Array<{ path?: string; url?: string; instructions?: string }>;
  windowMinutes?: number;
}

export function envWindowMinutes(config: EnvironmentConfig): number {
  const value = Number(config.windowMinutes);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : DEFAULT_ENV_WINDOW_MINUTES;
}

export async function enableEnvironmentHabit(userId: string, guildId: string): Promise<HabitRow> {
  const existing = await getPrebuiltHabitAnyStatus(userId, guildId, ENVIRONMENT_HABIT_KIND);
  const config: EnvironmentConfig = existing ? getEnvConfig(existing) : { mode: 'daily', examples: [] };
  await ensurePrebuiltHabit({
    userId,
    guildId,
    kind: ENVIRONMENT_HABIT_KIND,
    name: 'Environment optimization',
    description: 'Submit a photo of your optimized workspace before focus sessions.',
    completionTimeMinutes: null,
    config: config as Record<string, any>,
  });
  return (await getHabitByKind(userId, guildId, ENVIRONMENT_HABIT_KIND))!;
}

export async function getEnvironmentHabit(userId: string, guildId: string): Promise<HabitRow | undefined> {
  return getHabitByKind(userId, guildId, ENVIRONMENT_HABIT_KIND);
}

function getEnvConfig(habit: HabitRow): EnvironmentConfig {
  const config = parseHabitConfig(habit) as EnvironmentConfig;
  return {
    mode: config.mode === 'every' ? 'every' : 'daily',
    examples: Array.isArray(config.examples) ? config.examples : [],
    windowMinutes: config.windowMinutes,
  };
}

function extensionFor(contentType?: string | null, name?: string | null): string {
  const type = (contentType ?? '').toLowerCase();
  if (type.includes('png')) return 'png';
  if (type.includes('webp')) return 'webp';
  if (type.includes('gif')) return 'gif';
  if (type.includes('bmp')) return 'bmp';
  if (type.includes('jpeg') || type.includes('jpg')) return 'jpg';
  const match = (name ?? '').toLowerCase().match(/\.(png|jpe?g|webp|gif|bmp)(\?|$)/);
  if (!match) return 'jpg';
  return match[1] === 'jpeg' ? 'jpg' : match[1];
}

/** Save an example photo on disk so the proof survives Discord CDN URL expiry. */
async function saveExampleImage(
  habitId: number,
  attachment: { url: string; contentType?: string | null; name?: string | null }
): Promise<string | null> {
  try {
    const response = await fetch(attachment.url);
    if (!response.ok) return null;
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length === 0 || buffer.length > MAX_EXAMPLE_BYTES) return null;
    fs.mkdirSync(ENV_EXAMPLES_DIR, { recursive: true });
    const file = path.join(ENV_EXAMPLES_DIR, `${habitId}-${Date.now()}.${extensionFor(attachment.contentType, attachment.name)}`);
    fs.writeFileSync(file, buffer);
    return path.relative(PROJECT_ROOT, file).split(path.sep).join('/');
  } catch (error) {
    console.warn('Could not save environment example photo:', error);
    return null;
  }
}

export async function addEnvironmentExample(
  userId: string,
  guildId: string,
  example: { url: string; contentType?: string | null; name?: string | null; instructions?: string }
): Promise<{ habit: HabitRow; count: number } | null> {
  const habit = await getEnvironmentHabit(userId, guildId);
  if (!habit) return null;
  const savedPath = await saveExampleImage(habit.id, example);
  const config = getEnvConfig(habit);
  config.examples.push(
    savedPath
      ? { path: savedPath, instructions: example.instructions }
      : { url: example.url, instructions: example.instructions }
  );
  await updateHabitConfig(habit, config as any);
  return { habit, count: config.examples.length };
}

export async function setEnvironmentWindow(
  userId: string,
  guildId: string,
  windowMinutes: number | undefined
): Promise<boolean> {
  const habit = await getEnvironmentHabit(userId, guildId);
  if (!habit) return false;
  const config = getEnvConfig(habit);
  config.windowMinutes = windowMinutes;
  await updateHabitConfig(habit, config as any);
  return true;
}

export async function setEnvironmentMode(userId: string, guildId: string, mode: EnvironmentMode): Promise<boolean> {
  const habit = await getEnvironmentHabit(userId, guildId);
  if (!habit) return false;
  const config = getEnvConfig(habit);
  config.mode = mode;
  await updateHabitConfig(habit, config as any);
  return true;
}

export async function clearEnvironmentExamples(userId: string, guildId: string): Promise<boolean> {
  const habit = await getEnvironmentHabit(userId, guildId);
  if (!habit) return false;
  const config = getEnvConfig(habit);
  for (const example of config.examples) {
    if (!example.path) continue;
    try {
      const absolute = path.resolve(PROJECT_ROOT, example.path);
      if (absolute.startsWith(PROJECT_ROOT + path.sep) && fs.existsSync(absolute)) fs.unlinkSync(absolute);
    } catch {
      // Best-effort cleanup only.
    }
  }
  config.examples = [];
  await updateHabitConfig(habit, config as any);
  return true;
}

// ------------------------------------------------------------------ prebuilt toggles

/**
 * Enable or disable a prebuilt habit row. Available whenever the habit tracker
 * feature flag is on.
 */
export async function setPrebuiltHabitEnabled(
  userId: string,
  guildId: string,
  kind: string,
  enabled: boolean
): Promise<void> {
  if (enabled) {
    if (kind === HEART_COHERENCE_KIND) await enableHeartCoherenceHabit(userId, guildId, {});
    else if (kind === ENVIRONMENT_HABIT_KIND) await enableEnvironmentHabit(userId, guildId);
    else if (kind === NEXT_DAY_PRIORITIZATION_KIND) await enableNextDayPrioritizationHabit(userId, guildId);
    return;
  }
  await dbRun(
    getDb(),
    "UPDATE habit_definitions SET active = 0, updated_at = datetime('now') WHERE user_id = ? AND guild_id = ? AND kind = ? AND active = 1",
    [userId, guildId, kind]
  );
}

// ------------------------------------------------------ next day prioritization

export interface PendingPrioritization {
  id: number;
  user_id: string;
  guild_id: string;
  prompt_date_key: string;
  target_date_key: string;
  tasks_json: string;
  selected_task?: string | null;
}

export async function getNextDayPrioritizationHabit(
  userId: string,
  guildId: string
): Promise<HabitRow | undefined> {
  return getHabitByKind(userId, guildId, NEXT_DAY_PRIORITIZATION_KIND);
}

/** Habit completions are counted for the next day (the day being planned). */
export async function enableNextDayPrioritizationHabit(
  userId: string,
  guildId: string
): Promise<HabitRow> {
  const timezone = await getUserTimeZone(userId, guildId);
  const todayKey = getDateKeyInTimeZone(new Date(), timezone);
  const settings = await dbGet<{ last_summary_date?: string }>(
    getDb(),
    'SELECT last_summary_date FROM user_settings WHERE user_id = ?',
    [userId]
  );
  // Start on the target day of the next summary prompt.
  const startDate = addDaysToDateKey(todayKey, settings?.last_summary_date === todayKey ? 2 : 1);
  await ensurePrebuiltHabit({
    userId,
    guildId,
    kind: NEXT_DAY_PRIORITIZATION_KIND,
    name: 'Next day prioritization',
    description: "Pick tomorrow's most important task when the daily summary is sent.",
    completionTimeMinutes: null,
    config: {},
    startDate,
  });
  return (await getHabitByKind(userId, guildId, NEXT_DAY_PRIORITIZATION_KIND))!;
}

export async function sendNextDayPrioritizationPrompt(
  client: Client,
  userSettings: any,
  now: Date = new Date()
): Promise<boolean> {
  try {
    const userId = userSettings.user_id as string;
    const guildId = userSettings.guild_id as string;
    if (!userId || !guildId) return false;
    if (!(await isHabitSystemEnabled(userId))) return false;
    const habit = await getNextDayPrioritizationHabit(userId, guildId);
    if (!habit) return false;

    const timezone = await getUserTimeZone(userId, guildId);
    const promptDateKey = getDateKeyInTimeZone(now, timezone);
    const targetDateKey = addDaysToDateKey(promptDateKey, 1);

    const existing = await dbGet<PendingPrioritization>(
      getDb(),
      'SELECT * FROM pending_prioritizations WHERE user_id = ? AND target_date_key = ?',
      [userId, targetDateKey]
    );
    if (existing?.selected_task) return true;

    const targetMidday = zonedDateTimeToUtcForDateKey(targetDateKey, 12, 0, timezone);
    const { start, end } = getDayBoundsInTimeZone(targetMidday, timezone);
    const tasks = await getUserTasks(guildId, userId, start, end).catch(error => {
      console.error('Error loading next-day tasks for prioritization:', error);
      return [];
    });

    const storedTasks = tasks.slice(0, 25).map(task => ({
      id: task.id,
      name: task.name,
      start: task.start.toISOString(),
      calendarLabel: task.calendarLabel,
    }));
    const tasksJson = JSON.stringify(storedTasks);

    let rowId: number;
    if (existing) {
      rowId = existing.id;
      await dbRun(
        getDb(),
        'UPDATE pending_prioritizations SET prompt_date_key = ?, tasks_json = ? WHERE id = ?',
        [promptDateKey, tasksJson, rowId]
      );
    } else {
      const result = await dbRun(
        getDb(),
        `INSERT INTO pending_prioritizations (user_id, guild_id, prompt_date_key, target_date_key, tasks_json)
         VALUES (?, ?, ?, ?, ?)`,
        [userId, guildId, promptDateKey, targetDateKey, tasksJson]
      );
      rowId = result.lastID;
    }

    if (storedTasks.length === 0) {
      const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`prioritize_none:${rowId}`)
          .setLabel('Confirm no tasks tomorrow')
          .setStyle(ButtonStyle.Secondary)
      );
      const { sent } = await sendNotification(client, guildId, userId, 'daily_summary', {
        content: `<@${userId}> 🗓️ **Next day prioritization** — I found no tasks scheduled for tomorrow (${targetDateKey}). Confirm there are no tasks to complete this habit.`,
        components: [row],
      });
      return sent;
    }

    const options = storedTasks.map((task, index) => ({
      label: task.name.slice(0, 100),
      description: `${formatTimeInTimeZone(task.start, timezone)} • ${task.calendarLabel}`.slice(0, 100),
      value: String(index),
    }));
    const row = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`prioritize_task:${rowId}`)
        .setPlaceholder("Choose tomorrow's most important task")
        .addOptions(options)
    );
    const { sent } = await sendNotification(client, guildId, userId, 'daily_summary', {
      content: `<@${userId}> 🗓️ **Next day prioritization** — pick the most important task for tomorrow (${targetDateKey}):`,
      components: [row],
    });
    return sent;
  } catch (error) {
    console.error('Error sending next-day prioritization prompt:', error);
    return false;
  }
}

async function completePrioritization(
  userId: string,
  row: PendingPrioritization,
  selectedTask: string
): Promise<boolean> {
  await dbRun(getDb(), 'UPDATE pending_prioritizations SET selected_task = ? WHERE id = ?', [selectedTask, row.id]);
  if (!(await isHabitSystemEnabled(userId))) return false;
  const habit = await getNextDayPrioritizationHabit(userId, row.guild_id);
  if (!habit) return false;
  await recordHabitOutcome({ habit, dateKey: row.target_date_key, onTime: null });
  return true;
}

export async function handlePrioritizationSelect(interaction: StringSelectMenuInteraction): Promise<void> {
  const rowId = Number(interaction.customId.split(':')[1]);
  const row = Number.isFinite(rowId)
    ? await dbGet<PendingPrioritization>(getDb(), 'SELECT * FROM pending_prioritizations WHERE id = ?', [rowId])
    : undefined;
  if (!row || row.user_id !== interaction.user.id) {
    await interaction.reply({ content: 'This prioritization prompt is not for you or is outdated.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (row.selected_task) {
    await interaction.reply({ content: `Already answered: **${row.selected_task}**.`, flags: MessageFlags.Ephemeral });
    return;
  }
  let tasks: Array<{ id: string; name: string }> = [];
  try {
    tasks = JSON.parse(row.tasks_json);
  } catch {
    tasks = [];
  }
  const task = tasks[Number(interaction.values[0])];
  if (!task) {
    await interaction.reply({ content: 'That task is no longer available.', flags: MessageFlags.Ephemeral });
    return;
  }
  const completed = await completePrioritization(interaction.user.id, row, task.name);
  await interaction.update({
    content: completed
      ? `✅ Top priority for ${row.target_date_key}: **${task.name}**. Next day prioritization habit completed.`
      : `Selected **${task.name}** for ${row.target_date_key}, but the habit tracker or habit is disabled.`,
    embeds: [],
    components: [],
  });
}

export async function handlePrioritizationButton(interaction: ButtonInteraction): Promise<void> {
  const rowId = Number(interaction.customId.split(':')[1]);
  const row = Number.isFinite(rowId)
    ? await dbGet<PendingPrioritization>(getDb(), 'SELECT * FROM pending_prioritizations WHERE id = ?', [rowId])
    : undefined;
  if (!row || row.user_id !== interaction.user.id) {
    await interaction.reply({ content: 'This prioritization prompt is not for you or is outdated.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (row.selected_task) {
    await interaction.reply({ content: `Already answered: **${row.selected_task}**.`, flags: MessageFlags.Ephemeral });
    return;
  }
  const completed = await completePrioritization(interaction.user.id, row, 'No tasks');
  await interaction.update({
    content: completed
      ? `✅ Confirmed no tasks for ${row.target_date_key}. Next day prioritization habit completed.`
      : `Confirmed no tasks for ${row.target_date_key}, but the habit tracker or habit is disabled.`,
    embeds: [],
    components: [],
  });
}

// ------------------------------------------------------------- environment runtime

export interface PendingEnvPhoto {
  user_id: string;
  habit_id: number;
  guild_id: string;
  date_key: string;
  deadline_at: string;
}

// Hot-path guard: messageCreate checks this Set instead of the DB for every message.
const pendingEnvUsers = new Set<string>();
const pendingExampleUsers = new Set<string>();

function findImageAttachment(message: Message) {
  return message.attachments.find(
    att => (att.contentType ?? '').startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(att.name ?? att.url)
  );
}

export async function startEnvExampleCapture(userId: string, guildId: string): Promise<void> {
  await dbRun(
    getDb(),
    `INSERT INTO pending_env_examples (user_id, guild_id, created_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET guild_id = excluded.guild_id, created_at = datetime('now')`,
    [userId, guildId]
  );
  pendingExampleUsers.add(userId);
}

async function clearEnvExampleCapture(userId: string): Promise<void> {
  pendingExampleUsers.delete(userId);
  await dbRun(getDb(), 'DELETE FROM pending_env_examples WHERE user_id = ?', [userId]);
}

/**
 * Capture an example photo from the user's next message (photo + optional
 * caption used as the judge instructions).
 */
export async function handleEnvExampleMessage(message: Message): Promise<boolean> {
  const userId = message.author.id;
  if (!pendingExampleUsers.has(userId)) return false;

  const row = await dbGet<{ guild_id: string }>(
    getDb(),
    'SELECT guild_id FROM pending_env_examples WHERE user_id = ?',
    [userId]
  );
  if (!row) {
    pendingExampleUsers.delete(userId);
    return false;
  }

  const text = message.content.trim();
  const attachment = findImageAttachment(message);
  let reply: string;

  if (!attachment && /^cancel$/i.test(text)) {
    await clearEnvExampleCapture(userId);
    reply = 'Cancelled environment example capture.';
  } else if (!attachment) {
    reply = 'Send a photo with optional instructions as the caption, or type `cancel`.';
  } else {
    await clearEnvExampleCapture(userId);
    const result = await addEnvironmentExample(userId, row.guild_id, {
      url: attachment.url,
      contentType: attachment.contentType,
      name: attachment.name,
      instructions: text || undefined,
    });
    reply = result
      ? `✅ Example photo added (${result.count} total)${text ? ` with instructions: "${text.slice(0, 120)}"` : ''}.`
      : '❌ Could not save that example photo. Make sure the environment optimization habit is enabled and try again.';
  }

  if (message.channel.isSendable()) {
    await message.reply({ content: reply, allowedMentions: { parse: [] } }).catch(() => undefined);
  }
  return true;
}

async function getPendingEnvRow(userId: string): Promise<PendingEnvPhoto | undefined> {
  return dbGet<PendingEnvPhoto>(getDb(), 'SELECT * FROM pending_env_photos WHERE user_id = ?', [userId]);
}

export async function hasPendingEnvPhoto(userId: string): Promise<boolean> {
  return pendingEnvUsers.has(userId) || Boolean(await getPendingEnvRow(userId));
}

export async function clearPendingEnvPhoto(userId: string): Promise<void> {
  pendingEnvUsers.delete(userId);
  await dbRun(getDb(), 'DELETE FROM pending_env_photos WHERE user_id = ?', [userId]);
}

async function failPendingEnvPhoto(userId: string): Promise<void> {
  const pending = await getPendingEnvRow(userId);
  if (!pending) {
    pendingEnvUsers.delete(userId);
    return;
  }
  await clearPendingEnvPhoto(userId);

  const habit = await dbGet<HabitRow>(getDb(), 'SELECT * FROM habit_definitions WHERE id = ?', [pending.habit_id]);
  if (!habit || !Number(habit.active)) return;
  if (await getTodayCompletion(habit.id, pending.date_key)) return;
  await recordHabitOutcome({ habit, dateKey: pending.date_key, onTime: false });
  console.log(`❌ Environment habit failed for ${userId} (no photo submitted in time)`);
}

/**
 * Called when a focus session starts. If the environment habit is enabled and a
 * photo is due, ask the user for one and fail the habit if none arrives in time.
 */
export async function requireEnvPhotoOnSessionStart(
  client: Client,
  guildId: string,
  userId: string
): Promise<void> {
  try {
    if (!(await isHabitSystemEnabled(userId))) return;
    const habit = await getEnvironmentHabit(userId, guildId);
    if (!habit) return;
    if (await hasPendingEnvPhoto(userId)) return;

    const config = getEnvConfig(habit);
    if (config.examples.length === 0) return;

    const timezone = await getUserTimeZone(userId, guildId);
    const todayKey = getDateKeyInTimeZone(new Date(), timezone);

    if (config.mode === 'daily' && (await getTodayCompletion(habit.id, todayKey))) return;

    const windowMinutes = envWindowMinutes(config);
    const deadline = new Date(Date.now() + windowMinutes * 60 * 1000);
    await dbRun(
      getDb(),
      `INSERT INTO pending_env_photos (user_id, habit_id, guild_id, date_key, deadline_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         habit_id = excluded.habit_id,
         guild_id = excluded.guild_id,
         date_key = excluded.date_key,
         deadline_at = excluded.deadline_at`,
      [userId, habit.id, guildId, todayKey, deadline.toISOString()]
    );
    pendingEnvUsers.add(userId);

    await sendNotification(
      client,
      guildId,
      userId,
      'session',
      `📷 Before this session, submit a photo of your optimized working environment (within ${windowMinutes} minutes) or the environment optimization habit fails today.`
    );
  } catch (error) {
    console.error('Error requiring environment photo:', error);
  }
}

async function expirePendingEnvPhotos(): Promise<void> {
  const now = new Date().toISOString();
  const expired = await dbAll<PendingEnvPhoto>(
    getDb(),
    'SELECT * FROM pending_env_photos WHERE deadline_at <= ?',
    [now]
  );
  for (const pending of expired) {
    await failPendingEnvPhoto(pending.user_id);
  }
}

/**
 * When a pending environment photo request exists, treat the next message with
 * an image attachment as the submission and judge it.
 */
export async function handleEnvPhotoMessage(message: Message): Promise<boolean> {
  const userId = message.author.id;
  if (!pendingEnvUsers.has(userId)) return false;
  if (!(await isHabitSystemEnabled(userId))) return false;

  const pending = await getPendingEnvRow(userId);
  if (!pending) {
    pendingEnvUsers.delete(userId);
    return false;
  }

  const attachment = findImageAttachment(message);
  if (!attachment) return false;

  await clearPendingEnvPhoto(message.author.id);

  const habit = await dbGet<HabitRow>(getDb(), 'SELECT * FROM habit_definitions WHERE id = ?', [pending.habit_id]);
  if (!habit) return true;

  const config = getEnvConfig(habit);
  const result = await evaluateEnvironmentPhoto({ examples: config.examples, submittedAttachment: attachment });

  let reply: string;
  if (result.imageError) {
    await recordHabitOutcome({ habit, dateKey: pending.date_key, onTime: false });
    reply = '❌ Could not read that photo, so the environment optimization habit failed for today.';
  } else if (result.optimized === true) {
    await recordHabitOutcome({ habit, dateKey: pending.date_key, onTime: true });
    reply = '✅ Environment verified — habit completed for today.';
  } else if (result.optimized === false) {
    await recordHabitOutcome({ habit, dateKey: pending.date_key, onTime: false });
    reply = '❌ The decision AI judged your environment as not optimized — habit failed for today.';
  } else {
    reply = '⚠️ Could not run the environment check right now (decision AI unavailable). No result recorded.';
  }

  if (message.channel.isSendable()) {
    await message.reply({ content: reply, allowedMentions: { parse: [] } }).catch(() => undefined);
  }
  return true;
}

// ------------------------------------------------------------- heart coherence runtime

interface ActivePlayback {
  connection: VoiceConnection;
  player: AudioPlayer;
  habitId: number;
  dateKey: string;
  guildId: string;
  userId: string;
  finished: boolean;
}

const activePlaybacks = new Map<string, ActivePlayback>(); // userId -> playback
const heartReminded = new Map<string, string>(); // `${habitId}:${dateKey}` -> dateKey

function pruneReminderKeys(currentDateKey: string): void {
  if (heartReminded.size <= 500) return;
  for (const [key, dateKey] of heartReminded) {
    if (dateKey < currentDateKey) heartReminded.delete(key);
  }
}

async function completeHeartHabit(habitId: number, onTime: boolean | null): Promise<void> {
  const habit = await dbGet<HabitRow>(getDb(), 'SELECT * FROM habit_definitions WHERE id = ?', [habitId]);
  if (!habit) return;
  const timezone = await getUserTimeZone(habit.user_id, habit.guild_id);
  const dateKey = getDateKeyInTimeZone(new Date(), timezone);
  await recordHabitOutcome({ habit, dateKey, onTime });
}

function stopPlayback(userId: string, markDone: boolean): void {
  const playback = activePlaybacks.get(userId);
  if (!playback) return;
  activePlaybacks.delete(userId);
  try {
    playback.player.stop();
    playback.connection.destroy();
  } catch (error) {
    console.error('Error stopping heart coherence playback:', error);
  }
  if (markDone && !playback.finished) {
    playback.finished = true;
    void completeHeartHabit(playback.habitId, null);
  }
}

/**
 * Called from voiceStateUpdate when a user joins a voice channel.
 * Returns true when the join was handled by the heart coherence habit.
 */
export async function handleVoiceJoinForHeartCoherence(
  client: Client,
  guildId: string,
  userId: string,
  channelId: string
): Promise<boolean> {
  try {
    if (!(await isHabitSystemEnabled(userId))) return false;
    const habit = await getHeartCoherenceHabit(userId, guildId);
    if (!habit) return false;
    const config = parseHabitConfig(habit) as HeartCoherenceConfig;
    if (!config.voiceChannelId || config.voiceChannelId !== channelId) return false;

    const timezone = await getUserTimeZone(userId, guildId);
    const now = new Date();
    const todayKey = getDateKeyInTimeZone(now, timezone);
    if (await getTodayCompletion(habit.id, todayKey)) return true;

    const joinMinutes = habit.completion_time_minutes;
    const nowMinutes = getMinutesOfDayInTimeZone(now, timezone);
    if (joinMinutes !== null && joinMinutes !== undefined && nowMinutes < Number(joinMinutes) - 1) {
      return true; // too early for today's session
    }
    if (joinMinutes !== null && joinMinutes !== undefined && nowMinutes > Number(joinMinutes) + heartWindowMinutes(config)) {
      return true; // today's window already closed
    }

    const onTime = joinMinutes === null || joinMinutes === undefined || nowMinutes <= Number(joinMinutes) + 5;

    if (config.playMp3 === false) {
      await recordHabitOutcome({ habit, dateKey: todayKey, onTime });
      return true;
    }

    if (!fs.existsSync(HEART_COHERENCE_MP3)) {
      console.warn(`Heart coherence mp3 missing at ${HEART_COHERENCE_MP3}; completing habit without audio.`);
      await recordHabitOutcome({ habit, dateKey: todayKey, onTime });
      return true;
    }

    const guild = client.guilds.cache.get(guildId);
    const channel = guild?.channels.cache.get(channelId) as VoiceChannel | undefined;
    if (!guild || !channel) return false;

    await playHeartCoherence(guild, channel, habit, todayKey, onTime);
    return true;
  } catch (error) {
    console.error('Error handling heart coherence voice join:', error);
    return false;
  }
}

async function playHeartCoherence(
  guild: Guild,
  channel: VoiceChannel,
  habit: HabitRow,
  dateKey: string,
  onTime: boolean
): Promise<void> {
  const userId = habit.user_id;
  stopPlayback(userId, false);

  const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
  if (me && channel.permissionsFor(me) && !channel.permissionsFor(me)!.has(['Connect', 'Speak'])) {
    console.warn(`Missing Connect/Speak permission for heart coherence in ${channel.id}`);
    await sendNotification(
      guild.client,
      guild.id,
      userId,
      'session',
      `❌ I cannot play the heart coherence mp3 in <#${channel.id}> — I need Connect and Speak permissions there.`
    ).catch(() => undefined);
    return;
  }

  const connection = joinVoiceChannel({
    channelId: channel.id,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator,
  });
  const player = createAudioPlayer();

  let resource;
  try {
    resource = createAudioResource(HEART_COHERENCE_MP3);
  } catch (error) {
    console.error('Could not load heart coherence mp3:', error);
    connection.destroy();
    await recordHabitOutcome({ habit, dateKey, onTime });
    return;
  }

  const playback: ActivePlayback = {
    connection,
    player,
    habitId: habit.id,
    dateKey,
    guildId: guild.id,
    userId,
    finished: false,
  };
  activePlaybacks.set(userId, playback);

  const finish = (reason: string) => {
    if (playback.finished) return;
    playback.finished = true;
    activePlaybacks.delete(userId);
    console.log(`🎵 Heart coherence playback finished for ${userId} (${reason})`);
    try {
      connection.destroy();
    } catch {
      // Already destroyed.
    }
    void recordHabitOutcome({ habit, dateKey, onTime });
  };

  connection.on('error', error => {
    console.error('Heart coherence voice connection error:', error);
  });
  player.on('error', error => {
    console.error('Heart coherence playback error:', error);
    finish('player error');
  });
  player.on(AudioPlayerStatus.Idle, () => finish('mp3 ended'));
  connection.on(VoiceConnectionStatus.Disconnected, () => {
    if (activePlaybacks.get(userId) === playback) stopPlayback(userId, true);
  });

  try {
    await entersState(connection, VoiceConnectionStatus.Ready, 15_000);
  } catch (error) {
    if (activePlaybacks.get(userId) !== playback) {
      return; // User left while the bot was connecting.
    }
    console.error('Heart coherence voice connection did not become ready:', error);
    activePlaybacks.delete(userId);
    try {
      connection.destroy();
    } catch {
      // Already destroyed.
    }
    await sendNotification(
      guild.client,
      guild.id,
      userId,
      'session',
      '❌ Could not connect to the voice channel to play the heart coherence mp3.'
    ).catch(() => undefined);
    return;
  }

  // User may have left while the bot was connecting.
  if (activePlaybacks.get(userId) !== playback) {
    try {
      connection.destroy();
    } catch {
      // Already destroyed.
    }
    return;
  }

  connection.subscribe(player);
  player.play(resource);
  console.log(`🎵 Heart coherence playback started for ${userId} in channel ${channel.id}`);

  await sendNotification(
    guild.client,
    guild.id,
    userId,
    'session',
    '🎵 Heart coherence started in your voice channel. Leaving the channel or letting the mp3 finish marks the habit done.'
  ).catch(() => undefined);
}

/**
 * Called from voiceStateUpdate when a user leaves a voice channel.
 */
export function handleVoiceLeaveForHeartCoherence(userId: string, channelId: string | null): void {
  const playback = activePlaybacks.get(userId);
  if (!playback) return;
  if (channelId === playback.connection.joinConfig.channelId) {
    stopPlayback(userId, true);
  }
}

// ---------------------------------------------------------------------- scheduler

export function startPrebuiltHabitScheduler(client: Client): void {
  dbAll<{ user_id: string }>(getDb(), 'SELECT user_id FROM pending_env_photos')
    .then(rows => {
      for (const row of rows) pendingEnvUsers.add(row.user_id);
    })
    .catch(error => console.error('Error loading pending environment photos:', error));
  dbAll<{ user_id: string }>(getDb(), 'SELECT user_id FROM pending_env_examples')
    .then(rows => {
      for (const row of rows) pendingExampleUsers.add(row.user_id);
    })
    .catch(error => console.error('Error loading pending environment examples:', error));

  const runCheck = () => {
    checkHeartCoherenceReminders(client)
      .catch(error => console.error('Error checking heart coherence reminders:', error))
      .finally(() =>
        expirePendingEnvPhotos().catch(error => console.error('Error expiring environment photo requests:', error))
      );
  };
  const initial = setTimeout(runCheck, 10_000);
  if (typeof initial.unref === 'function') initial.unref();
  const interval = setInterval(runCheck, 60 * 1000);
  if (typeof interval.unref === 'function') interval.unref();
  console.log('✅ Prebuilt habit scheduler started');
}

let heartCheckRunning = false;

async function checkHeartCoherenceReminders(client: Client): Promise<void> {
  if (heartCheckRunning) return;
  heartCheckRunning = true;
  try {
    const habits = await dbAll<HabitRow>(
      getDb(),
      `SELECT hd.* FROM habit_definitions hd
       JOIN user_feature_flags ff
         ON ff.user_id = hd.user_id AND ff.feature = 'habitTrackingEnabled' AND ff.enabled = 1
       WHERE hd.active = 1 AND hd.kind = ?`,
      [HEART_COHERENCE_KIND]
    );

    for (const habit of habits) {
      try {
        const config = parseHabitConfig(habit) as HeartCoherenceConfig;
        const joinMinutes = habit.completion_time_minutes;
        if (!config.voiceChannelId || joinMinutes === null || joinMinutes === undefined) continue;

        const timezone = await getUserTimeZone(habit.user_id, habit.guild_id);
        const now = new Date();
        const nowMinutes = getMinutesOfDayInTimeZone(now, timezone);
        if (nowMinutes < Number(joinMinutes)) continue;
        if (nowMinutes > Number(joinMinutes) + heartWindowMinutes(config)) continue;

        const dateKey = getDateKeyInTimeZone(now, timezone);
        pruneReminderKeys(dateKey);
        const key = `${habit.id}:${dateKey}`;
        if (heartReminded.has(key)) continue;
        if (await getTodayCompletion(habit.id, dateKey)) continue;
        if (activePlaybacks.has(habit.user_id)) continue;

        const guild = client.guilds.cache.get(habit.guild_id);
        const member =
          guild?.members.cache.get(habit.user_id) ??
          (await guild?.members.fetch(habit.user_id).catch(() => null));
        if (member?.voice.channelId === config.voiceChannelId) continue;

        heartReminded.set(key, dateKey);
        await sendNotification(
          client,
          habit.guild_id,
          habit.user_id,
          'session',
          `🫀 Time for heart coherence! Join <#${config.voiceChannelId}> to start the session.`
        );
      } catch (error) {
        console.error(`Error checking heart coherence habit ${habit.id}:`, error);
      }
    }
  } finally {
    heartCheckRunning = false;
  }
}

export function describeHeartCoherence(habit: HabitRow): string {
  const config = parseHabitConfig(habit) as HeartCoherenceConfig;
  const time = habit.completion_time_minutes !== null && habit.completion_time_minutes !== undefined
    ? formatMinutesAsHHMM(Number(habit.completion_time_minutes))
    : 'not set';
  return `Join time: ${time} • Channel: ${config.voiceChannelId ? `<#${config.voiceChannelId}>` : 'not set'} • MP3: ${config.playMp3 === false ? 'off' : 'on'} • Window: ${heartWindowMinutes(config)}m`;
}
