import { Events, VoiceState, Client } from 'discord.js';
import {
  logSessionStart as dbLogSessionStart,
  getActiveBreak,
  logBreakEnd,
  getActiveSession,
} from '../database/queries';
import {
  logSessionStart,
  scheduleSessionTimeout,
  cancelSessionTimeout,
  cancelBreakTimeout,
  clearBreakStatus,
  promptPreviousTimeoutReview,
  refreshBreakReminder,
} from '../services/sessionService';
import { findTaskForNewSession } from '../utils/taskUtils';
import { loadConfig } from '../utils/config';
import { getDb } from '../database/db';
import { dbRun } from '../database/helpers';
import { resolveDisplayName } from '../utils/userNames';
import {
  handleVoiceJoinForHeartCoherence,
  handleVoiceLeaveForHeartCoherence,
  requireEnvPhotoOnSessionStart,
} from '../services/prebuiltHabitService';

export const name = Events.VoiceStateUpdate;

async function handleJoinedFocusChannel(
  client: Client,
  guildId: string,
  userId: string,
  userName: string
): Promise<void> {
  const existingSession = await getActiveSession(userId);

  if (existingSession) {
    cancelSessionTimeout(guildId, userId);
    console.log(`🔄 ${userName} rejoined existing session`);
  } else {
    const sessionId = await dbLogSessionStart(userId, userName);
    await dbRun(getDb(), 'UPDATE sessions SET guild_id = ? WHERE id = ?', [guildId, sessionId]);
    console.log(`✅ ${userName} joined focus session`);

    // Auto-associate with a current/upcoming task, or fall back to the most
    // recent unfinished task from earlier today (which counts as late).
    const task = await findTaskForNewSession(guildId, userId);
    if (task) {
      await dbRun(
        getDb(),
        'UPDATE sessions SET task_id = ?, task_name = ?, task_start_time = ? WHERE id = ?',
        [task.id, task.name, task.startTime, sessionId]
      );
      console.log(`📋 Auto-linked session to task: ${task.name}${task.fromUnfinished ? ' (unfinished/late)' : ''}`);
    }

    await logSessionStart(client, guildId, userId, userName, sessionId);
    await refreshBreakReminder(client, guildId, userId);
    await promptPreviousTimeoutReview(client, guildId, userId, sessionId);
    await requireEnvPhotoOnSessionStart(client, guildId, userId);
  }

  // Check if they're returning from a break
  const activeBreak = await getActiveBreak(userId);
  if (activeBreak) {
    const breakEndTime = new Date(activeBreak.start_time);
    breakEndTime.setMinutes(breakEndTime.getMinutes() + activeBreak.break_duration_minutes);

    const returnedOnTime = new Date() <= new Date(breakEndTime.getTime() + 5 * 60 * 1000);
    await logBreakEnd(userId, returnedOnTime);

    cancelBreakTimeout(guildId, userId);
    await clearBreakStatus(client, guildId, userId);
  }
}

export async function execute(oldState: VoiceState, newState: VoiceState): Promise<void> {
  try {
    if (!newState.guild) return;

    const guildConfig = loadConfig().guilds[newState.guild.id];
    const userId = newState.id;

    // Heart coherence habit: any voice channel matching the configured channel.
    if (newState.channelId && oldState.channelId !== newState.channelId) {
      await handleVoiceJoinForHeartCoherence(newState.client, newState.guild.id, userId, newState.channelId);
    }
    if (oldState.channelId && oldState.channelId !== newState.channelId) {
      handleVoiceLeaveForHeartCoherence(userId, oldState.channelId);
    }

    if (!guildConfig || !guildConfig.voiceChannelId) return;

    const targetChannelId = guildConfig.voiceChannelId;
    const guildId = newState.guild.id;
    const userName =
      newState.member?.displayName ||
      (await resolveDisplayName(newState.client, guildId, userId));

    console.log(`[VOICE] ${userName}: oldChannel=${oldState.channelId} -> newChannel=${newState.channelId}, target=${targetChannelId}`);

    // Joined the target channel (from no channel or from another channel)
    if (newState.channelId === targetChannelId && oldState.channelId !== targetChannelId) {
      await handleJoinedFocusChannel(newState.client, guildId, userId, userName);
      return;
    }

    // Left the target channel (disconnected or switched to another channel)
    if (oldState.channelId === targetChannelId && newState.channelId !== targetChannelId) {
      console.log(`📤 ${userName} left focus session`);

      const activeBreak = await getActiveBreak(userId);
      if (!activeBreak) {
        scheduleSessionTimeout(newState.client, guildId, userId, userName);
      }
    }
  } catch (error) {
    console.error('Error handling voice state update:', error);
  }
}
