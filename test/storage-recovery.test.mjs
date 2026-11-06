import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile,readdir,copyFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,basename} from 'node:path';
import {createRequire} from 'node:module';
import {Store,BACKUP_POLICY} from '../src/storage.mjs';
const recovery=createRequire(import.meta.url)('../electron/startup-recovery.cjs');
async function fixture(t){const dir=await mkdtemp(join(tmpdir(),'syzer-storage-recovery-'));t.after(()=>{if(dirname(dir)===tmpdir()&&basename(dir).startsWith('syzer-storage-recovery-'))return rm(dir,{recursive:true,force:true,maxRetries:2});});return new Store(dir);}

test('zero-filled primary recovers an encrypted known-good snapshot and preserves corrupt bytes',async t=>{
  const store=await fixture(t);await store.load();const secret=await store.encryptSecret({apiKey:'synthetic-recovery-secret'});
  await store.update(d=>({...d,providers:[{id:'p'}],accounts:{a:{id:'a',providerId:'p',secret}},generation:1}));
  await store.update(d=>({...d,generation:2}));
  const bytes=await readFile(store.path),zeros=Buffer.alloc(bytes.length);await writeFile(store.path,zeros);
  const restored=new Store(store.dir);await restored.load();assert.equal(restored.get().generation,1);assert.equal(Object.keys(restored.get().accounts).length,1);
  assert.equal((await restored.decryptSecret(restored.get().accounts.a.secret)).apiKey,'synthetic-recovery-secret');
  assert.equal(restored.recoveredFrom,store.path+'.bak');
  const preserved=(await readdir(store.dir)).find(n=>n.startsWith('config.json.corrupt-'));assert.deepEqual(await readFile(join(store.dir,preserved)),zeros);
  assert.ok(!(await readFile(store.path,'utf8')).includes('synthetic-recovery-secret'));
  await new Store(store.dir).load();
});
test('corrupt files without a valid snapshot fail safely instead of resetting accounts',async t=>{
  const store=await fixture(t),zeros=Buffer.alloc(4096);await writeFile(store.path,zeros);await writeFile(store.path+'.bak',zeros);
  await assert.rejects(store.load(),error=>error.code==='STORE_CORRUPT' && !error.message.includes('Unexpected token'));
  assert.deepEqual(await readFile(store.path),zeros);assert.deepEqual(await readFile(store.path+'.bak'),zeros);
});
test('a complete interrupted temporary write can recover when primary is corrupt',async t=>{
  const store=await fixture(t);await store.load();await store.update(d=>({...d,generation:7}));
  await copyFile(store.path,store.path+'.tmp');await writeFile(store.path,Buffer.alloc(64));
  const recovered=new Store(store.dir);await recovered.load();assert.equal(recovered.get().generation,7);assert.equal(recovered.recoveredFrom,store.path+'.tmp');
});
test('invalid schemas and checksum mismatches are not accepted as healthy configurations',async t=>{
  const store=await fixture(t);await store.load();const data=JSON.parse(await readFile(store.path,'utf8'));data.sha256='0'.repeat(64);await writeFile(store.path,JSON.stringify(data));
  const recovered=new Store(store.dir);await recovered.load();assert.ok(recovered.recoveredFrom);
  await writeFile(store.path,JSON.stringify({format:'plain',payload:{version:1}}));await writeFile(store.path+'.bak',Buffer.alloc(10));
  for(const file of await recovered._archives())await writeFile(file,Buffer.alloc(10));
  await assert.rejects(new Store(store.dir).load(),{code:'STORE_CORRUPT'});
});

test('critical settings are snapshotted immediately while frequent usage writes are throttled',async t=>{
  const original=await fixture(t);let now=Date.parse('2026-11-06T08:00:00Z');const store=new Store(original.dir,{now:()=>now});await store.load();
  const recent=async()=> (await readdir(store.backupDir)).filter(n=>n.startsWith('recent-') && n.endsWith('.json'));
  assert.equal((await recent()).length,1);
  await store.update(d=>({...d,providers:[{id:'p'}],accounts:{a:{id:'a',providerId:'p',secret:'synthetic-encrypted-placeholder'}}}));
  assert.equal((await recent()).length,2,'adding credentials creates another recovery point immediately');
  for(let n=0;n<3;n++)await store.update(d=>{d.accounts.a.stats={requests:n};d.accounts.a.quota={checkedAt:now};return d;});
  assert.equal((await recent()).length,2);
  now+=BACKUP_POLICY.intervalMs;
  await store.update(d=>({...d,analytics:{daily:[]}}));assert.equal((await recent()).length,3);
  for(const file of await store._archives())assert.notEqual(JSON.parse(await readFile(file,'utf8')).format,'plain');
});

