import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from '../src/manager.mjs';
import { Store } from '../src/storage.mjs';
import { OAuth, oauthConfig } from '../src/oauth.mjs';
import { Pool } from '../src/pool.mjs';
import { adapters, templates } from '../src/adapters/index.mjs';
import { responsesStreamToEvents } from '../src/formats/responses.mjs';

const config = { authorizationUrl: 'https://login.example/authorize', tokenUrl: 'https://login.example/token', clientId: 'syzer-client', scope: 'inference offline_access' };
const json = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
function memoryStore() {
  const store = { data: Store.defaults(), get() { return this.data; }, async update(fn) { this.data = fn(structuredClone(this.data)); },
    async encryptSecret(s) { return JSON.stringify(s); }, async decryptSecret(s) { return JSON.parse(s); } };
  return store;
}
function fixture(t, options = {}) {
  const saved = [], store = memoryStore();
  const oauth = new OAuth({ store, saveAccount: async (pid, account) => { saved.push({ pid, ...account }); return 'account-1'; }, ...options });
  t.after(() => oauth.close());
  return { oauth, saved, store };
}
function callback(start, fields = {}) {
  const auth = new URL(start.authorizationUrl);
  const u = new URL(start.redirectUri);
  u.search = new URLSearchParams({ state: auth.searchParams.get('state'), code: 'one-time-code', ...fields });
  return u;
}

test('Claude/Codex/Grok OAuth templates and HTTPS configuration validation', () => {
  for (const id of ['claude-oauth', 'codex-oauth', 'grok-oauth']) assert.ok(templates.find(t => t.id === id)?.oauthMode);
  assert.throws(() => oauthConfig({ ...config, tokenUrl: 'http://example/token' }), /HTTPS/);
  assert.throws(() => oauthConfig({ ...config, clientId: '' }), /Client ID/);
  assert.throws(() => oauthConfig({ ...config, callbackPort: -1 }), /port/);
  assert.equal(oauthConfig(config).mode, 'pkce');
});

test('PKCE callback rejects invalid state, consumes code once, saves only validated tokens', async t => {
  const calls = [];
  const { oauth, saved } = fixture(t, { fetch: async (url, init) => {
    calls.push({ url, fields: new URLSearchParams(init.body) });
    return json({ access_token: 'access-secret', refresh_token: 'refresh-secret', expires_in: 3600, token_type: 'Bearer' });
  } });
  const start = await oauth.start({ id: 'grok', oauth: oauthConfig(config) });
  const auth = new URL(start.authorizationUrl);
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
  assert.equal((await fetch(callback(start, { state: 'wrong' }))).status, 400);
  assert.equal(calls.length, 0);
  assert.equal(oauth.status(start.id).status, 'pending');
  assert.equal((await fetch(callback(start))).status, 200);
  assert.equal(calls.length, 1);
  const fields = calls[0].fields;
  assert.equal(fields.get('redirect_uri'), start.redirectUri);
  assert.equal(createHash('sha256').update(fields.get('code_verifier')).digest('base64url'), auth.searchParams.get('code_challenge'));
  assert.equal(saved[0].secret.accessToken, 'access-secret');
  assert.equal(saved[0].secret.clientId, 'syzer-client');
  assert.equal(oauth.status(start.id).status, 'complete');
  assert.ok(!JSON.stringify(oauth.status(start.id)).includes('secret'));
});

test('OAuth denial, cancellation and remote errors never save credentials or echo remote tokens', async t => {
  const { oauth, saved } = fixture(t, { fetch: async () => new Response('leaked-access-token', { status: 401 }) });
  const provider = { id: 'claude', oauth: oauthConfig(config) };
  const denied = await oauth.start(provider);
  await fetch(callback(denied, { error: 'access_denied', error_description: 'secret' }));
  assert.equal(oauth.status(denied.id).status, 'error');
  const failed = await oauth.start(provider);
  await fetch(callback(failed));
  assert.ok(!JSON.stringify(oauth.status(failed.id)).includes('leaked-access-token'));
  const cancelled = await oauth.start(provider);
  oauth.cancel(cancelled.id);
  assert.equal(oauth.status(cancelled.id).status, 'cancelled');
  assert.equal(saved.length, 0);
});

