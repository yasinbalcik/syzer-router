import test from 'node:test';
import assert from 'node:assert/strict';
import { DeviceAccess, validateDevices } from '../src/devices.mjs';
import { createServer } from '../src/gateway.mjs';

function fixture() {
  let data = { gatewayKey: 'master', providers: [{ id: 'p', type: 'fake' }], accounts: {}, connections: [{ id: 'one', slug: 'one', defaultModel: 'p/m', models: {} }, { id: 'two', slug: 'two', defaultModel: 'p/m', models: {} }], combos: [], analytics: { daily: [] }, usage: {}, diagnostics: [], activity: [] }, chain = Promise.resolve(), now = Date.now();
  const store = { get: () => data, update(fn) { const result = chain.then(() => { data = fn(structuredClone(data)); }); chain = result.catch(() => {}); return result; } };
  const access = new DeviceAccess({ store, now: () => now });
  return { store, access, tick: ms => now += ms };
}
const limits = patch => ({ dailyTokens: 0, rpm: 0, concurrency: 1, queueSize: 1, ...patch });
const save = (access, patch = {}) => access.save({ name: 'Laptop', connectionIds: ['one'], limits: limits(), ...patch });

test('backup device validation accepts old backups and rejects malformed scopes, hashes and limits', async () => {
  assert.deepEqual(validateDevices({}), []);
  const { access, store } = fixture(); await save(access);
  assert.equal(validateDevices(store.get()).length, 1);
  for (const mutate of [d => d.devices[0].limits.concurrency = 0, d => d.devices[0].keyHash = 'plaintext', d => d.devices[0].connectionIds = '*', d => d.devices.push(d.devices[0]), d => d.devices[0].apiKey = 'unexpected-secret']) {
    const data = structuredClone(store.get()); mutate(data); assert.throws(() => validateDevices(data), { status: 400 });
  }
});

test('device keys are returned once, stored hashed, scoped, editable and revocable', async () => {
  const { access, store } = fixture(); const created = await save(access);
  assert.match(created.apiKey, /^syz_device_/);
  assert.ok(!JSON.stringify(store.get()).includes(created.apiKey));
  assert.ok(!JSON.stringify(access.view()).includes('keyHash'));
  assert.equal(access.authenticate(created.apiKey, { id: 'one' }).id, created.id);
  assert.throws(() => access.authenticate(created.apiKey, { id: 'two' }), { status: 403 });
  assert.equal(access.authenticate('bad-key', { id: 'one' }), null);
  const update = await save(access, { id: created.id, enabled: false }); assert.equal(update.apiKey, undefined);
  assert.throws(() => access.authenticate(created.apiKey, { id: 'one' }), { status: 403 });
  await access.remove(created.id); assert.equal(access.authenticate(created.apiKey, { id: 'one' }), null);
});

test('FIFO queue, bounds, cancellation, reported token budgets and daily rollover', async () => {
  const { access, tick } = fixture(), created = await save(access, { limits: limits({ dailyTokens: 10 }) });
  const device = access.authenticate(created.apiKey, { id: 'one' });
  const a = access.start(device, { connectionId: 'one', kind: 'chat' }), b = access.start(device, { connectionId: 'one', kind: 'chat' }), c = access.start(device, { connectionId: 'one', kind: 'chat' });
  await access.acquire(device, a);
  const abort = new AbortController(), waiting = access.acquire(device, b, abort.signal);
  assert.equal(b.status, 'queued');
  await assert.rejects(access.acquire(device, c), { code: 'device_queue_full' });
  abort.abort(); await assert.rejects(waiting, { name: 'AbortError' }); await access.finish(b, null, new Error(), true); await access.finish(c, null, new Error());
  await access.finish(a, { input: 5, output: 5 }, null); await access.finish(a, { input: 5, output: 5 }, null);
  assert.equal(access.view()[0].usage.tokens, 10); assert.equal(access.view()[0].usage.requests, 1);
  const d = access.start(device, { connectionId: 'one' }); await assert.rejects(access.acquire(device, d), { code: 'device_daily_budget' }); await access.finish(d, null, new Error());
  tick(86400000); const e = access.start(device, { connectionId: 'one' }); await access.acquire(device, e); await access.finish(e, null, null);
  assert.equal(access.view()[0].usage.tokens, 0); assert.equal(access.view()[0].usage.unknownUsage, 1); assert.equal(access.runtimeView().active.length, 0);
});

