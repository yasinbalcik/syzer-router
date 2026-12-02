import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MeasurementHistory, accountPlan } from '../src/measurement-history.mjs';
import { Pool } from '../src/pool.mjs';
import { createApp } from '../src/manager.mjs';

const at = Date.parse('2026-11-07T10:00:00Z');
const data = () => ({ providers: [{ id: 'codex', name: 'Codex', oauth: {} }], accounts: { a: { id: 'a', providerId: 'codex', label: 'A', authType: 'oauth', quota: { plan: 'free' } } }, connections: [{ id: 'c', name: 'Work' }] });
const ctx = { connectionId: 'c', providerId: 'codex', accountId: 'a', model: 'model-a', requestedModel: 'alias' };
const quota = (used, reset = at + 18000000) => ({ plan: 'free', windows: [{ id: 'main:primary', label: '5 saatlik', usedPercent: used, resetAt: reset }] });

test('history persists indefinitely, snapshots plans, paginates and never stores content or credentials', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'syzer-history-')); t.after(() => rm(dir, { recursive: true, force: true }));
  let history = new MeasurementHistory(dir), d = data();
  history.record({ ...ctx, prompt: 'SECRET_PROMPT', decisions: [{ ...ctx, reason: 'selected', token: 'SECRET_TOKEN' }] }, { input: 20, output: 4, cached: 2, secret: 'SECRET_USAGE' }, 'success', 100, at, at + 10, d);
  d.accounts.a.quota.plan = 'pro';
  history.record(ctx, null, 'success', 90, at + 400 * 86400000, at + 400 * 86400000 + 10, d);
  history.close(); history = new MeasurementHistory(dir);
  assert.equal(history.status().requests, 2);
  const report = history.report({ plan: 'free', model: 'model-a' });
  assert.equal(report.total.requests, 1); assert.equal(report.total.inputTokens, 20); assert.equal(report.requests[0].planSource, 'provider');
  assert.equal(history.report({ plan: 'pro' }).total.usageKnown, 0);
  assert.equal(history.report({ from: '2026-11-07', to: '2026-11-07' }).total.requests, 1);
  for (let i = 0; i < 105; i++) history.record(ctx, { input: 0, output: 0 }, 'success', 1, at + i, at + i, d);
  assert.equal(history.report({}).requests.length, 100); assert.equal(history.report({ offset: 100 }).requests.length, 7);
  assert.equal(history.report({ model: "' OR 1=1 --" }).total.requests, 0);
  const raw = await readFile(join(dir, 'measurements.sqlite'));
  for (const value of ['SECRET_PROMPT', 'SECRET_TOKEN', 'SECRET_USAGE']) assert.ok(!raw.includes(Buffer.from(value)));
  history.clear(); assert.equal(history.status().requests, 0); assert.equal(history.status().snapshots, 0);
});

test('automatic plan is preferred; manual fallback is used only when provider plan is unavailable', () => {
  assert.deepEqual(accountPlan({ manualPlan: 'Plus' }), { plan: 'plus', planSource: 'manual' });
  assert.deepEqual(accountPlan({ quota: { plan: 'free' }, manualPlan: 'pro' }), { plan: 'free', planSource: 'provider' });
  assert.equal(accountPlan({}).plan, 'unknown');
});

test('capacity periods exclude partial starts, mixed models, plan changes and missing token measurements', () => {
  const h = new MeasurementHistory(':memory:'), d = data();
  h.quota(d.accounts.a, quota(0), at);
  h.record(ctx, { input: 100, output: 20 }, 'success', 40, at + 1, at + 2, d);
  h.quota(d.accounts.a, quota(100), at + 3);
  let period = h.report({}).periods[0];
  assert.equal(period.complete, true); assert.equal(period.input, 100); assert.equal(period.requests, 1);
  h.record({ ...ctx, model: 'model-b' }, { input: 10, output: 2 }, 'success', 40, at + 1, at + 2, d);
  period = h.report({ model: 'model-a' }).periods[0]; assert.equal(period.complete, false); assert.equal(period.reason, 'mixed_models');
  h.clear(); h.quota(d.accounts.a, quota(10), at);
  h.record(ctx, { input: 100, output: 20 }, 'success', 40, at + 1, at + 2, d);
  h.quota(d.accounts.a, quota(100), at + 3); assert.equal(h.report({}).periods[0].reason, 'partial_start');
  h.clear(); h.quota(d.accounts.a, quota(0), at);
  h.record(ctx, null, 'success', 40, at + 1, at + 2, d);
  h.quota(d.accounts.a, quota(100), at + 3); assert.equal(h.report({}).periods[0].reason, 'missing_usage');
  h.clear(); h.quota(d.accounts.a, quota(0), at);
  h.record(ctx, { input: 0, output: 0 }, 'success', 40, at + 1, at + 2, d);
  h.quota(d.accounts.a, { ...quota(100), plan: 'plus' }, at + 3); assert.equal(h.report({}).periods[0].reason, 'plan_changed');
  h.close();
});

