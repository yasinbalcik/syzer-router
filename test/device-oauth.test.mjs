import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OAuth, oauthConfig } from '../src/oauth.mjs';
import { copilotEndpoint } from '../src/device-oauth.mjs';
import { adapters, templates } from '../src/adapters/index.mjs';

const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
function setup(t, mode, options = {}) {
  const calls = [], saved = [], store = { data: { accounts: {} }, get() { return this.data; }, async update(fn) { this.data = fn(structuredClone(this.data)); }, async encryptSecret(value) { return JSON.stringify(value); }, async decryptSecret(value) { return JSON.parse(value); } };
  let result = 'success';
  const fetch = async (url, init = {}) => {
    calls.push({ url, init });
    if (options.fetch) { const r = await options.fetch(url, init); if (r) return r; }
    if (url.endsWith('/device/code') || url.endsWith('/device_authorization')) return json({ device_code: 'private-device-code', user_code: 'USER-CODE', verification_uri: mode === 'kimi' ? 'https://auth.kimi.ai/activate' : 'https://github.com/login/device', expires_in: 600, interval: 2 });
    if (url.endsWith('/access_token') || url.endsWith('/api/oauth/token')) {
      if (result !== 'success') return json({ error: result }, 400);
      return json({ access_token: 'private-access', refresh_token: 'private-refresh', expires_in: 3600, token_type: 'Bearer' });
    }
    if (url.endsWith('/me')) return json({ user_id: 'kimi-user', nickname: 'Kimi tester' });
    if (url === 'https://api.github.com/user') return json({ id: 123, login: 'github-tester' });
    if (url.endsWith('/copilot_internal/v2/token')) return json({ token: 'private-copilot', expires_at: Math.floor(Date.now() / 1000) + 3600, endpoints: { api: 'https://api.githubcopilot.com' } });
    throw new Error(`unexpected request ${url}`);
  };
  const oauth = new OAuth({ store, fetch, saveAccount: async (providerId, account) => {
    saved.push(account); store.data.accounts.acc = { id: 'acc', providerId, secret: JSON.stringify(account.secret) }; return 'acc';
  } });
  t.after(() => oauth.close());
  return { oauth, store, calls, saved, provider: { id: mode, oauth: oauthConfig(null, { mode }) }, setResult(v) { result = v; } };
}

for (const mode of ['kimi', 'copilot']) test(`${mode}: device authorization saves only after account and model-token validation`, async t => {
  const { oauth, provider, calls, saved } = setup(t, mode);
  assert.ok(templates.find(p => p.oauthMode === mode));
  const start = await oauth.start(provider);
  assert.equal(start.userCode, 'USER-CODE'); assert.equal(start.manual, false);
  const p = oauth.pending.get(start.id);
  assert.equal(p.server, undefined, 'device flow must not open a callback server');
  assert.equal(saved.length, 0);
  assert.ok(!JSON.stringify(oauth.status(start.id)).includes('private-device-code'));
  await oauth.pollDevice(p);
  assert.equal(oauth.status(start.id).status, 'complete', oauth.status(start.id).error);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].label, mode === 'kimi' ? 'Kimi tester' : 'github-tester');
  assert.ok(!JSON.stringify(oauth.status(start.id)).includes('private-access'));
  const token = calls.find(c => c.url.endsWith('/access_token') || c.url.endsWith('/api/oauth/token'));
  assert.equal(new URLSearchParams(token.init.body).get('device_code'), 'private-device-code');
  if (mode === 'copilot') { assert.equal(saved[0].secret.githubToken, 'private-access'); assert.equal(saved[0].secret.accessToken, 'private-copilot'); }
  else { assert.equal(saved[0].secret.region, 'global'); assert.ok(calls.some(c => c.url === 'https://api.kimi.ai/coding/v1/me')); }
});

test('device flow handles pending, slow_down, denial and cancellation without saving', async t => {
  const { oauth, provider, saved, setResult, calls } = setup(t, 'kimi');
  const start = await oauth.start(provider), p = oauth.pending.get(start.id);
  setResult('authorization_pending'); await oauth.pollDevice(p);
  assert.equal(oauth.status(start.id).status, 'pending');
  setResult('slow_down'); await oauth.pollDevice(p); assert.equal(p.device.interval, 7);
  setResult('access_denied'); await oauth.pollDevice(p);
  assert.equal(oauth.status(start.id).status, 'error'); assert.equal(saved.length, 0);
  const second = await oauth.start(provider); oauth.cancel(second.id);
  const count = calls.length; await oauth.pollDevice(oauth.pending.get(second.id));
  assert.equal(calls.length, count); assert.equal(oauth.status(second.id).status, 'cancelled');
});

test('GitHub login does not become ready without Copilot access; endpoints are restricted', async t => {
  const { oauth, provider, saved } = setup(t, 'copilot', { fetch: async url => url.endsWith('/copilot_internal/v2/token') ? json({}, 403) : undefined });
  const start = await oauth.start(provider); await oauth.pollDevice(oauth.pending.get(start.id));
  assert.equal(oauth.status(start.id).status, 'error'); assert.match(oauth.status(start.id).error, /HTTP 403/); assert.equal(saved.length, 0);
  assert.throws(() => copilotEndpoint('https://attacker.example'));
  assert.throws(() => copilotEndpoint('http://api.githubcopilot.com'));
  assert.equal(copilotEndpoint('https://api.business.githubcopilot.com'), 'https://api.business.githubcopilot.com');
});

