import test from 'node:test';
import assert from 'node:assert/strict';
import { providerOptions,queryCustomQuota } from '../src/provider-options.mjs';
import { usageCost } from '../src/usage-cost.mjs';
import { recordRequest } from '../src/telemetry.mjs';
import { Pool } from '../src/pool.mjs';
import { Store } from '../src/storage.mjs';
import openai from '../src/adapters/openai.mjs';

const query={url:'/balance',balancePath:'data.balance',currency:'USD',multiplier:0.01};
test('custom quota URL, field mapping and cross-origin credential permission are validated',()=>{
  const configured=providerOptions({quotaQuery:query},'https://api.example/v1').quotaQuery;
  assert.equal(configured.url,'https://api.example/balance');
  for(const q of [{...query,url:'https://other.example/balance'},{...query,url:'file:///secret'},{...query,balancePath:'__proto__.balance'},{...query,multiplier:NaN},{...query,currency:''}])assert.throws(()=>providerOptions({quotaQuery:q},'https://api.example/v1'),{status:400});
  assert.equal(providerOptions({quotaQuery:{...query,url:'https://other.example/balance',allowCrossOrigin:true}},'https://api.example/v1').quotaQuery.url,'https://other.example/balance');
  assert.deepEqual(providerOptions({quotaQuery:null},'https://api.example/v1'),{quotaQuery:null});
});
test('custom quota uses authenticated GET without redirects and maps only finite balance values',async()=>{
  const provider={baseUrl:'https://api.example/v1',quotaQuery:query};
  let request;
  const result=await queryCustomQuota(provider,{secret:{apiKey:'synthetic-secret'}},openai,async(url,options)=>{request={url,...options};return Response.json({data:{balance:'1250'}});});
  assert.equal(result.balance.amount,12.5);assert.equal(request.method,'GET');assert.equal(request.redirect,'error');assert.equal(request.headers.authorization,'Bearer synthetic-secret');assert.ok(!request.url.includes('synthetic-secret'));
  for(const body of [{data:{balance:null}},{data:{}},{data:{balance:'not-a-number'}}])await assert.rejects(queryCustomQuota(provider,{secret:{apiKey:'test'}},openai,async()=>Response.json(body)),{status:502});
  await assert.rejects(queryCustomQuota(provider,{secret:{apiKey:'test'}},openai,async()=>new Response('secret must not escape',{status:403})),err=>err.status===403&&!err.message.includes('secret'));
});
test('OpenRouter key spending cap is not a funded account balance',async()=>{
  const provider={baseUrl:'https://openrouter.ai/api/v1',balance:'openrouter'},account={secret:{apiKey:'synthetic'}};
  const result=await openai.quota(account,{provider,fetch:async()=>Response.json({data:{limit:100,limit_remaining:100,usage:0}})});
  assert.equal(result.balance,null);assert.equal(result.keyLimit.amount,100);assert.ok(result.note);
  const management=await openai.quota(account,{provider,fetch:async url=>Response.json(url.endsWith('/key')?{data:{is_management_key:true,limit_remaining:100}}:{data:{total_credits:25,total_usage:5}})});
  assert.equal(management.balance.amount,20);assert.equal(management.keyLimit.amount,100);
});
test('estimated USD uses exact model prices and never double-counts cache or reasoning subsets',()=>{
  const provider={pricing:{model:{input:2,output:4,cacheRead:0.5,cacheWrite:2.5}}};
  const usage={input:1e6,output:1e5,cached:2e5,cacheWrite:1e5,reasoning:5e4};
  assert.equal(usageCost(usage,provider,'model').amount,2.15);
  assert.equal(usageCost(usage,{...provider,oauth:{}},'model'),null);
  assert.equal(usageCost(usage,provider,'other-model'),null);
  assert.equal(usageCost({...usage,reported:false},provider,'model'),null);
  assert.equal(usageCost(usage,{pricing:{model:{input:2,output:4}}},'model'),null);
  assert.deepEqual(usageCost({costUSD:0},provider,'model'),{amount:0,source:'reported'});
  assert.deepEqual(usageCost({cost:0.12},{balance:'openrouter'},'model'),{amount:0.12,source:'reported'});
  assert.equal(usageCost({cost:0.12},{},'model'),null,'unknown currency is not assumed to be USD');
});
test('analytics retain typed counters, measured zeros, known coverage and reported vs estimated costs',()=>{
  const data={providers:[{id:'p',pricing:{model:{input:2,output:4,cacheRead:0.5,cacheWrite:2.5}}}]},context={providerId:'p',accountId:'a',connectionId:'c',model:'model'};
  let d=recordRequest(data,context,{input:1e6,output:1e5,cached:2e5,cacheWrite:1e5,reasoning:0},'success',10,Date.now());
  d=recordRequest(d,context,{input:10,output:2,costUSD:0.03},'success',10,Date.now());
  const row=d.analytics.daily[0];assert.equal(row.cacheReadTokens,2e5);assert.equal(row.cacheWriteTokens,1e5);assert.equal(row.reasoningTokens,0);assert.equal(row.reasoningKnown,1);assert.equal(row.estimatedCostUSD,2.15);assert.equal(row.reportedCostUSD,0.03);assert.equal(row.estimatedCostKnown,1);assert.equal(row.reportedCostKnown,1);
});

function poolFixture(){let d={...Store.defaults(),providers:[{id:'p',type:'openai'}],accounts:{a:{id:'a',providerId:'p',secret:'original'}}};return {get:()=>d,decryptSecret:async()=>({apiKey:'test'}),update:async fn=>{d=fn(structuredClone(d));}};}
test('model 403 blocks only that model while 401 records an invalid key for all requests',async()=>{
  const store=poolFixture(),pool=new Pool({store,adapters:{openai},now:()=>1000}),provider=store.get().providers[0],conn={id:'c'};
  await assert.rejects(pool.run(conn,provider,async()=>{throw Object.assign(new Error('forbidden'),{status:403});},{model:'denied'}));
  assert.ok(pool.blocked('a',1000,'denied')>1000);assert.equal(pool.blocked('a',1000,'allowed'),null);assert.equal(pool.blocked('a',1000),null);
  assert.equal(store.get().accounts.a.modelVerification.status,'denied');
  const good=await pool.run(conn,provider,async()=>({ok:true}),{model:'allowed'});assert.equal(good.accountId,'a');assert.ok(pool.blocked('a',1000,'denied')>1000);
  await assert.rejects(pool.run(conn,provider,async()=>{throw Object.assign(new Error('bad key'),{status:401});},{model:'allowed'}));
  assert.equal(pool.blocked('a',1000,'any'),Infinity);assert.equal(pool.blocked('a',999999999,'any'),Infinity);assert.equal(store.get().accounts.a.apiKeyVerification.status,'invalid');assert.equal(store.get().accounts.a.apiKeyVerification.httpStatus,401);
});

test('an in-flight quota result cannot overwrite settings changed during the query',async()=>{
  const store=poolFixture();store.get().providers[0].baseUrl='https://api.example/v1';store.get().providers[0].quotaQuery=query;
  let release,started;const listening=new Promise(resolve=>started=resolve);
  const pool=new Pool({store,adapters:{openai},fetch:async()=>{started();return new Promise(resolve=>release=resolve);}});
  const pending=pool.refreshQuota('a');await listening;
  await store.update(d=>{d.providers[0].quotaQuery={...query,url:'/new-balance'};return d;});
  release(Response.json({data:{balance:9999}}));await pending;
  assert.equal(store.get().accounts.a.quota,undefined);
});
