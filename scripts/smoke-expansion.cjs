// Isolated real HTTP/browser acceptance for devices, traffic, setup and portable backups.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs/promises'), syncFs = require('node:fs'), os = require('node:os'), path = require('node:path');
const http = require('node:http'), assert = require('node:assert/strict'), { pathToFileURL } = require('node:url');
const profile = syncFs.mkdtempSync(path.join(os.tmpdir(), 'syzer-expansion-'));
app.setPath('userData', profile); app.setPath('sessionData', profile);
let server, upstream, ctx, destination, win, modelCalls = 0;
app.whenReady().then(async () => {
  const imp = file => import(pathToFileURL(path.join(__dirname, '../src', file)).href);
  const { createApp } = await imp('manager.mjs'), { createServer } = await imp('gateway.mjs');
  upstream = http.createServer(async (req, res) => {
    if (req.url === '/v1/chat/completions') modelCalls++;
    for await (const chunk of req) { /* fixture consumes body */ }
    if(req.url==='/v1/balance'){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({data:{balance:1234}}));return;}
    if (req.url === '/v1/models') {
      const key = (req.headers.authorization || '').slice(7);
      if (key.startsWith('syzer-invalid-') || key === 'rejected-key') { res.writeHead(401); res.end(); return; }
      if (key === 'server-key') { res.writeHead(503); res.end(); return; }
      if (key === 'timeout-key') { setTimeout(() => { res.writeHead(200, {'content-type':'application/json'}); res.end(JSON.stringify({data:[]})); }, 500); return; }
      res.writeHead(200, {'content-type':'application/json'}); res.end(JSON.stringify({data:[{id:'fixture'}]})); return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: 'Expansion OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 2,prompt_tokens_details:{cached_tokens:1,cache_write_tokens:1},completion_tokens_details:{reasoning_tokens:1},cost_usd:0.00003 } }) + '\n\ndata: [DONE]\n\n');
  });
  await new Promise(r => upstream.listen(0, '127.0.0.1', r));
  ctx = await createApp({ dir: path.join(profile, 'source') });
  ctx.manager.keyImports.timeoutMs = 100;
  const providerId = await ctx.manager.addProvider({ template: 'custom-openai', name: 'Expansion', baseUrl: `http://127.0.0.1:${upstream.address().port}/v1` });
  await ctx.manager.addKey(providerId, { label: 'Fixture account', apiKey: 'expansion-provider-secret' });
  const formatProviderId = await ctx.manager.addProvider({ template: 'openrouter' });
  const connectionId = await ctx.manager.addConnection({ name: 'Allowed', defaultModel: `${providerId}/fixture`, cli: 'gateway-openai' });
  await ctx.manager.addConnection({ name: 'Private', defaultModel: `${providerId}/fixture` });
  server = createServer(ctx); await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  win = new BrowserWindow({ show: false, width: 1180, height: 850, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
  const errors = []; win.webContents.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
  const run = code => win.webContents.executeJavaScript(code, true);
  const until = async expr => { for (let i = 0; i < 150; i++) { if (await run(expr)) return; await new Promise(r => setTimeout(r, 40)); } throw new Error('Timed out: ' + expr); };
  const click = (text, scope = '#view') => run(`Array.from(document.querySelectorAll(${JSON.stringify(scope + ' button')})).find(b=>b.textContent === ${JSON.stringify(text)}).click()`);
  const out = path.join(__dirname, '../docs/expansion/screenshots'); await fs.mkdir(out, { recursive: true });
  const screenshot = async name => { await run('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))'); await fs.writeFile(path.join(out, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  await win.loadURL(base); await until(`document.querySelector('#dlg').open`);
  await run(`document.querySelector('#dlg input').value=${JSON.stringify(ctx.store.get().webKey)};document.querySelector('#dlg form').requestSubmit()`);
  await until(`!!S && document.querySelector('#view').textContent.includes('Kontrol sizde.')`);
  // Real management HTTP + renderer: known-provider rejection, shared limit and retained input.
  await run(`navigate('providers');bulkKeyDialog(S.providers.find(p=>p.id===${JSON.stringify(formatProviderId)}));const input=document.querySelector('[aria-label="Toplu API anahtarları"]');input.value=Array(696).fill('sk-wrong-provider').join('\\n');input.dispatchEvent(new Event('input'))`);
  assert.ok(await run(`document.querySelector('#dlg [role="status"]').textContent.includes('696 dolu satır · en fazla 1.000')`));
  await click('Anahtarları kontrol et', '#dlg');
  await until(`document.querySelector('#dlg [role="status"]').textContent.includes('696 hatalı')`);
  assert.equal(await run(`document.querySelector('#dlg .actions .p').disabled`), true);
  assert.ok(await run(`document.querySelector('#dlg details').textContent.includes('1. satır: OpenRouter')`));
  assert.equal(Object.values(ctx.store.get().accounts).length, 1);
  await run(`document.querySelector('#dlg').close();keyDialog(S.providers.find(p=>p.id===${JSON.stringify(formatProviderId)}));document.querySelector('#dlg input[type="password"]').value='sk-wrong-provider';document.querySelector('#dlg .actions .p').click()`);
  await until(`!document.querySelector('#dlg .actions .p').disabled`);
  assert.equal(await run(`document.querySelector('#dlg').open`), true);
  assert.ok(await run(`document.querySelector('#toast').textContent.includes('OpenRouter')`));
  await run(`document.querySelector('#dlg').close();rotateDialog(S.providers[0].accounts[0]);document.querySelector('#dlg input[type="password"]').value='bad key';document.querySelector('#dlg .actions .p').click()`);
  await until(`!document.querySelector('#dlg .actions .p').disabled`);
  assert.equal(await run(`document.querySelector('#dlg').open`), true);
  assert.equal((await ctx.store.decryptSecret(Object.values(ctx.store.get().accounts)[0].secret)).apiKey, 'expansion-provider-secret');
  await run(`document.querySelector('#dlg').close()`);
  await run(`bulkKeyDialog(S.providers[0]);document.querySelector('[aria-label="Toplu API anahtarları"]').value='timeout-key\\ncancel-key'`);
  await click('Anahtarları kontrol et', '#dlg');
  await until(`!Array.from(document.querySelectorAll('#dlg button')).find(b=>b.textContent==='Kontrolü durdur').disabled`);
  await click('Kontrolü durdur', '#dlg');
  await until(`document.querySelector('#dlg [role="status"]').textContent.includes('Yeniden kontrol ederek devam')`);
  assert.equal(await run(`document.querySelector('#dlg .actions .p').disabled`),true);
  assert.equal(Object.values(ctx.store.get().accounts).length,1);
  await run(`document.querySelector('#dlg').close()`);
  await run(`navigate('providers');bulkKeyDialog(S.providers[0]);document.querySelector('[aria-label="Toplu API anahtarları"]').value='valid-key\\nbad key'`);
  await click('Anahtarları kontrol et', '#dlg');
  await until(`document.querySelector('#dlg [role="status"]').textContent.includes('Kimlik kontrolü tamamlandı')`);
  assert.ok(await run(`document.querySelector('#dlg [role="status"]').textContent.includes('1 kimlik doğrulandı · 1 hatalı')`));
  assert.equal(Object.values(ctx.store.get().accounts).length,1);
  await run(`document.querySelector('[aria-label="Toplu API anahtarları"]').value='bulk-key-one\\nNamed | bulk-key-two\\nbulk-key-one\\nexpansion-provider-secret\\nbad key\\nrejected-key\\nserver-key\\ntimeout-key';document.querySelector('[aria-label="Toplu API anahtarları"]').dispatchEvent(new Event('input'))`);
  assert.equal(await run(`document.querySelector('#dlg .actions .p').disabled`),true);
  await click('Yeniden kontrol et', '#dlg');
  await until(`document.querySelector('#dlg [role="status"]').textContent.includes('Kimlik kontrolü tamamlandı')`);
  assert.ok(await run(`document.querySelector('#dlg [role="status"]').textContent.includes('2 kimlik doğrulandı · 2 hatalı · 2 doğrulanamadı · 2 tekrar')`));
  assert.equal(Object.values(ctx.store.get().accounts).length,1);
  await screenshot('bulk-key-validation');
  await run(`document.querySelector('#dlg .actions .p').click()`);
  await until(`S.providers[0].accounts.length===3`);
  assert.ok(await run(`document.querySelector('#dlg [role="status"]').textContent.includes('2 anahtar eklendi')`));
  await run(`document.querySelector('#dlg').close()`);
  assert.ok(!JSON.stringify(ctx.manager.view()).includes('bulk-key-one'));
  await run(`providerSettingsDialog(S.providers[0]);document.querySelector('[aria-label="Bakiye sorgu adresi"]').value='/v1/balance';document.querySelector('[aria-label="Bakiye çarpanı"]').value='0.01';document.querySelector('[aria-label="Fiyat modeli"]').value='fixture';document.querySelector('[aria-label="Giriş USD / milyon"]').value='2';document.querySelector('[aria-label="Çıkış USD / milyon"]').value='4';document.querySelector('#dlg .actions .p').click()`);
  await until(`!document.querySelector('#dlg').open`);
  assert.equal(ctx.store.get().providers[0].pricing.fixture.input,2);
  const balance=await run(`window.api.checkKey(S.providers[0].accounts[0].id)`);
  assert.equal(balance.balance.amount,12.34);
  await run('load()');
  await run(`providerSettingsDialog(S.providers[0])`);await screenshot('provider-api-settings');await run(`document.querySelector('#dlg').close()`);
  await run(`window.confirm=()=>true;navigate('devices')`); await click('+ Cihaz ekle');
  await run(`document.querySelector('[aria-label="Cihaz adı"]').value='Office Harness';document.querySelector('#dlg input[type="checkbox"]').checked=true;Array.from(document.querySelectorAll('#dlg input[type="number"]')).forEach((el,i)=>el.value=[100,20,1,2][i]);document.querySelector('#dlg .actions .p').click()`);
  await until(`document.querySelector('#dlg h2').textContent==='Cihaz anahtarı oluşturuldu'`);
  const apiKey = await run(`document.querySelector('#dlg input[readonly]').value`);
  const device = ctx.pool.devices.view()[0]; assert.equal(device.name, 'Office Harness'); assert.deepEqual(device.connectionIds, [connectionId]);
  assert.deepEqual(device.limits, { dailyTokens: 100, rpm: 20, concurrency: 1, queueSize: 2 });
  assert.ok(!JSON.stringify(ctx.store.get()).includes(apiKey));
  await run(`document.querySelector('#dlg').close()`);
  await run(`deviceEndpointsDialog(S.devices[0])`);assert.ok(!await run(`document.querySelector('#dlg').textContent.includes('Private')`));await screenshot('device-endpoints');await run(`document.querySelector('#dlg').close()`);
  const models = slug => fetch(`${base}/c/${slug}/v1/models`, { headers: { authorization: `Bearer ${apiKey}` } });
  assert.equal((await models('allowed')).status, 200); assert.equal((await models('private')).status, 403);
  const response = await fetch(`${base}/c/allowed/v1/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: `${providerId}/fixture`, messages: [{ role: 'user', content: 'private-expansion-prompt' }] }) });
  assert.equal(response.status, 200); assert.equal((await response.json()).choices[0].message.content, 'Expansion OK');
  const measured=ctx.store.get().analytics.daily.find(r=>r.providerId===providerId);
  assert.equal(measured.cacheReadTokens,1);assert.equal(measured.cacheWriteTokens,1);assert.equal(measured.reasoningTokens,1);assert.equal(measured.reportedCostUSD,0.00003);
  await run(`load().then(()=>navigate('analytics'))`);assert.equal(await run(`document.querySelectorAll('.usage-detail-metrics .metric').length`),7);await screenshot('usage-details');
  await run(`load().then(()=>navigate('requests'))`);
  assert.ok(await run(`document.querySelector('#view').textContent.includes('Office Harness')`));
  assert.ok(!await run(`document.querySelector('#view').textContent.includes('private-expansion-prompt')`));
  await screenshot('requests');
  await run(`navigate('devices')`); await click('Erişimi kapat'); await until(`S.devices[0].enabled===false`);
  assert.equal((await models('allowed')).status, 403);
  await click('Erişimi aç'); await until(`S.devices[0].enabled===true`); assert.equal((await models('allowed')).status, 200);
  await screenshot('devices');
  // Download through the actual backup button; the ciphertext stays in this temporary profile.
  const downloaded = path.join(profile, 'backup.json'); let downloadDone;
  const download = new Promise(resolve => { downloadDone = resolve; });
  win.webContents.session.once('will-download', (_event, item) => { item.setSavePath(downloaded); item.once('done', (_e, state) => { assert.equal(state, 'completed'); downloadDone(); }); });
  await run(`navigate('backup');document.querySelector('[aria-label="Yedek parolası"]').value='Expansion-passphrase-123'`);
  assert.ok(await run(`document.querySelector('#view').textContent.includes('Otomatik yerel koruma')`));
  assert.ok(await run(`S.backupProtection.lastSnapshotAt>0 && S.backupProtection.recentCopies===12 && S.backupProtection.dailyCopies===7`));
  await click('Şifreli yedek indir'); await download;
  const backup = await fs.readFile(downloaded, 'utf8'); assert.ok(!backup.includes('expansion-provider-secret')); assert.ok(!backup.includes(apiKey));
  destination = await createApp({ dir: path.join(profile, 'destination') });
  await assert.rejects(destination.manager.importBackup(backup, 'Wrong-password-123'), { status: 400 });
  assert.equal(destination.store.get().connections.length, 0);
  await destination.manager.importBackup(backup, 'Expansion-passphrase-123');
  assert.equal(destination.store.get().connections.length, 2);
  assert.equal((await destination.store.decryptSecret(Object.values(destination.store.get().accounts)[0].secret)).apiKey, 'expansion-provider-secret');
  assert.ok(destination.pool.devices.authenticate(apiKey, { id: connectionId }));
  await screenshot('backup');
  await run(`navigate('devices')`); await click('Anahtarı iptal et'); await until(`S.devices.length===0`); assert.equal((await models('allowed')).status, 401);
  // Restore through the actual file input without opening a native file chooser.
  await run(`navigate('backup');document.querySelector('[aria-label="Yedek parolası"]').value='Expansion-passphrase-123';const transfer=new DataTransfer();transfer.items.add(new File([${JSON.stringify(backup)}],'backup.json',{type:'application/json'}));document.querySelector('[aria-label="Yedek dosyası"]').files=transfer.files;void 0`);
  await click('Geri yükle'); await until(`S.devices.length===1`); assert.equal((await models('allowed')).status, 200);
  // Setup wizard is authored by the coordinator; verify its route renders.
  await run(`navigate('setup')`); await click('Kurulum bilgilerini hazırla'); await until(`!!document.querySelector('.gateway-output')`);
  const beforeBadKey = modelCalls;
  await run(`document.querySelector('[aria-label="Kontrol edilecek API anahtarı"]').value='wrong-key'`); await click('Bağlantıyı kontrol et');
  await until(`document.querySelector('.gateway-output [role="status"]').textContent.includes('Web yönetim anahtarı geçerli değildir')`);
  assert.equal(modelCalls, beforeBadKey, '401 does not trigger a paid model call');
  await run(`document.querySelector('[aria-label="Kontrol edilecek API anahtarı"]').value=${JSON.stringify(apiKey)}`); await click('Bağlantıyı kontrol et');
  await until(`document.querySelector('.gateway-output [role="status"]').textContent.includes('Küçük bir gerçek model isteği tamamlandı.')`);
  assert.equal(modelCalls, beforeBadKey + 1); await screenshot('setup');
  win.setSize(390, 844); await run(`navigate('devices')`); await new Promise(r => setTimeout(r, 100));
  assert.equal(await run(`document.documentElement.scrollWidth<=innerWidth`), true, 'device mobile layout'); await screenshot('devices-mobile');
  assert.deepEqual(errors, []);
  console.log('Expansion smoke passed: device scope/limits/create/disable/revoke, actual inference and metadata-only traffic, encrypted UI download + cross-directory restore + wrong password, UI file restore, setup route and mobile devices.');
}).then(async () => {
  win?.destroy(); ctx?.manager.oauth.close(); destination?.manager.oauth.close(); server?.closeAllConnections(); upstream?.closeAllConnections();
  await Promise.all([server && new Promise(r => server.close(r)), upstream && new Promise(r => upstream.close(r))]);
  if (path.dirname(profile) === os.tmpdir() && path.basename(profile).startsWith('syzer-expansion-')) await fs.rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 80 }).catch(() => {});
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
