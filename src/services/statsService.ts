import { getDb } from '../database/db';
import { dbAll, dbGet } from '../database/helpers';
import { getSessionPolicy } from '../utils/config';
import { isLateForEvent } from '../utils/lateDetection';
import { getUserTasks } from './taskService';
import {
  addDaysToDateKey,
  getDateKeyInTimeZone,
  getTimeZoneParts,
  getUserTimeZone,
  zonedDateTimeToUtcForDateKey,
} from '../utils/timezone';

export interface ValidSessionRow {
  id: number;
  user_id: string;
  user_name?: string;
  join_time: string;
  leave_time: string;
  duration_minutes: number;
  completion_type?: string;
  completed?: number;
  task_id?: string;
  task_name?: string;
  task_start_time?: string;
}

export interface BreakRow {
  id?: number;
  user_id: string;
  break_duration_minutes: number;
  break_type?: string;
  start_time: string;
  end_time?: string;
}

export interface DailyEntry {
  dateKey: string;
  minutes: number;
  sessions: number;
}

export interface UserStatsData {
  timezone: string;
  sessions: ValidSessionRow[];
  recentSessions: ValidSessionRow[];
  totalMinutes: number;
  sessionCount: number;
  avgMinutes: number;
  stdDevMinutes: number;
  longestMinutes: number;
  shortestMinutes: number;
  completionCounts: {
    finished: number;
    stopped: number;
    timeout: number;
    break: number;
    other: number;
  };
  completionRate: number;
  breakCount: number;
  totalBreakMinutes: number;
  avgBreakMinutes: number;
  bestDay: { dateKey: string; minutes: number } | null;
  activeDays: number;
  dailySeries: DailyEntry[]; // last 14 local days, oldest -> newest
  last7Minutes: number;
  prev7Minutes: number;
  weekdayTotals: number[]; // Sunday (0) .. Saturday (6), minutes
  weekdayCounts: number[];
  peakPeriod: { label: string; minutes: number };
  topTasks: Array<{ name: string; minutes: number; sessions: number }>;
  avgMinutesPerActiveDay: number;
  avgSessionsPerActiveDay: number;
  avgSessionsPerDay30: number;
  accountabilityAlertsTotal: number;
  accountabilityAlertsPerActiveDay: number;
  policy: { minMinutes: number; maxMinutes: number };
}

export interface GlobalDailyEntry {
  dateKey: string;
  totalMinutes: number;
  sessions: number;
  avgSessionMinutes: number;
  stdDevMinutes: number;
  activeUsers: number;
}

export interface GlobalDailyStatsData {
  days: number;
  totalSessions: number;
  totalMinutes: number;
  uniqueUsers: number;
  activeDays: number;
  avgSessionMinutes: number;
  stdDevSessionMinutes: number;
  dailyAvgFocus: number;
  dailyStdFocus: number;
  dailyAvgSessions: number;
  dailyStdSessions: number;
  dailyAvgActiveUsers: number;
  dailyStdActiveUsers: number;
  completionRate: number;
  entries: GlobalDailyEntry[];
  recentDailySeries: GlobalDailyEntry[]; // continuous last 14 UTC days, oldest -> newest
}

export interface WeeklyOverallEntry {
  weekStartKey: string;
  totalMinutes: number;
  sessionCount: number;
  avgSessionMinutes: number;
  stdDevMinutes: number;
}

export interface OverallWeeklyData {
  timezone: string;
  weeks: WeeklyOverallEntry[];
  allWeekCount: number;
}

export interface HeatmapDay {
  dateKey: string;
  rate: number | null; // 0..1, null = no scheduled tasks / future day
  tasks: number;
  score: number;
  future: boolean;
}

export interface CompletionHeatmapData {
  timezone: string;
  weeks: number;
  days: HeatmapDay[]; // length weeks * 7, Monday first
  totalTasks: number;
  averageRate: number | null;
  source: 'calendar' | 'sessions' | 'none';
}

