const fs = require('node:fs/promises');
const path = require('node:path');

// No repository credentials are shipped with the app or returned to the renderer.
module.exports = function createUpdates({ app, dialog, safeStorage, getWindow, platform = process.platform, loadUpdater = () => require('electron-updater').autoUpdater }) {
  const file = path.join(app.getPath('userData'), 'update-access.bin');
  let started = false, busy = false;
  let status = 'Güncelleme kontrolü bekleniyor.';
  const show = options => {
    const win = getWindow();
    return win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options);
  };
  async function readToken() {
    try { return (await safeStorage.decryptStringAsync(await fs.readFile(file))).result; }
    catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
  }
  async function view() {
    let authorized = false;
    try { authorized = Boolean(await readToken()); } catch { status = 'Güncelleme erişimi okunamadı. Anahtarı yeniden kaydedin.'; }
    return { version: app.getVersion(), packaged: app.isPackaged && platform === 'win32', authorized, status, busy };
  }
  async function saveToken(value) {
    if (busy) throw new Error('Güncelleme işlemi sürerken erişim değiştirilemez.');
    if (typeof value !== 'string' || value.length > 1024 || /[\r\n]/.test(value)) throw new Error('Geçerli bir GitHub erişim anahtarı girin.');
    const token = value.trim();
    if (!token) { await fs.rm(file, { force: true }); status = 'Güncelleme erişimi kaldırıldı.'; return view(); }
    if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error('Windows kimlik bilgisi şifrelemesi kullanılamıyor.');
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temporary = file + '.tmp';
    await fs.writeFile(temporary, await safeStorage.encryptStringAsync(token), { mode: 0o600 });
    await fs.rename(temporary, file);
    status = 'Erişim kaydedildi. Şimdi kontrol edebilir veya uygulamayı yeniden açabilirsiniz.';
    return view();
  }
  async function check({ startup = false } = {}) {
    if (startup && started) return view();
    if (startup) started = true;
    if (busy) return view();
    if (!app.isPackaged || platform !== 'win32') { status = 'Otomatik güncelleme Windows kurulum sürümünde çalışır.'; return view(); }
    busy = true;
    let updater, onError;
    let downloading = false;
    try {
      const { updateRepository } = require('../package.json');
      updater = loadUpdater();
      updater.logger = null; // Avoid leaking authenticated URLs or headers into logs.
      updater.autoDownload = false;
      updater.autoInstallOnAppQuit = false;
      updater.allowPrerelease = false;
      updater.allowDowngrade = false;
      onError = () => {}; // check/download promises handle failures with credential-free messages.
      updater.on('error', onError);
      status = 'GitHub üzerinde yeni sürüm kontrol ediliyor…';
      // Anonymous first: the same installed build keeps working when the repo becomes public,
      // including when an old private-access token has expired or cannot be decrypted.
      const feed = { provider: 'github', owner: updateRepository.owner, repo: updateRepository.repo };
      updater.setFeedURL({ ...feed, private: false });
      let result;
      try { result = await updater.checkForUpdates(); }
      catch {
        const token = await readToken();
        if (!token) { status = 'GitHub sürümlerine erişilemedi. Bağlantınızı kontrol edin; depo özel erişimdeyse Ayarlar’dan GitHub erişim anahtarı ekleyin.'; return; }
        updater.setFeedURL({ ...feed, private: true, token });
        result = await updater.checkForUpdates();
      }
      if (!result?.isUpdateAvailable) { status = 'Uygulama güncel.'; return; }
      status = `Yeni sürüm: ${result.updateInfo.version}`;
      const { response } = await show({ type: 'info', title: 'Syzer Router · Güncelleme', message: `${result.updateInfo.version} sürümü hazır.`, detail: 'Güncelleme indirilirken uygulamayı kullanmaya devam edebilirsiniz.', buttons: ['İndir', 'Daha sonra'], defaultId: 0, cancelId: 1, noLink: true });
      if (response !== 0) return;
      downloading = true;
      status = 'Güncelleme indiriliyor…';
      await updater.downloadUpdate();
      status = 'Güncelleme indirildi. Kurulum için yeniden başlatma bekleniyor.';
      const install = await show({ type: 'question', title: 'Syzer Router · Kurulum', message: 'Güncellemeyi kurmak için yeniden başlatılsın mı?', detail: 'Geçit kısa süreliğine kapanacak; devam eden model istekleri kesilebilir. Hesaplarınız ve ayarlarınız korunur.', buttons: ['Yeniden başlat ve kur', 'Daha sonra'], defaultId: 1, cancelId: 1, noLink: true });
      if (install.response === 0) updater.quitAndInstall(false, true);
    } catch {
      status = 'Güncelleme tamamlanamadı. İnternet bağlantısını, depo erişimini ve GitHub anahtarının süresini kontrol edin.';
      if (downloading) await show({ type: 'warning', title: 'Syzer Router · Güncelleme', message: status, buttons: ['Tamam'] });
    } finally {
      if (updater && onError) updater.removeListener('error', onError);
      busy = false;
    }
    return view();
  }
  return { view, saveToken, check: async options => { await check(options); return view(); } };
};
