'use strict';
// Electron preload supplies api. The same renderer uses authenticated HTTP in a browser.
if (!window.api) {
  let token = sessionStorage.getItem('syzer-web-key') || '', loginPromise;
  async function login(message = 'Masaüstünde Ayarlar → Web yönetim anahtarı alanından anahtarı kopyalayın.') {
    if (loginPromise) return loginPromise;
    loginPromise = new Promise(resolve => {
      const d = document.querySelector('#dlg'), title = document.createElement('h2'), info = document.createElement('p');
      title.textContent = 'Syzer Router · Web girişi'; info.textContent = message;
      const form = document.createElement('form'), key = document.createElement('input'), button = document.createElement('button');
      key.type = 'password'; key.required = true; key.autocomplete = 'off'; key.placeholder = 'Web yönetim anahtarı'; key.setAttribute('aria-label', 'Web yönetim anahtarı');
      button.textContent = 'Giriş yap'; button.className = 'b p'; button.type = 'submit';
      form.append(key, button); d.replaceChildren(title, info, form);
      const preventCancel = e => e.preventDefault(); d.addEventListener('cancel', preventCancel);
      form.addEventListener('submit', e => { e.preventDefault(); token = key.value.trim(); sessionStorage.setItem('syzer-web-key', token); d.removeEventListener('cancel', preventCancel); d.close(); resolve(); });
      if (!d.open) d.showModal(); key.focus();
    });
    await loginPromise; loginPromise = null;
  }
  async function call(method, ...args) {
    if (!token) await login();
    const r = await fetch('/api/manage', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ method, args }) });
    const result = await r.json();
    if (r.status === 401) { token = ''; sessionStorage.removeItem('syzer-web-key'); await login(result.error.message); return call(method, ...args); }
    if (!r.ok) throw new Error(result.error?.message || 'İşlem başarısız.');
    return result.data;
  }
  async function copy(text) {
    if (window.isSecureContext && navigator.clipboard) return navigator.clipboard.writeText(String(text));
    const input = document.createElement('textarea'); input.value = String(text); (document.querySelector('dialog[open]') || document.body).append(input); input.select();
    const copied = document.execCommand('copy'); input.remove();
    if (!copied) throw new Error('Kopyalanamadı. Alanı seçip elle kopyalayın.');
  }
  const methods = ['pairGeminiWeb', 'state', 'saveDevice', 'removeDevice', 'exportBackup', 'importBackup', 'addProvider', 'removeProvider', 'fetchModels', 'addKey', 'updateKey', 'rotateKey', 'removeKey', 'checkKey', 'checkAll', 'saveConnection', 'removeConnection', 'testConnection', 'shareConnection', 'saveCombo', 'removeCombo', 'setLan', 'setNotifications'];
  window.api = Object.fromEntries(methods.map(name => [name, (...args) => call(name, ...args)]));
  window.api.checkSetup = i => call('checkSetup', i);
  for (const name of ['capacityReport', 'clearMeasurements', 'saveShare', 'renewShare']) window.api[name] = (...args) => call(name, ...args);
  window.api.addKeys = (id, input) => call('addKeys', id, input);
  window.api.updateProvider = (id,input) => call('updateProvider',id,input);
  window.api.startKeyImport = (id, input) => call('startKeyImport', id, input);
  window.api.keyImportStatus = id => call('keyImportStatus', id);
  window.api.cancelKeyImport = id => call('cancelKeyImport', id);
  const desktopOnly = async () => { throw new Error('Bu işlem Syzer Router masaüstü uygulamasından yapılmalıdır. Tarayıcıdan modelleri Sohbet düğmesiyle kullanabilirsiniz.'); };
  window.api.startTunnel = desktopOnly; window.api.stopTunnel = desktopOnly;
  Object.assign(window.api, { browser: true, copy, startOAuth: desktopOnly, oauthStatus: desktopOnly, submitOAuth: desktopOnly, cancelOAuth: desktopOnly, chooseProject: desktopOnly, launchCli: desktopOnly, applyCli: desktopOnly, openFolder: desktopOnly });
  const logout = document.createElement('button'); logout.className = 'text-button'; logout.textContent = 'Web oturumunu kapat';
  logout.onclick = () => { sessionStorage.removeItem('syzer-web-key'); location.reload(); };
  document.querySelector('.sidebar-foot').append(logout);
}
