import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Manager } from '../src/manager.mjs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

function fixture() {
  let data = { connections: [{ id: 'work', slug: 'work', name: 'Work', cli: 'claude', defaultModel: 'p/model', models: {}, accountIds: ['a', 'b'], lastCli: 'claude', lastProjectDir: join(tmpdir(), 'original') }], accounts: { a: {}, b: {} } };
  const store = { get: () => data, update: async fn => { data = fn(structuredClone(data)); } };
  const manager = new Manager({ store, pool: { devices: {} }, dir: tmpdir() });
  return { manager, store, input: () => ({ ...data.connections[0] }) };
}
test('workspace project saves without launch, preserves routing, survives edits and clears explicitly', async () => {
  const f = fixture(), projectDir = join(tmpdir(), 'new-project');
  await f.manager.addConnection({ ...f.input(), projectDir, name: 'Development' });
  assert.equal(f.store.get().connections[0].lastProjectDir, projectDir);
  assert.deepEqual(f.store.get().connections[0].accountIds, ['a', 'b']);
  await f.manager.addConnection({ ...f.input(), accountIds: ['b', 'a'] });
  assert.equal(f.store.get().connections[0].lastProjectDir, projectDir);
  assert.equal(f.store.get().connections[0].lastCli, 'claude');
  await f.manager.addConnection({ ...f.input(), cli: 'codex' });
  assert.equal(f.store.get().connections[0].lastCli, undefined, 'changing app must not keep launching the previously used CLI');
  await f.manager.addConnection({ ...f.input(), projectDir: '' });
  assert.equal(f.store.get().connections[0].lastProjectDir, undefined);
});
test('invalid workspace paths are rejected before changing saved connections', async () => {
  for (const projectDir of ['relative/path', '../project', 'bad\npath', 123, null, 'x'.repeat(4097)]) {
    const f = fixture(), before = structuredClone(f.store.get());
    await assert.rejects(f.manager.addConnection({ ...f.input(), projectDir }), /Proje klasörü/);
    assert.deepEqual(f.store.get(), before);
  }
});
