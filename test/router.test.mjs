import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { createApp } from '../src/manager.mjs';
import { createServer } from '../src/gateway.mjs';

// -- sahte OpenAI uyumlu saglayici sunucusu
function fakeProvider() {
  const state = { mode: 'ok', calls: [], models: ['deepseek-chat', 'deepseek-reasoner'] };
  const sse = (...lines) => lines.map(l => `data: ${JSON.stringify(l)}\n\n`).join('') + 'data: [DONE]\n\n';
  const server = http.createServer(async (req, res) => {
    const auth = (req.headers.authorization || '').replace('Bearer ', '');
    let bodyStr = ''; for await (const c of req) bodyStr += c;
    state.calls.push({ path: req.url, auth, body: bodyStr ? JSON.parse(bodyStr) : null });
    if (req.url === '/v1/key') return auth.startsWith('syzer-invalid-') ? send(res, 401, {error:{message:'Invalid key'}}) : send(res, 200, {data:{label:'fixture'}});
    if (req.url.startsWith('/v1/models')) return send(res, 200, { data: state.models.map(id => ({ id })) });
    if (req.url.includes('/user/balance')) return send(res, 200, { is_available: true, balance_infos: [{ total_balance: '12.50', currency: 'USD' }] });
    if (req.url === '/v1/responses') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const ev = (type, d) => `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`;
      res.end(ev('response.output_text.delta', { delta: 'Codex ' }) + ev('response.output_text.delta', { delta: 'cevabı' })
        + ev('response.completed', { response: { status: 'completed', usage: { input_tokens: 7, output_tokens: 3 } } }));
      return;
    }
    if (req.url === '/v1/messages') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const ev = (type, d) => `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`;
      res.end(ev('message_start', { message: { usage: { input_tokens: 4 } } }) + ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
        + ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Claude cevabı' } }) + ev('content_block_stop', { index: 0 })
        + ev('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } }) + ev('message_stop', {}));
      return;
    }
    if (req.url === '/v1/chat/completions') {
      if (JSON.parse(bodyStr).stream === false) return send(res, 200, {choices:[{message:{role:'assistant',content:'OK'},finish_reason:'stop'}]});
      if (state.mode === 'slow') {
        res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'partial' } }] })}\n\n`);
        const timer = setTimeout(() => res.end('data: [DONE]\n\n'), 10000); res.on('close', () => clearTimeout(timer)); return;
      }
      if (state.mode === 'no-usage') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(sse({ choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] })); return; }
      if (state.mode === 'stream-error') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(sse({ choices: [{ delta: { content: 'partial' } }] }, { error: { code: 'server_error', message: 'private-upstream-body' } })); return; }
      if (state.mode === 'limit' && auth === 'key-1') return send(res, 429, { error: { type: 'insufficient_quota', message: 'no balance' } });
      if (state.mode === 'tool') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(sse(
          { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '' } }] } }] },
          { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"city":' } }] } }] },
          { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"Ankara"}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 3, completion_tokens: 4 } },
        ));
        return;
      }
      if (state.mode === 'autherr' && auth === 'key-1') return send(res, 401, { error: { message: 'bad key' } });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(sse(
        { choices: [{ index: 0, delta: { role: 'assistant', content: 'Merhaba' }, finish_reason: null }] },
        { choices: [{ index: 0, delta: { content: ' dünya' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2 } },
      ));
      return;
    }
    send(res, 404, { error: { message: 'nope' } });
  });
  function send(res, s, v) { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); }
  return { server, state };
}

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'syzer-'));
  const provider = fakeProvider();
  await new Promise(r => provider.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${provider.server.address().port}/v1`;
  const app = await createApp({ dir });
  const gw = createServer(app);
  await new Promise(r => gw.listen(0, '127.0.0.1', r));
  const port = gw.address().port;
  t.after(async () => { gw.closeAllConnections(); await new Promise(r => gw.close(r)); provider.server.close(); await rm(dir, { recursive: true, force: true }); });
  const key = app.store.get().gatewayKey;
  const call = (slug, path, body, headers = {}) => fetch(`http://127.0.0.1:${port}/c/${slug}/v1/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key, ...headers }, body: JSON.stringify(body) });
  return { dir, app, base, port, key, provider, call };
}

test('API anahtarı diskte şifreli; görünümde sızmaz', async t => {
  const { dir, app, base } = await setup(t);
  await app.manager.addProvider({ template: 'deepseek', baseUrl: base });
  await app.manager.addKey('deepseek', { label: 'A', apiKey: 'secret-key-xyz' });
  const raw = await readFile(join(dir, 'config.json'), 'utf8');
  assert.ok(!raw.includes('secret-key-xyz'), 'anahtar düz metin olmamalı');
  assert.ok(!JSON.stringify(app.manager.view()).includes('secret-key-xyz'));
});

test('chat/completions: bağlantı eşlemesiyle sağlayıcıya yönlenir, anahtar gider', async t => {
  const { app, base, provider, call } = await setup(t);
  await app.manager.addProvider({ template: 'deepseek', baseUrl: base });
  await app.manager.addKey('deepseek', { label: 'A', apiKey: 'key-1' });
  await app.manager.addConnection({ slug: 'hermes', name: 'Hermes', defaultModel: 'deepseek/deepseek-chat' });
  const r = await call('hermes', 'chat/completions', { model: 'her-ne-ise', messages: [{ role: 'user', content: 'selam' }] });
  const j = await r.json();
  assert.equal(r.status, 200, JSON.stringify(j));
  assert.equal(j.choices[0].message.content, 'Merhaba dünya');
  assert.equal(r.headers.get('x-syzer-provider'), 'deepseek');
  const chatCall = provider.state.calls.find(c => c.path === '/v1/chat/completions');
  assert.equal(chatCall.auth, 'key-1');
  assert.equal(chatCall.body.model, 'deepseek-chat');
});

test('çoklu anahtar: biri limitte, sıradakine geçer', async t => {
  const { app, base, provider, call } = await setup(t);
  provider.state.mode = 'limit';
  await app.manager.addProvider({ template: 'deepseek', baseUrl: base });
  await app.manager.addKey('deepseek', { label: 'Birincil', apiKey: 'key-1', priority: 10 });
  await app.manager.addKey('deepseek', { label: 'Yedek', apiKey: 'key-2', priority: 1 });
  await app.manager.addConnection({ slug: 'h', name: 'H', defaultModel: 'deepseek/deepseek-chat' });
  const r = await call('h', 'chat/completions', { messages: [{ role: 'user', content: 'x' }] });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-syzer-account'), 'Yedek');
  // key-1 artik limitte: ikinci istek dogrudan key-2
  const r2 = await call('h', 'chat/completions', { messages: [{ role: 'user', content: 'y' }] });
  assert.equal(r2.headers.get('x-syzer-account'), 'Yedek');
});

test('tüm anahtarlar limitte: 429 + Retry-After', async t => {
  const { app, base, provider, call } = await setup(t);
  provider.state.mode = 'limit';
  await app.manager.addProvider({ template: 'deepseek', baseUrl: base });
  await app.manager.addKey('deepseek', { label: 'A', apiKey: 'key-1' });
  await app.manager.addConnection({ slug: 'h', name: 'H', defaultModel: 'deepseek/deepseek-chat' });
  const r = await call('h', 'chat/completions', { messages: [{ role: 'user', content: 'x' }] });
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers.get('retry-after')) > 0);
});

test('connection-selected accounts fail over in saved order, exclude other accounts and recover after reset', async t => {
  const { app, dir, base, provider, call } = await setup(t);
  let now = Date.now(); app.pool.now = () => now;
  await app.manager.addProvider({ template: 'deepseek', baseUrl: base });
  await app.manager.addProvider({ template: 'openrouter', baseUrl: base });
  const a = await app.manager.addKey('deepseek', { label: 'First', apiKey: 'key-1', priority: 0 });
  const b = await app.manager.addKey('deepseek', { label: 'Backup', apiKey: 'key-2', priority: 10 });
  const excluded = await app.manager.addKey('deepseek', { label: 'Not selected', apiKey: 'excluded', priority: 100 });
  const foreign = await app.manager.addKey('openrouter', { apiKey: 'foreign', priority: 200 });
  assert.equal(app.store.get().accounts[foreign].apiKeyVerification.modelTested, true);
  provider.state.calls.length = 0; // Routing assertions start after key validation.
  const id = await app.manager.addConnection({ name: 'Ordered', slug: 'ordered', defaultModel: 'deepseek/deepseek-chat', accountIds: [a, b] });
  const conn = app.store.get().connections.find(c => c.id === id);
  assert.deepEqual(app.pool.accountOrder(conn, 'deepseek'), [a, b], 'explicit order overrides global priorities');
  assert.deepEqual(app.pool.accountOrder({ accountIds: [foreign, a] }, 'deepseek'), [a]);
  assert.deepEqual(app.pool.accountOrder({ pinnedAccountId: foreign }, 'deepseek'), [], 'foreign-provider credentials are never used');
  provider.state.mode = 'limit';
  const first = await call('ordered', 'chat/completions', { messages: [{ role: 'user', content: 'x' }] });
  assert.equal(first.status, 200); assert.equal(first.headers.get('x-syzer-account'), 'Backup'); await first.text();
  assert.deepEqual(provider.state.calls.filter(c => c.path === '/v1/chat/completions').map(c => c.auth), ['key-1', 'key-2']);
  const second = await call('ordered', 'chat/completions', { messages: [{ role: 'user', content: 'y' }] });
  assert.equal(second.headers.get('x-syzer-account'), 'Backup'); await second.text();
  await app.pool.markLimited(b, { until: now + 3600000, reason: 'quota' });
  const exhausted = await call('ordered', 'chat/completions', { messages: [{ role: 'user', content: 'z' }] });
  assert.equal(exhausted.status, 429); assert.ok(Number(exhausted.headers.get('retry-after')) > 0); await exhausted.text();
  assert.ok(!provider.state.calls.some(c => c.path === '/v1/chat/completions' && ['excluded', 'foreign'].includes(c.auth)));
  now += 3600001; provider.state.mode = 'ok';
  const reset = await call('ordered', 'chat/completions', { messages: [{ role: 'user', content: 'reset' }] });
  assert.equal(reset.headers.get('x-syzer-account'), 'First'); await reset.text();
  const { Store } = await import('../src/storage.mjs'); const reloaded = new Store(dir); await reloaded.load();
  assert.deepEqual(reloaded.get().connections.find(c => c.id === id).accountIds, [a, b]);
  await app.manager.addConnection({ ...conn, accountIds: null });
  assert.deepEqual(app.pool.accountOrder(app.store.get().connections.find(c => c.id === id), 'deepseek'), [excluded, b, a], 'all-account mode restores provider priority order');
});

test('selected account lists validate on save and legacy single-account connections keep their restriction', async t => {
  const { app, base } = await setup(t);
  await app.manager.addProvider({ template: 'deepseek', baseUrl: base });
  const a = await app.manager.addKey('deepseek', { apiKey: 'key-1' });
  const input = { name: 'Legacy', defaultModel: 'deepseek/deepseek-chat' };
  for (const accountIds of [[], [a, a], ['deleted'], 'bad', [123]]) await assert.rejects(app.manager.addConnection({ ...input, accountIds }), /hesap/i);
  const id = await app.manager.addConnection({ ...input, pinnedAccountId: a });
  const legacy = app.store.get().connections.find(c => c.id === id);
  assert.deepEqual(legacy.accountIds, [a]);
  assert.equal(legacy.pinnedAccountId, a);
  assert.deepEqual(app.pool.accountOrder({ pinnedAccountId: a }, 'deepseek'), [a]);
  await app.manager.addConnection({ ...input, id });
  assert.deepEqual(app.store.get().connections.find(c => c.id === id).accountIds, [a]);
});

test('live status, safe account/provider history, staged connection test and project memory survive edits', async t => {
  const { app, base, port, provider } = await setup(t);
  await app.manager.addProvider({ template: 'deepseek', baseUrl: base });
  const a = await app.manager.addKey('deepseek', { label: 'First', apiKey: 'key-1' });
  const b = await app.manager.addKey('deepseek', { label: 'Backup', apiKey: 'key-2' });
  const id = await app.manager.addConnection({ slug: 'live', name: 'Live', defaultModel: 'deepseek/deepseek-chat', accountIds: [a, b], cli: 'claude' });
  provider.state.mode = 'limit';
  const [one, two] = await Promise.all([app.manager.testConnection(id, { port }), app.manager.testConnection(id, { port })]);
  assert.deepEqual(one, two);
  assert.equal(one.ok, true); assert.equal(one.steps.length, 3); assert.ok(one.steps.every(s => s.ok));
  assert.equal(provider.state.calls.filter(c => c.path === '/v1/chat/completions').length, 2, 'concurrent tests share the same primary/fallback attempt');
  assert.equal(provider.state.calls.find(c => c.path === '/v1/chat/completions').body.max_tokens, 16);
  let view = app.manager.view(), conn = view.connections.find(c => c.id === id);
  assert.equal(conn.runtime.accountId, b); assert.equal(conn.runtime.model, 'deepseek-chat');
  assert.equal(conn.runtime.accountLabel, 'Backup'); assert.equal(conn.runtime.ready, true);
  assert.equal(conn.runtime.cooldowns[0].accountId, a);
  assert.ok(view.activity.some(e => e.type === 'account_limited' && e.accountId === a));
  assert.ok(view.activity.some(e => e.type === 'connection_test' && e.ok));
  assert.ok(!JSON.stringify(view.activity).includes('Reply with OK'));
  assert.ok(!JSON.stringify(view.activity).includes('key-1'));
  await app.manager.recordLaunch(id, { target: 'claude', projectDir: 'C:\\Test Project' });
  await app.manager.addConnection({ id, name: 'Live edited', slug: 'live', defaultModel: 'deepseek/deepseek-chat', cli: 'claude' });
  conn = app.manager.view().connections.find(c => c.id === id);
  assert.equal(conn.lastProjectDir, 'C:\\Test Project'); assert.equal(conn.lastCli, 'claude'); assert.equal(conn.test.ok, true);
  const failed = await app.manager.testConnection(id, { port, fetch: async () => { throw new Error('sensitive diagnostic key-1'); } });
  assert.equal(failed.ok, false); assert.equal(failed.steps[0].id, 'gateway');
  assert.ok(!JSON.stringify(failed).includes('key-1'));
});

test('connection test distinguishes invalid routing and account authentication, and notification settings/drain validate', async t => {
  const { app, base, port, provider } = await setup(t);
  const invalid = await app.manager.addConnection({ slug: 'invalid', name: 'Invalid', defaultModel: 'missing/model' });
  const routing = await app.manager.testConnection(invalid, { port });
  assert.equal(routing.ok, false); assert.equal(routing.steps[1].id, 'routing');
  await app.manager.addProvider({ template: 'deepseek', baseUrl: base });
  await app.manager.addKey('deepseek', { apiKey: 'key-1' });
  const id = await app.manager.addConnection({ slug: 'auth', name: 'Auth', defaultModel: 'deepseek/deepseek-chat' });
  provider.state.mode = 'autherr';
  const auth = await app.manager.testConnection(id, { port });
  assert.equal(auth.ok, false); assert.match(auth.steps.at(-1).detail, /yeniden giriş/);
  await assert.rejects(app.manager.setNotificationSettings({ enabled: true, threshold: 0 }), /1–99/);
  await app.manager.setNotificationSettings({ enabled: true, threshold: 25 });
  assert.deepEqual(app.manager.view().notificationSettings, { enabled: true, threshold: 25 });
  await app.store.update(d => ({ ...d, pendingNotifications: [{ id: 'n', accountId: 'removed', remainingPercent: 15 }] }));
  assert.equal((await app.manager.takeNotifications()).length, 1);
  assert.deepEqual(await app.manager.takeNotifications(), []);
});

test('analytics count a client request once across fallback, missing usage and stream errors; diagnostics recover safely', async t => {
  const { app, base, provider, call, port, key } = await setup(t);
  await app.manager.addProvider({ template: 'deepseek', baseUrl: base });
  const a = await app.manager.addKey('deepseek', { label: 'First', apiKey: 'key-1' });
  const b = await app.manager.addKey('deepseek', { label: 'Backup', apiKey: 'key-2' });
  const id = await app.manager.addConnection({ name: 'Measured', slug: 'measured', defaultModel: 'deepseek/deepseek-chat', accountIds: [a, b] });
  provider.state.mode = 'limit';
  const response = await call('measured', 'chat/completions', { messages: [{ role: 'user', content: 'private-prompt' }] });
  assert.equal(response.status, 200); await response.text();
  let view = app.manager.view();
  assert.equal(view.analytics.daily.reduce((n, r) => n + r.requests, 0), 1, 'fallback attempts do not inflate client requests');
  assert.equal(view.analytics.daily[0].accountId, b); assert.equal(view.analytics.daily[0].usageKnown, 1);
  assert.ok(view.diagnostics.some(r => r.accountId === a && r.code === 'quota_exhausted'));
  provider.state.mode = 'no-usage';
  await (await call('measured', 'chat/completions', { messages: [{ role: 'user', content: 'private-prompt' }] })).text();
  provider.state.mode = 'stream-error';
  await (await call('measured', 'chat/completions', { stream: true, messages: [{ role: 'user', content: 'private-prompt' }] })).text();
  const deadline = Date.now() + 3000;
  while (app.manager.view().analytics.daily.reduce((n, r) => n + r.requests, 0) < 3 && Date.now() < deadline) await new Promise(r => setTimeout(r, 20));
  view = app.manager.view();
  const sum = field => view.analytics.daily.reduce((n, r) => n + r[field], 0);
  assert.equal(sum('requests'), 3); assert.equal(sum('successes'), 2); assert.equal(sum('failures'), 1); assert.equal(sum('usageKnown'), 1);
  assert.equal(sum('inputTokens'), 5); assert.equal(sum('outputTokens'), 2);
  assert.ok(view.diagnostics.some(r => r.accountId === b && r.code === 'upstream_error'));
  const safe = JSON.stringify({ analytics: view.analytics, diagnostics: view.diagnostics, activity: view.activity });
  for (const secret of ['private-prompt', 'private-upstream-body', 'key-1', 'key-2']) assert.ok(!safe.includes(secret));
  provider.state.mode = 'ok';
  await (await call('measured', 'chat/completions', { messages: [{ role: 'user', content: 'recover' }] })).text();
  view = app.manager.view();
  assert.ok(view.diagnostics.find(r => r.accountId === b).resolvedAt);
  assert.ok(!view.diagnostics.find(r => r.accountId === a).resolvedAt, 'backup recovery cannot clear the primary quota issue');
  const before = view.analytics.daily.reduce((n, r) => n + r.requests, 0);
  await (await fetch(`http://127.0.0.1:${port}/c/measured/v1/models`, { headers: { authorization: `Bearer ${key}` } })).text();
  await (await call('measured', 'chat/completions', {}, { authorization: 'Bearer wrong' })).text();
  assert.equal(app.manager.view().analytics.daily.reduce((n, r) => n + r.requests, 0), before, 'health checks and unauthenticated traffic are excluded');
});

