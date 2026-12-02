// Real HTTP/browser integration with isolated storage; no paid model requests.
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const http = require('node:http');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const profile = require('node:fs').mkdtempSync(path.join(os.tmpdir(), 'syzer-web-ui-'));
app.setPath('userData', profile); app.setPath('sessionData', profile);
let server, upstream, ctx, mode = 'normal';
app.whenReady().then(async () => {
  const imp = file => import(pathToFileURL(path.join(__dirname, '..', 'src', file)).href);
  const { createApp } = await imp('manager.mjs'), { createServer } = await imp('gateway.mjs');
  upstream = http.createServer(async (req, res) => {
    for await (const chunk of req) { /* drain */ }
    if (req.url === '/v1/models') {
      if (mode === 'catalog-rejected') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Test model kataloğu yetkisi reddedildi.' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      const model = req.headers.authorization === 'Bearer fixture-selected-key' ? 'selected-model' : 'demo';
      res.end(JSON.stringify({ data: [{ id: model }] }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (mode !== 'normal') {
      const partial = 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'Kısmi yanıt' } }] }) + '\n\n';
      if (mode === 'broken') { res.write(partial); setTimeout(() => res.destroy(), 50); return; }
      res.write(partial); const timer = setTimeout(() => res.end('data: [DONE]\n\n'), 20000); res.on('close', () => clearTimeout(timer)); return;
    }
    res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: 'Tarayıcıdan merhaba!' }, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 3 } }) + '\n\ndata: [DONE]\n\n');
  });
  await new Promise(r => upstream.listen(0, '127.0.0.1', r));
  ctx = await createApp({ dir: path.join(profile, 'data') });
  const pid = await ctx.manager.addProvider({ template: 'custom-openai', baseUrl: `http://127.0.0.1:${upstream.address().port}/v1` });
  await ctx.manager.addKey(pid, { label: 'Yerel test', apiKey: 'fixture-provider-key' });
  const selectedId = await ctx.manager.addKey(pid, { label: 'Seçili hesap', apiKey: 'fixture-selected-key' });
  const id = await ctx.manager.addConnection({ name: 'Web denemesi', defaultModel: `${pid}/demo` });
  server = createServer(ctx); await new Promise(r => server.listen(0, '0.0.0.0', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const win = new BrowserWindow({ show: false, width: 1180, height: 850, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
  const errors = []; win.webContents.on('console-message', event => {
    if (event.level === 'error' && !event.message.includes('401 (Unauthorized)') &&
      !(mode === 'catalog-rejected' && event.message.includes('502 (Bad Gateway)'))) errors.push(event.message);
  });
  const run = code => win.webContents.executeJavaScript(code, true);
  const wait = async expression => { for (let i = 0; i < 100; i++) { if (await run(expression)) return; await new Promise(r => setTimeout(r, 50)); } throw new Error('Timed out: ' + expression); };
  const out = path.join(__dirname, '../docs/lan-web/screenshots'); await fs.mkdir(out, { recursive: true });
  const screenshot = async name => {
    await run(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
    await new Promise(r => setTimeout(r, 150));
    await fs.writeFile(path.join(out, `${name}.png`), (await win.webContents.capturePage()).toPNG());
  };
  await win.loadURL(base); await wait(`document.querySelector('#dlg').open`);
  await run(`document.querySelector('#dlg input').value = 'wrong'; document.querySelector('#dlg form').requestSubmit()`);
  await wait(`document.querySelector('#dlg p').textContent.includes('geçersiz')`);
  await run(`document.querySelector('#dlg input').value = ${JSON.stringify(ctx.store.get().webKey)}; document.querySelector('#dlg form').requestSubmit()`);
  await wait(`document.querySelector('.workspace-page')`);
  assert.equal(await run(`typeof window.require`), 'undefined');
  const fetchSelectedModels = `window.api.fetchModels(${JSON.stringify(pid)}, [${JSON.stringify(selectedId)}])`;
  assert.deepEqual(await run(fetchSelectedModels), ['selected-model']);
  mode = 'catalog-rejected';
  assert.match(await run(`Promise.race([
    ${fetchSelectedModels}.catch(error => error.message),
    new Promise(resolve => setTimeout(() => resolve('Web girişi bekleniyor'), 2000))
  ])`), /Test model kataloğu yetkisi reddedildi/);
  assert.equal(await run(`document.querySelector('#dlg').open`), false);
  mode = 'normal';
  await run(`navigate('settings')`);
  assert.equal(await run(`S.network.addresses.every(a => document.querySelector('#view').textContent.includes(a.label))`), true, 'network interfaces labeled in settings');
  await screenshot('settings-desktop');
  await run(`document.querySelector('#view .switch input').click()`);
  await wait(`S.allowLan === true`); assert.equal(ctx.store.get().allowLan, true);
  await run(`navigate('connections'); shareDialog(S.connections[0])`);
  await wait(`document.querySelector('#dlg').open`);
  assert.equal(await run(`document.querySelector('#dlg').textContent.includes('Bağlantı API anahtarı')`), true);
  await screenshot('share-desktop');
  await run(`document.querySelector('#dlg').close(); connDialog()`);
  assert.equal(await run(`Array.from(document.querySelectorAll('[aria-label="Hedef uygulama"] option')).filter(o=>o.value.startsWith('gateway-')).length`), 3);
  // Create a gateway connection through the real dialog, then inspect its output.
  await run(`document.querySelector('[aria-label="Hedef uygulama"]').value='gateway-openai'; document.querySelector('[aria-label="Hedef uygulama"]').dispatchEvent(new Event('change')); document.querySelector('#dlg input[list="targets"]').value=${JSON.stringify(`${pid}/demo`)}; document.querySelector('#dlg input[list="targets"]').dispatchEvent(new Event('input')); document.querySelector('#dlg .actions .p').click()`);
  await wait(`!!document.querySelector('.gateway-output')`);
  assert.equal(await run(`document.querySelector('[aria-label="Gateway ağ adresi"]').options[1].value === S.network.urls[0]`), true, 'preferred LAN address listed first');
  const gatewayId = ctx.store.get().connections.find(c => c.cli === 'gateway-openai')?.id;
  assert.ok(gatewayId, 'gateway target saved');
  assert.equal(await run(`document.querySelector('.gateway-output').textContent.includes('Chat Completions')`), true);
  assert.equal(await run(`document.querySelector('.gateway-output').textContent.includes('Responses')`), true);
  const localGateway = `${base}/c/${ctx.store.get().connections.find(c => c.id === gatewayId).slug}`;
  await run(`document.querySelector('[aria-label="Gateway ağ adresi"]').value=${JSON.stringify(base)}; document.querySelector('[aria-label="Gateway ağ adresi"]').dispatchEvent(new Event('change'))`);
  assert.equal(await run(`document.querySelector('.gateway-details input').value`), `${localGateway}/v1`);
  await screenshot('gateway-openai-desktop');
  await run(`Array.from(document.querySelectorAll('#dlg .chips button')).find(b=>b.textContent==='Anthropic uyumlu Gateway').click()`);
  await wait(`document.querySelector('.gateway-output h2')?.textContent === 'Anthropic uyumlu Gateway'`);
  await run(`document.querySelector('[aria-label="Gateway ağ adresi"]').value=${JSON.stringify(base)}; document.querySelector('[aria-label="Gateway ağ adresi"]').dispatchEvent(new Event('change'))`);
  assert.equal(await run(`document.querySelector('.gateway-details input').value`), localGateway);
  assert.equal(await run(`document.querySelector('.gateway-output').textContent.includes('Messages · POST')`), true);
  await run(`window.api.copy = async text => { window.__gatewayCopied = text; }; Array.from(document.querySelectorAll('.gateway-output button')).find(b=>b.textContent==='Bağlantı JSON’unu kopyala').click()`);
  await wait(`!!window.__gatewayCopied`);
  const exported = JSON.parse(await run(`window.__gatewayCopied`));
  assert.equal(exported.protocol, 'anthropic'); assert.equal(exported.baseURL, localGateway);
  assert.equal(exported.apiKey, ctx.store.get().connections.find(c => c.id === gatewayId).apiKey);
  await screenshot('gateway-anthropic-desktop');
  win.setSize(390, 844);
  await new Promise(r => setTimeout(r, 100));
  assert.equal(await run(`document.querySelector('#dlg').scrollWidth <= document.querySelector('#dlg').clientWidth`), true, 'mobile gateway dialog fits');
  await screenshot('gateway-anthropic-mobile');
  win.setSize(1180, 850);
  await run(`Array.from(document.querySelectorAll('#dlg .chips button')).find(b=>b.textContent==='Gemini uyumlu Gateway').click()`);
  await wait(`document.querySelector('.gateway-output h2')?.textContent === 'Gemini uyumlu Gateway'`);
  await run(`document.querySelector('[aria-label="Gateway ağ adresi"]').value=${JSON.stringify(base)}; document.querySelector('[aria-label="Gateway ağ adresi"]').dispatchEvent(new Event('change'))`);
  assert.equal(await run(`document.querySelector('.gateway-details input').value`), `${localGateway}/v1beta`);
  assert.equal(await run(`document.querySelector('.gateway-output').textContent.includes('Stream Generate Content · POST')`), true);
  await run(`document.querySelector('#dlg').close(); navigate('providers')`);
  // Exercise the reported bug through the actual add-provider dialog twice.
  for (const host of ['https://second.example/v1', 'https://third.example/v1']) {
    const count = ctx.store.get().providers.length;
    await run(`addProviderDialog(); document.querySelector('#dlg select').value='custom'; document.querySelector('#dlg select').dispatchEvent(new Event('change')); document.querySelector('#dlg input[placeholder="https://…/v1"]').value=${JSON.stringify(host)}; document.querySelector('#dlg .actions .p').click()`);
    await wait(`!document.querySelector('#dlg').open && S.providers.length === ${count + 1}`);
  }
  assert.equal(new Set(ctx.store.get().providers.map(p => p.id)).size, 3);
  await screenshot('custom-providers-desktop');
  win.setSize(390, 844); await run(`navigate('settings')`);
  await new Promise(r => setTimeout(r, 100));
  if (await run(`document.documentElement.scrollWidth > innerWidth`)) console.log(await run(`Array.from(document.querySelectorAll('body *')).filter(el=>el.getBoundingClientRect().right>innerWidth+1).map(el=>({tag:el.tagName,cls:el.className,right:el.getBoundingClientRect().right,text:el.textContent.slice(0,70)})).slice(0,20)`));
  assert.equal(await run(`document.documentElement.scrollWidth <= innerWidth`), true, 'mobile settings fit');
  await screenshot('settings-mobile');
  const { shareConnection } = await imp('network.mjs'); const share = await shareConnection(ctx.manager, id, server.address().port);
  await win.loadURL(share.localUrl);
  await wait(`!document.querySelector('#send').disabled`);
  assert.equal(await run(`location.hash`), '', 'fragment secret removed');
  await run(`document.querySelector('#prompt').value='Merhaba'; document.querySelector('#compose').requestSubmit()`);
  await wait(`document.querySelector('#status').textContent === 'Yanıt tamamlandı.'`);
  assert.equal(await run(`document.querySelector('.assistant span').textContent`), 'Tarayıcıdan merhaba!');
  assert.equal(await run(`document.documentElement.scrollWidth <= innerWidth`), true, 'mobile chat fits');
  await screenshot('chat-mobile');
  await run(`document.querySelector('#clear').click()`);
  assert.equal(await run(`document.querySelectorAll('.message').length`), 0);
  mode = 'broken';
  await run(`document.querySelector('#prompt').value='Kesinti testi'; document.querySelector('#compose').requestSubmit()`);
  await wait(`!document.querySelector('#send').disabled`);
  console.log('Interrupted stream status:', await run(`document.querySelector('#status').textContent`));
  assert.notEqual(await run(`document.querySelector('#status').textContent`), 'Yanıt tamamlandı.');
  await ctx.store.update(d => ({ ...d, usage: {} }));
  mode = 'slow';
  await run(`document.querySelector('#clear').click(); document.querySelector('#prompt').value='İptal testi'; document.querySelector('#compose').requestSubmit()`);
  await wait(`document.querySelector('.assistant span')?.textContent === 'Kısmi yanıt'`);
  await run(`document.querySelector('#stop').click()`);
  await wait(`document.querySelector('#status').textContent === 'Durduruldu.'`);
  assert.deepEqual(errors, []);
  win.destroy();
  console.log('Web smoke passed: browser login/retry, management, LAN toggle, share links, multiple custom providers, streamed chat, interrupted stream, cancellation, history clear, mobile layout 390px.');
}).then(async () => {
  ctx?.manager.oauth.close(); server?.closeAllConnections(); upstream?.closeAllConnections();
  await Promise.all([server && new Promise(r => server.close(r)), upstream && new Promise(r => upstream.close(r))]);
  // profile is a verified temporary directory created above.
  if (path.dirname(profile) === os.tmpdir() && path.basename(profile).startsWith('syzer-web-ui-')) await fs.rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 60 }).catch(() => {});
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
