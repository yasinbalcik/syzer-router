import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from '../src/pool.mjs';
import { Gateway } from '../src/gateway.mjs';
import { Store } from '../src/storage.mjs';
import codex from '../src/adapters/codex.mjs';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function fixture() {
  let data = { ...Store.defaults(), providers: [{ id: 'codex', type: 'codex-responses' }], accounts: { a: { id: 'a', providerId: 'codex', secret: 'original' } } };
  const store = { get: () => data, decryptSecret: async () => ({}), update: async fn => { data = fn(structuredClone(data)); } };
  let calls = 0;
  const pool = new Pool({ store, adapters: { 'codex-responses': { quota: async () => { calls++; return { windows: [{ usedPercent: 0, remainingPercent: 100 }] }; } } } });
  return { store, pool, calls: () => calls };
}
test('completion refresh works without desktop polling, coalesces bursts and keeps genuine zero usage', async t => {
  const { store, pool, calls } = fixture();
  const schedule = pool.scheduleQuotaRefresh.bind(pool);
  pool.scheduleQuotaRefresh = id => schedule(id, { delayMs: 5, minIntervalMs: 60 });
  t.after(() => { for (const timer of pool._quotaTimers?.values() || []) clearTimeout(timer); });
  const gateway = new Gateway({ store, pool });
  const context = () => ({ connectionId: 'c', accountId: 'a', providerId: 'codex', model: 'model', started: performance.now(), at: Date.now() });
  await gateway.recordCompletion(context(), { input: 2000, output: 20 }, null);
  await gateway.recordCompletion(context(), { input: 2000, output: 20 }, null);
  assert.equal(pool._quotaTimers.size, 1);
  await pause(25); assert.equal(calls(), 1);
  assert.equal(store.get().accounts.a.quota.windows[0].remainingPercent, 100, 'provider percentage is not decremented using local token totals');
  await gateway.recordCompletion(context(), { input: 2000, output: 20 }, null);
  await pause(15); assert.equal(calls(), 1, 'throttled while recently checked');
  await pause(65); assert.equal(calls(), 2);
});
test('scheduled refresh honors retry cooldown, removal and backup maintenance', async t => {
  const { store, pool, calls } = fixture();
  t.after(() => { for (const timer of pool._quotaTimers?.values() || []) clearTimeout(timer); });
  await store.update(d => { d.accounts.a.quota = { retryAt: Date.now() + 75 }; return d; });
  pool.scheduleQuotaRefresh('a', { delayMs: 1, minIntervalMs: 1 });
  await pause(15); assert.equal(calls(), 0);
  await pause(80); assert.equal(calls(), 1);
  pool.maintenance = true;
  pool.scheduleQuotaRefresh('a', { delayMs: 1, minIntervalMs: 1 });
  await pause(15); assert.equal(calls(), 1);
  pool.maintenance = false;
  pool.scheduleQuotaRefresh('a', { delayMs: 5, minIntervalMs: 1 });
  await store.update(d => { delete d.accounts.a; return d; });
  await pause(15); assert.equal(calls(), 1);
});
test('Codex empty snapshot is rejected; changed credentials cannot receive stale quota results', async () => {
  await assert.rejects(codex.quota({ secret: { accessToken: 'token', accountId: 'workspace' } }, { provider: {}, fetch: async () => new Response(JSON.stringify({ plan_type: 'free' })) }), /ölçülebilir dönem/);
  const { store, pool } = fixture();
  pool.adapters['codex-responses'].quota = async () => { await store.update(d => { d.accounts.a.secret = 'restored'; return d; }); return { windows: [{ usedPercent: 90 }] }; };
  await pool.refreshQuota('a');
  assert.equal(store.get().accounts.a.quota, undefined);
});