test('client stream disconnection counts once as cancellation, without reporting a provider failure', async t => {
  const { app, base, provider, port, key } = await setup(t);
  await app.manager.addProvider({ template: 'deepseek', baseUrl: base });
  await app.manager.addKey('deepseek', { apiKey: 'key-1' });
  await app.manager.addConnection({ name: 'Cancel', slug: 'cancel', defaultModel: 'deepseek/deepseek-chat' });
  provider.state.mode = 'slow';
  const controller = new AbortController();
  const response = await fetch(`http://127.0.0.1:${port}/c/cancel/v1/chat/completions`, { method: 'POST', signal: controller.signal, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ stream: true, messages: [{ role: 'user', content: 'cancel test' }] }) });
  await response.body.getReader().read(); controller.abort();
  const deadline = Date.now() + 5000;
  while (!app.manager.view().analytics.daily.length && Date.now() < deadline) await new Promise(r => setTimeout(r, 25));
  const rows = app.manager.view().analytics.daily;
  assert.equal(rows.length, 1); assert.equal(rows[0].requests, 1); assert.equal(rows[0].cancelled, 1); assert.equal(rows[0].failures, 0);
  assert.equal(app.manager.view().diagnostics.length, 0);
});

test('combo: ilk sağlayıcı limitte, ikinciye düşer', async t => {
  const { app, base, provider, call } = await setup(t);
  const p2 = fakeProvider(); await new Promise(r => p2.server.listen(0, '127.0.0.1', r));
  t.after(() => p2.server.close());
  const base2 = `http://127.0.0.1:${p2.server.address().port}/v1`;
  provider.state.mode = 'limit'; // deepseek key-1 limitte
  await app.manager.addProvider({ template: 'deepseek', baseUrl: base });
  await app.manager.addKey('deepseek', { apiKey: 'key-1' });
  await app.manager.addProvider({ id: 'or', name: 'OpenRouter', type: 'openai', baseUrl: base2 });
  await app.manager.addKey('or', { apiKey: 'key-or' });
  await app.manager.saveCombo({ name: 'kodlama', targets: ['deepseek/deepseek-chat', 'or/some-model'] });
  await app.manager.addConnection({ slug: 'c', name: 'C', defaultModel: 'kodlama' });
  const r = await call('c', 'chat/completions', { messages: [{ role: 'user', content: 'x' }] });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-syzer-provider'), 'or');
});