test('history survives corruption or deletion of both live files and skips corrupt archive copies',async t=>{
  const store=await fixture(t);await store.load();
  await store.update(d=>({...d,providers:[{id:'p',name:'earlier'}]}));
  await store.update(d=>({...d,providers:[{id:'p',name:'latest'}]}));
  for(const file of await store._archives()){const parsed=await store._read(file);if(parsed.data.providers[0]?.name==='latest')await writeFile(file,Buffer.alloc(100));}
  await writeFile(store.path,Buffer.alloc(100));await writeFile(store.path+'.bak',Buffer.alloc(100));
  const recovered=new Store(store.dir);await recovered.load();assert.equal(recovered.get().providers[0].name,'earlier');assert.ok(recovered.recoveredFrom.startsWith(store.backupDir));
  await rm(store.path);await rm(store.path+'.bak');
  const missing=new Store(store.dir);await missing.load();assert.equal(missing.get().providers[0].name,'earlier','missing live files do not silently create an empty profile');
});

test('rolling and daily retention are bounded and unrelated files are never deleted',async t=>{
  const initial=await fixture(t);let now=Date.parse('2026-11-06T08:00:00Z');const store=new Store(initial.dir,{now:()=>now});await store.load();
  const untouched=join(store.backupDir,'user-notes.txt');await writeFile(untouched,'keep');
  for(let i=0;i<15;i++){now+=86400000;await store.update(d=>({...d,generation:i}));}
  const names=await readdir(store.backupDir);assert.equal(names.filter(n=>/^recent-.*\.json$/.test(n)).length,BACKUP_POLICY.recentCopies);assert.equal(names.filter(n=>/^daily-.*\.json$/.test(n)).length,BACKUP_POLICY.dailyCopies);assert.equal(await readFile(untouched,'utf8'),'keep');
});

test('an explicit reset archives the previous history so old accounts cannot silently return',async t=>{
  const store=await fixture(t);await store.load();await store.update(d=>({...d,providers:[{id:'old-account-provider'}]}));
  const result=await recovery({dir:store.dir,app:{relaunch(){},exit(){}},shell:{},dialog:{showMessageBox:async()=>({response:2})}});assert.equal(result,true);
  assert.ok((await readdir(store.dir)).some(name=>name.startsWith('backups.before-reset-')));
  await writeFile(store.path,Buffer.alloc(100));await writeFile(store.path+'.bak',Buffer.alloc(100));
  const fresh=new Store(store.dir);await fresh.load();assert.equal(fresh.get().providers.length,0);
});
test('recovery cancellation and opening the folder never replace an unreadable profile',async t=>{
  const store=await fixture(t),zeros=Buffer.alloc(100);await writeFile(store.path,zeros);let opened=false,calls=0;
  const result=await recovery({dir:store.dir,app:{relaunch(){throw new Error('must not relaunch');}},shell:{openPath:async dir=>{assert.equal(dir,store.dir);opened=true;}},dialog:{showMessageBox:async options=>{assert.equal(options.defaultId,0);assert.equal(options.cancelId,0);return{response:calls++===0?1:0};}}});
  assert.equal(result,false);assert.equal(opened,true);assert.deepEqual(await readFile(store.path),zeros);
});
test('an explicitly chosen fresh profile preserves every unreadable candidate before starting empty',async t=>{
  const store=await fixture(t),zeros=Buffer.alloc(100);await writeFile(store.path,zeros);await writeFile(store.path+'.bak',zeros);let restarted=false,code;
  const result=await recovery({dir:store.dir,app:{relaunch(){restarted=true;},exit(value){code=value;}},shell:{},dialog:{showMessageBox:async()=>({response:2})}});
  assert.equal(result,true);assert.equal(restarted,true);assert.equal(code,0);
  const fresh=new Store(store.dir);await fresh.load();assert.equal(fresh.get().providers.length,0);assert.equal(Object.keys(fresh.get().accounts).length,0);assert.ok(fresh.get().webKey);
  const copies=(await readdir(store.dir)).filter(n=>n.includes('.corrupt-'));assert.equal(copies.length,2);for(const file of copies)assert.deepEqual(await readFile(join(store.dir,file)),zeros);
});