test('Codex dynamic registration verifies signed identity, nonce, scopes and stable host ID', async t => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', use: 'sig' };
  let nonce, badNonce = false, missingScope = false, exchange;
  const { oauth, store, saved } = fixture(t, { fetch: async (url, init) => {
    if (url.endsWith('jwks.json')) return json({ keys: [key] });
    exchange = new URLSearchParams(init.body);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test-key' })).toString('base64url');
    const claims = Buffer.from(JSON.stringify({ iss: 'https://auth.openai.com', aud: 'issued-client', sub: 'user-1', email: 'user@example.test', nonce: badNonce ? 'wrong' : nonce, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url');
    const content = `${header}.${claims}`;
    const jwt = `${content}.${sign('RSA-SHA256', Buffer.from(content), privateKey).toString('base64url')}`;
    return json({ access_token: 'codex-token', refresh_token: 'refresh-token', token_type: 'Bearer', expires_in: 3600, id_token: jwt, scope: missingScope ? 'openid' : 'chatgpt.tokens.use.direct openid' });
  } });
  const provider = { id: 'codex-oauth', oauth: oauthConfig(null, { codex: true }) };
  const start = await oauth.start(provider);
  const url = new URL(start.authorizationUrl);
  nonce = url.searchParams.get('nonce');
  assert.equal(url.searchParams.get('client_id'), 'dynamic_agent_client');
  assert.equal(url.searchParams.get('agent_name_hint'), 'Syzer Router');
  assert.ok(store.get().oauthHostId.startsWith('urn:uuid:'));
  assert.equal((await fetch(callback(start, { client_id: 'issued-client' }))).status, 200);
  assert.equal(exchange.get('client_id'), 'issued-client');
  assert.equal(exchange.get('resource'), 'https://api.openai.com/v1');
  assert.equal(saved[0].secret.subject, 'user-1');
  const second = await oauth.start(provider);
  assert.equal(new URL(second.authorizationUrl).searchParams.get('ext_agent_host_id'), url.searchParams.get('ext_agent_host_id'));
  nonce = new URL(second.authorizationUrl).searchParams.get('nonce'); badNonce = true;
  assert.equal((await fetch(callback(second, { client_id: 'issued-client' }))).status, 400);
  badNonce = false; missingScope = true;
  const third = await oauth.start(provider); nonce = new URL(third.authorizationUrl).searchParams.get('nonce');
  assert.equal((await fetch(callback(third, { client_id: 'issued-client' }))).status, 400);
  assert.equal(saved.length, 1);
});

test('refresh serializes rotating tokens and stale readers reuse the latest credentials', async t => {
  let calls = 0;
  const { oauth, store } = fixture(t, { fetch: async () => { calls++; return json({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600, token_type: 'Bearer' }); } });
  const previous = { accessToken: 'old', refreshToken: 'old-refresh', clientId: config.clientId, expiresAt: 1 };
  store.data.accounts.acc = { id: 'acc', secret: JSON.stringify(previous), authType: 'oauth', providerId: 'p' };
  const results = await Promise.all(Array.from({ length: 8 }, () => oauth.refresh('acc', previous, config)));
  assert.equal(calls, 1);
  assert.ok(results.every(r => r.accessToken === 'new-access'));
  await oauth.refresh('acc', previous, config);
  assert.equal(calls, 1);
  assert.equal(JSON.parse(store.get().accounts.acc.secret).refreshToken, 'new-refresh');
});

test('expired OAuth without refresh token fails over to another account', async t => {
  const { oauth, store } = fixture(t);
  store.data.providers = [{ id: 'p', type: 'openai', oauth: config }];
  store.data.accounts = {
    first: { id: 'first', providerId: 'p', authType: 'oauth', priority: 1, secret: JSON.stringify({ accessToken: 'expired', expiresAt: 1 }) },
    second: { id: 'second', providerId: 'p', authType: 'oauth', secret: JSON.stringify({ accessToken: 'valid', expiresAt: Date.now() + 3600000 }) },
  };
  const pool = new Pool({ store, adapters }); pool.oauth = oauth;
  const r = await pool.run({ id: 'conn' }, store.data.providers[0], account => account.secret.accessToken);
  assert.equal(r.events, 'valid');
  assert.equal(store.data.usage.first.reason, 'auth');
});

test('OAuth bearer headers and interrupted Responses streams', async () => {
  const account = { secret: { accessToken: 'oauth-access' } };
  const headers = adapters.anthropic.headers({ headers: { 'x-api-key': 'stale-key' } }, account);
  assert.equal(headers.authorization, 'Bearer oauth-access');
  assert.equal(headers['x-api-key'], undefined);
  assert.equal(adapters.openai.headers({}, account).authorization, 'Bearer oauth-access');
  const r = new Response('data: {"type":"response.output_text.delta","delta":"partial"}\n\n', { headers: { 'content-type': 'text/event-stream' } });
  await assert.rejects(async () => { for await (const event of responsesStreamToEvents(r, { requireTerminal: true })) {} }, /tamamlanmadan/);
});

test('Claude browser login accepts pasted code with state and uses JSON exchange/refresh', async t => {
  const calls = [];
  const { oauth, saved, store } = fixture(t, { fetch: async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return json({ access_token: 'claude-access', refresh_token: 'claude-refresh', expires_in: 3600, scope: 'user:profile user:inference' });
  } });
  const config = oauthConfig(null, { mode: 'claude' });
  const start = await oauth.start({ id: 'claude-oauth', oauth: config });
  const url = new URL(start.authorizationUrl);
  assert.equal(start.manual, true);
  assert.equal(url.hostname, 'claude.com');
  assert.equal(url.searchParams.get('code'), 'true');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://platform.claude.com/oauth/code/callback');
  await assert.rejects(oauth.submit(start.id, 'code#wrong-state'), /state/);
  assert.equal(calls.length, 0);
  const result = await oauth.submit(start.id, `claude-code#${url.searchParams.get('state')}`);
  assert.equal(result.status, 'complete');
  assert.equal(calls[0].headers['content-type'], 'application/json');
  assert.equal(calls[0].body.code, 'claude-code');
  assert.equal(calls[0].body.state, url.searchParams.get('state'));
  assert.equal(createHash('sha256').update(calls[0].body.code_verifier).digest('base64url'), url.searchParams.get('code_challenge'));
  await assert.rejects(oauth.submit(start.id, 'claude-code'), /sona erdi/);
  const previous = { ...saved[0].secret, expiresAt: 1 };
  store.data.accounts.acc = { id: 'acc', secret: JSON.stringify(previous) };
  await oauth.refresh('acc', previous, config);
  assert.equal(calls[1].body.grant_type, 'refresh_token');
  assert.equal(calls[1].body.scope, 'user:profile user:inference');
  const headers = adapters.anthropic.headers({ oauth: config }, { secret: saved[0].secret });
  assert.equal(headers['anthropic-beta'], 'oauth-2025-04-20');
});

test('Grok built-in login validates ES256 identity and sends OAuth inference to proxy', async t => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const key = { ...publicKey.export({ format: 'jwk' }), kid: 'grok-key', use: 'sig' };
  let nonce, clientId, tokenBody;
  const { oauth, saved } = fixture(t, { fetch: async (url, init) => {
    if (url.endsWith('jwks.json')) return json({ keys: [key] });
    tokenBody = new URLSearchParams(init.body);
    const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: 'grok-key' })).toString('base64url');
    const body = Buffer.from(JSON.stringify({ iss: 'https://auth.x.ai', aud: clientId, sub: 'grok-user', nonce, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url');
    const jwt = `${header}.${body}`;
    return json({ access_token: 'grok-access', refresh_token: 'grok-refresh', expires_in: 3600,
      id_token: `${jwt}.${sign('sha256', Buffer.from(jwt), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}` });
  } });
  const config = oauthConfig(null, { mode: 'grok' });
  const start = await oauth.start({ id: 'grok-oauth', oauth: config });
  const auth = new URL(start.authorizationUrl);
  nonce = auth.searchParams.get('nonce'); clientId = auth.searchParams.get('client_id');
  assert.equal(new URL(start.redirectUri).pathname, '/callback');
  assert.equal(auth.hostname, 'auth.x.ai');
  assert.equal(auth.searchParams.get('referrer'), 'syzer-router');
  assert.equal((await fetch(callback(start))).status, 200);
  assert.equal(tokenBody.get('redirect_uri'), start.redirectUri);
  assert.equal(saved[0].secret.subject, 'grok-user');
  let request;
  await adapters['grok-responses'].stream({ messages: [{ role: 'user', content: 'hello' }] }, 'grok-model', { secret: saved[0].secret }, {
    provider: { baseUrl: 'https://cli-chat-proxy.grok.com/v1', oauth: config },
    fetch: async (url, init) => { request = { url, init }; return new Response('', { headers: { 'content-type': 'text/event-stream' } }); },
  });
  assert.equal(request.url, 'https://cli-chat-proxy.grok.com/v1/responses');
  assert.equal(request.init.headers.authorization, 'Bearer grok-access');
  assert.equal(request.init.headers['X-XAI-Token-Auth'], 'xai-grok-cli');
  assert.equal(request.init.headers['x-userid'], 'grok-user');
});