export function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

export function standardDeviation(values: number[], sample: boolean = true): number {
  if (values.length <= 1) return 0;
  const avg = mean(values);
  const sumSq = values.reduce((sum, v) => sum + (v - avg) ** 2, 0);
  const divisor = sample ? values.length - 1 : values.length;
  return Math.sqrt(sumSq / divisor);
}

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function weekdayShort(index: number): string {
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][index] || '?';
}

export function averageAlertsPerActiveDay(totalAlerts: number, activeDays: number): number {
  return activeDays > 0 ? totalAlerts / activeDays : 0;
}

async function getValidSessionsForUser(userId: string): Promise<ValidSessionRow[]> {
  const policy = getSessionPolicy();
  return dbAll<ValidSessionRow>(
    getDb(),
    `SELECT * FROM sessions
     WHERE user_id = ?
       AND leave_time IS NOT NULL
       AND duration_minutes IS NOT NULL
       AND duration_minutes >= ?
       AND duration_minutes <= ?
     ORDER BY join_time ASC`,
    [userId, policy.minMinutes, policy.maxMinutes]
  );
}

export async function getUserStatsData(userId: string, guildId?: string): Promise<UserStatsData> {
  const policy = getSessionPolicy();
  const timezone = await getUserTimeZone(userId, guildId);
  const sessions = await getValidSessionsForUser(userId);
  const breaks = await dbAll<BreakRow>(
    getDb(),
    'SELECT * FROM breaks WHERE user_id = ?',
    [userId]
  );

  const durations = sessions.map(s => s.duration_minutes || 0);
  const totalMinutes = durations.reduce((a, b) => a + b, 0);
  const now = new Date();
  const todayKey = getDateKeyInTimeZone(now, timezone);

  const completionCounts = { finished: 0, stopped: 0, timeout: 0, break: 0, other: 0 };
  const dailyMap = new Map<string, { minutes: number; sessions: number }>();
  const weekdayTotals = [0, 0, 0, 0, 0, 0, 0];
  const weekdayCounts = [0, 0, 0, 0, 0, 0, 0];
  const periods = [
    { label: '🌅 Morning (5am–12pm)', minutes: 0 },
    { label: '☀️ Afternoon (12pm–5pm)', minutes: 0 },
    { label: '🌆 Evening (5pm–10pm)', minutes: 0 },
    { label: '🌙 Night (10pm–5am)', minutes: 0 },
  ];
  const taskMap = new Map<string, { minutes: number; sessions: number }>();

  for (const session of sessions) {
    const join = new Date(session.join_time);
    const duration = session.duration_minutes || 0;
    const key = getDateKeyInTimeZone(join, timezone);
    const parts = getTimeZoneParts(join, timezone);

    const day = dailyMap.get(key) || { minutes: 0, sessions: 0 };
    day.minutes += duration;
    day.sessions += 1;
    dailyMap.set(key, day);

    weekdayTotals[parts.weekday] += duration;
    weekdayCounts[parts.weekday] += 1;

    if (parts.hour >= 5 && parts.hour < 12) periods[0].minutes += duration;
    else if (parts.hour >= 12 && parts.hour < 17) periods[1].minutes += duration;
    else if (parts.hour >= 17 && parts.hour < 22) periods[2].minutes += duration;
    else periods[3].minutes += duration;

    const type = session.completion_type || 'other';
    if (type === 'finished') completionCounts.finished++;
    else if (type === 'stopped') completionCounts.stopped++;
    else if (type === 'timeout') completionCounts.timeout++;
    else if (type === 'break') completionCounts.break++;
    else completionCounts.other++;

    const taskName = (session.task_name || 'General focus').trim() || 'General focus';
    const task = taskMap.get(taskName) || { minutes: 0, sessions: 0 };
    task.minutes += duration;
    task.sessions += 1;
    taskMap.set(taskName, task);
  }

  let bestDay: { dateKey: string; minutes: number } | null = null;
  for (const [dateKey, value] of dailyMap.entries()) {
    if (!bestDay || value.minutes > bestDay.minutes) {
      bestDay = { dateKey, minutes: value.minutes };
    }
  }

  const dailySeries: DailyEntry[] = [];
  for (let i = 13; i >= 0; i--) {
    const key = addDaysToDateKey(todayKey, -i);
    const value = dailyMap.get(key);
    dailySeries.push({
      dateKey: key,
      minutes: value?.minutes || 0,
      sessions: value?.sessions || 0,
    });
  }

  const windowSum = (keys: string[]) =>
    keys.reduce((sum, key) => sum + (dailyMap.get(key)?.minutes || 0), 0);

  const last7Keys = Array.from({ length: 7 }, (_, i) => addDaysToDateKey(todayKey, -i));
  const prev7Keys = Array.from({ length: 7 }, (_, i) => addDaysToDateKey(todayKey, -7 - i));
  const last7Minutes = windowSum(last7Keys);
  const prev7Minutes = windowSum(prev7Keys);

  const last30StartKey = addDaysToDateKey(todayKey, -29);
  const sessionsLast30 = sessions.filter(
    s => getDateKeyInTimeZone(new Date(s.join_time), timezone) >= last30StartKey
  ).length;

  const peakPeriod = periods.reduce((a, b) => (b.minutes > a.minutes ? b : a), periods[0]);
  const topTasks = Array.from(taskMap.entries())
    .map(([name, value]) => ({ name, minutes: value.minutes, sessions: value.sessions }))
    .sort((a, b) => b.minutes - a.minutes)
    .slice(0, 5);

  const breakCount = breaks.length;
  const totalBreakMinutes = breaks.reduce((sum, b) => sum + (b.break_duration_minutes || 0), 0);
  const activeDays = dailyMap.size;
  const completedSessions = completionCounts.finished;
  const alertRow = await dbGet<{ count: number }>(
    getDb(),
    'SELECT COUNT(*) as count FROM accountability_alerts WHERE user_id = ?',
    [userId]
  );
  const accountabilityAlertsTotal = Number(alertRow?.count || 0);

  return {
    timezone,
    sessions,
    recentSessions: [...sessions].sort(
      (a, b) => new Date(b.join_time).getTime() - new Date(a.join_time).getTime()
    ).slice(0, 10),
    totalMinutes,
    sessionCount: sessions.length,
    avgMinutes: mean(durations),
    stdDevMinutes: standardDeviation(durations),
    longestMinutes: durations.length ? Math.max(...durations) : 0,
    shortestMinutes: durations.length ? Math.min(...durations) : 0,
    completionCounts,
    completionRate: sessions.length ? (completedSessions / sessions.length) * 100 : 0,
    breakCount,
    totalBreakMinutes,
    avgBreakMinutes: breakCount ? totalBreakMinutes / breakCount : 0,
    bestDay,
    activeDays,
    dailySeries,
    last7Minutes,
    prev7Minutes,
    weekdayTotals,
    weekdayCounts,
    peakPeriod,
    topTasks,
    avgMinutesPerActiveDay: activeDays ? totalMinutes / activeDays : 0,
    avgSessionsPerActiveDay: activeDays ? sessions.length / activeDays : 0,
    avgSessionsPerDay30: sessionsLast30 / 30,
    accountabilityAlertsTotal,
    accountabilityAlertsPerActiveDay: averageAlertsPerActiveDay(accountabilityAlertsTotal, activeDays),
    policy,
  };
}

