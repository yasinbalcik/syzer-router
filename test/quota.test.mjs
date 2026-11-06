import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claudeQuota, codexQuota, googleQuota, quotaTime } from '../src/quota.mjs';
import { adapters } from '../src/adapters/index.mjs';
import { Pool } from '../src/pool.mjs';
import { RouterError } from '../src/util.mjs';

const json = data => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
const reset = '2026-11-12T08:00:00Z';
test('Claude retains only reported periods, model scopes and exact reset times', () => {
  const q = claudeQuota({ five_hour: { utilization: 73, resets_at: reset }, seven_day: { utilization: 10, resets_at: reset }, seven_day_sonnet: null, seven_day_opus: { utilization: 0, resets_at: null }, extra_usage: { is_enabled: false } });
  assert.equal(q.windows.length, 3);
  assert.equal(q.windows[0].remainingPercent, 27);
  assert.equal(q.windows[0].resetAt, Date.parse(reset));
  assert.equal(q.windows[2].group, 'opus');
  assert.equal(q.windows[2].usedPercent, 0);
  assert.equal(q.windows[2].resetAt, undefined);
  assert.deepEqual(claudeQuota({ five_hour: null, seven_day: { utilization: 100 } }).windows.map(w => w.label), ['Haftalık']);
});
test('Codex labels duration rather than primary/secondary position including monthly free plans', () => {
  for (const [seconds, label] of [[604800, 'Haftalık'], [2592000, '30 günlük'], [18000, '5 saatlik']]) {
    const q = codexQuota({ plan_type: 'free', rate_limit: { primary_window: { used_percent: 12, limit_window_seconds: seconds, reset_at: 1794470400 }, secondary_window: null } });
    assert.equal(q.windows.length, 1); assert.equal(q.windows[0].label, label);
    assert.equal(q.windows[0].remainingPercent, 88); assert.equal(q.windows[0].resetAt, 1794470400000);
  }
});
test('Codex supports additional/model and review limits without leaking identity', () => {
  const period = { used_percent: 60, limit_window_seconds: 18000, reset_after_seconds: 100 };
  const q = codexQuota({ email: 'private@example.test', account_id: 'private-id', rate_limit: { primary_window: period }, code_review_rate_limit: { secondary_window: { ...period, limit_window_seconds: 604800 } }, additional_rate_limits: [{ limit_name: 'Fast model', rate_limit: { primary_window: period } }] }, 1000000);
  assert.deepEqual(q.windows.map(w => w.group), [undefined, 'Kod inceleme', 'Fast model']);
  assert.equal(q.windows[0].resetAt, 1100000);
  assert.ok(!JSON.stringify(q).includes('private'));
});
test('Missing quota values stay unknown and percentages are bounded', () => {
  assert.equal(googleQuota({ buckets: [{ modelId: 'unknown' }] }).windows[0].usedPercent, undefined);
  assert.equal(claudeQuota({ five_hour: { utilization: null } }).windows.length, 0);
  assert.equal(claudeQuota({ five_hour: { utilization: 120 } }).windows[0].usedPercent, 100);
  assert.equal(quotaTime('invalid'), undefined);
});
test('Antigravity keeps grouped short/weekly periods and model fallback resets', () => {
  const q = googleQuota({ groups: ['Gemini Models', 'Claude and GPT models'].map(displayName => ({ displayName, buckets: [{ bucketId: `${displayName}-weekly`, window: 'weekly', remainingFraction: 0.92, resetTime: reset }, { bucketId: `${displayName}-5h`, window: '5h', remainingFraction: 1 }] })) });
  assert.equal(q.windows.length, 4); assert.equal(q.windows[0].group, 'Gemini Models');
  assert.equal(q.windows[0].label, 'Haftalık'); assert.equal(q.windows[1].label, '5 saatlik');
  assert.equal(q.windows[0].resetAt, Date.parse(reset));
  assert.equal(googleQuota({ buckets: [{ modelId: 'm', remainingFraction: 0.5, resetTime: reset }] }).windows[0].remainingPercent, 50);
});
test('Quota adapters use read-only endpoints, account headers and summary fallback', async () => {
  const account = { secret: { accessToken: 'access', accountId: 'workspace', projectId: 'project' } };
  for (const [type, mode, path, payload] of [['anthropic', 'claude', '/api/oauth/usage', { seven_day: { utilization: 20 } }], ['codex-responses', 'codex', '/wham/usage', { rate_limit: { primary_window: { used_percent: 20, limit_window_seconds: 604800 } } }]]) {
    const q = await adapters[type].quota(account, { provider: { oauth: { mode } }, fetch: async (url, init) => {
      assert.ok(url.endsWith(path)); assert.equal(init.headers.authorization, 'Bearer access');
      if (mode === 'codex') assert.equal(init.headers['ChatGPT-Account-Id'], 'workspace');
      else assert.equal(init.headers['anthropic-beta'], 'oauth-2025-04-20');
      assert.equal(init.redirect, 'error'); return json(payload);
    } });
    assert.equal(q.windows[0].label, 'Haftalık');
  }
  const urls = [];
  const q = await adapters['google-code-assist'].quota(account, { provider: { oauth: { mode: 'antigravity' } }, fetch: async url => { urls.push(url); return urls.length === 1 ? new Response('', { status: 404 }) : json({ buckets: [{ modelId: 'm', remainingFraction: 0.5, resetTime: reset }] }); } });
  assert.ok(urls[0].endsWith(':retrieveUserQuotaSummary')); assert.ok(urls[1].endsWith(':retrieveUserQuota')); assert.equal(q.windows[0].resetAt, Date.parse(reset));
  let calls = 0;
  await assert.rejects(adapters['google-code-assist'].quota(account, { provider: { oauth: { mode: 'antigravity' } }, fetch: async () => { calls++; return new Response('', { status: 429 }); } }), /HTTP 429/);
  assert.equal(calls, 1, 'do not hide authorization/rate errors with misleading fallback');
});
test('Quota refresh deduplicates requests, preserves last success on errors and honors cooldown', async () => {
  let now = 1000, calls = 0, fail = false;
  let data = { providers: [{ id: 'p', type: 'fake' }], accounts: { a: { id: 'a', providerId: 'p', secret: 'secret' } } };
  const store = { get: () => data, decryptSecret: async () => ({}), update: async fn => { data = fn(structuredClone(data)); } };
  const pool = new Pool({ store, now: () => now, adapters: { fake: { quota: async () => { calls++; if (fail) throw new RouterError(429, 'Too many requests', { retryAfter: 600 }); return { windows: [{ label: 'Haftalık', usedPercent: 50 }] }; } } } });
  await Promise.all([pool.refreshQuota('a'), pool.refreshQuota('a')]); assert.equal(calls, 1);
  assert.equal(data.accounts.a.quota.updatedAt, 1000);
  fail = true; now = 2000; await pool.refreshQuota('a');
  assert.equal(data.accounts.a.quota.windows[0].usedPercent, 50);
  assert.equal(data.accounts.a.quota.updatedAt, 1000); assert.equal(data.accounts.a.quota.checkedAt, 2000);
  assert.equal(data.accounts.a.quota.retryAt, 602000);
  await pool.refreshQuota('a'); assert.equal(calls, 2);
  now = 603000; fail = false; await pool.refreshQuota('a');
  assert.equal(data.accounts.a.quota.error, undefined); assert.equal(data.accounts.a.quota.retryAt, undefined);
});
