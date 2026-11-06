import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activity, quotaAlert, remainingQuota } from '../src/activity.mjs';

const now = 1800000000000;
const base = () => ({ accounts: { a: { providerId: 'grok' } }, notificationSettings: { enabled: true, threshold: 20 } });
const quota = (percent, resetAt = now + 600000) => ({ windows: [{ remainingPercent: percent, resetAt }], updatedAt: now });

test('low-quota alerts are once per crossing and reset window, never from errors or expired/unknown periods', () => {
  let d = quotaAlert(base(), 'a', quota(20), now);
  assert.equal(d.pendingNotifications.length, 1);
  assert.equal(d.activity[0].type, 'quota_low');
  d = quotaAlert(d, 'a', quota(15), now + 1000);
  assert.equal(d.pendingNotifications.length, 1);
  d = quotaAlert(d, 'a', quota(80), now + 2000);
  d = quotaAlert(d, 'a', quota(10), now + 3000);
  assert.equal(d.pendingNotifications.length, 2);
  d = quotaAlert(d, 'a', quota(10, now + 1200000), now + 4000);
  assert.equal(d.pendingNotifications.length, 3, 'a new provider reset period may alert again');
  for (const q of [{ ...quota(1), error: 'failed' }, quota(1, now - 1), { windows: [] }, { balance: { amount: 0 } }]) assert.deepEqual(quotaAlert(d, 'a', q, now), d);
  const off = quotaAlert({ ...base(), notificationSettings: { enabled: false, threshold: 20 } }, 'a', quota(0), now);
  assert.equal(off.pendingNotifications, undefined);
  assert.equal(remainingQuota(quota(37), now).percent, 37);
});

test('activity is bounded and preserves only caller-supplied operational fields', () => {
  let d = {};
  for (let i = 0; i < 250; i++) d = activity(d, { type: 'route_changed', accountId: `a${i}` }, now + i);
  assert.equal(d.activity.length, 200);
  assert.equal(d.activity[0].accountId, 'a50');
  assert.equal(d.activity.at(-1).at, now + 249);
  assert.ok(d.activity[0].id);
});
