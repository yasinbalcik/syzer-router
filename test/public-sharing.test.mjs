import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { access as fileAccess } from 'node:fs/promises';
import { DeviceAccess, validateDevices } from '../src/devices.mjs';
import { sharePolicy } from '../src/share-policy.mjs';
import { createServer } from '../src/gateway.mjs';
import { TunnelController, tunnelURL } from '../src/tunnels.mjs';
import { MeasurementHistory } from '../src/measurement-history.mjs';

function fixture() {
  let at = Date.parse('2026-11-07T12:00:00Z'), d = { gatewayKey: 'master', webKey: 'admin', providers: [{ id: 'p', type: 'fake' }], accounts: {}, connections: [{ id: 'one', slug: 'one', defaultModel: 'p/m', apiKey: 'connection' }, { id: 'two', slug: 'two', defaultModel: 'p/m' }], combos: [{ name: 'private', targets: [] }], analytics: { daily: [] }, usage: {}, diagnostics: [], activity: [] }, chain = Promise.resolve();
  const store = { get: () => d, update(fn) { const result = chain.then(() => { d = fn(structuredClone(d)); }); chain = result.catch(() => {}); return result; } };
  const devices = new DeviceAccess({ store, now: () => at });
  const history = new MeasurementHistory(':memory:');
  const pool = { devices, history, now: () => at, run: async () => ({ events: (async function* () { yield { t: 'text', v: 'Hello' }; yield { t: 'done', finish: 'stop', usage: { input: 2, output: 3 } }; })(), accountId: 'a', label: 'Private account' }) };
  return { store, devices, pool, manager: {}, adapters: {}, tick: ms => at += ms };
}
const create = (f, patch = {}) => f.devices.save({ name: 'Share', connectionIds: ['one'], share: sharePolicy(patch) });

test('share expiry, manual renewal and automatically renewed budgets are independent', async () => {
  const f = fixture(), key = await create(f, { durationMs: 60000, requestLimit: 1, renewBudgetMs: 10000 });
  let device = f.devices.authenticate(key.apiKey, { id: 'one' }), row = f.devices.start(device, { connectionId: 'one' });
  await f.devices.acquire(device, row); await f.devices.finish(row, { input: 1, output: 2 }, null);
  row = f.devices.start(device, { connectionId: 'one' }); await assert.rejects(f.devices.acquire(device, row), { code: 'share_request_limit' }); await f.devices.finish(row, null, new Error());
  f.tick(10000); device = f.devices.authenticate(key.apiKey, { id: 'one' });
  row = f.devices.start(device, { connectionId: 'one' }); await f.devices.acquire(device, row); await f.devices.finish(row, null, null);
  f.tick(50000); assert.throws(() => f.devices.authenticate(key.apiKey, { id: 'one' }), { status: 403 });
  await f.devices.renew(key.id); assert.ok(f.devices.authenticate(key.apiKey, { id: 'one' }));
  assert.equal(validateDevices(f.store.get()).length, 1);
  await f.devices.save({ id: key.id, name: 'Share', connectionIds: ['one'], share: sharePolicy({ durationMs: 10, renewDuration: true }) });
  f.tick(1000000); assert.ok(f.devices.authenticate(key.apiKey, { id: 'one' }));
});

test('unlimited shares stay usable and missing usage closes a token-limited share until renewal', async () => {
  const f = fixture(), key = await create(f, { tokenLimit: 100 });
  const device = f.devices.authenticate(key.apiKey, { id: 'one' });
  const row = f.devices.start(device, { connectionId: 'one' }); await f.devices.acquire(device, row); await f.devices.finish(row, null, null);
  const second = f.devices.start(device, { connectionId: 'one' }); await assert.rejects(f.devices.acquire(device, second), { code: 'share_token_limit' }); await f.devices.finish(second, null, new Error());
  await f.devices.renew(key.id);
  const third = f.devices.start(device, { connectionId: 'one' }); await f.devices.acquire(device, third); await f.devices.finish(third, { input: 70, output: 40 }, null);
  assert.equal(f.devices.view()[0].shareUsage.tokens, 110);
  await f.devices.save({ id: key.id, name: 'Unlimited', connectionIds: ['one'], share: sharePolicy() });
  f.tick(1e9); const fourth = f.devices.start(device, { connectionId: 'one' }); await f.devices.acquire(device, fourth); await f.devices.finish(fourth, null, null);
  for (const input of [{ tokenLimit: -1 }, { durationMs: NaN }, { renewDuration: 'yes' }, { public: false }, { extra: 1 }]) assert.throws(() => sharePolicy(input), { status: 400 });
});