test('Codex token failure exposes safe diagnostics and retry retains issued client ID', async t => {
  let exchanges = 0;
  const { oauth, saved } = fixture(t, { fetch: async () => {
    exchanges++;
    return jsonError({ error: 'invalid_grant', error_description: 'secret-token-must-not-leak', access_token: 'secret-token-must-not-leak' }, 400);
  } });
  const provider = { id: 'codex-oauth', oauth: oauthConfig(null, { codex: true }) };
  const first = await oauth.start(provider);
  await fetch(callback(first, { client_id: 'issued-retry-client' }));
  const status = oauth.status(first.id);
  assert.match(status.error, /HTTP 400.*invalid_grant/);
  assert.equal(status.diagnostic.stage, 'token');
  assert.ok(!JSON.stringify(status).includes('secret-token'));
  const retry = await oauth.start(provider, { retryId: first.id });
  const url = new URL(retry.authorizationUrl);
  assert.equal(url.searchParams.get('client_id'), 'issued-retry-client');
  assert.equal(url.searchParams.has('agent_name_hint'), false);
  await fetch(callback(retry, { client_id: 'different-client' }));
  assert.equal(exchanges, 1, 'mismatched callback client must not reach token endpoint');
  assert.equal(saved.length, 0);
});

function jsonError(body, status) { return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }); }

