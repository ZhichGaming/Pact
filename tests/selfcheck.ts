import assert from 'assert';
import { NOTIFICATION_FEATURES, parseRouteInput } from '../src/services/notificationService';
import { FEATURE_FLAGS } from '../src/utils/featureFlags';
import { isExpiredInteractionError } from '../src/utils/interactionResponses';
import { applyFailure, formatMinutesAsHHMM, parseHHMMToMinutes } from '../src/services/customHabitService';
import { parseReviewDay, resolveReviewDay } from '../src/services/productivityReviewService';
import { averageAlertsPerActiveDay } from '../src/services/statsService';
import {
  DEFAULT_ENV_WINDOW_MINUTES,
  DEFAULT_HEART_WINDOW_MINUTES,
  envWindowMinutes,
  heartWindowMinutes,
} from '../src/services/prebuiltHabitService';

let checks = 0;
const check = (name: string, fn: () => void) => {
  fn();
  checks++;
  console.log(`  ✓ ${name}`);
};

check('parseRouteInput: dm is case-insensitive', () => {
  assert.deepStrictEqual(parseRouteInput('dm'), { mode: 'dm' });
  assert.deepStrictEqual(parseRouteInput(' DM '), { mode: 'dm' });
});

check('parseRouteInput: channel name or ID becomes a channel route', () => {
  assert.deepStrictEqual(parseRouteInput('123456789'), { mode: 'channel', channel: '123456789' });
  assert.deepStrictEqual(parseRouteInput('#general'), { mode: 'channel', channel: '#general' });
});

check('parseRouteInput: empty input is ignored', () => {
  assert.strictEqual(parseRouteInput(''), null);
  assert.strictEqual(parseRouteInput('   '), null);
});

check('notification features are unique', () => {
  const keys = NOTIFICATION_FEATURES.map(f => f.key);
  assert.strictEqual(new Set(keys).size, keys.length);
  assert.ok(keys.includes('daily_summary'));
  assert.ok(keys.includes('break_reminder'));
  assert.ok(keys.includes('session'));
  assert.ok(keys.includes('calendar'));
});

check('expired interaction errors are detected by code', () => {
  assert.ok(isExpiredInteractionError({ code: 10062 }));
  assert.ok(isExpiredInteractionError({ rawError: { code: 40060 } }));
  assert.ok(!isExpiredInteractionError({ status: 503 }));
  assert.ok(!isExpiredInteractionError(new Error('boom')));
});

check('feature flags fit in one select menu and have unique names', () => {
  assert.ok(FEATURE_FLAGS.length <= 25, 'Discord select menus allow at most 25 options');
  assert.strictEqual(new Set(FEATURE_FLAGS.map(f => f.name)).size, FEATURE_FLAGS.length);
});

check('retired feature flags are removed', () => {
  const names: string[] = FEATURE_FLAGS.map(f => f.name);
  for (const retired of ['dmFocusEnabled', 'realityCalendarEnabled', 'heartCoherenceEnabled', 'environmentHabitEnabled']) {
    assert.ok(!names.includes(retired), `${retired} should no longer be a feature flag`);
  }
});

check('habit time helpers round-trip', () => {
  assert.strictEqual(formatMinutesAsHHMM(0), '00:00');
  assert.strictEqual(formatMinutesAsHHMM(1439), '23:59');
  assert.strictEqual(formatMinutesAsHHMM(1440), '00:00');
  assert.strictEqual(parseHHMMToMinutes('23:59'), 1439);
  assert.strictEqual(parseHHMMToMinutes('7:05'), 425);
  assert.strictEqual(parseHHMMToMinutes('25:00'), null);
  assert.strictEqual(parseHHMMToMinutes('abc'), null);
});

check('habit streak failure rules', () => {
  assert.deepStrictEqual(applyFailure(3, 0), { streak: 2, misses: 1 });
  assert.deepStrictEqual(applyFailure(3, 1), { streak: 0, misses: 2 });
  assert.deepStrictEqual(applyFailure(1, 0), { streak: 0, misses: 1 });
  assert.deepStrictEqual(applyFailure(0, 0), { streak: 0, misses: 1 });
});

check('prebuilt habit windows fall back to defaults', () => {
  assert.strictEqual(heartWindowMinutes({}), DEFAULT_HEART_WINDOW_MINUTES);
  assert.strictEqual(heartWindowMinutes({ windowMinutes: 30 }), 30);
  assert.strictEqual(heartWindowMinutes({ windowMinutes: -5 }), DEFAULT_HEART_WINDOW_MINUTES);
  assert.strictEqual(envWindowMinutes({ mode: 'daily', examples: [] }), DEFAULT_ENV_WINDOW_MINUTES);
  assert.strictEqual(envWindowMinutes({ mode: 'daily', examples: [], windowMinutes: 5 }), 5);
  assert.strictEqual(envWindowMinutes({ mode: 'daily', examples: [], windowMinutes: 0 }), DEFAULT_ENV_WINDOW_MINUTES);
});

check('weekly review day parsing accepts weekdays and falls back to Monday', () => {
  assert.strictEqual(parseReviewDay('Tuesday'), 'tuesday');
  assert.strictEqual(parseReviewDay(' sunday '), 'sunday');
  assert.strictEqual(parseReviewDay('funday'), null);
  assert.strictEqual(resolveReviewDay('friday'), 'friday');
  assert.strictEqual(resolveReviewDay(null), 'monday');
});

check('accountability alerts per active day avoids divide by zero', () => {
  assert.strictEqual(averageAlertsPerActiveDay(3, 0), 0);
  assert.strictEqual(averageAlertsPerActiveDay(3, 2), 1.5);
});

console.log(`\n✅ selfcheck passed (${checks} checks)`);