test('public listener exposes only chat/API, refuses administrative and ordinary device keys, enforces scopes and stream mode', async t => {
  const f = fixture(), created = await create(f), normal = await f.devices.save({ name: 'LAN', connectionIds: ['one'] });
  const publicAccess = { streaming: false, origin: 'https://test.trycloudflare.com' };
  const server = createServer({ ...f, publicAccess }); await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); return new Promise(r => server.close(r)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (path, key = created.apiKey) => fetch(base + path, { headers: { authorization: `Bearer ${key}` } });
  for (const path of ['/', '/api/manage', '/api/gemini-web/poll', '/app.js', '/bridge.js', '/insights-sharing.js']) assert.equal((await get(path, 'admin')).status, 404);
  assert.equal((await get('/chat/one')).status, 200); assert.equal((await get('/chat.js')).status, 200);
  for (const key of ['master', 'connection', 'admin', normal.apiKey]) assert.ok([401, 403].includes((await get('/c/one/v1/models', key)).status));
  assert.equal((await get('/c/two/v1/models')).status, 403);
  assert.deepEqual((await (await get('/c/one/v1/models')).json()).data.map(m => m.id), ['p/m']);
  assert.equal((await fetch(base + '/chat.js', { headers: { origin: 'https://evil.example' } })).status, 403);
  const call = body => fetch(base + '/c/one/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${created.apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await call({ model: 'p/m', messages: [], stream: true })).status, 400);
  assert.equal((await call({ model: 'private', messages: [] })).status, 403);
  const response = await call({ model: 'p/m', messages: [], stream: false }); assert.equal(response.status, 200); assert.equal(response.headers.get('x-syzer-account'), null);
  assert.equal((await response.json()).choices[0].message.content, 'Hello');
  assert.equal(f.devices.view().find(d => d.id === created.id).shareUsage.requests, 1);
  publicAccess.streaming = true; const stream = await call({ model: 'p/m', messages: [], stream: true }); assert.match(await stream.text(), /\[DONE\]/);
  assert.equal(f.pool.history.status().requests, 4);
  await f.devices.remove(created.id); assert.equal((await get('/c/one/v1/models')).status, 401);
});

test('tunnel parses only valid provider URLs and terminates helpers, listener and ephemeral config', async () => {
  assert.equal(tunnelURL('cloudflare', 'https://one.trycloudflare.com'), 'https://one.trycloudflare.com');
  assert.equal(tunnelURL('cloudflare', 'https://attacker.example'), null);
  assert.equal(tunnelURL('ngrok', JSON.stringify({ msg: 'started tunnel', url: 'https://test.ngrok-free.dev' })), 'https://test.ngrok-free.dev');
  assert.equal(tunnelURL('ngrok', JSON.stringify({ msg: 'error', url: 'https://test.ngrok-free.dev' })), null);
  const f = fixture(); let calls = [], child;
  const controller = new TunnelController(f, { spawnProcess(executable, args, options) {
    calls.push({ executable, args, options }); child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.exitCode = null;
    child.kill = () => { child.exitCode = 0; child.emit('exit', 0); };
    setTimeout(() => child.stdout.write(JSON.stringify({ msg: 'started tunnel', url: 'https://test.ngrok-free.dev' }) + '\n'), 1);
    return child;
  } });
  const state = await controller.start({ mode: 'ngrok', token: 'SECRET_TOKEN_VALUE' });
  assert.equal(state.status, 'running'); assert.equal(state.streaming, true); assert.ok(!JSON.stringify(controller.view()).includes('SECRET_TOKEN_VALUE'));
  assert.ok(!calls[0].args.join(' ').includes('SECRET_TOKEN_VALUE')); assert.equal(calls[0].options.windowsHide, true); assert.equal(calls[0].options.shell, false);
  const dir = controller.run.dir, port = controller.run.server.address().port;
  await assert.rejects(controller.start({ mode: 'cloudflare' }), { status: 409 });
  await controller.stop(); assert.equal(child.exitCode, 0); await assert.rejects(fileAccess(dir)); await assert.rejects(fetch(`http://127.0.0.1:${port}`));
  assert.equal(controller.view().status, 'stopped');
});

test('helper startup failure and cancellation release local listeners without leaking tokens', async () => {
  const f = fixture();
  const controller = new TunnelController(f, { spawnProcess() { const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.exitCode = 1; setTimeout(() => child.emit('error', new Error('SECRET')), 1); return child; } });
  await assert.rejects(controller.start({ mode: 'cloudflare' }), /başlatılamadı/); assert.equal(controller.run, null); assert.ok(!JSON.stringify(controller.view()).includes('SECRET'));
});

test('cancelling a pending tunnel start stops the helper and leaves no public listener', async () => {
  const f = fixture(); let child;
  const controller = new TunnelController(f, { spawnProcess() {
    child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.exitCode = null;
    child.kill = () => { child.exitCode = 0; child.emit('exit', 0); }; return child;
  } });
  const pending = controller.start({ mode: 'cloudflare' });
  const rejected = assert.rejects(pending, /iptal/);
  while (!child) await new Promise(r => setTimeout(r, 1));
  const port = controller.run.server.address().port;
  await controller.stop(); await rejected;
  assert.equal(controller.view().status, 'stopped'); assert.equal(controller.run, null); await assert.rejects(fetch(`http://127.0.0.1:${port}`));
});

test('disconnects with unreported usage cannot bypass a token-limited share', async () => {
  const f = fixture(), key = await create(f, { tokenLimit: 100 });
  const device = f.devices.authenticate(key.apiKey, { id: 'one' }), row = f.devices.start(device, { connectionId: 'one' });
  await f.devices.acquire(device, row); await f.devices.finish(row, null, new Error('disconnect'), true);
  const second = f.devices.start(device, { connectionId: 'one' }); await assert.rejects(f.devices.acquire(device, second), { code: 'share_token_limit' }); await f.devices.finish(second, null, new Error());
});