test('quota snapshot duplicates do not multiply periods and reset changes create new periods', () => {
  const h = new MeasurementHistory(':memory:'), d = data();
  h.quota(d.accounts.a, quota(0), at); h.quota(d.accounts.a, quota(20, at + 18000001), at + 100);
  assert.equal(h.report({}).periods.length, 1); assert.equal(h.status().snapshots, 2);
  h.quota(d.accounts.a, quota(0, at + 36000000), at + 18000000);
  assert.equal(h.report({}).periods.length, 2); h.close();
});

test('normal quota refresh archives the already fetched snapshot without additional provider requests', async () => {
  let d = { ...data(), usage: {} }, calls = 0;
  d.accounts.a.secret = 'encrypted-fixture'; d.providers[0].type = 'fixture';
  const store = { get: () => d, update: async fn => { d = fn(structuredClone(d)); } };
  const pool = new Pool({ store, now: () => at, adapters: { fixture: { quota: async () => { calls++; return quota(0); } } } });
  pool.secretOf = async () => ({}); pool.history = new MeasurementHistory(':memory:');
  await pool.refreshQuota('a');
  assert.equal(calls, 1); assert.equal(pool.history.status().snapshots, 1); assert.equal(accountPlan(d.accounts.a).plan, 'free'); pool.history.close();
});

test('model filtering does not conceal shared usage, and unrelated scoped quota is not comparable', () => {
  const h = new MeasurementHistory(':memory:'), d = data();
  h.quota(d.accounts.a, quota(0), at);
  h.record(ctx, { input: 10, output: 2 }, 'success', 1, at + 1, at + 2, d);
  h.record({ ...ctx, model: 'model-b' }, { input: 8, output: 2 }, 'success', 1, at + 1, at + 2, d);
  h.quota(d.accounts.a, quota(100), at + 3);
  assert.equal(h.report({ model: 'model-b' }).periods[0].reason, 'mixed_models');
  assert.equal(h.report({ connectionId: 'other' }).periods.length, 0);
  h.clear();
  const q = used => ({ plan: 'free', windows: [{ ...quota(used).windows[0], id: 'review:primary' }] });
  h.quota(d.accounts.a, q(0), at); h.record(ctx, { input: 10, output: 2 }, 'success', 1, at + 1, at + 2, d); h.quota(d.accounts.a, q(100), at + 3);
  assert.equal(h.report({}).periods[0].complete, false); assert.equal(h.report({}).periods[0].reason, 'unknown_scope'); h.close();
});

test('an unreadable measurement archive preserves configuration and is recreated only on explicit deletion', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'syzer-history-corrupt-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'measurements.sqlite'); await writeFile(file, 'corrupt-history-preserve-me');
  const app = await createApp({ dir });
  const id = await app.manager.addConnection({ name: 'Keep me', defaultModel: 'p/m' }), key = app.store.get().gatewayKey;
  assert.equal(app.manager.view().measurementHistory.unavailable, true); assert.match(app.manager.capacityReport({}).status.error, /arşivi açılamadı/);
  assert.equal(await readFile(file, 'utf8'), 'corrupt-history-preserve-me');
  await app.manager.clearMeasurements();
  assert.equal(app.manager.view().measurementHistory.requests, 0); assert.equal(app.store.get().gatewayKey, key); assert.equal(app.store.get().connections[0].id, id);
});

test('an interrupted upstream with unknown consumption cannot enter capacity averages', () => {
  const h = new MeasurementHistory(':memory:'), d = data();
  h.quota(d.accounts.a, quota(0), at);
  h.record(ctx, { input: 10, output: 2 }, 'success', 1, at + 1, at + 2, d);
  h.record({ ...ctx, phase: 'upstream' }, null, 'cancelled', 1, at + 1, at + 2, d);
  h.quota(d.accounts.a, quota(100), at + 3);
  assert.equal(h.report({}).periods[0].reason, 'missing_usage'); h.close();
});
