import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kimiQuota, grokQuota, opencodeQuota, zcodeQuota } from '../src/quota.mjs';
import { adapters } from '../src/adapters/index.mjs';
import { Pool } from '../src/pool.mjs';
import { zcodeProjectToken } from '../src/zcode.mjs';

const reset = '2026-12-03T12:00:00Z';
const json = (d, status = 200, headers = {}) => Response.json(d, { status, headers });

test('Kimi normalizes CLI usage/limits and legacy usages, preserving zeros and unknowns', () => {
  const q = kimiQuota({ usage: { used: 0, limit: 100, reset_at: reset }, limits: [{ window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' }, detail: { limit: 50, remaining: 20, reset_in: 100 } }] }, 1000);
  assert.deepEqual(q.windows.map(w => [w.label, w.usedPercent]), [['Haftalık', 0], ['5 saatlik', 60]]);
  assert.equal(q.windows[0].resetAt, Date.parse(reset)); assert.equal(q.windows[1].resetAt, 101000);
  assert.equal(kimiQuota({ usage: { limit: 100 } }).windows[0].usedPercent, undefined);
  const legacy = kimiQuota({ usages: { limit_5h: { used_ratio: 0.25, reset_at: reset }, limit_7d: { used: 10, limit: 100 } } });
  assert.deepEqual(legacy.windows.map(w => [w.label, w.usedPercent]), [['5 saatlik', 25], ['Haftalık', 10]]);
  assert.equal(kimiQuota({ usages: { limit_5h: { used_ratio: null } } }).windows.length, 0);
});

test('Grok prefers current weekly credit percentage and separates purchased balance from caps', () => {
  const q = grokQuota({ config: { creditUsagePercent: 12.5, currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', end: reset }, monthlyLimit: { val: 100 }, used: { val: 90 }, prepaidBalance: { val: 1234 }, onDemandCap: { val: 5000 }, onDemandUsed: { val: 200 }, email: 'private' } });
  assert.equal(q.windows[0].usedPercent, 12.5); assert.equal(q.windows[0].label, 'Haftalık');
  assert.equal(q.windows[0].resetAt, Date.parse(reset)); assert.equal(q.balance.amount, 12.34);
  assert.deepEqual(q.extraUsage, { used: 2, limit: 50, currency: 'USD' });
  assert.ok(!JSON.stringify(q).includes('private'));
  assert.equal(grokQuota({ config: { monthlyLimit: { val: 100 }, used: { val: 0 }, billingPeriodEnd: reset } }).windows[0].usedPercent, 0);
  assert.equal(grokQuota({ config: { monthlyLimit: { val: 100 } } }).windows[0].usedPercent, undefined);
  assert.equal(grokQuota({ config: null }).windows.length, 0);
});

test('OpenCode exposes only returned periods with real reset timestamps', () => {
  const q = opencodeQuota({ usage: { rolling: { percent: 0, status: 'ok', resetsAt: reset }, monthly: { percent: 100, status: 'rate-limited' } } });
  assert.deepEqual(q.windows.map(w => [w.label, w.remainingPercent]), [['5 saatlik', 100], ['Aylık', 0]]);
  assert.equal(q.windows[0].resetAt, Date.parse(reset)); assert.equal(q.windows[1].resetAt, undefined);
  assert.deepEqual(opencodeQuota({}), { windows: [] });
});

test('ZCode treats percentage as a percent and duration number as a period, not a token limit', () => {
  const q = zcodeQuota({ level: 'pro', limits: [
    { type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage: 1, nextResetTime: Date.parse(reset) },
    { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 0 },
    { type: 'TIME_LIMIT', unit: 5, number: 1, usage: 100, currentValue: 20, remaining: 80, percentage: 20 },
    { type: 'unknown', percentage: 70 },
  ] });
  assert.equal(q.plan, 'pro'); assert.equal(q.windows.length, 3);
  assert.equal(q.windows[0].usedPercent, 1); assert.equal(q.windows[0].label, 'Haftalık');
  assert.equal(q.windows[0].resetAt, Date.parse(reset)); assert.equal(q.windows[1].limit, undefined);
  assert.equal(q.windows[2].group, 'MCP / araçlar'); assert.equal(q.windows[2].used, 20);
});

test('ZCode accepts live CREDIT_LIMIT payloads alongside legacy quota types', () => {
  const q = zcodeQuota({ level: 'lite', limits: [
    { type: 'CREDIT_LIMIT', unit: 3, number: 5, usage: 2000, currentValue: 0, remaining: 2000, percentage: 0 },
    { type: 'CREDIT_LIMIT', unit: 6, number: 1, usage: 10000, currentValue: 2500, remaining: 7500, percentage: 25, nextResetTime: Date.parse(reset) },
    { type: 'TIME_LIMIT', unit: 5, number: 1, usage: 100, currentValue: 20, percentage: 20 },
  ] });
  assert.equal(q.plan, 'lite'); assert.equal(q.windows.length, 3);
  assert.deepEqual(q.windows.slice(0, 2).map(w => [w.label, w.group, w.used, w.limit, w.remainingPercent]), [
    ['5 saatlik', 'Kredi', 0, 2000, 100], ['Haftalık', 'Kredi', 2500, 10000, 75],
  ]);
  assert.equal(q.windows[0].resetAt, undefined);
  assert.equal(q.windows[1].resetAt, Date.parse(reset));
});

test('Grok and regional Kimi query account usage using OAuth bearer without refresh credentials', async () => {
  for (const [type, region, expected, payload] of [
    ['grok-responses', undefined, 'https://cli-chat-proxy.grok.com/v1/billing?format=credits', { config: { creditUsagePercent: 30 } }],
    ['kimi', 'global', 'https://api.kimi.ai/coding/v1/usages', { usage: { used: 20, limit: 100 } }],
    ['kimi', 'mainland-cn', 'https://api.kimi.com/coding/v1/usages', { usage: { used: 20, limit: 100 } }],
  ]) {
    const quota = await adapters[type].quota({ secret: { accessToken: 'access', refreshToken: 'private', region, subject: 'subject' } }, { provider: {}, fetch: async (url, init) => {
      assert.equal(url, expected); assert.equal(init.method, 'GET'); assert.equal(init.redirect, 'error');
      assert.equal(init.headers.authorization, 'Bearer access'); assert.ok(!JSON.stringify(init).includes('private'));
      if (type === 'grok-responses') { assert.equal(init.headers['X-XAI-Token-Auth'], 'xai-grok-cli'); assert.equal(init.headers['x-userid'], 'subject'); assert.ok(init.headers['x-grok-client-version']); }
      return json(payload);
    } });
    assert.equal(quota.windows.length, 1);
  }
});

test('OpenCode usage sends the selected organization header and uses alias only for missing routes', async () => {
  let calls = 0;
  const q = await adapters['opencode-go'].quota({ secret: { accessToken: 'access', orgId: 'org' } }, { fetch: async (url, init) => {
    assert.equal(init.headers['x-opencode-org-id'], 'org'); assert.equal(init.headers.authorization, 'Bearer access');
    calls++; if (calls === 1) { assert.equal(url, 'https://opencode.ai/inference/go/v1/usage'); return json({}, 404); }
    assert.equal(url, 'https://opencode.ai/zen/go/v1/usage'); return json({ usage: { rolling: { percent: 25 } } });
  } });
  assert.equal(calls, 2); assert.equal(q.windows[0].remainingPercent, 75);
  for (const status of [401, 403, 429, 500]) {
    let count = 0;
    await assert.rejects(adapters['opencode-go'].quota({ secret: {} }, { fetch: async () => { count++; return json({ secret: 'must-not-show' }, status, { 'retry-after': '120' }); } }), err => {
      assert.equal(err.status, status); assert.equal(err.retryAfter, '120'); assert.ok(!err.message.includes('must-not-show')); return true;
    });
    assert.equal(count, 1);
  }
});

test('ZCode usage reuses the project token and sends it raw, never the OAuth login token', async () => {
  const secret = { accessToken: 'private-oauth', subject: 'user' };
  await zcodeProjectToken(secret, { fetch: async url => {
    if (url.endsWith('/login')) return json({ code: 200, data: { accessToken: 'biz' } });
    if (url.endsWith('/getCustomerInfo')) return json({ code: 200, data: { organizations: [{ organizationId: 'org', projects: [{ projectId: 'project' }] }] } });
    if (url.endsWith('/api_keys')) return json({ code: 200, data: [{ name: 'zcode-api-key', apiKey: 'key-id' }] });
    if (url.endsWith('/access_tokens')) return json({ code: 200, data: { accessToken: 'project-token', tokenType: 'Bearer', expiresIn: 3600, expiresAt: Date.now() / 1000 + 3600 } });
    throw new Error('Unexpected URL');
  } });
  const q = await adapters.zcode.quota({ secret }, { fetch: async (url, init) => {
    assert.equal(url, 'https://api.z.ai/api/monitor/usage/quota/limit'); assert.equal(init.method, 'GET');
    assert.equal(init.headers.authorization, 'project-token'); assert.ok(!JSON.stringify(init).includes('private-oauth'));
    return json({ code: 200, success: true, data: { limits: [{ type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 45 }] } });
  } });
  assert.equal(q.windows[0].usedPercent, 45);
  await assert.rejects(adapters.zcode.quota({ secret }, { fetch: async () => json({ code: 500, msg: 'private' }) }), /sorguyu reddetti/);
});

test('Malformed provider usage preserves previous successful measurements and rate limits retain cooldown', async () => {
  let state = { providers: [{ id: 'p', type: 'opencode-go' }], accounts: { a: { id: 'a', providerId: 'p', secret: 'encrypted', quota: { windows: [{ label: 'Haftalık', usedPercent: 50 }], updatedAt: 1000 } } } };
  const store = { get: () => state, decryptSecret: async () => ({ accessToken: 'access', orgId: 'org' }), update: async fn => { state = fn(structuredClone(state)); } };
  let calls = 0;
  const pool = new Pool({ store, adapters, now: () => 2000, fetch: async () => { calls++; return json({}, 429, { 'retry-after': '600' }); } });
  const result = await pool.refreshQuota('a'); assert.equal(result.ok, false);
  assert.equal(state.accounts.a.quota.windows[0].usedPercent, 50); assert.equal(state.accounts.a.quota.updatedAt, 1000);
  assert.equal(state.accounts.a.quota.retryAt, 602000); await pool.refreshQuota('a'); assert.equal(calls, 1);
  await assert.rejects(adapters.kimi.quota({ secret: {} }, { fetch: async () => json({ unexpected: 'private' }) }), /tanınan kullanım/);
});