/**
 * Global daily stats across all users. Days are bucketed in UTC because the
 * sessions table has no guild/timezone column.
 */
export async function getGlobalDailyStatsData(days: number = 30): Promise<GlobalDailyStatsData> {
  const policy = getSessionPolicy();
  const safeDays = Math.min(Math.max(Math.floor(days) || 30, 1), 365);
  const now = new Date();
  const todayUtc = getDateKeyInTimeZone(now, 'UTC');
  const cutoffUtc = addDaysToDateKey(todayUtc, -(safeDays - 1));

  const sessions = await dbAll<ValidSessionRow>(
    getDb(),
    `SELECT * FROM sessions
     WHERE leave_time IS NOT NULL
       AND duration_minutes IS NOT NULL
       AND duration_minutes >= ?
       AND duration_minutes <= ?
     ORDER BY join_time ASC`,
    [policy.minMinutes, policy.maxMinutes]
  );

  interface Bucket {
    durations: number[];
    users: Set<string>;
    finished: number;
  }
  const buckets = new Map<string, Bucket>();
  const allDurations: number[] = [];
  const allUsers = new Set<string>();
  let finishedTotal = 0;

  for (const session of sessions) {
    const join = new Date(session.join_time);
    const dateKey = join.toISOString().slice(0, 10);
    if (dateKey < cutoffUtc) continue;

    const duration = session.duration_minutes || 0;
    allDurations.push(duration);
    allUsers.add(session.user_id);
    if (session.completion_type === 'finished') finishedTotal++;

    let bucket = buckets.get(dateKey);
    if (!bucket) {
      bucket = { durations: [], users: new Set(), finished: 0 };
      buckets.set(dateKey, bucket);
    }
    bucket.durations.push(duration);
    bucket.users.add(session.user_id);
    if (session.completion_type === 'finished') bucket.finished++;
  }

  const entries: GlobalDailyEntry[] = Array.from(buckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([dateKey, bucket]) => ({
      dateKey,
      totalMinutes: bucket.durations.reduce((a, b) => a + b, 0),
      sessions: bucket.durations.length,
      avgSessionMinutes: mean(bucket.durations),
      stdDevMinutes: standardDeviation(bucket.durations),
      activeUsers: bucket.users.size,
    }));

  const recentDailySeries: GlobalDailyEntry[] = [];
  for (let i = 13; i >= 0; i--) {
    const dateKey = addDaysToDateKey(todayUtc, -i);
    const bucket = buckets.get(dateKey);
    if (bucket) {
      recentDailySeries.push({
        dateKey,
        totalMinutes: bucket.durations.reduce((a, b) => a + b, 0),
        sessions: bucket.durations.length,
        avgSessionMinutes: mean(bucket.durations),
        stdDevMinutes: standardDeviation(bucket.durations),
        activeUsers: bucket.users.size,
      });
    } else {
      recentDailySeries.push({
        dateKey,
        totalMinutes: 0,
        sessions: 0,
        avgSessionMinutes: 0,
        stdDevMinutes: 0,
        activeUsers: 0,
      });
    }
  }

  const dailyTotals = entries.map(e => e.totalMinutes);
  const dailySessions = entries.map(e => e.sessions);
  const dailyUsers = entries.map(e => e.activeUsers);

  return {
    days: safeDays,
    totalSessions: allDurations.length,
    totalMinutes: allDurations.reduce((a, b) => a + b, 0),
    uniqueUsers: allUsers.size,
    activeDays: entries.length,
    avgSessionMinutes: mean(allDurations),
    stdDevSessionMinutes: standardDeviation(allDurations),
    dailyAvgFocus: mean(dailyTotals),
    dailyStdFocus: standardDeviation(dailyTotals),
    dailyAvgSessions: mean(dailySessions),
    dailyStdSessions: standardDeviation(dailySessions),
    dailyAvgActiveUsers: mean(dailyUsers),
    dailyStdActiveUsers: standardDeviation(dailyUsers),
    completionRate: allDurations.length ? (finishedTotal / allDurations.length) * 100 : 0,
    entries,
    recentDailySeries,
  };
}

