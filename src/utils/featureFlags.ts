import { getDb } from '../database/db';
import { dbAll, dbRun } from '../database/helpers';

export type FeatureFlagName =
  | 'voiceReminderEnabled'
  | 'calendarJustificationsEnabled'
  | 'productivityReviewEnabled'
  | 'selfRegulationEnabled'
  | 'habitTrackingEnabled'
  | 'breakReasonsEnabled';

export type FeatureFlagState = Record<FeatureFlagName, boolean>;

export const FEATURE_FLAGS: Array<{
  name: FeatureFlagName;
  label: string;
  description: string;
  defaultValue: boolean;
}> = [
  {
    name: 'voiceReminderEnabled',
    label: 'Voice reminder',
    description: 'Ping you when a calendar task starts and you are not in the focus channel.',
    defaultValue: false,
  },
  {
    name: 'calendarJustificationsEnabled',
    label: 'Task change justifications',
    description: 'Ask you to justify same-day calendar task changes with /justify.',
    defaultValue: false,
  },
  {
    name: 'productivityReviewEnabled',
    label: 'Weekly productivity review',
    description: 'Send your weekly improved/unchanged/declined productivity report.',
    defaultValue: false,
  },
  {
    name: 'selfRegulationEnabled',
    label: 'STOP/START/CONTINUE',
    description: 'Weekly self-regulation plans, next-day pings, and review feedback.',
    defaultValue: false,
  },
  {
    name: 'habitTrackingEnabled',
    label: 'Habit tracker',
    description: 'Custom habits and toggleable prebuilt habits with deadlines and streaks.',
    defaultValue: false,
  },
  {
    name: 'breakReasonsEnabled',
    label: 'Break reasons',
    description: 'Ask for a reason when you start a break and record your reply.',
    defaultValue: false,
  },
];

function emptyFeatureState(): FeatureFlagState {
  const state = {} as FeatureFlagState;
  for (const flag of FEATURE_FLAGS) state[flag.name] = flag.defaultValue;
  return state;
}

export async function getUserFeatureFlags(userId: string): Promise<FeatureFlagState> {
  const state = emptyFeatureState();
  const rows = await dbAll<{ feature: string; enabled: number }>(
    getDb(),
    'SELECT feature, enabled FROM user_feature_flags WHERE user_id = ?',
    [userId]
  );
  for (const row of rows) {
    if (row.feature in state) {
      state[row.feature as FeatureFlagName] = Number(row.enabled) !== 0;
    }
  }
  return state;
}

export async function isFeatureEnabled(userId: string, feature: FeatureFlagName): Promise<boolean> {
  const flags = await getUserFeatureFlags(userId);
  return flags[feature];
}

export async function setFeatureEnabled(
  userId: string,
  feature: FeatureFlagName,
  enabled: boolean
): Promise<FeatureFlagState> {
  await dbRun(
    getDb(),
    `INSERT INTO user_feature_flags (user_id, feature, enabled, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(user_id, feature) DO UPDATE SET
       enabled = excluded.enabled,
       updated_at = datetime('now')`,
    [userId, feature, enabled ? 1 : 0]
  );
  return getUserFeatureFlags(userId);
}
