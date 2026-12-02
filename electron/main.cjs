// Syzer Router — Electron ana süreç. Geçit (gateway) bu süreçte çalışır; arayüz IPC ile yönetir.
const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, shell, clipboard, dialog, Notification, safeStorage } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const toUrl = (...p) => pathToFileURL(path.join(__dirname, ...p)).href; // Windows'ta ESM import için file:// adresi şart

const PORT = Number(process.env.SYZER_PORT || 20138);
// Keep the existing development profile when productName is used by the installer.
if (app.isPackaged) app.setPath('userData', path.join(app.getPath('appData'), 'syzer-router'));
let win = null, tray = null, ctx = null, server = null, quitting = false;
const updates = require('./updates.cjs')({ app, dialog, safeStorage, getWindow: () => win });

if (!app.requestSingleInstanceLock()) { app.quit(); }
app.on('second-instance', () => showWindow());

async function boot() {
  const dir = process.env.SYZER_DATA_DIR || path.join(app.getPath('userData'), 'data');
  const { createApp } = await import(toUrl('..', 'src', 'manager.mjs'));
  const { createServer } = await import(toUrl('..', 'src', 'gateway.mjs'));
  ctx = await createApp({ dir });
  server = createServer(ctx);
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(PORT, '0.0.0.0', resolve); });
  // Arka plan: bakiye/kota bilgilerini periyodik güncelle
  let checking = false;
  const refresh = async () => {
    if (checking) return;
    checking = true;
    try { await ctx.manager.checkAll({ enabledOnly: true }); } catch {} finally { checking = false; }
  };
  void refresh();
  setInterval(refresh, 5 * 60 * 1000);
  let notifying = false;
  setInterval(async () => {
    if (notifying) return;
    notifying = true;
    try {
      for (const item of await ctx.manager.takeNotifications()) if (Notification.isSupported()) {
        const notice = new Notification({ title: 'Syzer Router · Kota azalıyor', body: `${item.accountLabel}: kalan kota %${Math.round(item.remainingPercent)}.`, silent: false });
        notice.on('click', showWindow); notice.show();
      }
    } catch {} finally { notifying = false; }
  }, 10000);
}

