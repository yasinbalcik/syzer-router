import test from 'node:test';
import assert from 'node:assert/strict';
import { validateApiKey } from '../src/api-key-validation.mjs';
import { importKeys, MAX_BULK_KEYS } from '../src/key-import.mjs';
import { Manager } from '../src/manager.mjs';
import { Store } from '../src/storage.mjs';

// Deliberately synthetic credentials: these tests never contact a provider.
const routerKey = n => 'sk-or-v1-' + n.toString(16).padStart(64, '0');
const cases = [
  ['openrouter.ai', routerKey(1)],
  ['api.deepseek.com', 'sk-' + 'a'.repeat(32)],
  ['api.openai.com', 'sk-' + 'a'.repeat(48)],
  ['api.openai.com', 'sk-proj-' + 'a'.repeat(150)],
  ['api.openai.com', 'sk-svcacct-' + 'a'.repeat(100)],
  ['api.anthropic.com', 'sk-ant-api03-' + 'a'.repeat(95)],
  ['api.groq.com', 'gsk_' + 'a'.repeat(52)],
  ['api.x.ai', 'xai-' + 'a'.repeat(80)],
  ['integrate.api.nvidia.com', 'nvapi-' + 'a'.repeat(60)],
  ['api.mistral.ai', 'a'.repeat(32)],
  ['generativelanguage.googleapis.com', 'AIza' + 'a'.repeat(35)],
  ['generativelanguage.googleapis.com', 'AQ.' + 'a'.repeat(100)],
];

test('known provider formats accept supported shapes and reject malformed tokens without exposing them', () => {
  for (const [host, key] of cases) {
    const provider = { id: 'arbitrary-id', name: 'Renamed provider', baseUrl: `https://${host}/v1` };
    assert.equal(validateApiKey(provider, ` ${key}\n`), key);
    assert.throws(() => validateApiKey(provider, 'wrong-provider-secret', { line: 7 }), error => error.status === 400 && error.message.startsWith('7. satır:') && !error.message.includes('wrong-provider-secret'));
  }
  const provider = { baseUrl: 'https://openrouter.ai/api/v1' };
  for (const key of [routerKey(1).slice(0, -1), routerKey(1) + '0', 'sk-or-v1-' + 'z'.repeat(64), 'sk-or-v1-' + 'A'.repeat(64)]) assert.throws(() => validateApiKey(provider, key), { status: 400 });
  assert.throws(() => validateApiKey({ baseUrl: 'https://api.openai.com/v1' }, routerKey(1)), { status: 400 });
  assert.throws(() => validateApiKey({ baseUrl: 'https://api.anthropic.com/v1' }, 'sk-ant-oat01-' + 'a'.repeat(95)), { status: 400 });
});

test('custom services retain their token schemes while all paths reject empty, unsafe or oversized input', () => {
  const provider = { id: 'openrouter', baseUrl: 'https://custom.example/v1' };
  assert.equal(validateApiKey(provider, 'own-token.v2+/='), 'own-token.v2+/=');
  for (const key of ['', '   ', 123, {}, null, 'bad key', 'bad\nkey', 'bad\x00key', 'a|b', '"quoted"', 'Bearer token', 'x'.repeat(8193)]) assert.throws(() => validateApiKey(provider, key), { status: 400 });
});

function fixture() {
  let data = { ...Store.defaults(), providers: [{ id: 'p', name: 'OpenRouter', type: 'openai', baseUrl: 'https://openrouter.ai/api/v1' }] }, writes = 0, encryptions = 0;
  const store = { get: () => data, encryptSecret: async secret => { encryptions++; return JSON.stringify(secret); }, decryptSecret: async secret => JSON.parse(secret), update: async fn => { data = fn(structuredClone(data)); writes++; } };
  const pool = { now: Date.now, refreshQuota: async () => {}, _decrypted: new Map() };
  const validKeys=new Set(Array.from({length:MAX_BULK_KEYS},(_,i)=>routerKey(i+1)));
  const manager = new Manager({ store, pool, dir: '.', fetch: async (url,{headers}) => validKeys.has(headers.authorization?.slice(7)) ? Response.json(url.endsWith('/chat/completions') ? {choices:[{message:{role:'assistant',content:'OK'},finish_reason:'stop'}]} : {data:{label:'test'}}) : new Response(null,{status:401}) });
  manager.keyImports.intervalMs = 0;
  manager.keyImports.modelIntervalMs = 0;
  return { manager, stats: () => ({ writes, encryptions }) };
}

