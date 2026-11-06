import test from 'node:test';
import assert from 'node:assert/strict';
import { BulkKeyImports, importKeys, keyFingerprint, MAX_BULK_KEYS } from '../src/key-import.mjs';

function fixture({ fetch, provider, timeoutMs = 30, intervalMs = 2 } = {}) {
  let data = { providers: [{ id:'p', name:'Provider', type:'openai', baseUrl:'https://custom.example/v1', ...provider }, {id:'oauth',oauth:{}}], accounts: {old:{id:'old',providerId:'p',secret:JSON.stringify({apiKey:'existing'})}} }, chain=Promise.resolve();
  let writes=0, encryptions=0; const calls=[];
  const store={get:()=>data,decryptSecret:async value=>JSON.parse(value),encryptSecret:async value=>{encryptions++;return JSON.stringify(value);},update(fn){const task=chain.then(()=>{data=fn(structuredClone(data));writes++;});chain=task.catch(()=>{});return task;}};
  const manager={store,fetch:async(url,options)=>{calls.push({url,options,at:Date.now()});if(fetch)return fetch(url,options);return options.headers.authorization?.includes('syzer-invalid-') ? new Response(null,{status:401}) : Response.json({data:[{id:'model'}]});}};
  manager.keyImports=new BulkKeyImports(manager,{timeoutMs,intervalMs});
  return {manager,calls,stats:()=>({writes,encryptions})};
}
async function preview(manager,input) {
  const job=await manager.keyImports.start('p',typeof input==='string'?{text:input}:input);
  await manager.keyImports.get(job.id).done;
  return manager.keyImports.status(job.id);
}
const save=(manager,job)=>importKeys(manager,'p',{validationId:job.id});

test('mixed bulk skips malformed and duplicate rows, previews counts, then saves only verified keys with labels',async()=>{
  const {manager,calls,stats}=fixture();
  const job=await preview(manager,{text:'existing\nnew-key\nnew-key\n\nWork | third-key\nbad key\nno | key | extra',labelPrefix:'Batch'});
  assert.equal(job.total,6);assert.equal(job.processed,6);assert.equal(job.valid,2);assert.equal(job.invalid,2);assert.equal(job.duplicates,2);
  assert.deepEqual(job.results.filter(r=>r.status==='invalid').map(r=>r.line),[6,7]);
  assert.equal(calls.length,3); // One negative control and two unique new credentials.
  assert.deepEqual(stats(),{writes:0,encryptions:0});
  const publicResult=JSON.stringify(job);assert.ok(!publicResult.includes('third-key'));assert.ok(!publicResult.includes(keyFingerprint('third-key')));
  const result=await save(manager,job);assert.equal(result.added,2);assert.equal(result.invalid,2);assert.equal(result.duplicates,2);
  const added=Object.values(manager.store.get().accounts).filter(a=>a.id!=='old');
  assert.equal(added[0].label,'Batch #2');assert.equal(added[1].label,'Work');
  assert.equal(added[1].keyFingerprint,keyFingerprint('third-key'));
  assert.equal(manager.keyImports.get(job.id).entries.length,0);
  await assert.rejects(save(manager,job),{status:409});
});

test('empty/oversized/OAuth input and raw-save bypass are rejected; all malformed input is a zero-request preview',async()=>{
  const {manager,calls,stats}=fixture();
  await assert.rejects(manager.keyImports.start('p',{text:''}),{status:400});
  await assert.rejects(manager.keyImports.start('p',{text:Array(MAX_BULK_KEYS+1).fill('a-key').join('\n')}),{status:400});
  await assert.rejects(manager.keyImports.start('oauth',{text:'a-key'}),{status:400});
  await assert.rejects(importKeys(manager,'p',{text:'bypass'}),{status:404});
  const job=await preview(manager,'bad key\na|b|c');assert.equal(job.invalid,2);assert.equal(job.valid,0);
  assert.equal(calls.length,0);assert.equal((await save(manager,job)).added,0);assert.deepEqual(stats(),{writes:0,encryptions:0});
});

