import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { OAuth, oauthConfig } from '../src/oauth.mjs';
import { googleAccount, googleBase } from '../src/google.mjs';
import { adapters, templates } from '../src/adapters/index.mjs';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const storeOf = () => ({ data: { accounts: {} }, get() { return this.data; }, async update(fn) { this.data = fn(structuredClone(this.data)); }, async encryptSecret(v) { return JSON.stringify(v); }, async decryptSecret(v) { return JSON.parse(v); } });

for (const mode of ['gemini-oauth', 'antigravity']) {
  test(`${mode}: Google browser callback, PKCE, project discovery and token rotation`, async t => {
    const config = oauthConfig(null, { mode });
    assert.equal(config.callbackPort, 0, 'Google login must request an available port');
    assert.equal(config.callbackHost, '127.0.0.1');
    if (mode === 'antigravity') assert.ok(templates.find(p => p.id === mode && p.oauthMode === mode));
    else assert.equal(templates.some(p => p.id === 'gemini-oauth'), false, 'Gemini CLI is no longer offered');
    const calls = [], store = storeOf(); let saved;
    const oauth = new OAuth({ store, saveAccount: async (_provider, account) => { saved = account; return 'google-account'; }, fetch: async (url, init) => {
      calls.push({ url, init });
      if (url === 'https://oauth2.googleapis.com/token') return json({ access_token: 'google-access', refresh_token: 'google-refresh', expires_in: 3600, token_type: 'Bearer' });
      if (url.endsWith('/userinfo')) return json({ id: 'google-user', email: 'test@example.test' });
      if (url.endsWith(':loadCodeAssist')) return json({ currentTier: { id: 'free-tier' }, cloudaicompanionProject: { id: 'managed-project' } });
      throw new Error('unexpected URL');
    } });
    t.after(() => oauth.close());
    const start = await oauth.start({ id: mode, oauth: { ...config, callbackPort: 0 } });
    const auth = new URL(start.authorizationUrl);
    assert.equal(auth.hostname, 'accounts.google.com');
    assert.equal(auth.searchParams.get('access_type'), 'offline');
    assert.equal(auth.searchParams.get('prompt'), 'consent select_account');
    assert.equal(new URL(start.redirectUri).pathname, mode === 'antigravity' ? '/oauth-callback' : '/oauth2callback');
    const callback = new URL(start.redirectUri);
    callback.search = new URLSearchParams({ code: 'google-code', state: auth.searchParams.get('state') });
    assert.equal((await fetch(callback)).status, 200, oauth.status(start.id).error);
    assert.equal(oauth.status(start.id).status, 'complete');
    assert.equal(saved.secret.projectId, 'managed-project');
    assert.equal(saved.secret.subject, 'google-user');
    assert.equal(saved.label, 'test@example.test');
    assert.ok(!JSON.stringify(oauth.status(start.id)).includes('google-access'));
    const fields = new URLSearchParams(calls[0].init.body);
    assert.equal(fields.get('client_id'), config.clientId);
    assert.ok(fields.get('client_secret'));
    assert.equal(fields.get('redirect_uri'), start.redirectUri);
    assert.equal(createHash('sha256').update(fields.get('code_verifier')).digest('base64url'), auth.searchParams.get('code_challenge'));
    assert.ok(calls.find(c => c.url === `${googleBase(mode)}/v1internal:loadCodeAssist`));
    const previous = { ...saved.secret, expiresAt: 1 };
    store.data.accounts.acc = { id: 'acc', secret: JSON.stringify(previous) };
    const fresh = await oauth.refresh('acc', previous, config);
    const refresh = new URLSearchParams(calls.at(-1).init.body);
    assert.equal(refresh.get('grant_type'), 'refresh_token');
    assert.ok(refresh.get('client_secret'));
    assert.equal(fresh.projectId, 'managed-project');
  });
}

