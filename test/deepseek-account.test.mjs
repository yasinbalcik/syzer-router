import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { OAuth, oauthConfig } from '../src/oauth.mjs';
import { adapters, templates } from '../src/adapters/index.mjs';
import { deepseekPlatform, deepseekBrowserUrl } from '../src/deepseek-account.mjs';

const envelope = value => new Response(JSON.stringify({ code: 0, data: { biz_code: 0, biz_data: value } }), { headers: { 'content-type': 'application/json' } });
function fixture(t, override) {
  const calls = [], saved = [], store = { data: { accounts: {} }, get() { return this.data; }, async update(fn) { this.data = fn(structuredClone(this.data)); } };
  const oauth = new OAuth({ store, saveAccount: async (_id, account) => { saved.push(account); return 'account'; }, fetch: async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : null; calls.push({ url, body, headers: init.headers });
    if (override) { const result = await override(url, body); if (result) return result; }
    if (url.endsWith('/auth_init')) return envelope({ authorize_id: 'attempt', expires_in: 300, authorize_url: 'https://platform.deepseek.com/dsh/authorize?attempt=1' });
    if (url.endsWith('/auth_exchange')) return envelope({ token: 'private-account-token', authorized_url: 'https://platform.deepseek.com/dsh/authorized?ok=1', user: { id: 'user', email: 'masked@example.test' } });
    if (url.endsWith('/auth_cancel')) return envelope({});
    throw new Error('unexpected URL');
  } });
  t.after(() => oauth.close());
  return { oauth, calls, saved, store, provider: { id: 'deepseek-oauth', oauth: oauthConfig(null, { mode: 'deepseek' }) } };
}
const callback = (start, state, code = 'one-time-code') => {
  const url = new URL(start.redirectUri); url.search = new URLSearchParams({ state, code }); return url;
};

test('DeepSeek Platform account flow initializes PKCE, exchanges once, saves before trusted redirect', async t => {
  const { oauth, calls, saved, store, provider } = fixture(t);
  assert.ok(templates.find(p => p.id === 'deepseek-oauth'));
  const start = await oauth.start(provider);
  const init = calls[0].body;
  assert.equal(init.login_source, 'desktop'); assert.equal(init.redirect_uri, start.redirectUri);
  assert.equal(new URL(start.redirectUri).pathname, '/oauth/callback');
  assert.equal((await fetch(callback(start, 'invalid'))).status, 400);
  assert.equal(calls.length, 1);
  const response = await fetch(callback(start, init.state), { redirect: 'manual' });
  assert.equal(response.status, 302, oauth.status(start.id).error);
  assert.equal(new URL(response.headers.get('location')).origin, 'https://platform.deepseek.com');
  assert.equal(new URL(response.headers.get('location')).searchParams.get('login_source'), 'desktop');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].secret.sessionToken, 'private-account-token');
  assert.equal(saved[0].secret.sessionType, 'deepseek-account');
  assert.equal(saved[0].secret.expiresAt, undefined);
  const exchange = calls.find(c => c.url.endsWith('/auth_exchange')).body;
  assert.equal(createHash('sha256').update(exchange.code_verifier).digest('base64url'), init.code_challenge);
  assert.equal(exchange.device_id, store.get().deepseekDeviceId);
  assert.equal(exchange.redirect_uri, start.redirectUri);
  assert.ok(!JSON.stringify(oauth.status(start.id)).includes('private-account-token'));
  assert.equal(await oauth.refresh('account', saved[0].secret, provider.oauth), saved[0].secret);
  assert.equal(calls.length, 2, 'account grant has no invented refresh request');
});

test('DeepSeek cancellation prevents late exchange from saving credentials', async t => {
  let release, began;
  const started = new Promise(resolve => { began = resolve; });
  const { oauth, provider, calls, saved } = fixture(t, async url => {
    if (!url.endsWith('/auth_exchange')) return;
    began(); await new Promise(resolve => { release = resolve; });
    return envelope({ token: 'late-token', authorized_url: 'https://platform.deepseek.com/dsh/authorized', user: { id: 'user' } });
  });
  const start = await oauth.start(provider);
  const request = fetch(callback(start, calls[0].body.state), { redirect: 'manual' });
  await started; oauth.cancel(start.id); release();
  await request;
  assert.equal(saved.length, 0); assert.equal(oauth.status(start.id).status, 'cancelled');
  assert.ok(calls.some(c => c.url.endsWith('/auth_cancel')));
});

test('DeepSeek browser destinations and account business errors are validated without secret leaks', async t => {
  assert.throws(() => deepseekBrowserUrl('https://attacker.example/dsh/authorize', '/dsh/authorize'));
  assert.throws(() => deepseekBrowserUrl('https://platform.deepseek.com/other', '/dsh/authorize'));
  const { oauth, provider } = fixture(t, url => url.endsWith('/auth_init') ? envelope({ authorize_id: 'a', expires_in: 300, authorize_url: 'https://attacker.example/dsh/authorize' }) : undefined);
  await assert.rejects(oauth.start(provider), /resmi giriş/);
  await assert.rejects(deepseekPlatform('/api/v0/users/get_user_summary', { token: 'private', fetch: async () => new Response(JSON.stringify({ code: 40003, msg: 'private-token' })) }), error => error.status === 401 && !error.message.includes('private-token'));
});

test('DeepSeek account inference uses x-dsh-auth-token; wallet bonuses stay separate', async () => {
  const adapter = adapters['deepseek-account'];
  const account = { secret: { issuer: 'https://platform.deepseek.com', sessionToken: 'session' } };
  const provider = { baseUrl: 'https://api.deepseek.com/v1' };
  const headers = adapter.headers(provider, account);
  assert.equal(headers['x-dsh-auth-token'], 'session'); assert.equal(headers.authorization, undefined);
  assert.throws(() => adapter.headers({ baseUrl: 'https://other.example/v1' }, account));
  let request;
  assert.deepEqual(await adapter.models(account, { provider, fetch: async (url, init) => { request = { url, init }; return new Response(JSON.stringify({ data: [{ id: 'deepseek-model' }] })); } }), ['deepseek-model']);
  assert.equal(request.url, 'https://api.deepseek.com/v1/models'); assert.equal(request.init.headers['x-dsh-auth-token'], 'session');
  const quota = await adapter.quota(account, { fetch: async (_url, init) => {
    assert.equal(init.headers['x-dsh-auth-token'], 'session');
    return envelope({ normal_wallets: [{ balance: '2.50', currency: 'USD' }], bonus_wallets: [{ balance: '10', currency: 'USD' }] });
  } });
  assert.equal(quota.balance.amount, 2.5); assert.equal(quota.bonusWallets[0].balance, '10');
});