test('OAuth account survives encrypted storage reload and bearer reaches Responses adapter', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'syzer-oauth-'));
  let sent;
  const app = await createApp({ dir, fetch: async (url, init) => {
    sent = { url, init };
    return json({ models: [{ slug: 'codex-test', visibility: 'list' }, { slug: 'hidden', visibility: 'hide' }] });
  } });
  t.after(async () => { app.manager.oauth.close(); await rm(dir, { recursive: true, force: true }); });
  await app.manager.addProvider({ template: 'codex-oauth' });
  const id = await app.manager.saveOAuthAccount('codex-oauth', { label: 'test', secret: { accessToken: 'protected-access', refreshToken: 'protected-refresh', clientId: 'issued', accountId: 'workspace-1', expiresAt: Date.now() + 3600000 } });
  assert.equal(app.manager.view().providers[0].accounts[0].authType, 'oauth');
  for (const text of [JSON.stringify(app.manager.view()), await readFile(join(dir, 'config.json'), 'utf8')]) {
    assert.ok(!text.includes('protected-access')); assert.ok(!text.includes('protected-refresh'));
  }
  const reloaded = await createApp({ dir });
  assert.equal((await reloaded.pool.secretOf(id)).accessToken, 'protected-access');
  assert.deepEqual(await app.manager.fetchModels('codex-oauth'), ['codex-test']);
  assert.equal(sent.init.headers.authorization, 'Bearer protected-access');
  await adapters['codex-responses'].stream({ messages: [{ role: 'user', content: 'hello' }] }, 'codex-test', { secret: await app.pool.secretOf(id) }, {
    provider: app.store.get().providers[0], fetch: async (url, init) => { sent = { url, init }; return new Response('', { headers: { 'content-type': 'text/event-stream' } }); },
  });
  assert.equal(sent.url, 'https://chatgpt.com/backend-api/codex/responses');
  assert.equal(sent.init.headers['ChatGPT-Account-Id'], 'workspace-1');
  assert.equal(JSON.parse(sent.init.body).store, false);
  assert.equal(JSON.parse(sent.init.body).stream, true);
  await assert.rejects(app.manager.addKey('codex-oauth', { apiKey: 'wrong' }), /OAuth/);
  await app.manager.addProvider({ template: 'claude-oauth' });
  await app.manager.addProvider({ template: 'grok-oauth' });
  assert.equal(app.store.get().providers.find(p => p.id === 'claude-oauth').oauth.mode, 'claude');
  assert.equal(app.store.get().providers.find(p => p.id === 'grok-oauth').type, 'grok-responses');
  await app.store.update(d => ({ ...d, providers: d.providers.map(p => ['claude-oauth', 'grok-oauth'].includes(p.id) ? { ...p, oauth: oauthConfig(config), type: 'openai', baseUrl: 'https://old.example/v1' } : p) }));
  const migrated = await createApp({ dir });
  assert.equal(migrated.store.get().providers.find(p => p.id === 'claude-oauth').oauth.mode, 'claude');
  assert.equal(migrated.store.get().providers.find(p => p.id === 'grok-oauth').baseUrl, 'https://cli-chat-proxy.grok.com/v1');
});

