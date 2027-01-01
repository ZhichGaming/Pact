import { Client, Message, TextChannel } from 'discord.js';
import { getDb } from '../database/db';
import { dbAll, dbGet, dbRun } from '../database/helpers';
import { loadConfig } from '../utils/config';

export type NotificationFeature = 'daily_summary' | 'break_reminder' | 'session' | 'calendar';

export const NOTIFICATION_FEATURES: Array<{ key: NotificationFeature; label: string; description: string }> = [
  { key: 'daily_summary', label: 'Daily summary', description: 'Daily summary and weekly review messages' },
  { key: 'break_reminder', label: 'Break reminders', description: 'Hourly break reminder and break-end pings' },
  { key: 'session', label: 'Focus interface', description: 'Session start/complete messages and buttons (DM or channel)' },
  { key: 'calendar', label: 'Calendar notices', description: 'Task start reminders and change justifications' },
];

export interface NotificationRoute {
  mode: 'dm' | 'channel';
  channelId: string | null;
}

export type NotificationPayload = string | { content?: string; embeds?: any[]; components?: any[]; files?: any[] };

function legacyRouteFromSettings(feature: NotificationFeature, settings: any): NotificationRoute {
  const dmEnabled = Boolean(Number(settings?.dm_summary_enabled));
  if (dmEnabled) return { mode: 'dm', channelId: null };
  const channelId =
    feature === 'daily_summary'
      ? settings?.daily_summary_channel_id || settings?.personal_channel_id || null
      : settings?.personal_channel_id || settings?.daily_summary_channel_id || null;
  return { mode: 'channel', channelId };
}

async function legacyRoute(userId: string, feature: NotificationFeature): Promise<NotificationRoute> {
  const settings = await dbGet<any>(
    getDb(),
    'SELECT personal_channel_id, daily_summary_channel_id, dm_summary_enabled FROM user_settings WHERE user_id = ?',
    [userId]
  );
  return legacyRouteFromSettings(feature, settings);
}

export async function getNotificationRoute(
  userId: string,
  feature: NotificationFeature
): Promise<NotificationRoute> {
  const row = await dbGet<{ mode: string; channel_id?: string | null }>(
    getDb(),
    'SELECT mode, channel_id FROM notification_routes WHERE user_id = ? AND feature = ?',
    [userId, feature]
  );
  if (row) {
    return { mode: row.mode === 'dm' ? 'dm' : 'channel', channelId: row.channel_id ?? null };
  }
  return legacyRoute(userId, feature);
}

export async function setNotificationRoute(
  userId: string,
  feature: NotificationFeature,
  mode: 'dm' | 'channel',
  channelId: string | null
): Promise<void> {
  await dbRun(
    getDb(),
    `INSERT INTO notification_routes (user_id, feature, mode, channel_id, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(user_id, feature) DO UPDATE SET
       mode = excluded.mode,
       channel_id = excluded.channel_id,
       updated_at = datetime('now')`,
    [userId, feature, mode, mode === 'dm' ? null : channelId]
  );
}

export async function getNotificationRoutes(userId: string): Promise<Record<NotificationFeature, NotificationRoute>> {
  const [rows, settings] = await Promise.all([
    dbAll<{ feature: string; mode: string; channel_id?: string | null }>(
      getDb(),
      'SELECT feature, mode, channel_id FROM notification_routes WHERE user_id = ?',
      [userId]
    ),
    dbGet<any>(
      getDb(),
      'SELECT personal_channel_id, daily_summary_channel_id, dm_summary_enabled FROM user_settings WHERE user_id = ?',
      [userId]
    ),
  ]);
  const explicit = new Map(rows.map(row => [row.feature, row]));
  const routes = {} as Record<NotificationFeature, NotificationRoute>;
  for (const { key } of NOTIFICATION_FEATURES) {
    const row = explicit.get(key);
    routes[key] = row
      ? { mode: row.mode === 'dm' ? 'dm' : 'channel', channelId: row.channel_id ?? null }
      : legacyRouteFromSettings(key, settings);
  }
  return routes;
}

async function resolveChannel(client: Client, guildId: string, channelId: string | null | undefined): Promise<TextChannel | null> {
  if (!channelId) return null;
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return null;
  let channel: any = guild.channels.cache.get(channelId);
  if (!channel) {
    channel = await guild.channels.fetch(channelId).catch(() => null);
  }
  if (channel && channel.isTextBased() && 'send' in channel) return channel as TextChannel;
  return null;
}

/**
 * Deliver a notification using the user's configured route for that feature.
 * Falls back to the guild log channel for session/break notices when no route
 * destination is usable.
 */
export async function sendNotification(
  client: Client,
  guildId: string,
  userId: string,
  feature: NotificationFeature,
  payload: NotificationPayload
): Promise<{ sent: boolean; message?: Message }> {
  try {
    const route = await getNotificationRoute(userId, feature);
    const asPayload = (typeof payload === 'string' ? { content: payload } : payload) as any;

    if (route.mode === 'dm') {
      try {
        const user = await client.users.fetch(userId);
        const message = await user.send(asPayload);
        return { sent: true, message };
      } catch (dmError) {
        console.warn(`Failed to DM ${feature} notification to ${userId}:`, dmError);
      }
    }

    const channel = await resolveChannel(client, guildId, route.channelId);
    if (channel) {
      const message = await channel.send(asPayload);
      return { sent: true, message };
    }

    if (feature === 'session' || feature === 'break_reminder') {
      const logChannelId = loadConfig().guilds[guildId]?.logChannelId;
      const logChannel = await resolveChannel(client, guildId, logChannelId);
      if (logChannel) {
        const message = await logChannel.send(asPayload);
        return { sent: true, message };
      }
    }
    return { sent: false };
  } catch (error) {
    console.error(`Error sending ${feature} notification to ${userId}:`, error);
    return { sent: false };
  }
}

/**
 * Parse a route field value: "dm" for DMs, otherwise a channel/thread ID or name.
 */
export function parseRouteInput(value: string): { mode: 'dm' | 'channel'; channel?: string } | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^dm$/i.test(trimmed)) return { mode: 'dm' };
  return { mode: 'channel', channel: trimmed };
}

export async function describeRoutes(userId: string): Promise<string> {
  const routes = await getNotificationRoutes(userId);
  return NOTIFICATION_FEATURES.map(({ key, label }) => {
    const route = routes[key];
    const dest = route.mode === 'dm' ? 'DM' : route.channelId ? `<#${route.channelId}>` : 'not configured';
    return `**${label}**: ${dest}`;
  }).join('\n');
}

// Kept for callers that want the raw rows (e.g. diagnostics).
export async function listExplicitRoutes(userId: string): Promise<Array<{ feature: string; mode: string; channel_id: string | null }>> {
  return dbAll(getDb(), 'SELECT feature, mode, channel_id FROM notification_routes WHERE user_id = ?', [userId]);
}