/**
 * Weekly totals (Monday-start weeks in the user's timezone). Each bar is one
 * week; error bars come from the standard deviation of that week's session
 * durations.
 */
export async function getOverallWeeklyData(
  userId: string,
  guildId?: string,
  maxWeeks: number = 12
): Promise<OverallWeeklyData> {
  const timezone = await getUserTimeZone(userId, guildId);
  const sessions = await getValidSessionsForUser(userId);

  const weekBuckets = new Map<string, number[]>();
  for (const session of sessions) {
    const join = new Date(session.join_time);
    const dayKey = getDateKeyInTimeZone(join, timezone);
    const parts = getTimeZoneParts(join, timezone);
    const daysSinceMonday = (parts.weekday + 6) % 7;
    const weekStartKey = addDaysToDateKey(dayKey, -daysSinceMonday);
    const bucket = weekBuckets.get(weekStartKey) || [];
    bucket.push(session.duration_minutes || 0);
    weekBuckets.set(weekStartKey, bucket);
  }

  const sortedWeeks = Array.from(weekBuckets.keys()).sort();
  const selectedWeeks = sortedWeeks.slice(-maxWeeks);

  const weeks: WeeklyOverallEntry[] = selectedWeeks.map(weekStartKey => {
    const durations = weekBuckets.get(weekStartKey) || [];
    return {
      weekStartKey,
      totalMinutes: durations.reduce((a, b) => a + b, 0),
      sessionCount: durations.length,
      avgSessionMinutes: mean(durations),
      stdDevMinutes: standardDeviation(durations),
    };
  });

  return { timezone, weeks, allWeekCount: sortedWeeks.length };
}