test('Codex CLI login pairs its client, callback and token endpoint without SIWC resource', async t => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = { ...publicKey.export({ format: 'jwk' }), kid: 'cli-key', use: 'sig' };
  const config = oauthConfig(null, { mode: 'codex' });
  assert.equal(config.callbackPort, 1455); assert.equal(config.fallbackPort, 1457);
  let last;
  const { oauth, saved, store } = fixture(t, { fetch: async (url, init) => {
    if (url.endsWith('jwks.json')) return json({ keys: [key] });
    last = { url, init };
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'cli-key' })).toString('base64url');
    const body = Buffer.from(JSON.stringify({ iss: 'https://auth.openai.com', aud: config.clientId, sub: 'cli-user', exp: Math.floor(Date.now() / 1000) + 3600, 'https://api.openai.com/auth': { chatgpt_account_id: 'cli-workspace' } })).toString('base64url');
    const signed = `${header}.${body}`;
    const access = `header.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 1800 })).toString('base64url')}.signature`;
    return json({ access_token: access, refresh_token: 'cli-refresh', id_token: `${signed}.${sign('RSA-SHA256', Buffer.from(signed), privateKey).toString('base64url')}` });
  } });
  // Use a free ephemeral listener in tests while asserting the production port contract above.
  const start = await oauth.start({ id: 'codex-oauth', oauth: { ...config, callbackPort: 0 } });
  const auth = new URL(start.authorizationUrl);
  assert.equal(auth.pathname, '/oauth/authorize');
  assert.equal(auth.searchParams.get('client_id'), config.clientId);
  assert.equal(auth.searchParams.get('codex_cli_simplified_flow'), 'true');
  assert.equal(auth.searchParams.has('resource'), false);
  assert.equal(auth.searchParams.has('agent_name_hint'), false);
  assert.equal((await fetch(callback(start))).status, 200, oauth.status(start.id).error);
  assert.equal(last.url, 'https://auth.openai.com/oauth/token');
  assert.equal(new URLSearchParams(last.init.body).has('resource'), false);
  assert.equal(saved[0].secret.accountId, 'cli-workspace');
  assert.ok(saved[0].secret.expiresAt > Date.now());
  const old = { ...saved[0].secret, expiresAt: 1 };
  store.data.accounts.acc = { id: 'acc', secret: JSON.stringify(old) };
  const refreshed = await oauth.refresh('acc', old, config);
  assert.equal(last.init.headers['content-type'], 'application/json');
  assert.equal(JSON.parse(last.init.body).grant_type, 'refresh_token');
  assert.equal(refreshed.accountId, 'cli-workspace');
});