test('Google project setup uses managed free tier and never invents a project', async () => {
  const calls = [];
  const options = { fetch: async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/userinfo')) return json({ id: 'user' });
    if (url.endsWith(':loadCodeAssist')) return json({ allowedTiers: [{ id: 'free-tier', isDefault: true }] });
    if (url.endsWith(':onboardUser')) return json({ done: true, response: { cloudaicompanionProject: { id: 'free-managed' } } });
    throw new Error('unexpected');
  }, projectId: 'user-supplied-project' };
  const result = await googleAccount('gemini-oauth', { access_token: 'access' }, options);
  assert.equal(result.projectId, 'free-managed');
  const onboard = JSON.parse(calls.at(-1).init.body);
  assert.equal(onboard.tierId, 'free-tier');
  assert.equal(onboard.cloudaicompanionProject, undefined);
  let rpc = false;
  await assert.rejects(googleAccount('gemini-oauth', { access_token: 'access' }, { expectedSubject: 'other-user', fetch: async url => {
    if (url.endsWith('/userinfo')) return json({ id: 'new-user' }); rpc = true; return json({});
  } }), /eşleşmiyor/);
  assert.equal(rpc, false, 'different account must not reach onboarding');
});

test('Antigravity adds two distinct accounts with independent listeners, identities and projects', async t => {
  const store = storeOf(), config = oauthConfig(null, { mode:'antigravity' });
  const saved = [], calls = [];
  const oauth = new OAuth({store, saveAccount:async(providerId, input)=>{
    assert.equal(input.accountId, undefined, 'adding another account must not overwrite the first');
    assert.equal(input.isActive(), true);
    const id='account-'+saved.length;
    store.data.accounts[id]={id,providerId,authType:'oauth',secret:JSON.stringify(input.secret)};
    saved.push(input);return id;
  },fetch:async(url,init)=>{
    calls.push({url,init});
    if(url===config.tokenUrl){const code=new URLSearchParams(init.body).get('code');return json({access_token:'access-'+code,refresh_token:'refresh-'+code,expires_in:3600,token_type:'Bearer'});}
    const identity=init.headers.authorization.endsWith('second')?'second':'first';
    if(url.endsWith('/userinfo'))return json({id:identity,email:identity+'@example.test'});
    if(url.endsWith(':loadCodeAssist')){
      assert.equal(JSON.parse(init.body).cloudaicompanionProject,undefined,'new account must not inherit another account project');
      return json({currentTier:{id:'free-tier'},cloudaicompanionProject:{id:'project-'+identity}});
    }
    throw new Error('unexpected URL');
  }});
  t.after(()=>oauth.close());
  const first=await oauth.start({id:'antigravity',oauth:{...config,callbackPort:0}});
  const firstPort=Number(new URL(first.redirectUri).port);
  // Older saved providers still contain a fixed port and localhost hostname.
  const second=await oauth.start({id:'antigravity',oauth:{...config,callbackPort:firstPort,callbackHost:'localhost'}});
  assert.notEqual(new URL(second.redirectUri).port,String(firstPort));
  assert.equal(new URL(second.redirectUri).hostname,'127.0.0.1');
  assert.equal(oauth.status(first.id).status,'pending');
  const firstAuth=new URL(first.authorizationUrl),secondAuth=new URL(second.authorizationUrl);
  assert.notEqual(firstAuth.searchParams.get('state'),secondAuth.searchParams.get('state'));
  assert.notEqual(firstAuth.searchParams.get('code_challenge'),secondAuth.searchParams.get('code_challenge'));
  const stale=new URL(second.redirectUri);
  stale.search=new URLSearchParams({code:'first',state:firstAuth.searchParams.get('state')});
  const rejected=await fetch(stale);
  assert.equal(rejected.status,400);
  assert.match(await rejected.text(),/Eski giriş sekmelerini kapatıp/);
  assert.equal(calls.length,0,'mismatched state must not exchange any token');
  assert.equal(oauth.status(second.id).status,'pending','stale redirect must not consume the new login');
  for(const [start,name] of [[second,'second'],[first,'first']]){
    const auth=new URL(start.authorizationUrl);assert.equal(auth.searchParams.get('prompt'),'consent select_account');assert.equal(auth.searchParams.has('login_hint'),false);
    const callback=new URL(start.redirectUri);callback.search=new URLSearchParams({code:name,state:auth.searchParams.get('state')});
    assert.equal((await fetch(callback)).status,200,oauth.status(start.id).error);
  }
  assert.equal(Object.keys(store.data.accounts).length,2);
  assert.deepEqual(saved.map(a=>[a.secret.subject,a.secret.projectId,a.secret.refreshToken]),[
    ['second','project-second','refresh-second'],['first','project-first','refresh-first'],
  ]);
  const publicState=JSON.stringify([oauth.status(first.id),oauth.status(second.id)]);
  assert.ok(!publicState.includes('access-first'));assert.ok(!publicState.includes('refresh-second'));
});

