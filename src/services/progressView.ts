import { SlashCommandBuilder, ChatInputCommandInteraction, EmbedBuilder, MessageFlags } from 'discord.js';
import { getDb } from '../database/db';
import { isLateForTaskGroup } from '../utils/lateDetection';
import { getUserTasks } from '../services/taskService';
import {
  formatTimeInTimeZone,
  getDayBoundsInTimeZone,
  resolveTimeZone,
} from '../utils/timezone';

export const data = new SlashCommandBuilder()
  .setName('progress')
  .setDescription('View your task progress for today')
  .addUserOption(option =>
    option
      .setName('user')
      .setDescription('User whose progress to view (defaults to yourself)')
      .setRequired(false)
  );

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  try {
    if (!interaction.guildId) {
      await interaction.reply({ content: '❌ This command can only be used in a server.', flags: MessageFlags.Ephemeral });
      return;
    }

    await interaction.deferReply();

    const targetUser = interaction.options.getUser('user') || interaction.user;
    const userId = targetUser.id;
    const guildId = interaction.guildId;

    // Get user's timezone from settings, default to UTC
    const db = getDb();
    const tzRow = await new Promise<any>((resolve, reject) => {
      db.get(
        'SELECT timezone FROM user_settings WHERE user_id = ?',
        [userId],
        (err, row) => {
          if (err) reject(err);
          else resolve(row);
        }
      );
    });

    const timezone = resolveTimeZone(tzRow?.timezone);

    // Get today's date range in the user's timezone (proper UTC bounds)
    const now = new Date();
    const { start: startOfDay, end: endOfDay } = getDayBoundsInTimeZone(now, timezone);

    // Get all sessions from today
    const sessions: any[] = await new Promise((resolve, reject) => {
      db.all(
        `SELECT * FROM sessions 
         WHERE user_id = ? 
         AND datetime(join_time) >= datetime(?)
         AND datetime(join_time) < datetime(?)
         ORDER BY join_time ASC`,
        [userId, startOfDay.toISOString(), endOfDay.toISOString()],
        (err, rows) => {
          if (err) reject(err);
          else resolve(rows || []);
        }
      );
    });

    // Get all breaks from today
    const breaks: any[] = await new Promise((resolve, reject) => {
      db.all(
        `SELECT * FROM breaks 
         WHERE user_id = ? 
         AND datetime(start_time) >= datetime(?)
         AND datetime(start_time) < datetime(?)`,
        [userId, startOfDay.toISOString(), endOfDay.toISOString()],
        (err, rows) => {
          if (err) reject(err);
          else resolve(rows || []);
        }
      );
    });

    // Calculate statistics
    const totalFocusTime = sessions.reduce((sum, s) => {
      if (s.duration_minutes) return sum + s.duration_minutes;
      if (s.leave_time) {
        return sum + Math.floor((new Date(s.leave_time).getTime() - new Date(s.join_time).getTime()) / (1000 * 60));
      }
      return sum;
    }, 0);

    const totalBreakTime = breaks.reduce((sum, b) => sum + (b.break_duration_minutes || 0), 0);

    // Categorize tasks (Notion when connected, otherwise Google Calendar)
    const calendarEvents = new Map<string, any>();
    const tasks = await getUserTasks(guildId, userId, startOfDay, endOfDay).catch(error => {
      console.error('Error loading tasks for progress:', error);
      return [];
    });
    for (const task of tasks) {
      calendarEvents.set(task.id, {
        id: task.id,
        name: task.name,
        startTime: task.start,
      });
    }

    // Group sessions by task
    // Use task_id as key to prevent combining tasks with same name but different events
    const taskMap = new Map<string, {
      name: string;
      startTime?: Date;
      sessions: any[];
      totalDuration: number;
      completed: boolean;
      late: boolean;
      eventInstances: Array<{ id: string; start: Date }>; // Track all event instances for this task
    }>();

    for (const session of sessions) {
      // Use task_id and task_name combination to prevent merging different events with same name
      const taskKey = session.task_id ? `${session.task_id}_${session.task_name || 'unnamed'}` : 'no_task';
      
      if (!taskMap.has(taskKey)) {
        taskMap.set(taskKey, {
          name: session.task_name || 'General Focus',
          startTime: session.task_start_time ? new Date(session.task_start_time) : undefined,
          sessions: [],
          totalDuration: 0,
          completed: false,
          late: false,
          eventInstances: [],
        });
      }

      const task = taskMap.get(taskKey)!;
      task.sessions.push(session);
      
      // Track event instances for late detection
      if (session.task_id && session.task_start_time) {
        const existingInstance = task.eventInstances.find(e => e.id === session.task_id);
        if (!existingInstance) {
          task.eventInstances.push({
            id: session.task_id,
            start: new Date(session.task_start_time),
          });
        }
      }
      
      const duration = session.duration_minutes || 
        (session.leave_time ? Math.floor((new Date(session.leave_time).getTime() - new Date(session.join_time).getTime()) / (1000 * 60)) : 0);
      task.totalDuration += duration;

      if (session.completion_type === 'finished') {
        task.completed = true;
      }
    }

    // Determine late status using isLateForTaskGroup for tasks with multiple blocks
    for (const [taskKey, task] of taskMap.entries()) {
      if (task.eventInstances.length > 0) {
        const now = new Date();
        task.late = isLateForTaskGroup(task.sessions, task.eventInstances, now);
      }
    }

    // Find missed tasks (past calendar tasks with no sessions). Future
    // tasks later today should not be marked as missed yet.
    const nowForMissed = new Date();
    const missedTasks: any[] = [];
    for (const [eventId, event] of calendarEvents.entries()) {
      if (event.startTime && event.startTime.getTime() > nowForMissed.getTime()) continue;
      const hasSession = Array.from(taskMap.values()).some(t =>
        t.name === event.name || sessions.some(s => s.task_id === eventId)
      );

      if (!hasSession) {
        missedTasks.push(event);
      }
    }

    // Build embed
    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle('📊 Today\'s Focus Progress')
      .setDescription(`Progress report for <@${userId}> • ${timezone}`)
      .setTimestamp();

    // Add overview
    const focusHours = Math.floor(totalFocusTime / 60);
    const focusMinutes = totalFocusTime % 60;
    const breakHours = Math.floor(totalBreakTime / 60);
    const breakMinutes = totalBreakTime % 60;

    const completedCount = Array.from(taskMap.values()).filter(t => t.completed).length;
    const totalTasks = taskMap.size + missedTasks.length;

    embed.addFields({
      name: '⏱️ Time Summary',
      value: `Focus: ${focusHours}h ${focusMinutes}m\nBreaks: ${breakHours}h ${breakMinutes}m\nTasks: ${completedCount}/${totalTasks} completed`,
      inline: false,
    });

    // Add completed tasks
    const completed = Array.from(taskMap.values()).filter(t => t.completed);
    if (completed.length > 0) {
      const completedText = completed.map(t => {
        const hours = Math.floor(t.totalDuration / 60);
        const minutes = t.totalDuration % 60;
        const timeStr = hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
        const taskName = t.name.length > 20 ? t.name.substring(0, 17) + '...' : t.name;
        return `✅ ${taskName} (${timeStr})${t.late ? ' (Late ⚠️)' : ''}`;
      }).join('\n');
      
      embed.addFields({
        name: '✅ Completed Tasks',
        value: completedText,
        inline: false,
      });
    }

    // Add incomplete tasks with sessions
    const incomplete = Array.from(taskMap.values()).filter(t => !t.completed);
    if (incomplete.length > 0) {
      const incompleteText = incomplete.map(t => {
        const hours = Math.floor(t.totalDuration / 60);
        const minutes = t.totalDuration % 60;
        const timeStr = hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
        const taskName = t.name.length > 20 ? t.name.substring(0, 17) + '...' : t.name;
        return `⏸️ ${taskName} (${timeStr})${t.late ? ' (Late ⚠️)' : ''}`;
      }).join('\n');
      
      embed.addFields({
        name: '⏸️ Unfinished Tasks',
        value: incompleteText,
        inline: false,
      });
    }

    // Add missed tasks
    if (missedTasks.length > 0) {
      const missedText = missedTasks.map(t => {
        const taskName = t.name.length > 20 ? t.name.substring(0, 17) + '...' : t.name;
        const timeStr = t.startTime ? formatTimeInTimeZone(t.startTime, timezone) : '';
        return `❌ ${taskName}${timeStr ? ` (${timeStr})` : ''}`;
      }).slice(0, 5).join('\n');
      
      embed.addFields({
        name: '❌ Missed Tasks',
        value: missedText + (missedTasks.length > 5 ? `\n_...and ${missedTasks.length - 5} more_` : ''),
        inline: false,
      });
    }

    if (sessions.length === 0 && missedTasks.length === 0) {
      embed.setDescription('No focus activity recorded today. Start a session to track your progress!');
    }

    await interaction.editReply({ embeds: [embed] });
  } catch (error) {
    console.error('Error executing progress command:', error);
    
    if (interaction.deferred) {
      await interaction.editReply({
        content: '❌ An error occurred while fetching your progress.',
      });
    } else {
      await interaction.reply({
        content: '❌ An error occurred while fetching your progress.',
        flags: MessageFlags.Ephemeral,
      });
    }
  }
}
