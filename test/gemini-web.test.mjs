import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from '../src/pool.mjs';
import { Manager } from '../src/manager.mjs';
import { Store } from '../src/storage.mjs';
import { createServer } from '../src/gateway.mjs';
import { GeminiWebBridge } from '../src/gemini-web-bridge.mjs';
import adapter, { webPrompt, webReply } from '../src/adapters/gemini-web.mjs';
import { adapters } from '../src/adapters/index.mjs';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { mkdtemp, writeFile, readFile as readTestFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

async function fixture(t) {
  let data={...Store.defaults(),webKey:'syz_web_fixture'};
  const store={get:()=>data,update:async fn=>{data=fn(structuredClone(data));},encryptSecret:async s=>JSON.stringify(s),decryptSecret:async s=>JSON.parse(s)};
  const pool=new Pool({store,adapters,fetch:async()=>{throw new Error('No upstream HTTP is allowed');}});
  pool.webBridge=new GeminiWebBridge({store,pool,timeoutMs:1500,pollMs:30});
  const manager=new Manager({store,pool,dir:'.',fetch:pool.fetch});
  await manager.addProvider({template:'gemini-web'});
  const pair=await manager.pairGeminiWeb('gemini-web');
  const connection=await manager.addConnection({name:'Gemini Web',slug:'gemini-web',defaultModel:'gemini-web/browser-selected'});
  const server=createServer({store,pool,manager,adapters});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  t.after(async()=>{pool.webBridge.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  const call=(path,body,token=pair.token,headers={})=>fetch(base+path,{method:body===undefined?'GET':'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json',...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const poll=async()=>{const r=await call('/api/gemini-web/poll');assert.equal(r.status,200);return r.json();};
  return {store,pool,manager,pair,connection,base,call,poll};
}

test('Gemini Web pairing, real HTTP gateway roundtrip and unknown usage without cookie or prompt persistence',async t=>{
  const f=await fixture(t);
  assert.equal(f.manager.view().providers[0].type,'gemini-web');
  assert.ok(!JSON.stringify(f.manager.view()).includes(f.pair.token));
  assert.equal(f.manager.accountView(f.store.get().accounts[f.pair.accountId]).webBridge.connected,false);
  const pending=f.call('/c/gemini-web/v1/chat/completions',{messages:[{role:'user',content:'private-prompt'}]},f.store.get().gatewayKey);
  assert.equal((await pending).status,503);
  const waiting=f.poll();
  // A poll authenticates synchronously before the gateway request arrives.
  for(let i=0;i<100&&!f.pool.webBridge.view(f.pair.accountId).connected;i++)await new Promise(r=>setTimeout(r,2));
  const response=f.call('/c/gemini-web/v1/chat/completions',{model:'gemini-web/browser-selected',messages:[{role:'user',content:'private-prompt'}]},f.store.get().gatewayKey);
  const job=await waiting;assert.match(job.prompt,/private-prompt/);
  assert.equal((await f.call('/api/gemini-web/job?id='+job.id)).status,200);
  const result=await f.call('/api/gemini-web/result',{id:job.id,text:'private-response',modelLabel:'Argon'});assert.equal(result.status,200);
  const r=await response;const body=await r.json();assert.equal(r.status,200,JSON.stringify(body));assert.equal(body.choices[0].message.content,'private-response');
  assert.equal(f.pool.webBridge.jobs.size,0);
  assert.equal(f.manager.view().providers[0].accounts[0].webBridge.modelLabel,'Argon');
  const publicState=JSON.stringify(f.manager.view());assert.ok(!publicState.includes('private-prompt'));assert.ok(!publicState.includes('private-response'));assert.ok(!publicState.includes(f.pair.token));
  assert.equal(f.store.get().analytics.daily[0].usageKnown,0);
  assert.deepEqual(await f.manager.fetchModels('gemini-web'),['browser-selected']);
});

test('bridge auth and Origin/Host isolation never use the management/gateway keys and disabled pairings stop polling',async t=>{
  const f=await fixture(t);
  for(const token of ['',f.store.get().gatewayKey,f.store.get().webKey,'syz_bridge_'+'0'.repeat(64)])assert.equal((await f.call('/api/gemini-web/poll',undefined,token)).status,401);
  assert.equal((await f.call('/api/gemini-web/poll',undefined,f.pair.token,{origin:'https://evil.example'})).status,403);
  await assert.rejects(f.pool.webBridge.handle({socket:{remoteAddress:'127.0.0.1'},headers:{host:'evil.example'}},{},new URL(f.base+'/api/gemini-web/poll'),new URL(f.base).port),{status:403});
  await assert.rejects(f.pool.webBridge.handle({socket:{remoteAddress:'192.168.1.2'},headers:{host:new URL(f.base).host}},{},new URL(f.base+'/api/gemini-web/poll'),new URL(f.base).port),{status:403});
  const origin='chrome-extension://'+'a'.repeat(32);
  const ok=await f.call('/api/gemini-web/poll',undefined,f.pair.token,{origin});assert.equal(ok.status,200);assert.equal(ok.headers.get('access-control-allow-origin'),origin);
  await f.manager.updateAccount(f.pair.accountId,{enabled:false});assert.equal((await f.call('/api/gemini-web/poll')).status,401);
});

test('bridge queue is serial, results belong to the paired account and submitted work is never retried',async t=>{
  const f=await fixture(t);await f.poll();
  const account=f.store.get().accounts[f.pair.accountId];
  const first=f.pool.webBridge.request(account,'first'),second=f.pool.webBridge.request(account,'second');
  const job=await f.poll();assert.equal(job.prompt,'first');assert.equal(await f.poll(),null);
  const other=await f.manager.pairGeminiWeb('gemini-web');
  assert.equal((await f.call('/api/gemini-web/result',{id:job.id,text:'wrong account'},other.token)).status,409);
  await f.call('/api/gemini-web/result',{id:job.id,text:'one'});assert.equal((await first).text,'one');
  assert.equal((await f.call('/api/gemini-web/result',{id:job.id,text:'duplicate'})).status,409);
  const next=await f.poll();assert.equal(next.prompt,'second');await f.call('/api/gemini-web/result',{id:next.id,text:'two'});assert.equal((await second).text,'two');
});

test('bridge cancellation, timeout, revocation, maintenance and safe errors discard work',async t=>{
  const f=await fixture(t);await f.poll();const account=f.store.get().accounts[f.pair.accountId];
  const controller=new AbortController();const cancelled=f.pool.webBridge.request(account,'cancel',{signal:controller.signal});
  const rejection=assert.rejects(cancelled,{name:'AbortError'});const job=await f.poll();controller.abort();await rejection;
  assert.deepEqual(await (await f.call('/api/gemini-web/job?id='+job.id)).json(),{active:false});
  assert.equal((await f.call('/api/gemini-web/result',{id:job.id,text:'late'})).status,409);
  f.pool.webBridge.timeoutMs=20;await assert.rejects(f.pool.webBridge.request(account,'timeout'),{status:504});assert.equal(f.pool.webBridge.jobs.size,0);
  f.pool.webBridge.timeoutMs=1500;
  const failed=f.pool.webBridge.request(account,'failure');const check=assert.rejects(failed,e=>e.status===503 && !e.message.includes('private secret'));const sent=await f.poll();
  await f.call('/api/gemini-web/result',{id:sent.id,errorCode:'private secret'});await check;
  const revoked=f.pool.webBridge.request(account,'revoke'),revokedCheck=assert.rejects(revoked,{status:503});
  await f.manager.updateAccount(account.id,{enabled:false});await revokedCheck;
  assert.equal(f.pool.webBridge.view(account.id).connected,false);
  f.pool.maintenance=true;assert.equal((await f.call('/api/gemini-web/poll')).status,503);
});

test('bridge adapter preserves tool history, validates experimental tool calls and refuses unsupported content/models',async()=>{
  const tools=[{type:'function',function:{name:'read_file',parameters:{type:'object'}}}];
  const chat={messages:[{role:'system',content:'system text'},{role:'user',content:[{type:'text',text:'user text'}]},{role:'assistant',content:null,tool_calls:[{id:'a',type:'function',function:{name:'read_file',arguments:'{}'}}]},{role:'tool',tool_call_id:'a',content:'file output'}],tools};
  const prompt=webPrompt(chat);assert.match(prompt,/system text/);assert.match(prompt,/file output/);assert.match(prompt,/tool_call_id/);
  assert.match(prompt,/NEVER output bare\/unfenced tool JSON/);assert.match(prompt,/```json/);
  const events=webReply('```json\n{"syzer_tool_calls":[{"name":"read_file","arguments":{"path":"a.txt"}}]}\n```',chat);
  assert.equal(events[0].name,'read_file');assert.equal(events[1].v,'{"path":"a.txt"}');assert.equal(events.at(-1).finish,'tool_calls');assert.equal(events.at(-1).usage,null);
  assert.equal(webReply('Final text',chat)[0].v,'Final text');
  assert.throws(()=>webReply('text',{...chat,tool_choice:'required'}),{status:502});
  assert.throws(()=>webReply('{"syzer_tool_calls":[{"name":"unknown","arguments":{}}]}',chat),{status:502});
  assert.throws(()=>webPrompt({messages:[{role:'user',content:[{type:'image_url',image_url:{url:'image'}}]}]}),{status:400});
  await assert.rejects(adapter.stream(chat,'invented-argon',{},{}),{status:400});
  const output=await adapter.stream(chat,'browser-selected',{id:'a'},{webBridge:{request:async()=>({text:'OK'})}});
  assert.equal((await Array.fromAsync(output))[0].v,'OK');
});

test('malformed tool JSON is never presented as a successful assistant answer or guessed/repaired',()=>{
  const tools=[{type:'function',function:{name:'write',parameters:{type:'object'}}}];
  // A Markdown paragraph can lose JSON quote escapes, exactly the failure seen in the web UI.
  const malformed='{"syzer_tool_calls":[{"name":"write","arguments":{"file_path":"todo.py","content":"print("hello")"}}]}';
  for(const text of [malformed,'```json\n'+malformed+'\n```','{"syzer_tool_calls": [']){
    assert.throws(()=>webReply(text,{tools}),e=>e.status===502 && e.code==='gemini_web_tool_format' && !e.message.includes('print('));
  }
  assert.throws(()=>webReply('{"syzer_tool_calls":[{"name":"write","arguments":{}}]}',{}),{status:502});
  assert.throws(()=>webReply('{"syzer_tool_calls":[{"name":"write","arguments":{}}]}',{tools,tool_choice:'none'}),{status:502});
  assert.equal(webReply('I can explain the syzer_tool_calls protocol.',{tools})[0].t,'text');
  assert.equal(webReply('OK',{tools,tool_choice:null})[0].v,'OK');
  const valid='{"syzer_tool_calls":[{"name":"write","arguments":{"file_path":"todo.py","content":"print(__file__)"}}]}';
  assert.throws(()=>webReply(valid,{tools}),e=>e.status===502 && e.code==='gemini_web_tool_format');
  assert.equal(webReply('```json\n'+valid+'\n```',{tools,tool_choice:null})[0].name,'write');
  assert.throws(()=>webReply('```json\n{"syzer_tool_calls":[{"name":"unknown","arguments":{}}]}\n```',{tools}),{status:502});
});

test('HTTP tool roundtrip writes, executes, reads and edits a real Python file with exact code/JSON escaping',async t=>{
  const f=await fixture(t),dir=await mkdtemp(join(tmpdir(),'syzer-web-tools-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const tools=[{type:'function',function:{name:'write',parameters:{type:'object'}}},{type:'function',function:{name:'bash',parameters:{type:'object'}}},{type:'function',function:{name:'read',parameters:{type:'object'}}}];
  const messages=[{role:'user',content:'Create todo.py, run it, read it and edit the greeting.'}];
  await f.poll();
  const step=async(name,args)=>{
    const response=f.call('/c/gemini-web/v1/chat/completions',{messages,tools},f.store.get().gatewayKey);
    const job=await f.poll();assert.match(job.prompt,/```json/);
    const text='```json\n'+JSON.stringify({syzer_tool_calls:[{name,arguments:args}]})+'\n```';
    await f.call('/api/gemini-web/result',{id:job.id,text});
    const r=await response;assert.equal(r.status,200);const body=await r.json();
    assert.equal(body.choices[0].finish_reason,'tool_calls');
    const message=body.choices[0].message;assert.equal(message.content,null);assert.equal(message.tool_calls.length,1);
    const call=message.tool_calls[0];assert.equal(call.function.name,name);assert.deepEqual(JSON.parse(call.function.arguments),args);
    messages.push(message);return call;
  };
  const original='from pathlib import Path\nimport json\n\nROOT = Path(__file__).resolve().parent\ndef main():\n    text = "Köprüyü test et"\n    print(json.dumps({"text": text, "root": ROOT.name}, ensure_ascii=False))\n\nif __name__ == "__main__":\n    main()\n';
  let call=await step('write',{file_path:'todo.py',content:original});
  await writeFile(join(dir,'todo.py'),JSON.parse(call.function.arguments).content,'utf8');
  messages.push({role:'tool',tool_call_id:call.id,content:'File written.'});
  call=await step('bash',{command:'python todo.py'});
  const first=JSON.parse(execFileSync('python',['todo.py'],{cwd:dir,encoding:'utf8',env:{...process.env,PYTHONIOENCODING:'utf-8'}}));assert.equal(first.text,'Köprüyü test et');
  messages.push({role:'tool',tool_call_id:call.id,content:JSON.stringify(first)});
  call=await step('read',{file_path:'todo.py'});const disk=await readTestFile(join(dir,'todo.py'),'utf8');assert.equal(disk,original);
  messages.push({role:'tool',tool_call_id:call.id,content:disk});
  const changed=disk.replace('Köprüyü test et','Düzenleme testi');call=await step('write',{file_path:'todo.py',content:changed});
  await writeFile(join(dir,'todo.py'),JSON.parse(call.function.arguments).content,'utf8');
  const edited=JSON.parse(execFileSync('python',['todo.py'],{cwd:dir,encoding:'utf8',env:{...process.env,PYTHONIOENCODING:'utf-8'}}));assert.equal(edited.text,'Düzenleme testi');
});

test('actual extension worker polls the local transport and returns a dedicated-tab completion',async t=>{
  const f=await fixture(t),listeners=[],storageListeners=[],messages=[],navigations=[];
  const storage={enabled:true,origin:f.base,token:f.pair.token,tabId:17,expectedModel:'Argon'};
  const chrome={
    storage:{local:{get:async()=>({...storage}),set:async patch=>{const changes={};for(const [key,value]of Object.entries(patch)){changes[key]={oldValue:storage[key],newValue:value};storage[key]=value;}for(const fn of storageListeners)fn(changes,'local');}},onChanged:{addListener:fn=>storageListeners.push(fn)}},
    tabs:{get:async()=>({id:17,status:'complete',url:'https://gemini.google.com/app'}),update:async(id,options)=>{navigations.push({id,...options});},sendMessage:async(id,message)=>{messages.push({id,...message});return message.type==='ping'?{ready:true}:message.type==='generate'?{text:'worker answer',modelLabel:'Argon'}:{ok:true};}},
    runtime:{onMessage:{addListener:fn=>listeners.push(fn)},onStartup:{addListener:()=>{}}},
    alarms:{create:()=>{},onAlarm:{addListener:()=>{}}},
  };
  const context=vm.createContext({chrome,fetch,URL,AbortController,AbortSignal,setTimeout,clearTimeout,setInterval,clearInterval});
  const source=await readFile(new URL('../browser-extension/gemini-web/worker.js',import.meta.url),'utf8');
  new vm.Script(source).runInContext(context);
  t.after(()=>{storage.enabled=false;listeners[0]({type:'stop'},{},()=>{});});
  for(let i=0;i<100&&!f.pool.webBridge.view(f.pair.accountId).connected;i++)await new Promise(r=>setTimeout(r,2));
  const response=await f.call('/c/gemini-web/v1/chat/completions',{messages:[{role:'user',content:'worker prompt'}]},f.store.get().gatewayKey);
  assert.equal(response.status,200);assert.equal((await response.json()).choices[0].message.content,'worker answer');
  assert.equal(navigations.length,1);assert.equal(navigations[0].id,17);assert.equal(navigations[0].url,'https://gemini.google.com/app');
  const command=messages.find(m=>m.type==='generate');assert.equal(command.expectedModel,'Argon');assert.match(command.prompt,/worker prompt/);
  assert.ok(!JSON.stringify(command).includes(f.pair.token));
});