test('Antigravity reauthentication hints the saved account and rejects a different identity before project setup',async t=>{
  const store=storeOf(),config=oauthConfig(null,{mode:'antigravity'});
  const original={subject:'first',email:'first@example.test',projectId:'project-first',refreshToken:'refresh-first',clientId:config.clientId};
  store.data.accounts.first={id:'first',providerId:'antigravity',authType:'oauth',secret:JSON.stringify(original)};
  let saves=0,projects=0;
  const oauth=new OAuth({store,saveAccount:async()=>{saves++;return'first';},fetch:async(url)=>{
    if(url===config.tokenUrl)return json({access_token:'access-second',refresh_token:'refresh-second',expires_in:3600,token_type:'Bearer'});
    if(url.endsWith('/userinfo'))return json({id:'second',email:'second@example.test'});
    projects++;return json({});
  }});
  t.after(()=>oauth.close());
  const start=await oauth.start({id:'antigravity',oauth:{...config,callbackPort:0}},{accountId:'first'});
  const auth=new URL(start.authorizationUrl);
  assert.equal(auth.searchParams.get('prompt'),'consent');assert.equal(auth.searchParams.get('login_hint'),'first@example.test');
  const callback=new URL(start.redirectUri);callback.search=new URLSearchParams({code:'second',state:auth.searchParams.get('state')});
  assert.equal((await fetch(callback)).status,400);
  assert.match(oauth.status(start.id).error,/önceki hesapla eşleşmiyor/);
  assert.equal(saves,0);assert.equal(projects,0);assert.deepEqual(JSON.parse(store.data.accounts.first.secret),original);
});

test('Google eligibility and displayed terms stop onboarding; explicit project resolves licensed account', async () => {
  for (const loaded of [{ allowedTiers: [] }, { allowedTiers: [{ id: 'free-tier', isDefault: true, privacyNotice: { showNotice: true } }] }]) {
    let onboarded = false;
    await assert.rejects(googleAccount('antigravity', { access_token: 'a' }, { fetch: async url => {
      if (url.endsWith('/userinfo')) return json({ id: 'u' });
      if (url.endsWith(':loadCodeAssist')) return json(loaded);
      onboarded = true; return json({});
    } }));
    assert.equal(onboarded, false);
  }
  const account = await googleAccount('gemini-oauth', { access_token: 'a' }, { projectId: 'company-project', fetch: async url => url.endsWith('/userinfo') ? json({ id: 'u' }) : json({ currentTier: { id: 'standard-tier' } }) });
  assert.equal(account.projectId, 'company-project');
});

