import { Client, Message } from 'discord.js';
import { getDb } from '../database/db';
import { dbGet, dbRun } from '../database/helpers';
import { isFeatureEnabled } from '../utils/featureFlags';
import { sendNotification } from './notificationService';

// Hot-path guard so messageCreate doesn't hit the DB for every message.
const awaitingReason = new Set<string>();

/**
 * If the breakReasonsEnabled flag is on, flag the open break as awaiting a reason
 * and ask the user to reply with it.
 */
export async function promptBreakReason(client: Client, guildId: string, userId: string): Promise<void> {
  if (!(await isFeatureEnabled(userId, 'breakReasonsEnabled'))) return;
  const brk = await dbGet<{ id: number }>(
    getDb(),
    'SELECT id FROM breaks WHERE user_id = ? AND end_time IS NULL ORDER BY start_time DESC LIMIT 1',
    [userId]
  );
  if (!brk) return;
  await dbRun(getDb(), 'UPDATE breaks SET reason_pending = 1 WHERE id = ?', [brk.id]);
  awaitingReason.add(userId);
  await sendNotification(
    client,
    guildId,
    userId,
    'session',
    '📝 What is the reason for your break? Reply with a short message and I will record it.'
  );
}

/**
 * When a user has a pending break reason, treat their next message as the reason.
 * Returns true when the message was consumed.
 */
export async function recordBreakReasonFromMessage(message: Message): Promise<boolean> {
  const userId = message.author.id;
  // shortcut: awaitingReason is in-memory, so a restart drops an unanswered prompt; rehydrate from breaks.reason_pending if this matters.
  if (!awaitingReason.has(userId)) return false;

  const db = getDb();
  const pending = await dbGet<{ id: number }>(
    db,
    'SELECT id FROM breaks WHERE user_id = ? AND reason_pending = 1 AND end_time IS NULL ORDER BY start_time DESC LIMIT 1',
    [userId]
  );
  awaitingReason.delete(userId);
  if (!pending) return false;

  const reason = message.content.trim().slice(0, 500);
  await dbRun(db, 'UPDATE breaks SET reason = ?, reason_pending = 0 WHERE id = ?', [reason || null, pending.id]);
  if (message.channel.isSendable()) {
    await message
      .reply({ content: reason ? '✅ Break reason recorded.' : 'Break reason skipped.', allowedMentions: { parse: [] } })
      .catch(() => undefined);
  }
  return true;
}
