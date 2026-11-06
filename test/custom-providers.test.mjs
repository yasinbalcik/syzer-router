import test from 'node:test';
import assert from 'node:assert/strict';
import { Manager } from '../src/manager.mjs';
import { Store } from '../src/storage.mjs';

test('same-name custom providers get independent IDs across URLs, protocols and concurrent adds', async () => {
  let data = Store.defaults(), chain = Promise.resolve();
  const store = { get: () => data, update(fn) { const run = chain.then(() => { data = fn(structuredClone(data)); }); chain = run.catch(() => {}); return run; } };
  const m = new Manager({ store, pool: { now: Date.now }, dir: '.' });
  const first = await m.addProvider({ template: 'custom-openai', baseUrl: 'https://one.example/v1' });
  data.accounts.a = { id: 'a', providerId: first };
  data.connections.push({ id: 'c', defaultModel: `${first}/model`, accountIds: ['a'] });
  const more = await Promise.all([
    m.addProvider({ template: 'custom-openai', baseUrl: 'https://two.example/v1' }),
    m.addProvider({ template: 'custom-openai', baseUrl: 'https://three.example/v1' }),
    m.addProvider({ template: 'custom-anthropic', name: 'Özel (OpenAI uyumlu)', baseUrl: 'https://four.example/v1' }),
  ]);
  assert.equal(new Set([first, ...more]).size, 4);
  assert.deepEqual(data.providers.map(p => p.baseUrl), ['https://one.example/v1', 'https://two.example/v1', 'https://three.example/v1', 'https://four.example/v1']);
  assert.equal(data.providers.at(-1).type, 'anthropic');
  assert.equal(data.accounts.a.providerId, first); assert.equal(data.connections[0].defaultModel, `${first}/model`);
  await assert.rejects(m.addProvider({ id: first, template: 'custom-openai', baseUrl: 'https://collision.example' }), { status: 409 });
  await m.addProvider({ id: first, template: 'custom-openai', baseUrl: 'https://updated.example', overwrite: true });
  assert.equal(data.providers.length, 4); assert.equal(data.providers.find(p => p.id === first).baseUrl, 'https://updated.example');
  await m.addProvider({ template: 'deepseek' });
  await assert.rejects(m.addProvider({ template: 'deepseek' }), { status: 409 });
});