function createWindow() {
  win = new BrowserWindow({ icon: path.join(__dirname, 'icon.png'), width: 1280, height: 860, minWidth: 900, minHeight: 600, title: 'Syzer Router', backgroundColor: '#141416', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  let closePromptOpen = false;
  win.on('close', async e => {
    if (quitting) return;
    e.preventDefault();
    if (closePromptOpen) return;
    closePromptOpen = true;
    try {
      const { response } = await dialog.showMessageBox(win, {
        type: 'question',
        title: 'Syzer Router',
        message: 'Uygulamayı kapatmak istiyor musunuz?',
        detail: 'Sistem tepsisinde çalıştırırsanız pencere gizlenir ve geçit çalışmaya devam eder. Tamamen kapatırsanız geçit durur ve uygulamadan çıkılır.',
        buttons: ['Sistem tepsisinde çalıştır', 'Tamamen kapat', 'İptal'],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
      });
      if (quitting || win.isDestroyed()) return;
      if (response === 0) win.hide();
      else if (response === 1) { quitting = true; app.quit(); }
    } catch (error) {
      console.error('Kapatma seçimi gösterilemedi:', error);
    } finally {
      closePromptOpen = false;
    }
  });
}
function showWindow() { if (!win) createWindow(); win.show(); win.focus(); }

function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'icon.png')).resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip(`Syzer Router — 127.0.0.1:${PORT}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Aç', click: showWindow },
    { label: 'Geçit adresini kopyala', click: () => clipboard.writeText(`http://127.0.0.1:${PORT}`) },
    { type: 'separator' },
    { label: 'Çık', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', showWindow);
}

const handle = (name, fn) => ipcMain.handle(name, async (_e, ...args) => {
  try { return { ok: true, data: await fn(...args) }; }
  catch (err) { return { ok: false, error: err.message || String(err) }; }
});

function ipc() {
  for (const [name, fn] of Object.entries({ 'updates:state': () => updates.view(), 'updates:access': token => updates.saveToken(token), 'updates:check': () => updates.check() })) {
    ipcMain.handle(name, async (event, ...args) => {
      if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame || event.senderFrame.url !== toUrl('..', 'renderer', 'index.html')) return { ok: false, error: 'Bu işlem yalnız masaüstü ayarlarından kullanılabilir.' };
      try { return { ok: true, data: await fn(...args) }; } catch (error) { return { ok: false, error: error.message }; }
    });
  }
  const m = () => ctx.manager;
  require('./expansion-ipc.cjs')(handle, m, PORT);
  handle('state', async () => {
    const { networkView } = await import(toUrl('..', 'src', 'network.mjs'));
    return { ...m().view(), port: PORT, network: networkView(PORT), webKey: ctx.store.get().webKey };
  });
  handle('conn:share', async id => {
    const { shareConnection } = await import(toUrl('..', 'src', 'network.mjs'));
    return shareConnection(m(), id, PORT);
  });
  handle('provider:add', i => m().addProvider(i));
  handle('provider:remove', id => m().removeProvider(id));
  handle('provider:models', (id, accountIds) => m().fetchModels(id, accountIds));
  handle('geminiWeb:pair', id => m().pairGeminiWeb(id));
  handle('geminiWeb:extension', () => shell.openPath(app.isPackaged ? path.join(process.resourcesPath, 'gemini-web-bridge') : path.join(__dirname, '..', 'browser-extension', 'gemini-web')));
  handle('oauth:start', async (pid, input) => {
    const result = await m().startOAuth(pid, input);
    try { await shell.openExternal(result.authorizationUrl); }
    catch { m().oauth.cancel(result.id); throw new Error('Tarayıcı açılamadı. Tekrar deneyin.'); }
    return { id: result.id, redirectUri: result.redirectUri, manual: result.manual, userCode: result.userCode, verificationUri: result.verificationUri };
  });
  handle('oauth:status', id => m().oauth.status(id));
  handle('oauth:submit', (id, code) => m().oauth.submit(id, code));
  handle('oauth:cancel', id => m().oauth.cancel(id));
  handle('key:add', (pid, i) => m().addKey(pid, i));
  handle('key:update', (id, patch) => m().updateAccount(id, patch));
  handle('key:rotate', (id, key) => m().rotateKey(id, key));
  handle('key:remove', id => m().removeAccount(id));
  handle('key:check', id => m().checkQuota(id));
  handle('keys:checkAll', () => m().checkAll());
  handle('conn:save', i => m().addConnection(i));
  handle('conn:remove', id => m().removeConnection(id));
  handle('conn:applyCli', (id, target) => m().applyCli(id, { target, port: PORT }));
  handle('conn:test', id => m().testConnection(id, { port: PORT }));
  handle('notifications:set', settings => m().setNotificationSettings(settings));
  handle('project:choose', async () => {
    const result = await dialog.showOpenDialog(win, { title: 'Çalışacağınız proje klasörünü seçin', properties: ['openDirectory'] });
    return result.canceled ? null : result.filePaths[0];
  });
  handle('conn:launchCli', async (id, target, projectDir) => {
    const conn = m().view().connections.find(c => c.id === id);
    if (!conn) throw new Error('Bağlantı bulunamadı.');
    target ||= conn.lastCli || conn.cli;
    projectDir ||= conn.lastProjectDir;
    const profile = await m().applyCli(id, { target, port: PORT });
    const { launchCliProfile } = await import(toUrl('..', 'src', 'cli-launch.mjs'));
    const result = await launchCliProfile(profile, projectDir);
    await m().recordLaunch(id, { target, projectDir });
    return result;
  });
  handle('combo:save', i => m().saveCombo(i));
  handle('combo:remove', n => m().removeCombo(n));
  handle('lan:set', v => m().setAllowLan(v));
  handle('clipboard', t => { clipboard.writeText(String(t)); return true; });
  handle('openFolder', async (id, target) => {
    const connection = id && m().view().connections.find(c => c.id === id);
    const validTarget = m().view().cliTargets.some(t => t.id === target);
    if (id && (!connection || !validTarget)) throw new Error('Bağlantı veya uygulama bulunamadı.');
    const d = connection ? path.join(ctx.manager.dir, 'clients', connection.slug, target) : path.join(ctx.manager.dir, 'clients');
    const error = await shell.openPath(d); if (error) throw new Error(error);
    return d;
  });
}

app.whenReady().then(async () => {
  try { await boot(); } catch (e) {
    const { dialog } = require('electron');
    if(e.code==='STORE_CORRUPT'){
      try{const restarted=await require('./startup-recovery.cjs')({app,dialog,shell,dir:process.env.SYZER_DATA_DIR || path.join(app.getPath('userData'),'data')});if(!restarted)app.exit(1);}
      catch{dialog.showErrorBox('Syzer Router · Kurtarma başarısız','Kayıt dosyasına yazılamadı. Bozuk dosya silinmedi. Klasör izinlerini ve diskteki boş alanı kontrol edin.');app.exit(1);}
      return;
    }
    dialog.showErrorBox('Syzer Router başlatılamadı', e.code === 'EADDRINUSE' ? `${PORT} portu kullanımda. SYZER_PORT ortam değişkeniyle değiştirin.` : String(e.message || e));
    app.exit(1); return;
  }
  ipc(); createWindow(); createTray();
  void updates.check({ startup: true });
  if(ctx.store.recoveredFrom)void dialog.showMessageBox(win,{type:'warning',title:'Syzer Router · Kayıt kurtarıldı',message:'Ayarlar son sağlam otomatik kopyadan kurtarıldı.',detail:'Bozuk kayıt dosyası korundu. Son kayıttan sonraki değişiklikleri kontrol edin.',buttons:['Tamam']});
});
let tunnelStopping = false;
app.on('before-quit', event => {
  quitting = true; ctx?.manager.oauth.close();
  if (ctx?.manager.tunnel?.run && !tunnelStopping) {
    event.preventDefault(); tunnelStopping = true;
    ctx.manager.stopTunnel().finally(() => app.quit());
  }
});
app.on('window-all-closed', () => { /* tepside çalışmaya devam eder */ });
