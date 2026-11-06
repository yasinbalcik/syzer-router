import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/manager.mjs';
import { Pool } from '../src/pool.mjs';

test('password backup transports encrypted secrets to a different store, rejects tampering and retains recovery', async t => {
  const dir=await mkdtemp(join(tmpdir(),'syzer-backup-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const source=await createApp({dir:join(dir,'source')}),target=await createApp({dir:join(dir,'target')});
  await source.manager.addProvider({template:'deepseek'});
  const providerKey = 'sk-' + 'a'.repeat(32);
  const account=await source.manager.addKey('deepseek',{label:'Backup account',apiKey:providerKey});
  await source.manager.addConnection({name:'portable',defaultModel:'deepseek/deepseek-chat',routingStrategy:'balanced'});
  const password='a long portable test password';
  await assert.rejects(source.manager.exportBackup('short'),{status:400});
  const backup=await source.manager.exportBackup(password);
  assert.ok(!backup.includes(providerKey));
  await assert.rejects(target.manager.importBackup(backup,'wrong password still long'),{status:400});
  const tampered=JSON.parse(backup),bytes=Buffer.from(tampered.payload,'base64'); bytes[2]^=1; tampered.payload=bytes.toString('base64');
  await assert.rejects(target.manager.importBackup(JSON.stringify(tampered),password),{status:400});
  const key=target.store.get().webKey;
  const result=await target.manager.importBackup(backup,password);
  await access(result.recovery);
  assert.equal(target.store.get().webKey,key);
  assert.equal((await target.store.decryptSecret(target.store.get().accounts[account].secret)).apiKey,providerKey);
  assert.equal(target.store.get().connections[0].routingStrategy,'balanced');
  target.pool.devices.start(null,{connectionId:'busy',kind:'chat'},()=>{});
  await assert.rejects(target.manager.importBackup(backup,password),{status:409});
  assert.equal(target.pool.maintenance,false);
});

test('routing preserves selected pools while choosing measured speed, valid quota and balanced accounts', () => {
  const now=Date.now(), data={accounts:{a:{id:'a',providerId:'p',stats:{requests:10},priority:3,quota:{windows:[{remainingPercent:30}]}},b:{id:'b',providerId:'p',stats:{requests:2},quota:{windows:[{remainingPercent:80}]}},excluded:{id:'excluded',providerId:'p',stats:{requests:0}}},usage:{},analytics:{daily:[{accountId:'a',latencyCount:2,latencyTotalMs:100},{accountId:'b',latencyCount:2,latencyTotalMs:1000}]}};
  const pool=new Pool({store:{get:()=>data},adapters:{},now:()=>now}),base={accountIds:['b','a']};
  assert.deepEqual(pool.accountOrder(base,'p'),['b','a']);
  assert.deepEqual(pool.accountOrder({...base,routingStrategy:'fastest'},'p'),['a','b']);
  assert.deepEqual(pool.accountOrder({...base,routingStrategy:'quota'},'p'),['b','a']);
  assert.deepEqual(pool.accountOrder({...base,routingStrategy:'balanced'},'p'),['b','a']);
  pool._inflight.set('b',20);
  assert.deepEqual(pool.accountOrder({...base,routingStrategy:'balanced'},'p'),['a','b']);
  assert.deepEqual(pool.accountOrder({...base,pinnedAccountId:'a',routingStrategy:'quota'},'p'),['a']);
});