test('auth rejection differs from timeout, permission errors, network/server failures and unexpected bodies',{timeout:5000},async()=>{
  const {manager,calls}=fixture({intervalMs:3,fetch:async(url,{headers,signal})=>{
    const key=headers.authorization.slice(7);
    if(key.startsWith('syzer-invalid-') || key==='rejected')return new Response(null,{status:401});
    if(key==='timeout')return new Promise((resolve,reject)=>{
      // A real request owns a socket; the fake needs a referenced handle too.
      const pending=setInterval(()=>{},1000);
      signal.addEventListener('abort',()=>{clearInterval(pending);reject(signal.reason);},{once:true});
    });
    if(key==='forbidden')return new Response(null,{status:403});
    if(key==='server')return new Response(null,{status:503});
    if(key==='network')throw new Error('remote secret must not escape');
    if(key==='unexpected')return Response.json({hello:'world'});
    return Response.json({data:[]});
  }});
  const job=await preview(manager,'good\nrejected\ntimeout\nforbidden\nserver\nnetwork\nunexpected');
  assert.equal(job.valid,1);assert.equal(job.invalid,1);assert.equal(job.unverified,5);assert.equal(job.processed,7);
  assert.ok(!JSON.stringify(job).includes('remote secret'));
  for(let i=1;i<calls.length;i++)assert.ok(calls[i].at-calls[i-1].at>=2);
  assert.equal((await save(manager,job)).added,1);
});

test('public model lists do not falsely validate arbitrary API keys',async()=>{
  const {manager,calls}=fixture({fetch:async()=>Response.json({data:[]})});
  const job=await preview(manager,'fake-one\nfake-two');
  assert.equal(job.valid,0);assert.equal(job.unverified,2);assert.equal(calls.length,1);
  assert.equal((await save(manager,job)).added,0);
});

test('cancellation aborts the active request, blocks premature/repeated saves and allows a new job',async()=>{
  const {manager}=fixture({provider:{balance:'openrouter'},fetch:async(url,{signal})=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true})),timeoutMs:1000});
  const job=await manager.keyImports.start('p',{text:'one\ntwo'});
  await assert.rejects(save(manager,job),{status:409});
  await assert.rejects(manager.keyImports.start('p',{text:'other'}),{status:409});
  const cancelled=manager.keyImports.cancel(job.id);await manager.keyImports.get(job.id).done;
  assert.equal(cancelled.state,'cancelled');assert.equal(cancelled.unverified,2);assert.equal(manager.keyImports.get(job.id).entries.length,0);
  await assert.rejects(save(manager,job),{status:409});
  manager.fetch=async(_url,{headers})=>headers.authorization?.includes('syzer-invalid-')?new Response(null,{status:401}):Response.json({data:{label:'ok'}});
  const next=await preview(manager,'other');assert.equal(next.valid,1);
});

test('concurrent commits deduplicate at the atomic write and changed providers invalidate previews',async()=>{
  const {manager}=fixture();const first=await preview(manager,'same'),second=await preview(manager,'same');
  const results=await Promise.all([save(manager,first),save(manager,second)]);assert.equal(results.reduce((n,r)=>n+r.added,0),1);
  const third=await preview(manager,'another');manager.store.get().providers[0].baseUrl='https://changed.example/v1';
  await assert.rejects(save(manager,third),{status:409});
  manager.store.get().providers=[];await assert.rejects(save(manager,third),{status:400});
});

test('429 respects Retry-After; long pauses leave remaining credentials unverified',async()=>{
  const {manager,calls}=fixture({provider:{balance:'openrouter'},intervalMs:1,fetch:async(url,{headers})=>headers.authorization.includes('syzer-invalid-')?new Response(null,{status:401}):headers.authorization==='Bearer limited' ? new Response(null,{status:429,headers:{'retry-after':'0.02'}}) : Response.json({data:{label:'ok'}})});
  const job=await preview(manager,'limited\ngood');assert.equal(job.unverified,1);assert.equal(job.valid,1);
  assert.ok(calls[2].at-calls[1].at>=19);
  manager.fetch=async()=>new Response(null,{status:429,headers:{'retry-after':'120'}});
  const long=await preview(manager,'one\ntwo');assert.equal(long.unverified,2);assert.equal(long.valid,0);
});