/**
 * Daily completion-rate heat map.
 * Score per scheduled task: completed on time = 1; late (finished but started
 * >5 min after scheduled start) = 0.5; unfinished (session exists but never
 * finished) = 0.5; missed (no session) = 0.
 * If no calendar events exist in the range, sessions are used as fallback tasks.
 */
export async function getCompletionHeatmap(
  userId: string,
  guildId?: string,
  weeks: number = 12
): Promise<CompletionHeatmapData> {
  const policy = getSessionPolicy();
  const safeWeeks = Math.min(Math.max(Math.floor(weeks) || 12, 4), 16);
  const timezone = await getUserTimeZone(userId, guildId);
  const now = new Date();
  const todayKey = getDateKeyInTimeZone(now, timezone);
  const todayParts = getTimeZoneParts(now, timezone);
  const daysSinceMonday = (todayParts.weekday + 6) % 7;
  const currentMonday = addDaysToDateKey(todayKey, -daysSinceMonday);
  const gridStart = addDaysToDateKey(currentMonday, -(safeWeeks - 1) * 7);
  const gridEnd = addDaysToDateKey(currentMonday, 6);
  const rangeStart = zonedDateTimeToUtcForDateKey(gridStart, 0, 0, timezone);
  const rangeEnd = zonedDateTimeToUtcForDateKey(addDaysToDateKey(gridEnd, 1), 0, 0, timezone);

  const sessions = await dbAll<ValidSessionRow>(
    getDb(),
    `SELECT * FROM sessions
     WHERE user_id = ?
       AND leave_time IS NOT NULL
       AND duration_minutes IS NOT NULL
       AND duration_minutes >= ?
       AND duration_minutes <= ?
       AND datetime(join_time) >= datetime(?)
       AND datetime(join_time) < datetime(?)
     ORDER BY join_time ASC`,
    [userId, policy.minMinutes, policy.maxMinutes, rangeStart.toISOString(), rangeEnd.toISOString()]
  );

  // Load tasks in range (Notion when connected, otherwise Google Calendar)
  let calendarEvents: Array<{ id: string; summary: string; start: Date; end: Date }> = [];
  if (guildId) {
    try {
      const tasks = await getUserTasks(guildId, userId, rangeStart, rangeEnd);
      calendarEvents = tasks.map(task => ({
        id: task.id,
        summary: task.name,
        start: task.start,
        end: task.end,
      }));
    } catch (error) {
      console.error('Error fetching tasks for heatmap:', error);
    }
  }

  const dayMap = new Map<string, { tasks: number; score: number }>();
  const sessionsByTask = new Map<string, ValidSessionRow[]>();
  for (const session of sessions) {
    if (session.task_id) {
      const arr = sessionsByTask.get(session.task_id) || [];
      arr.push(session);
      sessionsByTask.set(session.task_id, arr);
    }
  }

  let source: CompletionHeatmapData['source'] = 'none';

  if (calendarEvents.length > 0) {
    source = 'calendar';
    const dayEvents = new Map<string, typeof calendarEvents>();
    for (const event of calendarEvents) {
      const dateKey = getDateKeyInTimeZone(event.start, timezone);
      if (dateKey < gridStart || dateKey > todayKey) continue;
      const arr = dayEvents.get(dateKey) || [];
      arr.push(event);
      dayEvents.set(dateKey, arr);
    }

    for (const [dateKey, events] of dayEvents.entries()) {
      let tasks = 0;
      let score = 0;
      for (const event of events) {
        tasks += 1;
        const taskSessions = sessionsByTask.get(event.id) || [];
        if (taskSessions.length === 0) {
          // Completely missed task contributes 0
          continue;
        }
        const finished = taskSessions.some(s => s.completion_type === 'finished');
        if (!finished) {
          score += 0.5; // unfinished
          continue;
        }
        const firstJoin = new Date(Math.min(...taskSessions.map(s => new Date(s.join_time).getTime())));
        const late = isLateForEvent(firstJoin, event.start);
        score += late ? 0.5 : 1;
      }
      dayMap.set(dateKey, { tasks, score });
    }
  } else if (sessions.length > 0) {
    source = 'sessions';
    const grouped = new Map<string, ValidSessionRow[]>();
    for (const session of sessions) {
      const key = session.task_id || `session:${session.id}`;
      const arr = grouped.get(key) || [];
      arr.push(session);
      grouped.set(key, arr);
    }
    for (const group of grouped.values()) {
      const first = group.reduce((a, b) =>
        new Date(a.join_time).getTime() < new Date(b.join_time).getTime() ? a : b
      );
      const dateKey = getDateKeyInTimeZone(new Date(first.join_time), timezone);
      if (dateKey < gridStart || dateKey > todayKey) continue;

      const entry = dayMap.get(dateKey) || { tasks: 0, score: 0 };
      entry.tasks += 1;
      const finished = group.some(s => s.completion_type === 'finished');
      if (!finished) {
        entry.score += 0.5; // unfinished
      } else {
        const taskStart = first.task_start_time ? new Date(first.task_start_time) : null;
        const late = taskStart ? isLateForEvent(new Date(first.join_time), taskStart) : false;
        entry.score += late ? 0.5 : 1;
      }
      dayMap.set(dateKey, entry);
    }
  }

  const days: HeatmapDay[] = [];
  let totalTasks = 0;
  let totalScore = 0;

  for (let i = 0; i < safeWeeks * 7; i++) {
    const dateKey = addDaysToDateKey(gridStart, i);
    const future = dateKey > todayKey;
    const info = dayMap.get(dateKey);
    const tasks = !future && info ? info.tasks : 0;
    const score = !future && info ? info.score : 0;
    const rate = tasks > 0 ? score / tasks : null;
    if (!future && tasks > 0) {
      totalTasks += tasks;
      totalScore += score;
    }
    days.push({ dateKey, rate, tasks, score, future });
  }

  return {
    timezone,
    weeks: safeWeeks,
    days,
    totalTasks,
    averageRate: totalTasks > 0 ? totalScore / totalTasks : null,
    source,
  };
}

export async function getUserSessionCount(userId: string): Promise<number> {
  const row = await dbGet<{ count: number }>(
    getDb(),
    'SELECT COUNT(*) as count FROM sessions WHERE user_id = ? AND leave_time IS NOT NULL',
    [userId]
  );
  return row?.count || 0;
}