test('managed project eligibility follows the service flag rather than the tier name', async () => {
  for (const current of [false, true]) {
    let onboard;
    const tier = { id: 'standard-tier', isDefault: true, userDefinedCloudaicompanionProject: false };
    const account = await googleAccount('gemini-oauth', { access_token: 'a' }, { fetch: async (url, init) => {
      if (url.endsWith('/userinfo')) return json({ id: 'u' });
      if (url.endsWith(':loadCodeAssist')) return json(current ? { currentTier: tier } : { allowedTiers: [tier] });
      onboard = JSON.parse(init.body); return json({ done: true, response: { cloudaicompanionProject: { id: 'managed-standard' } } });
    } });
    assert.equal(account.projectId, 'managed-standard');
    assert.equal(onboard.cloudaicompanionProject, undefined);
  }
});

test('licensed Gemini tier requiring a user project gives a consumer account alternative', async () => {
  let onboarded = false;
  await assert.rejects(googleAccount('gemini-oauth', { access_token: 'a' }, { fetch: async url => {
    if (url.endsWith('/userinfo')) return json({ id: 'u' });
    if (url.endsWith(':loadCodeAssist')) return json({ allowedTiers: [{ id: 'standard-tier', isDefault: true, userDefinedCloudaicompanionProject: true }] });
    onboarded = true; return json({});
  } }), /Antigravity hesabındaki Gemini modellerini/);
  assert.equal(onboarded, false);
});

test('Google OAuth inference preserves tools and unwraps Gemini SSE on the correct host', async () => {
  for (const mode of ['gemini-oauth', 'antigravity']) {
    let call;
    const events = await adapters['google-code-assist'].stream({ messages: [{ role: 'user', content: 'Hi' }], tools: [{ type: 'function', function: { name: 'get_weather', parameters: { type: 'object', properties: { city: { type: 'string' } } } } }] }, 'gemini-test', { secret: { accessToken: 'access', projectId: 'project' } }, {
      provider: { name: mode, oauth: { mode } }, fetch: async (url, init) => {
        call = { url, init };
        return new Response('data: {"response":{"candidates":[{"content":{"parts":[{"text":"Hello"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":3,"candidatesTokenCount":2}}}\n\n', { headers: { 'content-type': 'text/event-stream' } });
      },
    });
    const result = []; for await (const event of events) result.push(event);
    assert.equal(result[0].v, 'Hello'); assert.equal(result.at(-1).usage.input, 3);
    assert.equal(call.url, `${googleBase(mode)}/v1internal:streamGenerateContent?alt=sse`);
    assert.equal(call.init.headers.authorization, 'Bearer access');
    const body = JSON.parse(call.init.body);
    assert.equal(body.project, 'project'); assert.equal(body.model, 'gemini-test');
    assert.equal(body.request.tools[0].functionDeclarations[0].name, 'get_weather');
  }
});

test('Google model catalog, quota and truncated stream handling', async () => {
  const adapter = adapters['google-code-assist'];
  const account = { secret: { accessToken: 'a', projectId: 'p' } }, provider = { oauth: { mode: 'antigravity' } };
  assert.deepEqual(await adapter.models(account, { provider, fetch: async () => json({ models: { 'gemini-test': {}, 'claude-test': {}, 'gemini-preview-disabled': {}, 'gemini-disabled-flag': { disabled: true } } }) }), ['gemini-test', 'claude-test']);
  const quota = await adapter.quota(account, { provider, fetch: async () => json({ buckets: [{ remainingFraction: 0.75 }] }) });
  assert.equal(quota.buckets[0].remainingFraction, 0.75);
  const missing = async () => json({}, 404);
  await assert.rejects(adapter.models(account, { provider, fetch: missing }), /HTTP 404/);
  assert.ok((await adapter.models(account, { provider: { oauth: { mode: 'gemini-oauth' } }, fetch: missing })).includes('gemini-2.5-pro'));
  const events = await adapter.stream({ messages: [] }, 'm', account, { provider, fetch: async () => new Response('data: {"response":{"candidates":[{"content":{"parts":[{"text":"partial"}]}}]}}\n\n') });
  await assert.rejects(async () => { for await (const event of events) {} }, /tamamlanmadan/);
});
