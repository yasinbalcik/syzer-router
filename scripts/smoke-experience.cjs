// Isolated IPC fixture: exercise the six new flows and measure the real renderer.
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const testProfile = require('node:fs').mkdtempSync(path.join(require('node:os').tmpdir(), 'syzer-experience-'));
app.setPath('userData', testProfile); app.setPath('sessionData', testProfile);
process.on('exit', () => { try { require('node:fs').rmSync(testProfile, { recursive: true, force: true, maxRetries: 2, retryDelay: 40 }); } catch {} });

app.whenReady().then(async () => {
  const { CLI_TARGETS } = await import(pathToFileURL(path.join(__dirname, '../src/cli-profiles.mjs')).href);
  const { localDay } = await import(pathToFileURL(path.join(__dirname, '../src/telemetry.mjs')).href);
  const now = Date.now();
  const account = (id, label, remaining) => ({ id, label, enabled: true, stats: { requests: 148, input: 24000, output: 8000 }, authType: 'oauth', hint: '', quota: { updatedAt: now, checkedAt: now, windows: [{ label: '5 saatlik', remainingPercent: remaining, usedPercent: 100 - remaining, resetAt: now + 7200000 }] } });
  const grok1 = { ...account('g1', 'Grok · Kişisel', 0), blocked: { reason: 'quota', until: now + 2520000 } }, grok2 = account('g2', 'Grok · Çalışma', 64), codex = account('c1', 'Codex · Kişisel', 82), claude = account('a1', 'Claude · Çalışma', 17);
  const providers = [
    { id: 'grok', name: 'Grok', type: 'grok-responses', oauth: { mode: 'grok' }, baseUrl: 'https://example.invalid/grok', catalog: ['grok-code', 'grok-fast'], accounts: [grok1, grok2] },
    { id: 'codex', name: 'Codex', type: 'codex-responses', oauth: { mode: 'codex' }, baseUrl: 'https://example.invalid/codex', catalog: ['gpt-6-luna', 'gpt-6-sol'], accounts: [codex] },
    { id: 'claude', name: 'Claude', type: 'anthropic', oauth: { mode: 'claude' }, baseUrl: 'https://example.invalid/claude', catalog: ['claude-sonnet'], accounts: [claude] },
  ];
  const runtime = (a, p, model) => ({ accountId: a.id, accountLabel: a.label, providerName: p.name, providerId: p.id, model, at: now - 60000, ready: true, eligibleCount: 1, quota: a.quota, next: { accountId: a.id, accountLabel: a.label, providerName: p.name, quota: a.quota, model }, cooldowns: [] });
  const state = { port: 20138, gatewayKey: 'fixture-key', allowLan: false, templates: [], cliTargets: CLI_TARGETS, providers, capabilities: { orderedAccountPools: true, routerExperience: true }, notificationSettings: { enabled: true, threshold: 20 },
    combos: [{ name: 'kesintisiz-kodlama', targets: ['grok/grok-code', 'codex/gpt-6-luna'] }],
    connections: [
      { id: 'work', name: 'Günlük geliştirme', slug: 'work', cli: 'claude', defaultModel: 'grok/grok-code', accountIds: ['g1', 'g2'], lastCli: 'claude', lastProjectDir: 'C:\\Projeler\\Atlas', test: { ok: true, checkedAt: now - 300000 }, runtime: { ...runtime(grok2, providers[0], 'grok-code'), cooldowns: [{ accountId: 'g1', label: grok1.label, reason: 'quota', until: now + 2520000 }] } },
      { id: 'luna', name: 'Hızlı işler', slug: 'luna', cli: 'codex', defaultModel: 'codex/gpt-6-luna', accountIds: null, runtime: runtime(codex, providers[1], 'gpt-6-luna') },
      { id: 'review', name: 'Kod inceleme', slug: 'review', cli: 'opencode', defaultModel: 'claude/claude-sonnet', runtime: runtime(claude, providers[2], 'claude-sonnet') },
    ],
    activity: [
      { id: 'e1', at: now - 30000, type: 'route_changed', connectionId: 'work', connectionName: 'Günlük geliştirme', accountLabel: grok2.label, previousAccountLabel: grok1.label, providerName: 'Grok', model: 'grok-code' },
      { id: 'e2', at: now - 45000, type: 'account_limited', connectionId: 'work', connectionName: 'Günlük geliştirme', accountLabel: grok1.label, reason: 'quota', until: now + 2520000 },
      { id: 'e3', at: now - 120000, type: 'launched', connectionId: 'luna', connectionName: 'Hızlı işler', target: 'codex' },
      { id: 'e4', at: now - 200000, type: 'quota_low', accountLabel: claude.label, remainingPercent: 17, providerName: 'Claude' },
      { id: 'e5', at: now - 300000, type: 'connection_test', connectionId: 'work', connectionName: 'Günlük geliştirme', ok: true },
    ] };
  state.capabilities.usageInsights = true;
  state.analytics = { startedAt: now - 6 * 86400000, timeZone: 'Europe/Istanbul', daily: Array.from({ length: 7 }, (_, i) => providers.map((p, index) => {
    const requests = 15 + i * 3 + index * 4, failures = index === 0 ? i % 2 + 1 : 0, cancelled = index === 1 ? 1 : 0, successes = requests - failures - cancelled;
    return { day: localDay(now - (6 - i) * 86400000), connectionId: ['work', 'luna', 'review'][index], connectionName: state.connections[index].name, providerId: p.id, providerName: p.name, accountId: p.accounts.at(-1).id, accountLabel: p.accounts.at(-1).label, model: p.catalog[0], requests, successes, failures, cancelled, inputTokens: index === 2 ? 0 : requests * 320, outputTokens: index === 2 ? 0 : requests * 110, usageKnown: index === 2 ? 0 : requests - 1, latencyTotalMs: successes * (1200 + index * 800 + i * 20), latencyCount: successes };
  })).flat() };
  state.diagnostics = [
    { id: 'd1', connectionId: 'work', connectionName: 'Günlük geliştirme', providerName: 'Grok', accountLabel: 'Grok · Kişisel', model: 'grok-code', code: 'quota_exhausted', title: 'Kota veya bakiye doldu', detail: 'Kota yenilenmesini bekleyin; bağlantıda başka hesaplar seçin veya yedek zinciri kullanın.', action: 'connection', firstAt: now - 360000, lastAt: now - 60000, occurrences: 3 },
    { id: 'd2', connectionId: 'review', connectionName: 'Kod inceleme', providerName: 'Claude', accountLabel: 'Claude · Çalışma', model: 'claude-sonnet', code: 'session_expired', title: 'Oturum süresi doldu', detail: 'Sağlayıcılar bölümünde bu hesapla yeniden giriş yapın.', action: 'providers', firstAt: now - 600000, lastAt: now - 120000, occurrences: 2 },
    { id: 'd3', connectionId: 'luna', connectionName: 'Hızlı işler', providerName: 'Codex', accountLabel: 'Codex · Kişisel', model: 'gpt-6-luna', code: 'network', title: 'Ağ bağlantısı kurulamadı', detail: 'İnternet, DNS, VPN ve sağlayıcı adresini kontrol edip bağlantı testini yeniden çalıştırın.', action: 'providers', firstAt: now - 900000, lastAt: now - 800000, resolvedAt: now - 500000, occurrences: 1 },
  ];
  let launched, comboSaved, notificationsSaved, connectionSaved, rejectTest = false, testCalls = 0;
  state.capabilities.workspaceProjects = true;
  const handle = (name, fn) => ipcMain.handle(name, async (_e, ...args) => ({ ok: true, data: await fn(...args) }));
  handle('state', () => state);
  handle('updates:state', () => ({ status: 'idle', version: '0.1.2', enabled: false }));
  handle('provider:models', id => state.providers.find(p => p.id === id)?.catalog || []);
  handle('conn:save', input => { connectionSaved = input; const c = state.connections.find(c => c.id === input.id); if (!c) throw new Error('Fixture connection missing'); Object.assign(c, input, input.projectDir !== undefined ? { lastProjectDir: input.projectDir } : {}); if (input.cli !== c.lastCli) delete c.lastCli; return c.id; });
  handle('clipboard', () => true);
  handle('conn:applyCli', (_id, target) => ({ target, launch: { command: target }, files: [], instructions: 'Profil hazır.' }));
  handle('project:choose', () => 'C:\\Projeler\\Yeni');
  handle('conn:launchCli', (id, target, projectDir) => { launched = { id, target, projectDir }; Object.assign(state.connections.find(c => c.id === id), { lastProjectDir: projectDir, lastCli: target }); return { command: target, projectDir, pid: 123 }; });
  handle('conn:test', id => {
    testCalls++;
    const test = { ok: !rejectTest, checkedAt: Date.now(), latencyMs: 251, steps: [{ id: 'gateway', label: 'Yerel geçit', ok: true, detail: 'Geçide erişildi.' }, { id: 'routing', label: 'Model ve hesaplar', ok: true, detail: 'Yönlendirme hazır.' }, { id: 'model', label: 'Model yanıtı', ok: !rejectTest, detail: rejectTest ? 'Hesap girişi veya model erişim izni gerekli.' : 'Model yanıtı alındı.' }] };
    state.connections.find(c => c.id === id).test = test; return test;
  });
  handle('combo:save', input => { comboSaved = input; state.combos = [...state.combos.filter(c => c.name !== input.name), input]; });
  handle('notifications:set', settings => { notificationsSaved = settings; state.notificationSettings = settings; });
  const win = new BrowserWindow({ show: false, width: 1280, height: 860, webPreferences: { preload: path.join(__dirname, '../electron/preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } });
  const errors = [];
  win.webContents.on('console-message', (_event, ...args) => { const event = typeof _event === 'object' && _event.message ? _event : null; if (event?.level === 'error' || args[0] === 3) errors.push(event?.message || args[1]); });
  await win.loadFile(path.join(__dirname, '../renderer/index.html'));
  // Hidden windows do not advance all compositor transitions; capture final styles deterministically.
  await win.webContents.insertCSS('*{transition:none!important;animation:none!important}');
  const run = code => win.webContents.executeJavaScript(code);
  const until = async code => { const deadline = Date.now() + 5000; while (!await run(code)) { if (Date.now() > deadline) throw new Error(`Timeout: ${code}`); await new Promise(r => setTimeout(r, 40)); } };
  const nav = name => run(`document.querySelector('#nav button[data-tab="${name}"]').click()`);
  const screenshot = async name => {
    if (!process.env.SYZER_EXPERIENCE_PREVIEW) return;
    await fs.mkdir(process.env.SYZER_EXPERIENCE_PREVIEW, { recursive: true });
    await run(`document.querySelector('#toast').hidden = true`);
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await new Promise(resolve => setTimeout(resolve, 170));
    await fs.writeFile(path.join(process.env.SYZER_EXPERIENCE_PREVIEW, `${name}.png`), (await win.webContents.capturePage()).toPNG());
  };
  const noOverflow = async label => assert.equal(await run(`document.documentElement.scrollWidth <= document.documentElement.clientWidth && document.querySelector('#view').scrollWidth <= document.querySelector('#view').clientWidth`), true, label);
  await until(`document.querySelector('.workspace-tabs')`);
  assert.equal(await run(`getComputedStyle(document.documentElement).colorScheme`), 'dark');
  assert.ok(await run(`document.querySelector('#view').textContent.includes('Grok · Çalışma')`));
  assert.equal(await run(`document.querySelectorAll('.workspace-tab').length`), 3);
  await run(`document.querySelector('[data-workspace-id="luna"]').click()`);
  assert.equal(await run(`document.querySelector('[data-workspace-selected]').dataset.workspaceSelected`), 'luna');
  await run(`load()`);
  assert.equal(await run(`document.querySelector('[data-workspace-selected]').dataset.workspaceSelected`), 'luna', 'workspace selection survives refresh');
  await run(`document.querySelector('[data-workspace-id="work"]').click(); document.querySelector('[data-workspace-account="g1"] button[aria-label$="aşağı taşı"]').click()`);
  await until(`document.querySelector('[data-workspace-account]').dataset.workspaceAccount === 'g2'`);
  assert.deepEqual(connectionSaved.accountIds, ['g2', 'g1']);
  assert.equal(connectionSaved.defaultModel, 'grok/grok-code');
  assert.equal(connectionSaved.routingStrategy, 'ordered');
  assert.equal(await run(`document.querySelector('[data-workspace-account="g2"] button[aria-label$="aşağı taşı"]').disabled`), false, 'reordering remains usable after saving');
  await run(`document.querySelector('.workspace-panel-heading .b').click(); document.querySelector('input[aria-label="Çalışma alanı proje klasörü"]').value = 'C:\\\\Projeler\\\\Yeni'; document.querySelector('#dlg .actions .p').click()`);
  await until(`!document.querySelector('#dlg').open`);
  assert.equal(connectionSaved.projectDir, 'C:\\Projeler\\Yeni');
  // Restore the original remembered folder for the existing launch regression below.
  state.connections.find(c => c.id === 'work').lastProjectDir = 'C:\\Projeler\\Atlas';
  await run('load()');
  await screenshot('overview-1280');
  await nav('connections'); await noOverflow('connections at 1280'); await screenshot('connections-1280');
  await run(`document.querySelector('[data-connection-id="work"] .connection-primary .p').click()`);
  await until(`document.querySelector('#toast').textContent.includes('son projenizde')`);
  assert.deepEqual(launched, { id: 'work', target: 'claude', projectDir: 'C:\\Projeler\\Atlas' });
  assert.equal(await run(`document.querySelector('#dlg').open`), false, 'known project starts directly');
  await run(`Array.from(document.querySelectorAll('[data-connection-id="work"] button')).find(b => b.textContent === 'Bağlantıyı test et').click(); document.querySelector('#dlg .actions .p').click()`);
  await until(`document.querySelectorAll('#dlg .step-number.passed').length === 3`);
  assert.equal(testCalls, 1);
  await screenshot('connection-test-1280');
  rejectTest = true;
  await run(`document.querySelector('#dlg .actions .p').click()`);
  await until(`document.querySelector('#dlg .step-number.failed')`);
  assert.ok(await run(`document.querySelector('#dlg').textContent.includes('Hesap girişi')`));
  assert.ok(await run(`document.querySelector('[data-connection-id="work"] .status-pill.error')`), 'failed tests do not display contradictory green readiness');
  await run(`document.querySelector('#dlg').close(); Array.from(document.querySelectorAll('[data-connection-id="work"] button')).find(b => b.textContent === 'Geçmiş').click()`);
  assert.equal(await run(`document.querySelector('select[aria-label="Etkinlik bağlantı filtresi"]').value`), 'work');
  assert.equal(await run(`document.querySelectorAll('.event-row').length`), 3);
  await nav('activity'); await run(`activityFilter = ''; render()`); await screenshot('activity-1280');
  await nav('combos');
  await run(`Array.from(document.querySelectorAll('#view button')).find(b => b.textContent === 'Düzenle').click()`);
  assert.equal(await run(`document.querySelectorAll('.chain-editor-row').length`), 2);
  await run(`document.querySelector('button[aria-label="Hedef 2 yukarı"]').click()`);
  assert.equal(await run(`document.querySelector('select[aria-label="Hedef 1 sağlayıcı"]').value`), 'codex');
  await screenshot('chain-editor-1280');
  await run(`document.querySelector('#dlg .actions .p').click()`);
  await until(`!document.querySelector('#dlg').open`);
  assert.deepEqual(comboSaved.targets, ['codex/gpt-6-luna', 'grok/grok-code']);
  await nav('connections');
  await run(`document.querySelector('#view .page-head button').click(); (() => { const source = document.querySelector('select[aria-label="Kaynak sağlayıcı"]'); source.value = '__combo__'; source.dispatchEvent(new Event('change')); })()`);
  assert.ok(await run(`Array.from(document.querySelector('select[aria-label="Kullanılacak model"]').options).some(o => o.value === 'kesintisiz-kodlama')`));
  assert.equal(await run(`document.querySelector('select[aria-label="Kullanılacak model"]').disabled`), false);
  await run(`document.querySelector('#dlg').close()`);
  await nav('settings');
  await run(`(() => { const threshold = document.querySelector('input[aria-label="Kalan kota bildirim eşiği"]'); threshold.value = '30'; threshold.dispatchEvent(new Event('input')); Array.from(document.querySelectorAll('#view button')).find(b => b.textContent === 'Bildirim ayarlarını kaydet').click(); })()`);
  await until(`document.querySelector('#toast').textContent.includes('Bildirim ayarları kaydedildi')`);
  assert.deepEqual(notificationsSaved, { enabled: true, threshold: 30 });
  await screenshot('settings-1280');
  await nav('providers'); await screenshot('providers-1280'); await noOverflow('providers at 1280');
  await nav('analytics');
  assert.equal(await run(`document.querySelectorAll('.analytics-table tbody tr').length`), 3);
  assert.equal(await run(`document.querySelectorAll('.day-bar').length`), 7);
  const expectedRequests = state.analytics.daily.reduce((n, r) => n + r.requests, 0);
  assert.equal(await run(`document.querySelector('.analytics-metrics strong').textContent`), new Intl.NumberFormat('tr-TR').format(expectedRequests));
  await screenshot('analytics-1280');
  await run(`(() => { const period = document.querySelector('select[aria-label="Analiz dönemi"]'); period.value = '30'; period.dispatchEvent(new Event('change')); const grouping = document.querySelector('select[aria-label="Analiz gruplaması"]'); grouping.value = 'accountId'; grouping.dispatchEvent(new Event('change')); const filter = document.querySelector('select[aria-label="Analiz bağlantı filtresi"]'); filter.value = 'work'; filter.dispatchEvent(new Event('change')); })()`);
  assert.equal(await run(`document.querySelectorAll('.day-bar').length`), 30);
  assert.equal(await run(`document.querySelectorAll('.analytics-table tbody tr').length`), 1);
  await run(`document.querySelector('.day-bar:last-child').click()`);
  assert.ok(await run(`document.querySelector('.day-bar.selected')`));
  await nav('diagnostics');
  assert.equal(await run(`document.querySelectorAll('.diagnosis-card').length`), 2);
  await screenshot('diagnostics-1280');
  await run(`(() => { const mode = document.querySelector('select[aria-label="Teşhis durumu"]'); mode.value = 'resolved'; mode.dispatchEvent(new Event('change')); })()`);
  assert.equal(await run(`document.querySelectorAll('.diagnosis-card').length`), 1);
  assert.ok(await run(`document.querySelector('.diagnosis-card').textContent.includes('Düzeldi')`));
  await run(`(() => { const mode = document.querySelector('select[aria-label="Teşhis durumu"]'); mode.value = 'open'; mode.dispatchEvent(new Event('change')); document.querySelector('.diagnosis-card[data-diagnosis-code="quota_exhausted"] button').click(); })()`);
  assert.equal(await run(`document.querySelector('#dlg').open`), true);
  await run(`document.querySelector('#dlg').close()`);
  await run(`document.querySelector('.diagnosis-card[data-diagnosis-code="session_expired"] button').click()`);
  assert.equal(await run(`document.querySelector('#page-title').textContent`), 'Sağlayıcılar');
  await run(`analyticsPeriod = 7; analyticsConnection = ''; analyticsDay = ''; analyticsGroup = 'model'`);
  for (const width of [900, 1180, 1440]) {
    win.setSize(width, width === 1440 ? 900 : 780);
    for (const page of ['overview', 'connections', 'providers', 'combos', 'activity', 'analytics', 'diagnostics', 'settings']) { await nav(page); assert.equal(await run(`document.querySelectorAll('#nav button.on').length === 1 && document.querySelector('#nav button.on').dataset.tab === '${page}'`), true, `sidebar selection ${page}`); await noOverflow(`${page} at ${width}`); if (['overview', 'connections', 'analytics', 'diagnostics'].includes(page)) await screenshot(`${page}-${width}`); }
    await nav('connections');
    await run(`Array.from(document.querySelectorAll('[data-connection-id="work"] button')).find(b => b.textContent === 'Düzenle').click()`);
    assert.equal(await run(`document.querySelector('#dlg').scrollWidth <= document.querySelector('#dlg').clientWidth`), true, `account modal ${width}`);
    assert.equal(await run(`(() => { const a = document.querySelector('#dlg .actions .p').getBoundingClientRect(); return a.bottom <= innerHeight && a.top >= 0; })()`), true, `save remains visible ${width}`);
    await screenshot(`account-editor-${width}`);
    await run(`document.querySelector('#dlg').close()`);
  }
  state.analytics.daily = []; state.diagnostics = [];
  await run('load()'); await nav('analytics');
  assert.ok(await run(`document.querySelector('#view').textContent.includes('Bu dönem için ölçüm yok')`));
  await nav('diagnostics'); assert.ok(await run(`document.querySelector('#view').textContent.includes('Açık sorun görünmüyor')`));
  assert.deepEqual(errors, []);
  console.log('Experience smoke passed: live routing/quota, direct launch, staged tests and failures, history filtering, visual chain ordering, chain selection, notification settings, dark theme, responsive 900/1180/1440 layouts.');
  win.destroy(); app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
