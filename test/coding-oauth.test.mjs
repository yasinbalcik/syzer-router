import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OAuth, oauthConfig } from '../src/oauth.mjs';
import { adapters, templates } from '../src/adapters/index.mjs';
import { initializeZcode, zcodeProjectToken } from '../src/zcode.mjs';

const json = (data, status = 200) => Response.json(data, { status });
function fixture(t, mode, override = () => {}) {
  const calls = [], saved = [];
  const store = { data: { accounts: {} }, get() { return this.data; }, async update(fn) { this.data = fn(structuredClone(this.data)); }, async encryptSecret(v) { return JSON.stringify(v); }, async decryptSecret(v) { return JSON.parse(v); } };
  const fetch = async (url, init = {}) => {
    calls.push({ url, init });
    const custom = await override(url, init); if (custom) return custom;
    if (url.endsWith('/auth/device/code')) return json({ device_code: 'private-device', user_code: 'GO-CODE', verification_uri_complete: 'https://opencode.ai/console/auth/device?user_code=GO-CODE', expires_in: 600, interval: 5 });
    if (url.endsWith('/auth/device/token')) return json({ access_token: 'private-access', refresh_token: 'private-refresh', expires_in: 3600, org_id: 'org' });
    if (url.endsWith('/api/user')) return json({ id: 'user', email: 'user@example.com' });
    if (url.endsWith('/api/orgs')) return json([{ id: 'org', name: 'Workspace' }]);
    if (url.endsWith('/oauth/cli/init')) return json({ code: 0, data: { flow_id: 'flow/id', authorize_url: 'https://zcode.z.ai/authorize', expires_at: 1600, server_time: 1000, poll_interval_sec: 5 } });
    if (url.includes('/oauth/cli/poll/')) return json({ code: 0, data: { status: 'ready', token: 'private-session', user: { user_id: 'user', name: 'Tester' }, zai: { access_token: 'private-oauth' } } });
    if (url.endsWith('/api/auth/z/login')) return json({ code: 200, data: { access_token: 'private-business' } });
    if (url.endsWith('/getCustomerInfo')) { assert.equal(init.headers.authorization, 'private-business'); return json({ code: 200, data: { organizations: [{ organizationId: 'org', projects: [{ projectId: 'project' }] }] } }); }
    if (url.endsWith('/api_keys')) return json({ code: 200, data: [{ name: 'zcode-api-key', apiKey: 'key' }] });
    if (url.endsWith('/access_tokens')) return json({ code: 200, data: { enable: true, accessToken: 'private-pat', tokenType: 'Bearer', expiresIn: 3600, expiresAt: Date.now() / 1000 + 3600 } });
    throw new Error(`Unexpected URL ${url}`);
  };
  const oauth = new OAuth({ store, fetch, saveAccount: async (providerId, input) => {
    saved.push(input); store.data.accounts.acc = { providerId, authType: 'oauth', secret: JSON.stringify(input.secret) }; return 'acc';
  } });
  t.after(() => oauth.close());
  return { oauth, provider: { id: mode, oauth: oauthConfig(null, { mode }) }, store, calls, saved, fetch };
}

for (const mode of ['zcode', 'opencode-go']) test(`${mode}: browser login hides credentials and persists only after validation`, async t => {
  const f = fixture(t, mode);
  assert.ok(templates.find(t => t.oauthMode === mode));
  const start = await f.oauth.start(f.provider), p = f.oauth.pending.get(start.id);
  assert.equal(start.manual, false); assert.equal(p.server, undefined);
  assert.equal(f.saved.length, 0);
  assert.ok(!JSON.stringify(start).includes('private'));
  await f.oauth.pollDevice(p);
  assert.equal(f.oauth.status(start.id).status, 'complete', f.oauth.status(start.id).error);
  assert.equal(f.saved.length, 1);
  assert.ok(!JSON.stringify(f.oauth.status(start.id)).includes('private'));
  if (mode === 'zcode') {
    assert.equal(p.device, undefined);
    assert.equal(f.saved[0].secret.accessToken, 'private-oauth');
    assert.ok(!JSON.stringify(f.saved[0].secret).includes('private-pat'));
    assert.ok(f.calls.some(c => c.url.endsWith('/poll/flow%2Fid')));
  } else {
    assert.equal(f.saved[0].secret.orgId, 'org');
    const init = JSON.parse(f.calls[0].init.body);
    assert.equal(init.supports_org_scope, true);
  }
});

