const { contextBridge, ipcRenderer } = require('electron');
const call = (name, ...args) => ipcRenderer.invoke(name, ...args).then(r => { if (!r.ok) throw new Error(r.error); return r.data; }).catch(error => {
  if (error.message?.includes('No handler registered')) throw new Error('Programın arka planı eski sürümle çalışıyor. Sistem tepsisindeki Syzer Router simgesinden Çık seçin ve Baslat.cmd ile yeniden açın. Pencereyi kapatmak programı sonlandırmaz.');
  throw error;
});
contextBridge.exposeInMainWorld('api', {
  capacityReport: filters => call('capacity:report', filters), clearMeasurements: () => call('capacity:clear'),
  saveShare: input => call('share:save', input), renewShare: id => call('share:renew', id),
  startTunnel: input => call('tunnel:start', input), stopTunnel: () => call('tunnel:stop'),
  pairGeminiWeb: id => call('geminiWeb:pair', id), openGeminiWebExtension: () => call('geminiWeb:extension'),
  updateState: () => call('updates:state'), saveUpdateAccess: token => call('updates:access', token), checkUpdates: () => call('updates:check'),
  updateProvider: (id,input) => call('provider:settings',id,input),
  addKeys: (id, input) => call('keys:addBulk', id, input),
  startKeyImport: (id, input) => call('keys:validateBulk', id, input),
  keyImportStatus: id => call('keys:bulkStatus', id),
  cancelKeyImport: id => call('keys:cancelBulk', id),
  checkSetup: i => call('setup:check', i),
  saveDevice: i => call('device:save', i), removeDevice: id => call('device:remove', id),
  exportBackup: p => call('backup:export', p), importBackup: (text,p) => call('backup:import', text,p),
  shareConnection: id => call('conn:share', id),
  state: () => call('state'),
  startOAuth: (pid, input) => call('oauth:start', pid, input), oauthStatus: id => call('oauth:status', id), submitOAuth: (id, code) => call('oauth:submit', id, code), cancelOAuth: id => call('oauth:cancel', id),
  addProvider: i => call('provider:add', i), removeProvider: id => call('provider:remove', id), fetchModels: (...args) => call('provider:models', ...args),
  addKey: (pid, i) => call('key:add', pid, i), updateKey: (id, p) => call('key:update', id, p), rotateKey: (id, k) => call('key:rotate', id, k),
  removeKey: id => call('key:remove', id), checkKey: id => call('key:check', id), checkAll: () => call('keys:checkAll'),
  saveConnection: i => call('conn:save', i), removeConnection: id => call('conn:remove', id), applyCli: (id, t) => call('conn:applyCli', id, t),
  chooseProject: () => call('project:choose'), launchCli: (id, t, dir) => call('conn:launchCli', id, t, dir),
  testConnection: id => call('conn:test', id), setNotifications: settings => call('notifications:set', settings),
  saveCombo: i => call('combo:save', i), removeCombo: n => call('combo:remove', n),
  setLan: v => call('lan:set', v), copy: t => call('clipboard', t), openFolder: (id, target) => call('openFolder', id, target),
});