test('queued work resumes in order, revoked queue rejects, RPM persists across runtime reload', async () => {
  const { access, store } = fixture(), created = await save(access, { limits: limits({ rpm: 2, queueSize: 2 }) });
  const device = access.authenticate(created.apiKey, { id: 'one' });
  const rows = [0, 1, 2].map(() => access.start(device, { connectionId: 'one' }));
  await access.acquire(device, rows[0]); const b = access.acquire(device, rows[1]); const c = access.acquire(device, rows[2]);
  await access.finish(rows[0], { input: 1, output: 1 }, null); await b; assert.equal(rows[1].status, 'running');
  // Attach rejection before revocation to avoid an unhandled promise rejection.
  const rejected = assert.rejects(c, { status: 403 }); await access.remove(device.id); await rejected;
  await access.finish(rows[1], null, new Error()); await access.finish(rows[2], null, new Error());
  const another = await save(access, { limits: limits({ rpm: 1 }) }); const dev = access.authenticate(another.apiKey, { id: 'one' });
  const row = access.start(dev, { connectionId: 'one' }); await access.acquire(dev, row); await access.finish(row, null, null);
  const reload = new DeviceAccess({ store }); const next = reload.start(dev, { connectionId: 'one' }); await assert.rejects(reload.acquire(dev, next), { code: 'device_rate_limit' }); await reload.finish(next, null, new Error());
});

test('real gateway accepts device Bearer and x-api-key, rejects other scopes and tracks private metadata', async t => {
  const { access, store } = fixture(); const created = await save(access);
  const pool = { devices: access, now: Date.now, adapters: {}, run: async () => ({ events: (async function* () { yield { t: 'text', v: 'Hello' }; yield { t: 'done', finish: 'stop', usage: { input: 2, output: 3 } }; })(), accountId: 'a', label: 'Account' }) };
  const server = createServer({ store, pool, adapters: {} }); await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); return new Promise(r => server.close(r)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(`${base}/c/one/v1/models`, { headers: { authorization: `Bearer ${created.apiKey}` } })).status, 200);
  assert.equal((await fetch(`${base}/c/two/v1/models`, { headers: { 'x-api-key': created.apiKey } })).status, 403);
  const response = await fetch(`${base}/c/one/v1/chat/completions`, { method: 'POST', headers: { 'x-api-key': created.apiKey, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'p/m', messages: [{ role: 'user', content: 'private-prompt-never-record' }] }) });
  assert.equal(response.status, 200); assert.equal((await response.json()).choices[0].message.content, 'Hello');
  assert.equal(access.view()[0].usage.tokens, 5); assert.equal(access.runtimeView().recent[0].outcome, 'success');
  assert.ok(!JSON.stringify(access.runtimeView()).includes('private-prompt')); assert.ok(!JSON.stringify(access.runtimeView()).includes(created.apiKey));
  pool.maintenance = true; assert.equal((await fetch(`${base}/c/one/v1/models`, { headers: { authorization: 'Bearer master' } })).status, 503);
  pool.maintenance = false; await access.remove(created.id); assert.equal((await fetch(`${base}/c/one/v1/models`, { headers: { 'x-api-key': created.apiKey } })).status, 401);
});

test('HTTP queued disconnect and active key revocation release all device slots', async t => {
  const { access, store } = fixture(), created = await save(access);
  const pool = { devices: access, now: Date.now, run: async (_conn, _provider, _operation, { signal }) => ({ accountId: 'a', label: 'Account', events: (async function* () {
    yield { t: 'text', v: 'partial' };
    await new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  })() }) };
  const server = createServer({ store, pool, adapters: {} }); await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); return new Promise(r => server.close(r)); });
  const url = `http://127.0.0.1:${server.address().port}/c/one/v1/chat/completions`;
  const call = signal => fetch(url, { method: 'POST', signal, headers: { authorization: `Bearer ${created.apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'p/m', messages: [], stream: true }) });
  const firstAbort = new AbortController(), first = await call(firstAbort.signal), reader = first.body.getReader(); await reader.read();
  const secondAbort = new AbortController(), second = call(secondAbort.signal).catch(error => error);
  const until = async predicate => { for (let i = 0; i < 100; i++) { if (predicate()) return; await new Promise(r => setTimeout(r, 10)); } throw new Error('runtime did not settle'); };
  await until(() => access.runtimeView().active.some(r => r.status === 'queued'));
  const full = await call(); assert.equal(full.status, 429);
  secondAbort.abort(); await second;
  await until(() => !access.runtimeView().active.some(r => r.status === 'queued'));
  await access.remove(created.id);
  // The upstream signal is aborted when its device key is revoked.
  while (!(await reader.read()).done) { /* drain gateway stream closure */ }
  await until(() => access.runtimeView().active.length === 0);
  assert.equal(access.slots.get(created.id) || 0, 0);
  assert.equal(access.queues.get(created.id)?.length || 0, 0);
  assert.equal(access.runtimeView().recent.filter(r => r.outcome === 'cancelled').length, 2);
});