test('OpenCode refresh rotates tokens once for concurrent readers and retains workspace', async t => {
  const f = fixture(t, 'opencode-go');
  const start = await f.oauth.start(f.provider); await f.oauth.pollDevice(f.oauth.pending.get(start.id));
  const previous = { ...f.saved[0].secret, expiresAt: 1 }; f.store.data.accounts.acc.secret = JSON.stringify(previous);
  const before = f.calls.length;
  const results = await Promise.all(Array.from({ length: 5 }, () => f.oauth.refresh('acc', previous, f.provider.oauth)));
  assert.equal(f.calls.length - before, 1);
  assert.equal(JSON.parse(f.calls.at(-1).init.body).grant_type, 'refresh_token');
  assert.ok(results.every(r => r.orgId === 'org' && r.expiresAt > Date.now()));
});

for (const mode of ['zcode', 'opencode-go']) test(`${mode}: pending, denial, cancellation and account mismatch never save`, async t => {
  let state = 'pending';
  const f = fixture(t, mode, (url) => {
    if (mode === 'zcode' && url.includes('/poll/')) return json({ code: 0, data: { status: state === 'pending' ? 'pending' : 'failed' } });
    if (mode === 'opencode-go' && url.endsWith('/auth/device/token')) return json({ error: state === 'pending' ? 'authorization_pending' : 'access_denied' }, 400);
  });
  const start = await f.oauth.start(f.provider), p = f.oauth.pending.get(start.id);
  await f.oauth.pollDevice(p); assert.equal(p.status, 'pending');
  state = 'denied'; await f.oauth.pollDevice(p); assert.equal(p.status, 'error');
  const next = await f.oauth.start(f.provider); f.oauth.cancel(next.id);
  const before = f.calls.length; await f.oauth.pollDevice(f.oauth.pending.get(next.id));
  assert.equal(f.calls.length, before); assert.equal(f.saved.length, 0);
  const other = fixture(t, mode);
  const retry = await other.oauth.start(other.provider); const q = other.oauth.pending.get(retry.id); q.previous = { subject: 'different' };
  await other.oauth.pollDevice(q); assert.equal(q.status, 'error'); assert.equal(other.saved.length, 0);
});

test('ZCode rejects business errors and foreign authorization URLs', async () => {
  await assert.rejects(initializeZcode({ fetch: async () => json({ code: 3004 }) }), /süresi doldu/);
  await assert.rejects(initializeZcode({ fetch: async () => json({ code: 0, data: { authorize_url: 'https://attacker.example' } }) }), /geçersiz/);
});

test('ZCode validates project token, deduplicates issuance and forwards only PAT to inference', async t => {
  const f = fixture(t, 'zcode'), secret = { accessToken: 'private-oauth', subject: 'user' };
  const values = await Promise.all(Array.from({ length: 4 }, () => zcodeProjectToken(secret, { fetch: f.fetch })));
  assert.deepEqual(values, Array(4).fill('private-pat'));
  assert.equal(f.calls.filter(c => c.url.endsWith('/access_tokens')).length, 1);
  await adapters.zcode.stream({ messages: [] }, 'glm-test', { secret }, {
    provider: templates.find(t => t.id === 'zcode'), fetch: async (_url, init) => {
      assert.equal(init.headers.authorization, 'Bearer private-pat');
      assert.ok(!JSON.stringify(init).includes('private-oauth'));
      return new Response('', { headers: { 'content-type': 'text/event-stream' } });
    },
  });
});

test('OpenCode inference preserves workspace and conversation session across turns', async () => {
  const sessions = [];
  const options = { provider: templates.find(t => t.id === 'opencode-go'), fetch: async (_url, init) => {
    assert.equal(init.headers.authorization, 'Bearer access'); assert.equal(init.headers['x-org-id'], 'org');
    assert.equal(init.headers['user-agent'], 'SyzerRouter/0.1.2');
    assert.ok(!JSON.stringify(init).includes('private-refresh'));
    sessions.push(init.headers['x-opencode-session']);
    return new Response('', { headers: { 'content-type': 'text/event-stream' } });
  } };
  const account = { id: 'test', secret: { accessToken: 'access', orgId: 'org', refreshToken: 'private-refresh' } };
  const first = { role: 'user', content: 'Hello' };
  await adapters['opencode-go'].stream({ messages: [first] }, 'test', account, options);
  await adapters['opencode-go'].stream({ messages: [first, { role: 'assistant', content: 'Hi' }, { role: 'user', content: 'Continue' }] }, 'test', account, options);
  assert.equal(sessions[0], sessions[1]); assert.equal(sessions[0].length, 64);
});