test('cancelling an in-flight device login ignores a late profile response', async t => {
  let unblock, started;
  const profileStarted = new Promise(resolve => { started = resolve; });
  const { oauth, provider, saved } = setup(t, 'kimi', { fetch: async url => {
    if (!url.endsWith('/me')) return;
    started(); await new Promise(resolve => { unblock = resolve; });
    return json({ user_id: 'late-user', nickname: 'Late response' });
  } });
  const start = await oauth.start(provider);
  const polling = oauth.pollDevice(oauth.pending.get(start.id));
  await profileStarted; oauth.cancel(start.id); unblock(); await polling;
  assert.equal(oauth.status(start.id).status, 'cancelled'); assert.equal(saved.length, 0);
});

test('device authorization rejects a foreign verification origin', async t => {
  const { oauth, provider, saved } = setup(t, 'copilot', { fetch: async url => url.endsWith('/device/code') ? json({ device_code: 'private', user_code: 'user', expires_in: 600, verification_uri: 'https://attacker.example/login' }) : undefined });
  await assert.rejects(oauth.start(provider), /sağlayıcıyla eşleşmiyor/);
  assert.equal(saved.length, 0);
});

test('Kimi regional refresh and Copilot model-token renewal preserve separate credentials', async t => {
  for (const mode of ['kimi', 'copilot']) {
    const { oauth, provider, store, saved, calls } = setup(t, mode);
    const start = await oauth.start(provider, mode === 'kimi' ? { region: 'mainland-cn' } : {});
    await oauth.pollDevice(oauth.pending.get(start.id));
    const old = { ...saved[0].secret, expiresAt: 1 }; store.data.accounts.acc.secret = JSON.stringify(old);
    const before = calls.length;
    const result = await Promise.all(Array.from({ length: 6 }, () => oauth.refresh('acc', old, provider.oauth)));
    assert.equal(calls.length - before, 1, 'one renewal for concurrent readers');
    assert.ok(result.every(r => r.expiresAt > Date.now()));
    if (mode === 'kimi') {
      assert.equal(calls.at(-1).url, 'https://auth.kimi.com/api/oauth/token');
      assert.equal(new URLSearchParams(calls.at(-1).init.body).get('grant_type'), 'refresh_token');
    } else assert.equal(calls.at(-1).init.headers.authorization, 'Bearer private-access');
  }
});

test('Kimi selects the server model protocol and sends only access bearer to inference', async () => {
  const account = { id: 'kimi-protocol-test', secret: { accessToken: 'kimi-access', refreshToken: 'must-not-forward', region: 'global', deviceId: 'device' } };
  const paths = [];
  const fetch = async (url, init) => {
    paths.push(url); assert.equal(init.headers.authorization, 'Bearer kimi-access'); assert.ok(!JSON.stringify(init).includes('must-not-forward'));
    if (url.endsWith('/models')) return json({ data: [{ id: 'kimi-native', protocol: 'anthropic' }, { id: 'kimi-response', protocol: 'response' }] });
    return new Response('', { headers: { 'content-type': 'text/event-stream' } });
  };
  const ctx = { provider: { baseUrl: 'https://api.kimi.ai/coding/v1' }, fetch };
  const a = adapters.kimi;
  assert.deepEqual(await a.models(account, ctx), ['kimi-native', 'kimi-response']);
  await a.stream({ messages: [] }, 'kimi-native', account, ctx);
  await a.stream({ messages: [] }, 'kimi-response', account, ctx);
  assert.ok(paths.includes('https://api.kimi.ai/coding/v1/messages')); assert.ok(paths.includes('https://api.kimi.ai/coding/v1/responses'));
});

test('Copilot uses advertised model endpoints and never forwards GitHub token to inference', async () => {
  const account = { id: 'copilot-protocol-test', secret: { accessToken: 'copilot-access', githubToken: 'must-not-forward', apiEndpoint: 'https://api.githubcopilot.com' } };
  const paths = [];
  const ctx = { provider: {}, fetch: async (url, init) => {
    paths.push(url); assert.equal(init.headers.authorization, 'Bearer copilot-access'); assert.ok(!JSON.stringify(init).includes('must-not-forward'));
    if (url.endsWith('/models')) return json({ data: [{ id: 'response-model', supported_endpoints: ['/responses'] }, { id: 'embedding', capabilities: { type: 'embeddings' } }] });
    return new Response('', { headers: { 'content-type': 'text/event-stream' } });
  } };
  assert.deepEqual(await adapters.copilot.models(account, ctx), ['response-model']);
  await adapters.copilot.stream({ messages: [] }, 'response-model', account, ctx);
  assert.equal(paths.at(-1), 'https://api.githubcopilot.com/responses');
});