test('single add and rotation enforce the same provider validation before any encryption or write', async () => {
  const { manager, stats } = fixture();
  await assert.rejects(manager.addKey('p', { apiKey: 'sk-not-openrouter' }), { status: 400 });
  assert.deepEqual(stats(), { writes: 0, encryptions: 0 });
  const id = await manager.addKey('p', { apiKey: routerKey(1) });
  const before = JSON.stringify(manager.store.get());
  await assert.rejects(manager.rotateKey(id, 'sk-wrong-provider'), { status: 400 });
  assert.equal(JSON.stringify(manager.store.get()), before);
  assert.deepEqual(stats(), { writes: 1, encryptions: 1 });
  manager.store.get().accounts[id].apiKeyVerification={status:'authenticated',modelTested:false};
  manager.store.get().accounts[id].quota={balance:{amount:10}};
  manager.store.get().usage[id]={reason:'auth',until:Date.now()+3600000};
  await manager.rotateKey(id, routerKey(2));
  assert.equal((await manager.store.decryptSecret(manager.store.get().accounts[id].secret)).apiKey, routerKey(2));
  assert.equal(manager.store.get().accounts[id].apiKeyVerification.status,'authenticated');
  assert.equal(manager.store.get().accounts[id].apiKeyVerification.modelTested,true);
  assert.equal(manager.store.get().accounts[id].quota,null);
  assert.equal(manager.store.get().usage[id],undefined);
  await assert.rejects(manager.rotateKey('missing', routerKey(3)), { status: 404 });
});

test('bulk skips a malformed format and previews valid keys before encryption or storage', async () => {
  const { manager, stats } = fixture();
  const job = await manager.startKeyImport('p', { text: `${routerKey(1)}\nWork | sk-wrong-provider` });
  await manager.keyImports.get(job.id).done;
  const result = manager.keyImportStatus(job.id);
  assert.equal(result.valid, 1); assert.equal(result.invalid, 1);
  assert.equal(result.results.find(r=>r.status==='invalid').line, 2);
  assert.deepEqual(stats(), { writes: 0, encryptions: 0 });
  assert.equal(Object.keys(manager.store.get().accounts).length, 0);
  assert.equal((await importKeys(manager, 'p', { validationId: job.id })).added, 1);
});

test('OpenRouter single add and rotation reject blocked accounts before encryption and preserve existing credentials', async () => {
  const {manager,stats}=fixture();
  const id=await manager.addKey('p',{apiKey:routerKey(1)});
  const before=JSON.stringify(manager.store.get()),counts=stats();
  manager.fetch=async(url,{headers})=>{
    if(headers.authorization!=='Bearer '+routerKey(2))return new Response(null,{status:401});
    return url.endsWith('/key') ? Response.json({data:{label:'valid identity'}}) :
      Response.json({error:{message:'Inference is blocked on this account. Please contact support@openrouter.ai.'}},{status:403});
  };
  await assert.rejects(manager.addKey('p',{apiKey:routerKey(2)}),error=>error.status===400 && /model kullanımını engellemiş/.test(error.message));
  await assert.rejects(manager.rotateKey(id,routerKey(2)),error=>error.status===400 && /model kullanımını engellemiş/.test(error.message));
  assert.equal(JSON.stringify(manager.store.get()),before);assert.deepEqual(stats(),counts);
});

test('696 keys and the 1000-key boundary import atomically; overflow leaves storage unchanged', async () => {
  const { manager, stats } = fixture();
  const keys = Array.from({ length: MAX_BULK_KEYS }, (_, n) => routerKey(n + 1));
  const add = async text => {const job=await manager.startKeyImport('p',{text});await manager.keyImports.get(job.id).done;return manager.addKeys('p',{validationId:job.id});};
  const first = await add(keys.slice(0, 696).join('\n'));
  assert.equal(first.added, 696);
  const second = await add(keys.join('\n'));
  assert.equal(second.added, 304); assert.equal(second.skipped, 696);
  assert.equal(stats().writes, 2);
  const before = JSON.stringify(manager.store.get());
  await assert.rejects(manager.startKeyImport('p', { text: [...keys, routerKey(1001)].join('\n') }), { status: 400 });
  assert.equal(JSON.stringify(manager.store.get()), before);
  assert.equal(manager.view().limits.bulkKeys, 1000);
});
