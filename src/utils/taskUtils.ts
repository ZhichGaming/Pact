import { getDb } from '../database/db';
import { dbAll } from '../database/helpers';
import { getDayBoundsInTimeZone, getUserTimeZone } from './timezone';
import { getUserTasks } from '../services/taskService';

interface CalendarTask {
  id: string;
  name: string;
  startTime: string;
  calendarLabel: string;
  fromUnfinished?: boolean;
}

/**
 * Find the best task to link to a newly started focus session.
 * Uses Notion when connected, otherwise Google Calendar.
 *
 * Priority:
 *   1. A task currently happening
 *   2. The next task starting within 15 minutes
 *   3. The most recent unfinished task from earlier today
 */
export async function findTaskForNewSession(
  guildId: string,
  userId: string
): Promise<CalendarTask | null> {
  try {
    const now = new Date();
    const fifteenMinutesLater = new Date(now.getTime() + 15 * 60 * 1000);
    const timezone = await getUserTimeZone(userId, guildId);
    const { start: startOfDay, end: endOfDay } = getDayBoundsInTimeZone(now, timezone);
    const tasks = await getUserTasks(guildId, userId, startOfDay, endOfDay);
    if (tasks.length === 0) return null;

    const toTask = (task: (typeof tasks)[number], fromUnfinished?: boolean): CalendarTask => ({
      id: task.id,
      name: task.name,
      startTime: task.start.toISOString(),
      calendarLabel: task.calendarLabel,
      ...(fromUnfinished ? { fromUnfinished } : {}),
    });

    // 1. Currently happening task (prefer the most recently started one)
    const current = tasks
      .filter(task => now >= task.start && now <= task.end)
      .sort((a, b) => b.start.getTime() - a.start.getTime());
    if (current.length > 0) return toTask(current[0]);

    // 2. Upcoming task within 15 minutes
    const upcoming = tasks
      .filter(task => task.start > now && task.start <= fifteenMinutesLater)
      .sort((a, b) => a.start.getTime() - b.start.getTime());
    if (upcoming.length > 0) return toTask(upcoming[0]);

    // 3. Fallback: most recent unfinished task from earlier today.
    const finishedRows = await dbAll<{ task_id: string }>(
      getDb(),
      `SELECT DISTINCT task_id FROM sessions
       WHERE user_id = ? AND task_id IS NOT NULL AND completion_type = 'finished'`,
      [userId]
    );
    const finishedIds = new Set(finishedRows.map(row => row.task_id));
    const unfinished = tasks
      .filter(task => task.start <= now && !finishedIds.has(task.id))
      .sort((a, b) => b.start.getTime() - a.start.getTime());

    if (unfinished.length > 0) {
      console.log(`🔗 Auto-linking unfinished task for ${userId}: ${unfinished[0].name}`);
      return toTask(unfinished[0], true);
    }

    return null;
  } catch (error) {
    console.error('Error finding task for new session:', error);
    return null;
  }
}