test('Codex /responses: Responses formatı çevrilir ve geri döner', async t => {
  const { app, base, provider, call } = await setup(t);
  await app.manager.addProvider({ template: 'deepseek', baseUrl: base });
  await app.manager.addKey('deepseek', { apiKey: 'key-1' });
  await app.manager.addConnection({ slug: 'codex', name: 'Codex', defaultModel: 'deepseek/deepseek-chat' });
  const r = await call('codex', 'responses', { model: 'x', input: 'selam', stream: false });
  const j = await r.json();
  assert.equal(r.status, 200, JSON.stringify(j));
  assert.equal(j.object, 'response');
  assert.equal(j.status, 'completed');
  assert.equal(j.output.find(o => o.type === 'message').content[0].text, 'Merhaba dünya');
  // ic istek chat/completions'a cevrildi
  const c = provider.state.calls.find(c => c.path === '/v1/chat/completions');
  assert.ok(c.body.messages.some(m => m.role === 'user'));
});

test('Claude Code /messages: Anthropic formatı çevrilir (stream)', async t => {
  const { app, base, call } = await setup(t);
  await app.manager.addProvider({ template: 'deepseek', baseUrl: base });
  await app.manager.addKey('deepseek', { apiKey: 'key-1' });
  await app.manager.addConnection({ slug: 'cc', name: 'CC', defaultModel: 'deepseek/deepseek-chat' });
  const r = await call('cc', 'messages', { model: 'x', max_tokens: 100, stream: true, messages: [{ role: 'user', content: 'selam' }] });
  assert.equal(r.status, 200);
  const text = await r.text();
  assert.ok(text.includes('event: message_start'));
  assert.ok(text.includes('"text_delta"'));
  assert.ok(text.includes('event: message_stop'));
});

