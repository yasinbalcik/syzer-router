// Hidden Electron smoke test: renderer + real preload/IPC, no external login or user data.
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const testProfile = require('node:fs').mkdtempSync(path.join(require('node:os').tmpdir(), 'syzer-renderer-'));
app.setPath('userData', testProfile); app.setPath('sessionData', testProfile);
process.on('exit', () => { try { require('node:fs').rmSync(testProfile, { recursive: true, force: true, maxRetries: 2, retryDelay: 40 }); } catch {} });

app.whenReady().then(async () => {
  const { templates } = await import(pathToFileURL(path.join(__dirname, '../src/adapters/index.mjs')).href);
  const { CLI_TARGETS } = await import(pathToFileURL(path.join(__dirname, '../src/cli-profiles.mjs')).href);
  const state = { port: 20138, templates, providers: [], connections: [], combos: [], cliTargets: CLI_TARGETS, activity: [], notificationSettings: { enabled: true, threshold: 20 }, capabilities: { orderedAccountPools: true, routerExperience: true } };
  let rejectConnection = false, appliedCli, launchedCli, cancelProject = false, rejectLaunch = false, legacyProfile = false;
  ipcMain.handle('project:choose', () => ({ ok: true, data: cancelProject ? null : 'C:\\Test Proje' }));
  ipcMain.handle('conn:launchCli', (_event, id, target, projectDir) => {
    if (rejectLaunch) return { ok: false, error: 'Test CLI bulunamadı' };
    Object.assign(state.connections.find(c => c.id === id), { lastProjectDir: projectDir, lastCli: target });
    launchedCli = { id, target, projectDir }; return { ok: true, data: { projectDir, command: target } };
  });
  ipcMain.handle('conn:save', (_event, input) => {
    if (rejectConnection) return { ok: false, error: 'Test kayıt hatası' };
    const id = input.id || 'test-connection';
    state.connections = [...state.connections.filter(c => c.id !== id), { ...input, id, slug: input.slug || 'claude-luna' }];
    return { ok: true, data: id };
  });
  ipcMain.handle('conn:applyCli', (_event, id, target) => {
    appliedCli = { id, target };
    return { ok: true, data: { instructions: 'Test profili oluşturuldu', files: [], ...(!legacyProfile && ['codex', 'claude', 'opencode'].includes(target) ? { launch: { command: target } } : {}) } };
  });
  let started = false;
  ipcMain.handle('state', () => ({ ok: true, data: state }));
  ipcMain.handle('provider:add', (_event, input) => {
    if (!input.name.trim()) return { ok: false, error: 'Ad gerekli.' };
    const template = templates.find(t => t.id === input.template);
    state.providers.push({ ...template, oauth: { mode: template.oauthMode }, accounts: [] });
    return { ok: true, data: template.id };
  });
  let pendingManual = false;
  let lastLogin, devicePending = false;
  ipcMain.handle('oauth:start', (_event, pid, input) => {
    lastLogin = { pid, input }; started = true; pendingManual = pid === 'claude-oauth'; devicePending = ['kimi', 'github-copilot', 'opencode-go'].includes(pid);
    return { ok: true, data: { id: 'test-login', manual: pendingManual, ...(devicePending ? { userCode: 'TEST-1234', verificationUri: 'https://github.com/login/device' } : {}) } };
  });
  ipcMain.handle('oauth:status', () => {
    const provider = state.providers.find(p => p.id === 'codex-oauth');
    if (!pendingManual && provider && !provider.accounts.length) provider.accounts.push({ id: 'test-account', label: 'Test hesabı', enabled: true, authType: 'oauth', hint: '', stats: { requests: 0, input: 0, output: 0 } });
    return { ok: true, data: { status: pendingManual || devicePending ? 'pending' : 'complete' } };
  });
  ipcMain.handle('key:update', (_event, id, patch) => {
    const account = state.providers.flatMap(p => p.accounts).find(a => a.id === id);
    Object.assign(account, patch); return { ok: true };
  });
  ipcMain.handle('key:check', (_event, id) => {
    const account = state.providers.flatMap(p => p.accounts).find(a => a.id === id);
    account.quota = { ...account.quota, error: 'Test HTTP 429', checkedAt: Date.now() };
    return { ok: true, data: { ok: false, error: 'Test HTTP 429' } };
  });
  ipcMain.handle('oauth:submit', (_event, id, code) => { assert.equal(code, 'test-code#state'); pendingManual = false; return { ok: true, data: { status: 'complete' } }; });
  ipcMain.handle('oauth:cancel', () => ({ ok: true }));
  let releaseGrokCatalog;
  ipcMain.handle('provider:models', (_event, providerId, ids) => {
    if (providerId !== 'grok-test' || !ids) return { ok: true, data: ['gemini-test', 'claude-test'] };
    if (ids.join() === 'grok-1,grok-2' && !releaseGrokCatalog) {
      return new Promise(resolve => { releaseGrokCatalog = () => resolve({ ok: true, data: ['stale-model'] }); });
    }
    return { ok: true, data: ids.map(id => id === 'grok-2' ? 'grok-t2-model' : 'grok-test-model') };
  });
  const win = new BrowserWindow({ show: false, width: 1180, height: 780, webPreferences: { preload: path.join(__dirname, '../electron/preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } });
  const errors = [];
  win.webContents.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
  await win.loadFile(path.join(__dirname, '../renderer/index.html'));
  const run = code => win.webContents.executeJavaScript(code);
  const until = async code => {
    const deadline = Date.now() + 5000;
    while (!await run(code)) { if (Date.now() > deadline) throw new Error(`UI timeout: ${code}; ${await run('document.querySelector("#dlg").textContent')}; ${errors.join(', ')}`); await new Promise(r => setTimeout(r, 50)); }
  };
  await run(`document.querySelector('#nav button[data-tab="providers"]').click()`);
  await until(`document.querySelector('#view button')`);
  await run(`window.chooseProviderTemplate = id => {
    const brand = document.querySelector('#dlg select[aria-label="Sağlayıcı"]');
    const option = Array.from(brand.options).find(o => o.dataset.templates.split(' ').includes(id));
    if (!option) throw new Error('Missing provider template: ' + id);
    brand.value = option.value; brand.dispatchEvent(new Event('change'));
    document.querySelector('#dlg input[name="provider-method"][value="' + id + '"]').click();
  }; undefined`);
  await run(`document.querySelector('#view button').click()`);
  assert.equal(await run(`document.querySelector('#dlg').open`), true);
  assert.equal(await run(`document.querySelector('#dlg select[aria-label="Sağlayıcı"]').options.length`), 14);
  assert.equal(await run(`document.querySelectorAll('#dlg input[name="provider-method"]').length`), 3);
  if (process.env.SYZER_PROVIDER_PREVIEW) {
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await new Promise(resolve => setTimeout(resolve, 150));
    await require('node:fs/promises').writeFile(process.env.SYZER_PROVIDER_PREVIEW, (await win.webContents.capturePage()).toPNG());
  }
  for (const template of templates) {
    await run(`chooseProviderTemplate(${JSON.stringify(template.id)})`);
    assert.equal(await run(`document.querySelector('#dlg input[name="provider-method"]:checked').value`), template.id);
    assert.equal(await run(`document.querySelector('#dlg input[placeholder="https://…/v1"]').value`), template.baseUrl);
    assert.equal(await run(`document.querySelector('#dlg details').open`), template.id.startsWith('custom'));
  }
  await run(`chooseProviderTemplate('openai')`);
  assert.equal(await run(`document.querySelector('#dlg input[placeholder="https://…/v1"]').readOnly`), false);
  await run(`chooseProviderTemplate('codex-oauth')`);
  assert.equal(await run(`document.querySelector('#dlg input[placeholder="https://…/v1"]').readOnly`), true);
  assert.equal(await run(`document.querySelectorAll('#dlg input[name="provider-method"]').length`), 3);
  assert.equal(await run(`document.querySelector('#dlg input[name="provider-method"][value="claude-oauth"]') === null`), true);
  assert.equal(templates.some(t => t.id === 'gemini-oauth'), false);
  for (const id of ['claude-oauth', 'grok-oauth', 'codex-oauth', 'deepseek-oauth', 'antigravity', 'kimi', 'github-copilot', 'zcode', 'opencode-go']) {
    await run(`(() => { chooseProviderTemplate('${id}'); })()`);
    assert.equal(await run(`document.querySelector('#dlg input[placeholder="Kayıtlı public Client ID"]').parentElement.parentElement.hidden`), true);
  }
  await run(`(() => { chooseProviderTemplate('claude-oauth'); document.querySelector('#dlg input[placeholder="Görünen ad"]').value = ''; document.querySelector('#dlg .actions .p').click(); })()`);
  await until(`document.querySelector('#toast').textContent.includes('Ad gerekli')`);
  assert.equal(await run(`document.querySelector('#dlg').open`), true, 'validation failure keeps dialog open');
  await run(`(() => { chooseProviderTemplate('codex-oauth'); document.querySelector('#dlg .actions .p').click(); })()`);
  await until(`!document.querySelector('#dlg').open && document.querySelector('.card header')`);
  await run(`Array.from(document.querySelectorAll('#view button')).find(b => b.textContent === 'Continue with ChatGPT').click()`);
  await run(`document.querySelector('#dlg .actions .p').click()`);
  await until(`!document.querySelector('#dlg').open`);
  assert.equal(started, true);
  await until(`document.querySelector('.account-note')`);
  await run(`document.querySelector('.account-note').click()`);
  const noteText = 'Kişisel hesap\nYenileme: 15 Kasım';
  await run(`(() => { document.querySelector('#dlg textarea').value = ${JSON.stringify(noteText)}; document.querySelector('#dlg .actions .p').click(); })()`);
  await until(`!document.querySelector('#dlg').open && document.querySelector('.account-note').textContent.includes('Kişisel hesap')`);
  await run(`document.querySelector('.account-note').click()`);
  assert.equal(await run(`document.querySelector('#dlg textarea').value`), 'Kişisel hesap\nYenileme: 15 Kasım');
  await run(`(() => { document.querySelector('#dlg textarea').value = ''; document.querySelector('#dlg .actions .p').click(); })()`);
  await until(`!document.querySelector('#dlg').open && document.querySelector('.account-note').textContent.includes('Not ekle')`);
  await run(`document.querySelector('#view > div > button, #view button').click()`);
  await run(`(() => { chooseProviderTemplate('claude-oauth'); document.querySelector('#dlg .actions .p').click(); })()`);
  await until(`!document.querySelector('#dlg').open && Array.from(document.querySelectorAll('.card h2')).some(e => e.textContent === 'Claude (OAuth)')`);
  await run(`Array.from(document.querySelectorAll('.card')).find(c => c.querySelector('h2')?.textContent === 'Claude (OAuth)').querySelectorAll('header button')[1].click()`);
  await run(`document.querySelector('#dlg .actions .p').click()`);
  await until(`!document.querySelector('#dlg input[placeholder="Tarayıcıdaki giriş kodu veya dönüş adresi"]').parentElement.parentElement.hidden`);
  await run(`(() => { document.querySelector('#dlg input[type="password"]').value = 'test-code#state'; Array.from(document.querySelectorAll('#dlg button')).find(b => b.textContent === 'Girişi tamamla').click(); })()`);
  await until(`!document.querySelector('#dlg').open`);
  for (const id of ['antigravity']) {
    await run(`document.querySelector('#view > div > button, #view button').click()`);
    await run(`(() => { chooseProviderTemplate('${id}'); document.querySelector('#dlg .actions .p').click(); })()`);
    await until(`!document.querySelector('#dlg').open`);
    const name = templates.find(t => t.id === id).name;
    await run(`Array.from(document.querySelectorAll('.card')).find(c => c.querySelector('h2')?.textContent === ${JSON.stringify(name)}).querySelectorAll('header button')[1].click()`);
    assert.equal(await run(`document.querySelector('#dlg .actions .p').textContent`), 'Google ile giriş');
    await run(`(() => { document.querySelector('#dlg input[placeholder="Google Cloud Proje ID (isteğe bağlı)"]').value = 'company-project'; document.querySelector('#dlg .actions .p').click(); })()`);
    await until(`!document.querySelector('#dlg').open`);
    assert.equal(lastLogin.pid, id); assert.equal(lastLogin.input.projectId, 'company-project');
  }
  await run(`document.querySelector('#view > div > button, #view button').click()`);
  await run(`(() => { chooseProviderTemplate('deepseek-oauth'); document.querySelector('#dlg .actions .p').click(); })()`);
  await until(`!document.querySelector('#dlg').open`);
  await run(`Array.from(document.querySelectorAll('.card')).find(c => c.querySelector('h2')?.textContent.includes('DeepSeek')).querySelectorAll('header button')[1].click()`);
  await run(`document.querySelector('#dlg .actions .p').click()`);
  await until(`!document.querySelector('#dlg').open`);
  assert.equal(lastLogin.pid, 'deepseek-oauth');
  for (const id of ['kimi', 'github-copilot', 'opencode-go', 'zcode']) {
    await run(`document.querySelector('#view > div > button, #view button').click()`);
    await run(`(() => { chooseProviderTemplate('${id}'); document.querySelector('#dlg .actions .p').click(); })()`);
    await until(`!document.querySelector('#dlg').open`);
    const name = templates.find(t => t.id === id).name;
    await run(`Array.from(document.querySelectorAll('.card')).find(c => c.querySelector('h2')?.textContent === ${JSON.stringify(name)}).querySelectorAll('header button')[1].click()`);
    if (id === 'kimi') await run(`document.querySelector('#dlg select[aria-label="Kimi bölgesi"]').value = 'mainland-cn'`);
    await run(`document.querySelector('#dlg .actions .p').click()`);
    if (id === 'zcode') {
      await until(`!document.querySelector('#dlg').open`);
      assert.equal(lastLogin.pid, 'zcode');
      continue;
    }
    await until(`document.querySelector('#dlg input[aria-label="Cihaz onay kodu"]').value === 'TEST-1234'`);
    assert.equal(await run(`document.querySelector('#dlg input[aria-label="Cihaz onay kodu"]').readOnly`), true);
    if (id === 'kimi') assert.equal(lastLogin.input.region, 'mainland-cn');
    devicePending = false;
    await until(`!document.querySelector('#dlg').open`);
  }
  const quotaAccount = state.providers[0].accounts[0];
  const resetAt = Date.now() + 2 * 86400000;
  quotaAccount.quota = { updatedAt: Date.now(), checkedAt: Date.now(), windows: ['Gemini Models', 'Claude and GPT models'].flatMap(group => ['Haftalık', '5 saatlik'].map(label => ({ id: `${group}-${label}`, label, group, usedPercent: 73, remainingPercent: 27, resetAt }))) };
  await run('load()');
  assert.equal(await run(`document.querySelectorAll('.account-usage progress').length`), 4);
  assert.equal(await run(`document.querySelector('#view').scrollWidth <= document.querySelector('#view').clientWidth`), true, 'quota rows fit the application width');
  if (process.env.SYZER_QUOTA_PREVIEW) {
    const { writeFile } = require('node:fs/promises');
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await new Promise(resolve => setTimeout(resolve, 150));
    await writeFile(process.env.SYZER_QUOTA_PREVIEW, (await win.webContents.capturePage()).toPNG());
  }
  assert.ok(await run(`document.querySelector('.account-usage').textContent.includes('2 gün')`));
  await run(`Array.from(document.querySelectorAll('.acct-actions button')).find(b => b.textContent === 'Kullanım').click()`);
  assert.equal(await run(`document.querySelectorAll('#dlg progress').length`), 4);
  assert.ok(await run(`document.querySelector('#dlg').textContent.includes('Kalan %27')`));
  await run(`document.querySelector('#dlg .actions .p').click()`);
  await until(`document.querySelector('#dlg').textContent.includes('Test HTTP 429')`);
  assert.equal(await run(`document.querySelectorAll('#dlg progress').length`), 4, 'last known usage survives quota errors');
  await run(`document.querySelector('#dlg').close()`);
  quotaAccount.quota = { checkedAt: Date.now(), updatedAt: Date.now(), windows: [{ label: 'Haftalık', usedPercent: 0, remainingPercent: 100, resetAt: Date.now() - 1000 }] };
  await run('load()');
  assert.equal(await run(`document.querySelectorAll('.account-usage progress').length`), 1);
  assert.equal(await run(`document.querySelector('.account-usage').textContent.includes('5 saatlik')`), false);
  assert.ok(await run(`document.querySelector('.account-usage').textContent.includes('güncel veri bekleniyor')`));
  const quotaNormalizers = await import(pathToFileURL(path.join(__dirname, '../src/quota.mjs')).href);
  const usageFixtures = [
    ['grok', quotaNormalizers.grokQuota({ config: { creditUsagePercent: 25, currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', end: new Date(resetAt).toISOString() } } })],
    ['kimi', quotaNormalizers.kimiQuota({ usage: { used: 25, limit: 100 }, limits: [{ window: { duration: 300, timeUnit: 'MINUTE' }, detail: { used: 25, limit: 100 } }] })],
    ['zcode', quotaNormalizers.zcodeQuota({ limits: [{ type: 'CREDIT_LIMIT', unit: 3, number: 5, usage: 2000, currentValue: 500, percentage: 25 }, { type: 'CREDIT_LIMIT', unit: 6, number: 1, percentage: 25 }, { type: 'TIME_LIMIT', unit: 5, number: 1, percentage: 25 }] })],
    ['opencode-go', quotaNormalizers.opencodeQuota({ usage: { rolling: { percent: 25 }, weekly: { percent: 25 }, monthly: { percent: 25 } } })],
  ];
  for (const [id, quota] of usageFixtures) {
    const originalLength = state.providers.length;
    state.providers.push({ id: `usage-${id}`, name: id, baseUrl: 'https://example.test', type: 'openai', oauth: { mode: id }, accounts: [{ id: `usage-${id}`, label: id, authType: 'oauth', enabled: true, stats: { requests: 0, input: 0, output: 0 }, quota: { ...quota, checkedAt: Date.now(), updatedAt: Date.now() } }] });
    await run('load()');
    await run(`Array.from(document.querySelectorAll('[data-account-id="usage-${id}"] button')).find(b => b.textContent === 'Kullanım').click()`);
    assert.equal(await run(`document.querySelectorAll('#dlg progress').length`), quota.windows.length);
    assert.ok(await run(`document.querySelector('#dlg').textContent.includes('Kalan %75')`));
    assert.equal(await run(`document.querySelector('#dlg .actions .p').textContent`), 'Kullanımı sorgula');
    await run(`document.querySelector('#dlg .actions .p').click()`);
    await until(`document.querySelector('#dlg').textContent.includes('Test HTTP 429')`);
    assert.equal(await run(`document.querySelectorAll('#dlg progress').length`), quota.windows.length);
    await run(`document.querySelector('#dlg').close()`);
    state.providers.length = originalLength;
  }
  state.providers[0].catalog = ['gpt-6-luna', 'gpt-6-sol'];
  await run('load()');
  await run(`document.querySelector('#nav button[data-tab="connections"]').click(); document.querySelector('#view button').click()`);
  assert.equal(await run(`document.querySelector('#dlg select[aria-label="Hedef uygulama"]').value`), 'claude');
  assert.equal(await run(`document.querySelector('#dlg details').open`), false);
  await run(`document.querySelector('#dlg .actions .p').click()`);
  assert.equal(await run(`document.querySelector('#dlg').open`), true);
  assert.ok(await run(`document.querySelector('#dlg [role="status"]').textContent.includes('bir model seçin')`));
  await run(`(() => { const m = document.querySelector('#dlg select[aria-label="Kullanılacak model"]'); m.value = 'codex-oauth/gpt-6-luna'; m.dispatchEvent(new Event('change')); })()`);
  rejectConnection = true;
  await run(`document.querySelector('#dlg .actions .p').click()`);
  await until(`document.querySelector('#dlg [role="status"]').textContent.includes('Test kayıt hatası')`);
  assert.equal(await run(`document.querySelector('#dlg .actions .p').disabled`), false);
  rejectConnection = false;
  await run(`document.querySelector('#dlg .actions .p').click()`);
  await until(`document.querySelector('#dlg').textContent.includes('Test profili oluşturuldu')`);
  assert.equal(state.connections[0].defaultModel, 'codex-oauth/gpt-6-luna');
  assert.equal(state.connections[0].accountIds, null, 'new connections use all provider accounts by default');
  assert.deepEqual(appliedCli, { id: 'test-connection', target: 'claude' });
  await run(`Array.from(document.querySelectorAll('#dlg button')).find(b => b.textContent === 'OpenCode').click()`);
  await until(`Array.from(document.querySelectorAll('#dlg button')).some(b => b.textContent === 'OpenCode’u başlat')`);
  assert.equal(await run(`Array.from(document.querySelectorAll('#dlg button')).find(b => b.textContent === 'OpenCode’u başlat').disabled`), true);
  cancelProject = true;
  await run(`Array.from(document.querySelectorAll('#dlg button')).find(b => b.textContent === 'Proje klasörü seç').click()`);
  await until(`!Array.from(document.querySelectorAll('#dlg button')).find(b => b.textContent === 'Proje klasörü seç').disabled`);
  assert.equal(await run(`document.querySelector('#dlg input[aria-label="Proje klasörü"]').value`), '');
  cancelProject = false;
  await run(`Array.from(document.querySelectorAll('#dlg button')).find(b => b.textContent === 'Proje klasörü seç').click()`);
  await until(`document.querySelector('#dlg input[aria-label="Proje klasörü"]').value === 'C:\\\\Test Proje'`);
  rejectLaunch = true;
  await run(`Array.from(document.querySelectorAll('#dlg button')).find(b => b.textContent === 'OpenCode’u başlat').click()`);
  await until(`document.querySelector('#dlg [role="status"]').textContent.includes('Test CLI bulunamadı')`);
  rejectLaunch = false;
  await run(`Array.from(document.querySelectorAll('#dlg button')).find(b => b.textContent === 'OpenCode’u başlat').click()`);
  await until(`document.querySelector('#dlg [role="status"]').textContent.includes('terminal açıldı')`);
  assert.deepEqual(launchedCli, { id: 'test-connection', target: 'opencode', projectDir: 'C:\\Test Proje' });
  assert.equal(await run(`document.querySelector('#dlg details').open`), false);
  if (process.env.SYZER_LAUNCH_PREVIEW) {
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await require('node:fs/promises').writeFile(process.env.SYZER_LAUNCH_PREVIEW, (await win.webContents.capturePage()).toPNG());
  }
  legacyProfile = true;
  await run(`Array.from(document.querySelectorAll('#dlg button')).find(b => b.textContent === 'OpenCode').click()`);
  await until(`document.querySelector('#dlg [role="alert"]')?.textContent.includes('arka planı eski sürümle')`);
  assert.equal(await run(`document.querySelector('#dlg').textContent.includes('JSON')`), false, 'old backend gives a restart explanation instead of misleading manual setup');
  legacyProfile = false;
  await run(`document.querySelector('#dlg').close(); Array.from(document.querySelectorAll('#view button')).find(b => b.textContent === 'Düzenle').click()`);
  assert.equal(await run(`document.querySelector('#dlg select[aria-label="Kullanılacak model"]').value`), 'codex-oauth/gpt-6-luna');
  if (process.env.SYZER_CONNECTION_PREVIEW) {
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await require('node:fs/promises').writeFile(process.env.SYZER_CONNECTION_PREVIEW, (await win.webContents.capturePage()).toPNG());
  }
  await run(`document.querySelector('#dlg').close()`);
  const grok = { id: 'grok-test', name: 'Grok (OAuth)', catalog: ['grok-test-model'], accounts: [{ id: 'grok-1', label: 'Grok t1', enabled: true }, { id: 'grok-2', label: 'Grok t2', enabled: true }, { id: 'grok-off', label: 'Kapalı', enabled: false }] };
  state.providers.push(grok);
  await run('load()');
  await run(`document.querySelector('#view button').click(); (() => { const p = document.querySelector('#dlg select[aria-label="Kaynak sağlayıcı"]'); p.value = 'grok-test'; p.dispatchEvent(new Event('change')); const mode = document.querySelector('#dlg select[aria-label="Hesap kullanımı"]'); mode.value = 'selected'; mode.dispatchEvent(new Event('change')); })()`);
  assert.equal(await run(`document.querySelectorAll('#dlg input[name="connection-account"]:checked').length`), 2);
  assert.equal(await run(`document.querySelector('#dlg input[value="grok-off"]').disabled`), true);
  await run(`document.querySelector('#dlg button[aria-label="Grok t2 yukarı taşı"]').click()`);
  assert.equal(await run(`document.querySelector('#dlg .connection-account').dataset.accountId`), 'grok-2');
  await run(`document.querySelector('#dlg input[value="grok-1"]').click()`);
  await until(`document.querySelector('#dlg select[aria-label="Kullanılacak model"]').value === 'grok-test/grok-t2-model'`);
  releaseGrokCatalog();
  await run(`new Promise(resolve => setTimeout(resolve, 50))`);
  assert.deepEqual(await run(`Array.from(document.querySelector('#dlg select[aria-label="Kullanılacak model"]').options, o => o.value)`), ['', 'grok-test/grok-t2-model']);
  await run(`document.querySelector('#dlg input[value="grok-1"]').click()`);
  if (process.env.SYZER_POOL_PREVIEW) {
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await require('node:fs/promises').writeFile(process.env.SYZER_POOL_PREVIEW, (await win.webContents.capturePage()).toPNG());
  }
  await run(`document.querySelector('#dlg input[value="grok-2"]').click(); document.querySelector('#dlg input[value="grok-1"]').click(); document.querySelector('#dlg .actions .p').click()`);
  assert.ok(await run(`document.querySelector('#dlg [role="status"]').textContent.includes('En az bir etkin hesap')`), await run(`document.querySelector('#dlg').textContent`));
  await run(`document.querySelector('#dlg input[value="grok-2"]').click(); document.querySelector('#dlg input[value="grok-1"]').click()`);
  await until(`!document.querySelector('#dlg select[aria-label="Kullanılacak model"]').disabled && Array.from(document.querySelector('#dlg select[aria-label="Kullanılacak model"]').options).some(o => o.value === 'grok-test/grok-t2-model')`);
  await run(`(() => { const m = document.querySelector('#dlg select[aria-label="Kullanılacak model"]'); m.value = 'grok-test/grok-t2-model'; m.dispatchEvent(new Event('change')); document.querySelector('#dlg .actions .p').click(); })()`);
  await until(`document.querySelector('#dlg').textContent.includes('Test profili oluşturuldu')`);
  assert.deepEqual(state.connections[0].accountIds, ['grok-2', 'grok-1']);
  await run(`document.querySelector('#dlg').close(); Array.from(document.querySelectorAll('#view button')).find(b => b.textContent === 'Düzenle').click()`);
  assert.equal(await run(`document.querySelector('#dlg select[aria-label="Kaynak sağlayıcı"]').value`), 'grok-test');
  assert.equal(await run(`document.querySelector('#dlg .connection-account').dataset.accountId`), 'grok-2');
  assert.equal(await run(`document.querySelector('#dlg select[aria-label="Hesap kullanımı"]').value`), 'selected');
  await run(`document.querySelector('#dlg').close()`);
  state.connections[0] = { ...state.connections[0], accountIds: undefined, pinnedAccountId: 'grok-1' };
  await run(`load()`);
  await run(`Array.from(document.querySelectorAll('#view button')).find(b => b.textContent === 'Düzenle').click()`);
  assert.equal(await run(`document.querySelectorAll('#dlg input[name="connection-account"]:checked').length`), 1, 'legacy pins are not silently broadened');
  assert.equal(await run(`document.querySelector('#dlg input[name="connection-account"]:checked').value`), 'grok-1');
  state.capabilities.orderedAccountPools = false;
  await run('load()');
  await run(`document.querySelector('#dlg .actions .p').click()`);
  assert.ok(await run(`document.querySelector('#dlg [role="status"]').textContent.includes('Arka plan eski sürümle')`), 'an old backend cannot silently discard account restrictions');
  assert.deepEqual(errors, []);
  console.log('Renderer smoke passed: all OAuth flows, notes, grouped quota bars, weekly-only accounts, reset times, quota error recovery, preload/IPC.');
  win.destroy(); app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
