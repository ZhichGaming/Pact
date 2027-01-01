import { Client } from 'discord.js';
import { getDb } from '../database/db';
import { dbAll, dbGet, dbRun } from '../database/helpers';
import { resolveDisplayName } from '../utils/userNames';
import { formatNoteDateTime, parseDurationMinutes, parseUserDateTime } from '../utils/timeParsing';
import { addDaysToDateKey, getDateKeyInTimeZone, getDayBoundsInTimeZone, getUserTimeZone, zonedDateTimeToUtcForDateKey } from '../utils/timezone';
import { buildDailySummaryEmbed } from './summaryService';
import { getUserStatsData } from './statsService';
import {
  ensureAccountabilitySettings,
  getAccountabilitySettings,
  isLockdownActive,
  upsertAccountabilitySettings,
} from './accountabilityService';
import { getUserTasks } from './taskService';
import {
  addHabit,
  completeHabit,
  findActiveHabit,
  formatMinutesAsHHMM,
  getActiveHabits,
  getTodayCompletion,
  isHabitSystemEnabled,
  parseHHMMToMinutes,
  removeHabit,
} from './customHabitService';

export interface AiToolContext {
  userId: string;
  guildId: string;
  client?: Client;
}

export function getAiToolDefinitions(): any[] {
  return [
    {
      type: 'function',
      function: {
        name: 'add_fleeting_note',
        description: 'Create a fleeting note for the current user, with an optional reminder date that DMs the note with clear/delay buttons.',
        parameters: {
          type: 'object',
          properties: {
            content: { type: 'string', description: 'Note text' },
            reminder: { type: 'string', description: 'Optional reminder date/time, e.g. "in 2h", "tomorrow 09:00", "2026-01-02 18:30"' },
            priority: { type: 'string', enum: ['low', 'medium', 'high'], description: 'Note priority' },
          },
          required: ['content'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'list_fleeting_notes',
        description: 'List the current user\'s fleeting notes, optionally filtered by creation date range.',
        parameters: {
          type: 'object',
          properties: {
            include_cleared: { type: 'boolean', description: 'Include cleared notes too' },
            from: { type: 'string', description: 'Optional start date/time (inclusive), e.g. "2026-01-02" or "yesterday"' },
            to: { type: 'string', description: 'Optional end date/time (inclusive for date-only values)' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'clear_fleeting_notes',
        description: 'Mark the current user\'s active fleeting notes as cleared, optionally only notes created from/after a date or up to a date.',
        parameters: {
          type: 'object',
          properties: {
            from: { type: 'string', description: 'Optional start date/time (inclusive), e.g. "2026-01-02"' },
            to: { type: 'string', description: 'Optional end date/time (inclusive for date-only values)' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'update_fleeting_note',
        description: 'Edit one of the current user\'s fleeting notes by ID (content, priority, or reminder date).',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'integer', description: 'Note ID from list_fleeting_notes' },
            content: { type: 'string', description: 'New note text' },
            priority: { type: 'string', enum: ['low', 'medium', 'high'], description: 'New priority' },
            reminder: { type: 'string', description: 'New reminder date/time, or "none" to clear it' },
          },
          required: ['id'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'get_productivity_insights',
        description: 'Get detailed focus/productivity analytics for the current user, including most productive time of day, weekday patterns, trends, breaks, and top tasks.',
        parameters: { type: 'object', properties: {} },
      },
    },
    {
      type: 'function',
      function: {
        name: 'get_focus_progress',
        description: 'Get the current user\'s focus session statistics and progress summary.',
        parameters: { type: 'object', properties: {} },
      },
    },
    {
      type: 'function',
      function: {
        name: 'get_today_calendar_tasks',
        description: 'Get today\'s timed calendar tasks for the current user.',
        parameters: { type: 'object', properties: {} },
      },
    },
    {
      type: 'function',
      function: {
        name: 'get_upcoming_calendar_tasks',
        description: 'Get the current user\'s timed calendar tasks from today through the next N days (default 1, max 14).',
        parameters: {
          type: 'object',
          properties: {
            days: { type: 'integer', description: 'Number of days to include starting today (1-14, default 1)' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'get_daily_summary',
        description: 'Get the current user\'s daily focus summary for a day, including focus time, sessions, tasks, and calendar changes.',
        parameters: {
          type: 'object',
          properties: {
            date: { type: 'string', description: 'Optional day: "today" (default), "yesterday", "YYYY-MM-DD", or a date/time string' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'clear_session_data',
        description:
          'Delete the current user\'s focus session data (sessions, breaks, reminders) and reset their weekly review schedule. Only call this when the user explicitly asks to clear/delete/reset their focus session history, for example at the start of a new semester. Optional from/to date bounds; omit both to clear everything.',
        parameters: {
          type: 'object',
          properties: {
            from: { type: 'string', description: 'Optional start date/time (inclusive), e.g. "2026-01-02"' },
            to: { type: 'string', description: 'Optional end date/time (inclusive for date-only values)' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'get_habit_insights',
        description: 'Get the current user\'s custom habit performance over the last 30 days, with streaks, misses, and on-time rates.',
        parameters: { type: 'object', properties: {} },
      },
    },
    {
      type: 'function',
      function: {
        name: 'find_server_members',
        description: 'Search members in the current Discord server by display name, username, or user ID. Use this to identify who a mentioned name/ID belongs to in this server.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Optional name, username, nickname, or user ID to search for' },
            limit: { type: 'integer', description: 'Maximum results (1-25, default 10)' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'get_accountability_status',
        description: 'Get the current user\'s accountability settings, partner links, and lockdown status for this server.',
        parameters: { type: 'object', properties: {} },
      },
    },
    {
      type: 'function',
      function: {
        name: 'start_lockdown',
        description: 'Start lockdown mode for the current user for a specified duration, e.g. "2h", "90m", or "1d" (max 30 days).',
        parameters: {
          type: 'object',
          properties: {
            duration: { type: 'string', description: 'Lockdown duration, e.g. "30m", "2h", "1d"' },
          },
          required: ['duration'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'stop_lockdown',
        description: 'Stop the current user\'s active lockdown immediately.',
        parameters: { type: 'object', properties: {} },
      },
    },
    {
      type: 'function',
      function: {
        name: 'clear_accountability_alerts',
        description:
          'Clear the current user\'s accountability alert history (bad-behavior alerts), optionally only alerts from/after a date or up to a date. Only call this when the user explicitly asks to clear/delete/reset accountability alerts.',
        parameters: {
          type: 'object',
          properties: {
            from: { type: 'string', description: 'Optional start date/time (inclusive), e.g. "2026-01-02"' },
            to: { type: 'string', description: 'Optional end date/time (inclusive for date-only values)' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'remove_habit',
        description: 'Remove (deactivate) one of the current user\'s custom habits by ID or exact name.',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'integer', description: 'Habit ID' },
            name: { type: 'string', description: 'Exact habit name if ID is unknown' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'add_habit',
        description: 'Add a habit to the current user\'s custom habit tracker.',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Habit name' },
            completion_time: { type: 'string', description: 'Optional deadline in HH:MM (24-hour, user timezone)' },
            description: { type: 'string', description: 'Optional description' },
          },
          required: ['name'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'list_habits',
        description: 'List the current user\'s custom habits with streaks and today\'s completion status.',
        parameters: { type: 'object', properties: {} },
      },
    },
    {
      type: 'function',
      function: {
        name: 'complete_habit',
        description: 'Mark one of the current user\'s custom habits complete for today. Use the habit id or exact name from list_habits.',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'integer', description: 'Habit ID' },
            name: { type: 'string', description: 'Exact habit name if ID is unknown' },
          },
        },
      },
    },
  ];
}

function parseOptionalDate(value: unknown, timezone: string): { ok: boolean; iso?: string | null } {
  if (value === undefined || value === null || value === '') return { ok: true, iso: null };
  if (typeof value !== 'string') return { ok: false };
  if (value.trim().toLowerCase() === 'none') return { ok: true, iso: null };
  const parsed = parseUserDateTime(value, timezone);
  if (!parsed) return { ok: false };
  return { ok: true, iso: parsed.toISOString() };
}

function parseFilterDate(
  value: unknown,
  timezone: string,
  endExclusive: boolean
): { ok: boolean; iso?: string | null } {
  if (value === undefined || value === null || value === '') return { ok: true, iso: null };
  if (typeof value !== 'string') return { ok: false };
  const trimmed = value.trim();
  const dateOnly = trimmed.match(/^(\d{4})[-/](\d{2})[-/](\d{2})$/);
  if (dateOnly) {
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return { ok: false };
    const key = `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}`;
    const boundKey = endExclusive ? addDaysToDateKey(key, 1) : key;
    return { ok: true, iso: zonedDateTimeToUtcForDateKey(boundKey, 0, 0, timezone).toISOString() };
  }
  const parsed = parseUserDateTime(trimmed, timezone);
  if (!parsed) return { ok: false };
  return { ok: true, iso: parsed.toISOString() };
}

function parseSummaryDate(value: unknown, timezone: string): { ok: boolean; date?: Date } {
  if (value === undefined || value === null || value === '') return { ok: true, date: new Date() };
  if (typeof value !== 'string') return { ok: false };
  const trimmed = value.trim().toLowerCase();
  if (trimmed === 'today') return { ok: true, date: new Date() };
  if (trimmed === 'yesterday') {
    const key = addDaysToDateKey(getDateKeyInTimeZone(new Date(), timezone), -1);
    return { ok: true, date: zonedDateTimeToUtcForDateKey(key, 12, 0, timezone) };
  }
  const dateOnly = trimmed.match(/^(\d{4})[-/](\d{2})[-/](\d{2})$/);
  if (dateOnly) {
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return { ok: false };
    const key = `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}`;
    return { ok: true, date: zonedDateTimeToUtcForDateKey(key, 12, 0, timezone) };
  }
  const parsed = parseUserDateTime(value.trim(), timezone);
  if (!parsed) return { ok: false };
  return { ok: true, date: parsed };
}

async function getUserCalendarTasks(
  userId: string,
  guildId: string,
  start: Date,
  end: Date
): Promise<any[]> {
  const tasks = await getUserTasks(guildId, userId, start, end);
  return tasks.map(task => ({
    id: task.id,
    name: task.name,
    start: task.start.toISOString(),
    end: task.end.toISOString(),
  }));
}

export async function executeAiTool(
  name: string,
  args: any,
  context: AiToolContext
): Promise<string> {
  try {
    const db = getDb();
    const userId = context.userId;
    const guildId = context.guildId;

    if (name === 'add_fleeting_note') {
      const content = typeof args?.content === 'string' ? args.content.trim() : '';
      if (!content) return JSON.stringify({ error: 'content is required' });
      const timezone = await getUserTimeZone(userId, guildId || undefined);
      const reminder = parseOptionalDate(args?.reminder, timezone);
      if (!reminder.ok) return JSON.stringify({ error: 'Invalid reminder date/time' });
      const priority = ['low', 'medium', 'high'].includes(args?.priority) ? args.priority : 'medium';
      const nowIso = new Date().toISOString();
      const result = await dbRun(
        db,
        `INSERT INTO fleeting_notes
         (user_id, guild_id, content, priority, status, reminder_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
        [userId, guildId || null, content, priority, reminder.iso ?? null, nowIso, nowIso]
      );
      return JSON.stringify({
        ok: true,
        id: result.lastID,
        content,
        priority,
        reminder: reminder.iso ? formatNoteDateTime(reminder.iso, timezone) : null,
      });
    }

    if (name === 'list_fleeting_notes') {
      const includeCleared = Boolean(args?.include_cleared);
      const timezone = await getUserTimeZone(userId, guildId || undefined);
      const from = parseFilterDate(args?.from, timezone, false);
      const to = parseFilterDate(args?.to, timezone, true);
      if (!from.ok) return JSON.stringify({ error: 'Invalid from date/time' });
      if (!to.ok) return JSON.stringify({ error: 'Invalid to date/time' });
      const filters = ['user_id = ?'];
      const params: any[] = [userId];
      if (!includeCleared) filters.push("status = 'active'");
      if (from.iso) {
        filters.push('datetime(created_at) >= datetime(?)');
        params.push(from.iso);
      }
      if (to.iso) {
        filters.push('datetime(created_at) < datetime(?)');
        params.push(to.iso);
      }
      const rows = await dbAll<any>(
        db,
        `SELECT * FROM fleeting_notes
         WHERE ${filters.join(' AND ')}
         ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END,
                  CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
                  created_at DESC
         LIMIT 50`,
        params
      );
      return JSON.stringify({
        timezone,
        notes: rows.map(row => ({
          id: row.id,
          content: row.content,
          priority: row.priority,
          status: row.status,
          created: row.created_at,
          reminder: row.reminder_at ? formatNoteDateTime(row.reminder_at, timezone) : null,
        })),
      });
    }

    if (name === 'clear_fleeting_notes') {
      const timezone = await getUserTimeZone(userId, guildId || undefined);
      const from = parseFilterDate(args?.from, timezone, false);
      const to = parseFilterDate(args?.to, timezone, true);
      if (!from.ok) return JSON.stringify({ error: 'Invalid from date/time' });
      if (!to.ok) return JSON.stringify({ error: 'Invalid to date/time' });
      const filters = ['user_id = ?', "status = 'active'"];
      const params: any[] = [userId];
      if (from.iso) {
        filters.push('datetime(created_at) >= datetime(?)');
        params.push(from.iso);
      }
      if (to.iso) {
        filters.push('datetime(created_at) < datetime(?)');
        params.push(to.iso);
      }
      const nowIso = new Date().toISOString();
      const result = await dbRun(
        db,
        `UPDATE fleeting_notes
         SET status = 'cleared', reminder_at = NULL, updated_at = ?
         WHERE ${filters.join(' AND ')}`,
        [nowIso, ...params]
      );
      return JSON.stringify({
        ok: true,
        cleared: result.changes,
        from: from.iso ?? null,
        to: to.iso ?? null,
      });
    }

    if (name === 'update_fleeting_note') {
      const id = typeof args?.id === 'number' && Number.isFinite(args.id) ? Math.floor(args.id) : null;
      if (id === null) return JSON.stringify({ error: 'id is required' });
      const note = await dbGet<any>(
        db,
        'SELECT * FROM fleeting_notes WHERE id = ? AND user_id = ?',
        [id, userId]
      );
      if (!note) return JSON.stringify({ error: 'Note not found' });
      const timezone = await getUserTimeZone(userId, guildId || undefined);
      const updates: string[] = [];
      const params: any[] = [];

      if (args?.content !== undefined) {
        const content = typeof args.content === 'string' ? args.content.trim() : '';
        if (!content) return JSON.stringify({ error: 'content cannot be empty' });
        updates.push('content = ?');
        params.push(content);
      }
      if (args?.priority !== undefined) {
        if (!['low', 'medium', 'high'].includes(args.priority)) {
          return JSON.stringify({ error: 'priority must be low, medium, or high' });
        }
        updates.push('priority = ?');
        params.push(args.priority);
      }
      if (args?.reminder !== undefined) {
        const reminder = parseOptionalDate(args.reminder, timezone);
        if (!reminder.ok) return JSON.stringify({ error: 'Invalid reminder date/time' });
        updates.push('reminder_at = ?');
        params.push(reminder.iso ?? null);
      }
      if (updates.length === 0) return JSON.stringify({ error: 'No fields to update' });
      updates.push('updated_at = ?');
      params.push(new Date().toISOString(), id, userId);
      await dbRun(
        db,
        `UPDATE fleeting_notes SET ${updates.join(', ')} WHERE id = ? AND user_id = ?`,
        params
      );
      return JSON.stringify({ ok: true, id });
    }

    if (name === 'get_productivity_insights') {
      const stats = await getUserStatsData(userId, guildId || undefined);
      const round = (value: number) => Math.round(value * 10) / 10;
      const changePercent =
        stats.prev7Minutes > 0
          ? round(((stats.last7Minutes - stats.prev7Minutes) / stats.prev7Minutes) * 100)
          : null;
      const weekdayLabels = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
      return JSON.stringify({
        timezone: stats.timezone,
        totals: {
          totalMinutes: stats.totalMinutes,
          sessions: stats.sessionCount,
          activeDays: stats.activeDays,
          avgMinutesPerActiveDay: round(stats.avgMinutesPerActiveDay),
          avgSessionsPerActiveDay: round(stats.avgSessionsPerActiveDay),
          avgSessionsPerDay30: round(stats.avgSessionsPerDay30),
        },
        consistency: {
          completionRate: round(stats.completionRate),
          completionCounts: stats.completionCounts,
          last7Minutes: stats.last7Minutes,
          previous7Minutes: stats.prev7Minutes,
          weekOverWeekChangePercent: changePercent,
        },
        mostProductivePeriod: stats.peakPeriod,
        weekday: weekdayLabels.map((label, index) => ({
          day: label,
          minutes: stats.weekdayTotals[index],
          sessions: stats.weekdayCounts[index],
        })),
        bestDay: stats.bestDay,
        dailySeries: stats.dailySeries,
        topTasks: stats.topTasks,
        breaks: {
          count: stats.breakCount,
          totalMinutes: stats.totalBreakMinutes,
          avgMinutes: round(stats.avgBreakMinutes),
        },
        sessionLength: {
          avgMinutes: round(stats.avgMinutes),
          longestMinutes: stats.longestMinutes,
          shortestMinutes: stats.shortestMinutes,
          stdDevMinutes: round(stats.stdDevMinutes),
        },
        recentSessions: stats.recentSessions.map(session => ({
          start: session.join_time,
          minutes: session.duration_minutes,
          task: session.task_name,
          completionType: session.completion_type,
        })),
        policy: stats.policy,
      });
    }

    if (name === 'get_focus_progress') {
      const stats = await getUserStatsData(userId, guildId || undefined);
      const today = stats.dailySeries[stats.dailySeries.length - 1];
      return JSON.stringify({
        timezone: stats.timezone,
        today: today ? { date: today.dateKey, focusMinutes: today.minutes, sessions: today.sessions } : null,
        last7Minutes: stats.last7Minutes,
        previous7Minutes: stats.prev7Minutes,
        totalSessions: stats.sessionCount,
        completionRate: Math.round(stats.completionRate),
        topTasks: stats.topTasks,
      });
    }

    if (name === 'get_today_calendar_tasks') {
      if (!guildId) return JSON.stringify({ error: 'This tool requires a server context' });
      const timezone = await getUserTimeZone(userId, guildId);
      const { start, end } = getDayBoundsInTimeZone(new Date(), timezone);
      return JSON.stringify({ timezone, tasks: await getUserCalendarTasks(userId, guildId, start, end) });
    }

    if (name === 'get_upcoming_calendar_tasks') {
      if (!guildId) return JSON.stringify({ error: 'This tool requires a server context' });
      const timezone = await getUserTimeZone(userId, guildId);
      const requestedDays =
        typeof args?.days === 'number' && Number.isFinite(args.days) ? Math.floor(args.days) : 1;
      const days = Math.min(14, Math.max(1, requestedDays));
      const now = new Date();
      const { start } = getDayBoundsInTimeZone(now, timezone);
      const endKey = addDaysToDateKey(getDateKeyInTimeZone(now, timezone), days);
      const { start: end } = getDayBoundsInTimeZone(
        zonedDateTimeToUtcForDateKey(endKey, 12, 0, timezone),
        timezone
      );
      return JSON.stringify({
        timezone,
        days,
        tasks: await getUserCalendarTasks(userId, guildId, start, end),
      });
    }

    if (name === 'get_daily_summary') {
      const timezone = await getUserTimeZone(userId, guildId || undefined);
      const parsed = parseSummaryDate(args?.date, timezone);
      if (!parsed.ok || !parsed.date) return JSON.stringify({ error: 'Invalid date' });
      const embed = await buildDailySummaryEmbed(
        {
          user_id: userId,
          guild_id: guildId || null,
          timezone,
        },
        { now: parsed.date }
      );
      const json = embed.toJSON();
      return JSON.stringify({
        timezone,
        date: getDateKeyInTimeZone(parsed.date, timezone),
        title: json.title ?? null,
        description: json.description ?? null,
        fields: (json.fields ?? []).map((field: any) => ({
          name: field.name,
          value: field.value,
        })),
      });
    }

    if (name === 'clear_session_data') {
      const timezone = await getUserTimeZone(userId, guildId || undefined);
      const from = parseFilterDate(args?.from, timezone, false);
      const to = parseFilterDate(args?.to, timezone, true);
      if (!from.ok) return JSON.stringify({ error: 'Invalid from date/time' });
      if (!to.ok) return JSON.stringify({ error: 'Invalid to date/time' });
      const ranges = [
        { table: 'sessions', column: 'join_time' },
        { table: 'breaks', column: 'start_time' },
        { table: 'reminders', column: 'scheduled_time' },
      ] as const;
      const deleted: Record<string, number> = {};
      for (const { table, column } of ranges) {
        const filters = ['user_id = ?'];
        const params: any[] = [userId];
        if (from.iso) {
          filters.push(`datetime(${column}) >= datetime(?)`);
          params.push(from.iso);
        }
        if (to.iso) {
          filters.push(`datetime(${column}) < datetime(?)`);
          params.push(to.iso);
        }
        const result = await dbRun(db, `DELETE FROM ${table} WHERE ${filters.join(' AND ')}`, params);
        deleted[table] = result.changes;
      }
      const clearedAll = !from.iso && !to.iso;
      if (clearedAll) {
        await dbRun(db, 'DELETE FROM user_stats WHERE user_id = ?', [userId]);
        await dbRun(
          db,
          "UPDATE user_settings SET last_productivity_review_date = NULL, updated_at = datetime('now') WHERE user_id = ?",
          [userId]
        );
      }
      return JSON.stringify({ ok: true, deleted, range: { from: from.iso ?? null, to: to.iso ?? null }, resetReview: clearedAll });
    }

    if (name === 'get_habit_insights') {
      if (!guildId) return JSON.stringify({ error: 'This tool requires a server context' });
      const timezone = await getUserTimeZone(userId, guildId);
      if (!(await isHabitSystemEnabled(userId, guildId))) {
        return JSON.stringify({ timezone, enabled: false, habits: [] });
      }
      const todayKey = getDateKeyInTimeZone(new Date(), timezone);
      const startKey = addDaysToDateKey(todayKey, -29);
      const habits = await getActiveHabits(userId, guildId);
      const completions = await dbAll<any>(
        db,
        `SELECT habit_id, date_key, on_time, proof_verified
         FROM habit_completions
         WHERE user_id = ? AND guild_id = ? AND date_key >= ?
         ORDER BY date_key DESC`,
        [userId, guildId, startKey]
      );
      const byHabit = new Map<number, any[]>();
      for (const row of completions) {
        if (!byHabit.has(row.habit_id)) byHabit.set(row.habit_id, []);
        byHabit.get(row.habit_id)!.push(row);
      }
      let totalCompletions = 0;
      let totalOnTime = 0;
      let totalLateOrMissed = 0;
      const result = habits.map(habit => {
        const rows = byHabit.get(habit.id) ?? [];
        const lateOrMissed = rows.filter(row => row.on_time !== null && row.on_time !== undefined && Number(row.on_time) === 0).length;
        const onTime = rows.length - lateOrMissed;
        totalCompletions += rows.length;
        totalOnTime += onTime;
        totalLateOrMissed += lateOrMissed;
        return {
          id: habit.id,
          name: habit.name,
          description: habit.description ?? null,
          deadline:
            habit.completion_time_minutes !== null && habit.completion_time_minutes !== undefined
              ? formatMinutesAsHHMM(Number(habit.completion_time_minutes))
              : null,
          streak: habit.current_streak,
          consecutiveMisses: habit.consecutive_misses,
          completedLast30Days: rows.length,
          onTimeLast30Days: onTime,
          lateOrMissedLast30Days: lateOrMissed,
          lastCompletedDate: rows[0]?.date_key ?? null,
          completedToday: rows.some(row => row.date_key === todayKey),
        };
      });
      return JSON.stringify({
        timezone,
        enabled: true,
        windowDays: 30,
        summary: {
          activeHabits: habits.length,
          completions: totalCompletions,
          onTimeRate:
            totalCompletions > 0 ? Math.round((totalOnTime / totalCompletions) * 1000) / 10 : null,
          lateOrMissed: totalLateOrMissed,
        },
        habits: result,
      });
    }

    if (name === 'find_server_members') {
      if (!guildId) return JSON.stringify({ error: 'This tool requires a server context' });
      if (!context.client) return JSON.stringify({ error: 'Discord client unavailable' });
      const guild = context.client.guilds.cache.get(guildId);
      if (!guild) return JSON.stringify({ error: 'Server not found' });
      const query = typeof args?.query === 'string' ? args.query.trim() : '';
      const limit = Math.min(25, Math.max(1, Number.isFinite(Number(args?.limit)) ? Math.floor(Number(args.limit)) : 10));
      const members = new Map<string, any>();
      if (query && /^\d{15,25}$/.test(query)) {
        const member = await guild.members.fetch(query).catch(() => null);
        if (member) members.set(member.id, member);
      } else if (query) {
        const results = await guild.members.search({ query, limit }).catch(() => null);
        for (const member of results?.values?.() ?? []) members.set(member.id, member);
        for (const member of guild.members.cache.values()) {
          if (members.size >= limit) break;
          const haystack = `${member.displayName} ${member.user.username} ${member.user.globalName ?? ''} ${member.nickname ?? ''}`.toLowerCase();
          if (haystack.includes(query.toLowerCase())) members.set(member.id, member);
        }
      } else {
        for (const member of guild.members.cache.values()) {
          if (members.size >= limit) break;
          members.set(member.id, member);
        }
      }
      return JSON.stringify({
        guild: guild.name,
        members: Array.from(members.values()).slice(0, limit).map(member => ({
          id: member.id,
          displayName: member.displayName,
          username: member.user.username,
          nickname: member.nickname ?? null,
          bot: member.user.bot,
        })),
      });
    }

    if (name === 'get_accountability_status') {
      if (!guildId) return JSON.stringify({ error: 'This tool requires a server context' });
      const settings = await getAccountabilitySettings(userId, guildId);
      if (!settings) {
        return JSON.stringify({ configured: false, enabled: false, partners: [] });
      }
      const links = await dbAll<any>(
        db,
        `SELECT user_id, partner_user_id, requested_by, status
         FROM accountability_links
         WHERE guild_id = ? AND (user_id = ? OR partner_user_id = ?)
         ORDER BY id DESC`,
        [guildId, userId, userId]
      );
      const partners = [];
      for (const link of links) {
        const partnerUserId = link.user_id === userId ? link.partner_user_id : link.user_id;
        const partnerName = context.client
          ? await resolveDisplayName(context.client, guildId, partnerUserId)
          : null;
        partners.push({
          partnerUserId,
          partnerName,
          direction: link.user_id === userId ? 'outgoing' : 'incoming',
          status: link.status,
        });
      }
      return JSON.stringify({
        configured: true,
        enabled: settings.enabled,
        completionThreshold: settings.completionThreshold,
        startGraceMinutes: settings.startGraceMinutes,
        dailyCheckTime: settings.dailyCheckTime,
        alerts: {
          notStarted: settings.notStartedEnabled,
          completionRate: settings.completionRateEnabled,
          habitMissed: settings.habitMissedEnabled,
        },
        lockdownActive: isLockdownActive(settings),
        lockdownUntil: settings.lockdownUntil,
        partners,
      });
    }

    if (name === 'start_lockdown') {
      if (!guildId) return JSON.stringify({ error: 'This tool requires a server context' });
      const duration = typeof args?.duration === 'string' ? args.duration.trim() : '';
      if (!duration) return JSON.stringify({ error: 'duration is required, e.g. "2h", "90m", or "1d"' });
      const minutes = parseDurationMinutes(duration);
      if (!minutes || minutes <= 0) {
        return JSON.stringify({ error: 'Invalid duration. Examples: 30m, 2h, 90m, 1d' });
      }
      if (minutes > 60 * 24 * 30) {
        return JSON.stringify({ error: 'Lockdown duration cannot exceed 30 days' });
      }
      const settings = await ensureAccountabilitySettings(userId, guildId);
      const now = new Date();
      settings.lockdownStartedAt = now.toISOString();
      settings.lockdownUntil = new Date(now.getTime() + minutes * 60 * 1000).toISOString();
      await upsertAccountabilitySettings(settings);
      const timezone = await getUserTimeZone(userId, guildId);
      return JSON.stringify({
        ok: true,
        active: true,
        durationMinutes: minutes,
        lockdownUntil: settings.lockdownUntil,
        lockdownUntilLocal: formatNoteDateTime(settings.lockdownUntil, timezone),
      });
    }

    if (name === 'stop_lockdown') {
      if (!guildId) return JSON.stringify({ error: 'This tool requires a server context' });
      const settings = await getAccountabilitySettings(userId, guildId);
      const wasActive = settings ? isLockdownActive(settings) : false;
      if (!settings || (!settings.lockdownUntil && !settings.lockdownStartedAt)) {
        return JSON.stringify({ ok: true, active: false, wasActive: false });
      }
      settings.lockdownUntil = null;
      settings.lockdownStartedAt = null;
      await upsertAccountabilitySettings(settings);
      return JSON.stringify({ ok: true, active: false, wasActive });
    }

    if (name === 'clear_accountability_alerts') {
      const timezone = await getUserTimeZone(userId, guildId || undefined);
      const from = parseFilterDate(args?.from, timezone, false);
      const to = parseFilterDate(args?.to, timezone, true);
      if (!from.ok) return JSON.stringify({ error: 'Invalid from date/time' });
      if (!to.ok) return JSON.stringify({ error: 'Invalid to date/time' });
      const filters = ['user_id = ?'];
      const params: any[] = [userId];
      if (from.iso) {
        filters.push('datetime(sent_at) >= datetime(?)');
        params.push(from.iso);
      }
      if (to.iso) {
        filters.push('datetime(sent_at) < datetime(?)');
        params.push(to.iso);
      }
      const result = await dbRun(
        db,
        `DELETE FROM accountability_alerts WHERE ${filters.join(' AND ')}`,
        params
      );
      return JSON.stringify({
        ok: true,
        cleared: result.changes,
        from: from.iso ?? null,
        to: to.iso ?? null,
      });
    }

    if (name === 'remove_habit') {
      if (!guildId) return JSON.stringify({ error: 'This tool requires a server context' });
      const habit = await findActiveHabit(userId, guildId, { id: args?.id, name: args?.name });
      if (!habit) return JSON.stringify({ error: 'Habit not found' });
      const removed = await removeHabit(userId, guildId, habit.id);
      return JSON.stringify({ ok: removed, id: habit.id, name: habit.name });
    }

    if (name === 'add_habit') {
      if (!guildId) return JSON.stringify({ error: 'This tool requires a server context' });
      if (!(await isHabitSystemEnabled(userId, guildId))) {
        return JSON.stringify({ error: 'Custom habit tracker is disabled for this user' });
      }
      const habitName = typeof args?.name === 'string' ? args.name.trim() : '';
      if (!habitName) return JSON.stringify({ error: 'name is required' });
      let completionTimeMinutes: number | null = null;
      if (typeof args?.completion_time === 'string' && args.completion_time.trim()) {
        completionTimeMinutes = parseHHMMToMinutes(args.completion_time);
        if (completionTimeMinutes === null) {
          return JSON.stringify({ error: 'completion_time must be HH:MM in 24-hour format' });
        }
      }
      const description = typeof args?.description === 'string' ? args.description.trim() : null;
      const id = await addHabit({
        userId,
        guildId,
        name: habitName,
        description,
        completionTimeMinutes,
      });
      return JSON.stringify({
        ok: true,
        id,
        name: habitName,
        completionTime: completionTimeMinutes !== null ? formatMinutesAsHHMM(completionTimeMinutes) : null,
      });
    }

    if (name === 'list_habits') {
      if (!guildId) return JSON.stringify({ error: 'This tool requires a server context' });
      const timezone = await getUserTimeZone(userId, guildId);
      const todayKey = getDayBoundsInTimeZone(new Date(), timezone).dateKey;
      const habits = await getActiveHabits(userId, guildId);
      const result = [];
      for (const habit of habits) {
        const completion = await getTodayCompletion(habit.id, todayKey);
        result.push({
          id: habit.id,
          name: habit.name,
          description: habit.description,
          completionTime:
            habit.completion_time_minutes !== null && habit.completion_time_minutes !== undefined
              ? formatMinutesAsHHMM(Number(habit.completion_time_minutes))
              : null,
          streak: habit.current_streak,
          consecutiveMisses: habit.consecutive_misses,
          completedToday: Boolean(completion),
          completedOnTime:
            completion && completion.on_time !== null && completion.on_time !== undefined
              ? Number(completion.on_time) === 1
              : null,
        });
      }
      return JSON.stringify({ timezone, enabled: await isHabitSystemEnabled(userId, guildId), habits: result });
    }

    if (name === 'complete_habit') {
      if (!guildId) return JSON.stringify({ error: 'This tool requires a server context' });
      const habit = await findActiveHabit(userId, guildId, { id: args?.id, name: args?.name });
      if (!habit) return JSON.stringify({ error: 'Habit not found' });
      const result = await completeHabit({
        userId,
        guildId,
        habitId: habit.id,
        attachment: null,
      });
      return JSON.stringify(result);
    }

    return JSON.stringify({ error: `Unknown tool: ${name}` });
  } catch (error: any) {
    console.error(`AI tool ${name} failed:`, error);
    return JSON.stringify({ error: error?.message || 'Tool failed' });
  }
}