test('models ucu bağlantının modellerini ve combo’ları listeler', async t => {
  const { app, base, port, key } = await setup(t);
  await app.manager.addProvider({ template: 'deepseek', baseUrl: base });
  await app.manager.addKey('deepseek', { apiKey: 'key-1' });
  await app.manager.saveCombo({ name: 'kod', targets: ['deepseek/deepseek-chat'] });
  await app.manager.addConnection({ slug: 'm', name: 'M', defaultModel: 'deepseek/deepseek-chat', models: { 'gpt-4o': 'deepseek/deepseek-reasoner' } });
  const r = await fetch(`http://127.0.0.1:${port}/c/m/v1/models`, { headers: { authorization: 'Bearer ' + key } });
  const ids = (await r.json()).data.map(m => m.id);
  assert.ok(ids.includes('gpt-4o') && ids.includes('kod'));
});

test('yetki: yanlış anahtar 401; bağlantının kendi anahtarı kabul', async t => {
  const { app, base, port } = await setup(t);
  await app.manager.addProvider({ template: 'deepseek', baseUrl: base });
  await app.manager.addKey('deepseek', { apiKey: 'key-1' });
  await app.manager.addConnection({ slug: 'p', name: 'P', defaultModel: 'deepseek/deepseek-chat', apiKey: 'conn-secret' });
  const bad = await fetch(`http://127.0.0.1:${port}/c/p/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer wrong' }, body: '{"messages":[]}' });
  assert.equal(bad.status, 401);
  const ok = await fetch(`http://127.0.0.1:${port}/c/p/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer conn-secret' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'x' }] }) });
  assert.equal(ok.status, 200);
});

test('bakiye sorgulama (DeepSeek) hesaba işlenir', async t => {
  const { app, base } = await setup(t);
  await app.manager.addProvider({ template: 'deepseek', baseUrl: base });
  const id = await app.manager.addKey('deepseek', { apiKey: 'key-1' });
  const res = await app.manager.checkQuota(id);
  assert.equal(res.ok, true);
  assert.equal(res.balance.amount, 12.5);
  assert.equal(app.manager.view().providers[0].accounts[0].quota.balance.amount, 12.5);
});

test('CLI profili izole klasöre yazılır, orijinale dokunmaz', async t => {
  const { app, dir, port, base } = await setup(t);
  await app.manager.addProvider({ template: 'deepseek', baseUrl: base });
  await app.manager.addKey('deepseek', { apiKey: 'key-1' });
  const id = await app.manager.addConnection({ slug: 'agent1', name: 'Agent 1', defaultModel: 'deepseek/deepseek-chat' });
  const prof = await app.manager.applyCli(id, { target: 'codex', port });
  const config = await readFile(join(dir, 'clients', 'agent1', 'codex', 'codex-home', 'config.toml'), 'utf8');
  assert.ok(config.includes(`http://127.0.0.1:${port}/c/agent1/v1`));
  assert.ok(config.includes('wire_api = "responses"'));
  assert.doesNotMatch(config, /model_instructions_file/);
  assert.ok(prof.files.some(f => f.path.includes('codex-home')));
  assert.equal(prof.launch.command, 'codex');
  const claude = await app.manager.applyCli(id, { target: 'claude', port });
  assert.equal(claude.launch.command, 'claude');
  const settings = JSON.parse(claude.files.find(f => f.path.endsWith('settings.json')).content);
  const endpoint = `${settings.env.ANTHROPIC_BASE_URL}/v1/messages`;
  assert.equal(endpoint, `http://127.0.0.1:${port}/c/agent1/v1/messages`);
  const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': settings.env.ANTHROPIC_AUTH_TOKEN }, body: JSON.stringify({ model: settings.env.ANTHROPIC_MODEL, max_tokens: 32, messages: [{ role: 'user', content: 'selam' }] }) });
  assert.equal(response.status, 200);
  const opencode = await app.manager.applyCli(id, { target: 'opencode', port });
  assert.equal(opencode.launch.command, 'opencode');
  assert.equal(JSON.parse(opencode.launch.env.OPENCODE_CONFIG_CONTENT).model, 'syzer/deepseek/deepseek-chat');

  const providerId = await app.manager.addProvider({ template: 'antigravity' });
  const antigravityId = await app.manager.addConnection({ slug: 'antigravity-agent', name: 'Antigravity agent', defaultModel: `${providerId}/gemini-4-argon-high` });
  const antigravity = await app.manager.applyCli(antigravityId, { target: 'codex', port });
  const instructionsPath = join(antigravity.launch.env.CODEX_HOME, 'antigravity-instructions.md');
  const antigravityConfig = await readFile(join(antigravity.launch.env.CODEX_HOME, 'config.toml'), 'utf8');
  assert.equal(antigravityConfig.match(/^model_instructions_file = (.+)$/m)?.[1], JSON.stringify(instructionsPath));
  assert.match(await readFile(instructionsPath, 'utf8'), /Follow the project instructions and respect the active sandbox/);
});

test('araç çağrısı: Responses ve Messages (stream:false) ve chat', async t => {
  const { app, base, provider, call } = await setup(t);
  provider.state.mode = 'tool';
  await app.manager.addProvider({ template: 'deepseek', baseUrl: base });
  await app.manager.addKey('deepseek', { apiKey: 'key-1' });
  await app.manager.addConnection({ slug: 't', name: 'T', defaultModel: 'deepseek/deepseek-chat' });
  const tools = [{ type: 'function', name: 'get_weather', description: 'hava', parameters: { type: 'object', properties: { city: { type: 'string' } } } }];
  const r1 = await (await call('t', 'responses', { model: 'x', input: 'hava?', tools, stream: false })).json();
  const fc = r1.output.find(o => o.type === 'function_call');
  assert.equal(fc.name, 'get_weather'); assert.equal(fc.call_id, 'call_1'); assert.equal(fc.arguments, '{"city":"Ankara"}');
  const sent = provider.state.calls.at(-1).body;
  assert.equal(sent.tools[0].function.name, 'get_weather');

  const r2 = await (await call('t', 'messages', { model: 'x', max_tokens: 50, messages: [{ role: 'user', content: 'hava?' }], tools: [{ name: 'get_weather', description: 'h', input_schema: { type: 'object', properties: { city: { type: 'string' } } } }] })).json();
  const tu = r2.content.find(b => b.type === 'tool_use');
  assert.deepEqual(tu.input, { city: 'Ankara' }); assert.equal(r2.stop_reason, 'tool_use');

  // araç sonucu geri gönderilir (Responses -> chat tool mesajı)
  await call('t', 'responses', { model: 'x', stream: false, input: [
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hava?' }] },
    { type: 'function_call', call_id: 'call_1', name: 'get_weather', arguments: '{"city":"Ankara"}' },
    { type: 'function_call_output', call_id: 'call_1', output: '20C' }] });
  const msgs = provider.state.calls.at(-1).body.messages;
  assert.equal(msgs.at(-1).role, 'tool'); assert.equal(msgs.at(-2).tool_calls[0].id, 'call_1');
});

test('Windows uyumu: ana süreç ESM modüllerini file:// adresiyle yüklüyor (düz yol vermiyor)', async () => {
  const src = await readFile(new URL('../electron/main.cjs', import.meta.url), 'utf8');
  assert.ok(!/import\(\s*path\./.test(src), 'import(path.join(...)) Windows\'ta "Received protocol c:" hatası verir');
  assert.match(src, /pathToFileURL/);
  assert.match(src, /await import\(toUrl\(/);
});

test('uygulama ikonu geçerli bir PNG', async () => {
  const { readFile: rf } = await import('node:fs/promises');
  const { inflateSync, crc32 } = await import('node:zlib').then(z => ({ inflateSync: z.inflateSync, crc32: z.crc32 }));
  const d = await rf(new URL('../electron/icon.png', import.meta.url));
  assert.equal(d.subarray(1, 4).toString(), 'PNG');
  let pos = 8;
  while (pos < d.length) {
    const n = d.readUInt32BE(pos), type = d.subarray(pos + 4, pos + 8), body = d.subarray(pos + 8, pos + 8 + n);
    if (crc32) assert.equal(crc32(Buffer.concat([type, body])), d.readUInt32BE(pos + 8 + n), 'bozuk PNG parçası: ' + type);
    pos += 12 + n;
  }
});

test('Codex (OpenAI API, Responses) ve Claude (Anthropic API) sağlayıcıları API anahtarıyla çalışır', async t => {
  const { app, base, provider, call } = await setup(t);
  await app.manager.addProvider({ template: 'codex', baseUrl: base });
  await app.manager.addKey('codex', { apiKey: 'sk-openai' });
  await app.manager.addProvider({ template: 'claude', baseUrl: base });
  await app.manager.addKey('claude', { apiKey: 'sk-ant' });
  assert.deepEqual(app.manager.view().providers.map(p => p.id).sort(), ['claude', 'codex']);
  await app.manager.addConnection({ slug: 'a', name: 'A', defaultModel: 'codex/gpt-5-codex' });
  await app.manager.addConnection({ slug: 'b', name: 'B', defaultModel: 'claude/claude-sonnet-4-5' });

  const r1 = await (await call('a', 'chat/completions', { messages: [{ role: 'system', content: 'sistem' }, { role: 'user', content: 'selam' }] })).json();
  assert.equal(r1.choices[0].message.content, 'Codex cevabı');
  const sent = provider.state.calls.find(c => c.path === '/v1/responses');
  assert.equal(sent.auth, 'sk-openai'); assert.equal(sent.body.model, 'gpt-5-codex'); assert.equal(sent.body.stream, true);
  assert.equal(sent.body.instructions, 'sistem');

  const r2 = await (await call('b', 'chat/completions', { messages: [{ role: 'user', content: 'selam' }] })).json();
  assert.equal(r2.choices[0].message.content, 'Claude cevabı');
  const ant = provider.state.calls.find(c => c.path === '/v1/messages');
  assert.equal(ant.body.model, 'claude-sonnet-4-5'); assert.ok(ant.body.max_tokens > 0);
});