test('provider probes use correct read-only endpoints, authentication headers and prohibit redirects',async()=>{
  const cases=[
    [{baseUrl:'https://openrouter.ai/api/v1'},'sk-or-v1-'+'a'.repeat(64),'/api/v1/key','authorization',{data:{label:'test',limit_remaining:0}}],
    [{baseUrl:'https://api.deepseek.com/v1'},'sk-'+'a'.repeat(32),'/user/balance','authorization',{is_available:false,balance_infos:[]}],
    [{baseUrl:'https://api.anthropic.com/v1',type:'anthropic'},'sk-ant-api03-'+'a'.repeat(95),'/v1/models?limit=1','x-api-key',{data:[]}],
    [{baseUrl:'https://generativelanguage.googleapis.com/v1beta',type:'gemini'},'AIza'+'a'.repeat(35),'/v1beta/models?pageSize=1','x-goog-api-key',{models:[]}],
  ];
  for(const [provider,key,path,header,body] of cases){
    const {manager,calls}=fixture({provider,fetch:async(url,{headers})=>headers[header]===(header==='authorization'?'Bearer '+key:key)?Response.json(body):new Response(null,{status:401})});
    const job=await preview(manager,key);assert.equal(job.valid,1);
    const last=calls.at(-1);assert.ok(last.url.endsWith(path));assert.ok(last.options.headers[header].includes(key));assert.equal(last.options.redirect,'error');assert.equal(last.options.method,'GET');assert.ok(!last.url.includes(key));
  }
});

test('Gemini structured API_KEY_INVALID is rejected without returning provider error text',async()=>{
  const {manager}=fixture({provider:{baseUrl:'https://generativelanguage.googleapis.com/v1beta',type:'gemini'},fetch:async()=>Response.json({error:{message:'must not escape',details:[{reason:'API_KEY_INVALID'}]}},{status:400})});
  const job=await preview(manager,'AIza'+'a'.repeat(35));assert.equal(job.invalid,1);assert.ok(!JSON.stringify(job).includes('must not escape'));
});

test('identity endpoints that accept bogus keys cannot validate an entire batch',async()=>{
  for (const provider of [{balance:'openrouter'},{balance:'deepseek'}]) {
    const {manager,calls}=fixture({provider,fetch:async()=>Response.json(provider.balance==='openrouter'?{data:{label:'cached'}}:{is_available:true,balance_infos:[]})});
    const job=await preview(manager,'key-one\nkey-two');
    assert.equal(job.valid,0);assert.equal(job.unverified,2);assert.equal(calls.length,1);
    assert.equal((await save(manager,job)).added,0);
  }
  const {manager}=fixture({provider:{baseUrl:'https://openrouter.ai/api/v1'},fetch:async(_url,{headers})=>headers.authorization.startsWith('Bearer sk-or-v1-')?Response.json({data:{label:'all-shaped-keys-accepted'}}):new Response(null,{status:401})});
  const shaped=await preview(manager,'sk-or-v1-'+'a'.repeat(64));
  assert.equal(shaped.valid,0);assert.equal(shaped.unverified,1);
});

test('saved keys can be rechecked without exposing credentials or creating/removing accounts',async()=>{
  const {manager}=fixture();const secret=manager.store.get().accounts.old.secret;
  const job=await preview(manager,{accountIds:['old']});
  assert.equal(job.source,'saved');assert.equal(job.valid,1);assert.equal(job.modelTested,false);
  assert.ok(!JSON.stringify(job).includes('existing'));
  assert.equal(manager.store.get().accounts.old.apiKeyVerification,undefined);
  const result=await save(manager,job);assert.equal(result.added,0);assert.equal(result.updated,1);
  const accounts=manager.store.get().accounts;assert.equal(Object.keys(accounts).length,1);assert.equal(accounts.old.secret,secret);
  assert.equal(accounts.old.apiKeyVerification.status,'authenticated');assert.equal(accounts.old.apiKeyVerification.httpStatus,200);
  assert.equal(accounts.old.apiKeyVerification.modelTested,false);assert.ok(accounts.old.apiKeyVerification.checkedAt>0);
  const changed=await preview(manager,{accountIds:['old']});accounts.old.secret='rotated';
  assert.equal((await save(manager,changed)).updated,0);
  await assert.rejects(manager.keyImports.start('p',{accountIds:['missing']}),{status:400});
});

test('failed saved-key rechecks record uncertainty or rejection while preserving the account',async()=>{
  const {manager}=fixture({fetch:async()=>new Response(null,{status:401})});
  const job=await preview(manager,{accountIds:['old']});assert.equal(job.invalid,1);
  await save(manager,job);assert.equal(manager.store.get().accounts.old.apiKeyVerification.status,'invalid');
  assert.ok(manager.store.get().accounts.old);
});