for (const mode of ['zcode', 'opencode-go']) test(`${mode}: cancellation while a profile request is in flight ignores late success`, async t => {
  let unblock, entered;
  const started = new Promise(r => { entered = r; });
  const f = fixture(t, mode, async url => {
    if (mode === 'zcode' ? !url.includes('/poll/') : !url.endsWith('/api/user')) return;
    entered(); await new Promise(r => { unblock = r; });
    return mode === 'zcode'
      ? json({ code: 0, data: { status: 'ready', token: 'session', user: { user_id: 'user' }, zai: { access_token: 'oauth' } } })
      : json({ id: 'user', email: 'user@example.com' });
  });
  const start = await f.oauth.start(f.provider), p = f.oauth.pending.get(start.id);
  const polling = f.oauth.pollDevice(p); await started;
  f.oauth.cancel(start.id); unblock(); await polling;
  assert.equal(p.status, 'cancelled'); assert.equal(f.saved.length, 0);
  if (mode === 'zcode') assert.equal(f.calls.some(c => c.url.endsWith('/api/auth/z/login')), false);
});

test('OpenCode rejects foreign verification origins and missing authorized workspace', async t => {
  const badUrl = fixture(t, 'opencode-go', url => url.endsWith('/auth/device/code') ? json({ device_code: 'secret', user_code: 'CODE', expires_in: 600, verification_uri: 'https://attacker.example/' }) : undefined);
  await assert.rejects(badUrl.oauth.start(badUrl.provider), /sağlayıcıyla eşleşmiyor/);
  const badOrg = fixture(t, 'opencode-go', url => url.endsWith('/api/orgs') ? json([{ id: 'another-org', name: 'Another' }]) : undefined);
  const start = await badOrg.oauth.start(badOrg.provider); await badOrg.oauth.pollDevice(badOrg.oauth.pending.get(start.id));
  assert.equal(badOrg.saved.length, 0); assert.match(badOrg.oauth.status(start.id).error, /çalışma alanı/);
});

test('OpenCode resolves Console relative verification paths without allowing foreign origins', async t => {
  const f = fixture(t, 'opencode-go', url => url.endsWith('/auth/device/code') ? json({
    device_code: 'private-device', user_code: 'GO-CODE', verification_uri: '/console/device',
    verification_uri_complete: '/console/device?user_code=GO-CODE', expires_in: 600, interval: 5,
  }) : undefined);
  const start = await f.oauth.start(f.provider);
  assert.equal(start.verificationUri, 'https://opencode.ai/console/device');
  assert.equal(start.authorizationUrl, 'https://opencode.ai/console/device?user_code=GO-CODE');
  await f.oauth.pollDevice(f.oauth.pending.get(start.id));
  assert.equal(f.oauth.status(start.id).status, 'complete');
  for (const uri of ['//attacker.example/device', 'http://opencode.ai/console/device', 'https://opencode.ai@attacker.example/device', 'javascript:alert(1)']) {
    const bad = fixture(t, 'opencode-go', url => url.endsWith('/auth/device/code') ? json({
      device_code: 'private', user_code: 'CODE', verification_uri_complete: uri, expires_in: 600,
    }) : undefined);
    await assert.rejects(bad.oauth.start(bad.provider), /sağlayıcıyla eşleşmiyor/);
    assert.equal(bad.saved.length, 0);
  }
});

for (const pat of [{ enable: false }, { accessToken: 'expired', tokenType: 'Bearer', expiresIn: 100, expiresAt: 1 }]) test('ZCode refuses disabled or expired project tokens before saving login', async t => {
  const f = fixture(t, 'zcode', url => url.endsWith('/access_tokens') ? json({ code: 200, data: pat }) : undefined);
  const start = await f.oauth.start(f.provider); await f.oauth.pollDevice(f.oauth.pending.get(start.id));
  assert.equal(f.oauth.status(start.id).status, 'error'); assert.equal(f.saved.length, 0);
});
