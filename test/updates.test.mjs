import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import createUpdates from '../electron/updates.cjs';

async function fixture(t, { packaged = true, available = true, responses = [0, 0], failure = null, privateRepository = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'syzer-updates-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [], prompts = [];
  const updater = Object.assign(new EventEmitter(), {
    setFeedURL(feed) { this.feed = feed; calls.push(['feed', feed]); },
    async checkForUpdates() { calls.push(['check']); if (failure === 'check' || (privateRepository && !this.feed.private)) { this.emit('error', new Error('secret URL')); throw new Error('secret URL'); } return { isUpdateAvailable: available, updateInfo: { version: '0.2.0' } }; },
    async downloadUpdate() { calls.push(['download']); if (failure === 'download') throw new Error('secret URL'); },
    quitAndInstall(...args) { calls.push(['install', ...args]); },
  });
  const safeStorage = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async value => Buffer.from(Buffer.from(value).map(b => b ^ 0x55)),
    decryptStringAsync: async value => ({ result: Buffer.from(value.map(b => b ^ 0x55)).toString(), shouldReEncrypt: false }),
  };
  const updates = createUpdates({
    app: { isPackaged: packaged, getPath: () => dir, getVersion: () => '0.1.0' }, platform: 'win32', safeStorage,
    dialog: { async showMessageBox(options) { prompts.push(options); return { response: responses.shift() ?? 0 }; } },
    getWindow: () => null, loadUpdater: () => updater,
  });
  return { updates, updater, calls, prompts, dir };
}

test('private update access is protected at rest, never returned, and removable', async t => {
  const { updates, dir } = await fixture(t);
  const view = await updates.saveToken('github_pat_test_secret');
  assert.equal(view.authorized, true);
  assert.equal(JSON.stringify(view).includes('github_pat'), false);
  assert.equal((await readFile(join(dir, 'update-access.bin'))).includes('github_pat_test_secret'), false);
  assert.equal((await updates.saveToken('')).authorized, false);
});

test('development skips checks; private repository without access reports how to connect', async t => {
  const dev = await fixture(t, { packaged: false });
  await dev.updates.saveToken('test');
  await dev.updates.check({ startup: true });
  assert.equal(dev.calls.length, 0);
  const prod = await fixture(t);
  await prod.updates.check({ startup: true });
  assert.deepEqual(prod.calls.map(c => c[0]), ['feed', 'check']);
  assert.match((await prod.updates.view()).status, /erişim anahtarı/);
});

test('startup checks only once, downloads and installs only after both approvals', async t => {
  const { updates, updater, calls, prompts } = await fixture(t);
  await updates.saveToken('test-private-access');
  await updates.check({ startup: true });
  await updates.check({ startup: true });
  assert.equal(calls.filter(c => c[0] === 'check').length, 2); // One startup check, anonymous then authenticated fallback.
  assert.deepEqual(calls.map(c => c[0]), ['feed', 'check', 'feed', 'check', 'download', 'install']);
  assert.deepEqual(calls[2][1], { provider: 'github', owner: 'yasinbalcik', repo: 'syzer-router', private: true, token: 'test-private-access' });
  assert.equal(updater.autoDownload, false);
  assert.equal(updater.autoInstallOnAppQuit, false);
  assert.equal(updater.allowPrerelease, false);
  assert.equal(updater.allowDowngrade, false);
  assert.equal(prompts.length, 2);
});

test('declining download or installation keeps the gateway running', async t => {
  for (const responses of [[1], [0, 1]]) {
    const downloadApproved = responses[0] === 0;
    const { updates, calls } = await fixture(t, { responses });
    await updates.saveToken('test');
    await updates.check();
    assert.equal(calls.some(c => c[0] === 'install'), false);
    assert.equal(calls.some(c => c[0] === 'download'), downloadApproved);
  }
});

test('network and download failures do not leak secrets or prevent later checks', async t => {
  for (const failure of ['check', 'download']) {
    const { updates, prompts } = await fixture(t, { failure });
    await updates.saveToken('test');
    const state = await updates.check();
    assert.equal(state.busy, false);
    assert.match(state.status, /tamamlanamadı/);
    assert.equal(JSON.stringify({ state, prompts }).includes('secret URL'), false);
  }
});

test('up-to-date version does not prompt or download', async t => {
  const { updates, calls, prompts } = await fixture(t, { available: false });
  await updates.saveToken('test');
  const state = await updates.check();
  assert.match(state.status, /güncel/);
  assert.equal(prompts.length, 0);
  assert.equal(calls.some(c => c[0] === 'download'), false);
});

test('public repository updates work without a token after visibility changes', async t => {
  const { updates, calls } = await fixture(t, { privateRepository: false });
  await updates.check({ startup: true });
  await updates.check({ startup: true });
  assert.deepEqual(calls.map(c => c[0]), ['feed', 'check', 'download', 'install']);
  assert.equal(calls[0][1].private, false);
  assert.equal('token' in calls[0][1], false);
});

test('public check does not send a saved private token', async t => {
  const { updates, calls } = await fixture(t, { privateRepository: false, available: false });
  await updates.saveToken('expired-private-token');
  await updates.check();
  assert.deepEqual(calls.map(c => c[0]), ['feed', 'check']);
  assert.equal('token' in calls[0][1], false);
});
