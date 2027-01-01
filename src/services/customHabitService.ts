import { Attachment, Client } from 'discord.js';
import { getDb } from '../database/db';
import { dbAll, dbGet, dbRun } from '../database/helpers';
import {
  addDaysToDateKey,
  getDateKeyInTimeZone,
  getMinutesOfDayInTimeZone,
  getUserTimeZone,
} from '../utils/timezone';
import { evaluateCustomHabitCompletion } from './habitDecisionService';
import { isFeatureEnabled, setFeatureEnabled } from '../utils/featureFlags';

let habitSchedulerRunning = false;

export interface HabitRow {
  id: number;
  user_id: string;
  guild_id: string;
  name: string;
  description?: string | null;
  completion_time_minutes?: number | null;
  current_streak: number;
  consecutive_misses: number;
  start_date: string;
  last_streak_date?: string | null;
  active: number;
  kind?: string | null;
  config?: string | null;
}

export function formatMinutesAsHHMM(totalMinutes: number): string {
  const normalized = ((Math.floor(totalMinutes) % 1440) + 1440) % 1440;
  const hour = Math.floor(normalized / 60);
  const minute = normalized % 60;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function parseHHMMToMinutes(value: string): number | null {
  const match = value.trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (!match) return null;
  return parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
}

export async function isHabitSystemEnabled(userId: string, _guildId?: string): Promise<boolean> {
  return isFeatureEnabled(userId, 'habitTrackingEnabled');
}

export async function setHabitSystemEnabled(
  userId: string,
  guildId: string,
  enabled: boolean
): Promise<void> {
  const db = getDb();
  await setFeatureEnabled(userId, 'habitTrackingEnabled', enabled);

  if (enabled) {
    // Do not penalize days while the system was disabled.
    const timezone = await getUserTimeZone(userId, guildId);
    const todayKey = getDateKeyInTimeZone(new Date(), timezone);
    await dbRun(
      db,
      `UPDATE habit_definitions
       SET last_streak_date = ?
       WHERE user_id = ? AND guild_id = ? AND active = 1`,
      [todayKey, userId, guildId]
    );
  }
}

export function applyFailure(streak: number, consecutiveMisses: number): { streak: number; misses: number } {
  const currentMisses = Number(consecutiveMisses) || 0;
  if (currentMisses >= 1) {
    // Second failure in a row sets the streak to zero.
    return { streak: 0, misses: currentMisses + 1 };
  }
  // First failure removes 1 from the streak.
  return { streak: Math.max(0, Number(streak) - 1), misses: 1 };
}

async function persistStreak(habit: HabitRow): Promise<void> {
  await dbRun(
    getDb(),
    `UPDATE habit_definitions
     SET current_streak = ?, consecutive_misses = ?, last_streak_date = ?, updated_at = datetime('now')
     WHERE id = ?`,
    [habit.current_streak, habit.consecutive_misses, habit.last_streak_date ?? null, habit.id]
  );
}

/**
 * Process all fully elapsed local days since the habit's last processed date.
 * Missing a day once subtracts 1 from the streak; missing a second consecutive
 * day sets the streak to 0.
 */
async function advanceHabitToDate(habit: HabitRow, todayKey: string): Promise<void> {
  const db = getDb();
  const yesterdayKey = addDaysToDateKey(todayKey, -1);

  let cursor = habit.last_streak_date
    ? addDaysToDateKey(habit.last_streak_date, 1)
    : habit.start_date;
  if (cursor > yesterdayKey) return;

  let guard = 0;
  let changed = false;

  while (cursor <= yesterdayKey && guard < 366) {
    guard++;
    const completion = await dbGet<{ on_time?: number | null }>(
      db,
      'SELECT on_time FROM habit_completions WHERE habit_id = ? AND date_key = ?',
      [habit.id, cursor]
    );

    if (completion) {
      if (completion.on_time !== null && completion.on_time !== undefined && Number(completion.on_time) === 0) {
        const next = applyFailure(habit.current_streak, habit.consecutive_misses);
        habit.current_streak = next.streak;
        habit.consecutive_misses = next.misses;
      } else {
        habit.current_streak = (Number(habit.current_streak) || 0) + 1;
        habit.consecutive_misses = 0;
      }
    } else {
      const next = applyFailure(habit.current_streak, habit.consecutive_misses);
      habit.current_streak = next.streak;
      habit.consecutive_misses = next.misses;
    }

    habit.last_streak_date = cursor;
    changed = true;
    cursor = addDaysToDateKey(cursor, 1);
  }

  if (changed) await persistStreak(habit);
}

export async function addHabit(params: {
  userId: string;
  guildId: string;
  name: string;
  description?: string | null;
  completionTimeMinutes?: number | null;
}): Promise<number> {
  const timezone = await getUserTimeZone(params.userId, params.guildId);
  const startDate = getDateKeyInTimeZone(new Date(), timezone);
  const result = await dbRun(
    getDb(),
    `INSERT INTO habit_definitions
     (user_id, guild_id, name, description, completion_time_minutes, current_streak, consecutive_misses, start_date, active)
     VALUES (?, ?, ?, ?, ?, 0, 0, ?, 1)`,
    [
      params.userId,
      params.guildId,
      params.name,
      params.description ?? null,
      params.completionTimeMinutes ?? null,
      startDate,
    ]
  );
  return result.lastID;
}

export async function getActiveHabits(userId: string, guildId: string): Promise<HabitRow[]> {
  return dbAll<HabitRow>(
    getDb(),
    `SELECT * FROM habit_definitions
     WHERE user_id = ? AND guild_id = ? AND active = 1
     ORDER BY completion_time_minutes IS NULL, completion_time_minutes ASC, id ASC`,
    [userId, guildId]
  );
}

export async function findActiveHabit(
  userId: string,
  guildId: string,
  lookup: { id?: number | null; name?: string | null }
): Promise<HabitRow | undefined> {
  const db = getDb();
  if (typeof lookup.id === 'number' && Number.isFinite(lookup.id)) {
    const byId = await dbGet<HabitRow>(
      db,
      'SELECT * FROM habit_definitions WHERE id = ? AND user_id = ? AND guild_id = ? AND active = 1',
      [Math.floor(lookup.id), userId, guildId]
    );
    if (byId) return byId;
  }
  if (typeof lookup.name === 'string' && lookup.name.trim()) {
    return dbGet<HabitRow>(
      db,
      'SELECT * FROM habit_definitions WHERE user_id = ? AND guild_id = ? AND active = 1 AND lower(name) = lower(?) LIMIT 1',
      [userId, guildId, lookup.name.trim()]
    );
  }
  return undefined;
}

export async function updateHabit(
  habit: HabitRow,
  changes: { name?: string; description?: string | null; completionTimeMinutes?: number | null }
): Promise<void> {
  await dbRun(
    getDb(),
    `UPDATE habit_definitions
     SET name = ?, description = ?, completion_time_minutes = ?, updated_at = datetime('now')
     WHERE id = ?`,
    [
      changes.name ?? habit.name,
      changes.description !== undefined ? changes.description : habit.description ?? null,
      changes.completionTimeMinutes !== undefined
        ? changes.completionTimeMinutes
        : habit.completion_time_minutes ?? null,
      habit.id,
    ]
  );
}

export async function removeHabit(userId: string, guildId: string, habitId: number): Promise<boolean> {
  const result = await dbRun(
    getDb(),
    'UPDATE habit_definitions SET active = 0, updated_at = datetime(\'now\') WHERE id = ? AND user_id = ? AND guild_id = ? AND active = 1',
    [habitId, userId, guildId]
  );
  return result.changes > 0;
}

export interface CompleteHabitResult {
  ok: boolean;
  message: string;
  onTime?: boolean | null;
  proofValid?: boolean | null;
  streak?: number;
  misses?: number;
}

export async function completeHabit(params: {
  userId: string;
  guildId: string;
  habitId: number;
  attachment?: Attachment | null;
}): Promise<CompleteHabitResult> {
  const db = getDb();
  const { userId, guildId, habitId, attachment } = params;

  if (!(await isHabitSystemEnabled(userId, guildId))) {
    return { ok: false, message: 'The custom habit system is disabled. Enable the **Habit tracker** flag in `/settings`.' };
  }

  const habit = await dbGet<HabitRow>(
    db,
    'SELECT * FROM habit_definitions WHERE id = ? AND user_id = ? AND guild_id = ? AND active = 1',
    [habitId, userId, guildId]
  );
  if (!habit) return { ok: false, message: `Habit #${habitId} was not found.` };
  if (habit.kind && habit.kind !== 'custom') {
    return { ok: false, message: `Habit "${habit.name}" is a prebuilt habit and is tracked automatically.` };
  }

  const timezone = await getUserTimeZone(userId, guildId);
  const now = new Date();
  const todayKey = getDateKeyInTimeZone(now, timezone);

  const existing = await dbGet<{ id: number }>(
    db,
    'SELECT id FROM habit_completions WHERE habit_id = ? AND date_key = ?',
    [habitId, todayKey]
  );
  if (existing) return { ok: false, message: `Habit "${habit.name}" is already completed for today.` };

  await advanceHabitToDate(habit, todayKey);

  const actualMinutes = getMinutesOfDayInTimeZone(now, timezone);
  const scheduledMinutes = habit.completion_time_minutes;
  const decision = await evaluateCustomHabitCompletion({
    habitName: habit.name,
    description: habit.description,
    attachment: attachment ?? null,
  });

  if (decision.imageError) {
    return { ok: false, message: 'Could not read the proof image. Try uploading it again.' };
  }
  if (attachment && decision.proofValid === false) {
    return {
      ok: false,
      message: 'The decision model could not verify that image as proof of completing this habit.',
    };
  }

  // The 5-minute grace window is deterministic; the decision model only checks proof images.
  const onTime: boolean | null =
    scheduledMinutes !== null && scheduledMinutes !== undefined
      ? actualMinutes <= Number(scheduledMinutes) + 5
      : null;

  await dbRun(
    db,
    `INSERT INTO habit_completions
     (habit_id, user_id, guild_id, date_key, completed_at, on_time, proof_verified, proof_image_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      habit.id,
      userId,
      guildId,
      todayKey,
      now.toISOString(),
      onTime === null ? null : onTime ? 1 : 0,
      decision.proofValid === null ? null : decision.proofValid ? 1 : 0,
      attachment?.url ?? null,
    ]
  );

  let lateNote = '';
  if (onTime === false) {
    const previousStreak = Number(habit.current_streak) || 0;
    const next = applyFailure(previousStreak, Number(habit.consecutive_misses) || 0);
    habit.current_streak = next.streak;
    habit.consecutive_misses = next.misses;
    if (next.misses >= 2) {
      lateNote = ' Marked late; this was a second consecutive miss, so the streak was set to 0.';
    } else if (previousStreak > 0) {
      lateNote = ' Marked late (after the 5-minute grace window), so 1 was removed from the streak.';
    } else {
      lateNote = ' Marked late (after the 5-minute grace window); streak remains 0.';
    }
  } else {
    habit.current_streak = (Number(habit.current_streak) || 0) + 1;
    habit.consecutive_misses = 0;
  }
  habit.last_streak_date = todayKey;
  await persistStreak(habit);

  let message = `Completed habit "${habit.name}". Streak: ${habit.current_streak}.`;
  if (onTime === true) message += ' Marked on time.';
  message += lateNote;

  return {
    ok: true,
    message,
    onTime,
    proofValid: decision.proofValid,
    streak: habit.current_streak,
    misses: habit.consecutive_misses,
  };
}

export async function getTodayCompletion(
  habitId: number,
  dateKey: string
): Promise<{ completed_at: string; on_time?: number | null; proof_verified?: number | null } | undefined> {
  return dbGet(
    getDb(),
    'SELECT completed_at, on_time, proof_verified FROM habit_completions WHERE habit_id = ? AND date_key = ?',
    [habitId, dateKey]
  );
}

export async function getHabitByKind(
  userId: string,
  guildId: string,
  kind: string
): Promise<HabitRow | undefined> {
  return dbGet<HabitRow>(
    getDb(),
    'SELECT * FROM habit_definitions WHERE user_id = ? AND guild_id = ? AND kind = ? AND active = 1 LIMIT 1',
    [userId, guildId, kind]
  );
}

export async function ensurePrebuiltHabit(params: {
  userId: string;
  guildId: string;
  kind: string;
  name: string;
  description: string;
  completionTimeMinutes?: number | null;
  config: Record<string, any>;
  startDate?: string;
}): Promise<number> {
  const db = getDb();
  const existing = await dbGet<HabitRow>(
    db,
    'SELECT * FROM habit_definitions WHERE user_id = ? AND guild_id = ? AND kind = ? LIMIT 1',
    [params.userId, params.guildId, params.kind]
  );
  const configJson = JSON.stringify(params.config);
  const timezone = await getUserTimeZone(params.userId, params.guildId);
  const startDate = params.startDate ?? getDateKeyInTimeZone(new Date(), timezone);
  if (existing) {
    if (!Number(existing.active)) {
      await dbRun(
        db,
        `UPDATE habit_definitions
         SET name = ?, description = ?, completion_time_minutes = ?, config = ?, active = 1,
             start_date = ?, last_streak_date = ?, updated_at = datetime('now')
         WHERE id = ?`,
        [
          params.name,
          params.description,
          params.completionTimeMinutes ?? existing.completion_time_minutes ?? null,
          configJson,
          startDate,
          addDaysToDateKey(startDate, -1),
          existing.id,
        ]
      );
    } else {
      await dbRun(
        db,
        `UPDATE habit_definitions
         SET name = ?, description = ?, completion_time_minutes = ?, config = ?, active = 1, updated_at = datetime('now')
         WHERE id = ?`,
        [
          params.name,
          params.description,
          params.completionTimeMinutes ?? existing.completion_time_minutes ?? null,
          configJson,
          existing.id,
        ]
      );
    }
    return existing.id;
  }
  const result = await dbRun(
    db,
    `INSERT INTO habit_definitions
     (user_id, guild_id, name, description, completion_time_minutes, current_streak, consecutive_misses, start_date, active, kind, config)
     VALUES (?, ?, ?, ?, ?, 0, 0, ?, 1, ?, ?)`,
    [
      params.userId,
      params.guildId,
      params.name,
      params.description,
      params.completionTimeMinutes ?? null,
      startDate,
      params.kind,
      configJson,
    ]
  );
  return result.lastID;
}

export async function updateHabitConfig(habit: HabitRow, config: Record<string, any>): Promise<void> {
  await dbRun(
    getDb(),
    "UPDATE habit_definitions SET config = ?, updated_at = datetime('now') WHERE id = ?",
    [JSON.stringify(config), habit.id]
  );
}

export function parseHabitConfig(habit: HabitRow): Record<string, any> {
  if (!habit.config) return {};
  try {
    const parsed = JSON.parse(habit.config);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Record a completion/failure for a prebuilt habit without proof checking.
 * Mirrors the streak rules used by completeHabit.
 */
export async function recordHabitOutcome(params: {
  habit: HabitRow;
  dateKey: string;
  onTime: boolean | null;
}): Promise<{ streak: number; misses: number; alreadyRecorded: boolean }> {
  const db = getDb();
  const { habit, dateKey, onTime } = params;

  const existing = await getTodayCompletion(habit.id, dateKey);
  if (existing) {
    return {
      streak: Number(habit.current_streak) || 0,
      misses: Number(habit.consecutive_misses) || 0,
      alreadyRecorded: true,
    };
  }

  await advanceHabitToDate(habit, dateKey);

  await dbRun(
    db,
    `INSERT INTO habit_completions
     (habit_id, user_id, guild_id, date_key, completed_at, on_time, proof_verified, proof_image_url)
     VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`,
    [habit.id, habit.user_id, habit.guild_id, dateKey, new Date().toISOString(), onTime === null ? null : onTime ? 1 : 0]
  );

  if (onTime === false) {
    const next = applyFailure(Number(habit.current_streak) || 0, Number(habit.consecutive_misses) || 0);
    habit.current_streak = next.streak;
    habit.consecutive_misses = next.misses;
  } else {
    habit.current_streak = (Number(habit.current_streak) || 0) + 1;
    habit.consecutive_misses = 0;
  }
  habit.last_streak_date = dateKey;
  await persistStreak(habit);

  return { streak: habit.current_streak, misses: habit.consecutive_misses, alreadyRecorded: false };
}

export function startHabitScheduler(client: Client): void {
  const runCheck = () => {
    checkHabitMissedDays().catch(error => {
      console.error('Error in custom habit scheduler:', error);
    });
  };
  const initial = setTimeout(runCheck, 5_000);
  if (typeof initial.unref === 'function') initial.unref();
  const interval = setInterval(runCheck, 60 * 1000);
  if (typeof interval.unref === 'function') interval.unref();
  console.log('✅ Custom habit scheduler started');
}

async function checkHabitMissedDays(): Promise<void> {
  if (habitSchedulerRunning) return;
  habitSchedulerRunning = true;

  try {
    const db = getDb();
    const habits = await dbAll<HabitRow>(
      db,
      `SELECT hd.* FROM habit_definitions hd
       JOIN user_feature_flags ff
         ON ff.user_id = hd.user_id AND ff.feature = 'habitTrackingEnabled' AND ff.enabled = 1
       WHERE hd.active = 1`
    );

    const dateCache = new Map<string, string>();
    for (const habit of habits) {
      try {
        const cacheKey = `${habit.user_id}:${habit.guild_id}`;
        let todayKey = dateCache.get(cacheKey);
        if (!todayKey) {
          const timezone = await getUserTimeZone(habit.user_id, habit.guild_id);
          todayKey = getDateKeyInTimeZone(new Date(), timezone);
          dateCache.set(cacheKey, todayKey);
        }
        await advanceHabitToDate(habit, todayKey);
      } catch (error) {
        console.error(`Error updating habit ${habit.id}:`, error);
      }
    }
  } catch (error) {
    console.error('Error in custom habit scheduler:', error);
  } finally {
    habitSchedulerRunning = false;
  }
}
