import { readFile } from 'node:fs/promises';
import { timingSafeEqual } from 'node:crypto';
import { RouterError } from './util.mjs';
import { networkView, shareConnection } from './network.mjs';

const assets = new Map([
  ['/', ['index.html', 'text/html']], ['/app.js', ['app.js', 'text/javascript']],
  ['/bridge.js', ['bridge.js', 'text/javascript']], ['/style.css', ['style.css', 'text/css']],
  ['/chat.js', ['chat.js', 'text/javascript']], ['/chat.css', ['chat.css', 'text/css']],
  ['/insights-sharing.js', ['insights-sharing.js', 'text/javascript']],
  ['/workspace.js', ['workspace.js', 'text/javascript']], ['/design.css', ['design.css', 'text/css']],
]);
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const json = (res, value) => { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)); };

export function webHandler({ manager, store }, getPort, publicOnly = false) {
  return async (req, res, url) => {
    const path = url.pathname;
    if (publicOnly && !/^\/chat\/[a-zA-Z0-9_-]+$/.test(path) && !['/chat.js', '/chat.css'].includes(path)) return false;
    if (path === '/api/manage') {
      if (req.method !== 'POST') throw new RouterError(405, 'Yalnız POST.');
      if (!same((req.headers.authorization || '').replace(/^Bearer\s+/i, ''), store.get().webKey)) throw new RouterError(401, 'Web yönetim anahtarı geçersiz. Masaüstünde Ayarlar bölümünden kopyalayın.');
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw new RouterError(415, 'JSON gerekli.');
      let size = 0; const chunks = [];
      for await (const chunk of req) { size += chunk.length; if (size > 8 * 1024 * 1024) throw new RouterError(413, 'İstek çok büyük.'); chunks.push(chunk); }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch { throw new RouterError(400, 'Geçersiz JSON.'); }
      if (!body || !Array.isArray(body.args) || body.args.length > 4) throw new RouterError(400, 'Geçersiz işlem.');
      const port = getPort(), m = manager;
      const actions = {
        capacityReport: filters => m.capacityReport(filters), clearMeasurements: () => m.clearMeasurements(),
        saveShare: input => m.saveShare(input), renewShare: id => m.renewShare(id),
        pairGeminiWeb: id => m.pairGeminiWeb(id),
        updateProvider: (id,input) => m.updateProvider(id,input),
        addKeys: (id, input) => m.addKeys(id, input),
        startKeyImport: (id, input) => m.startKeyImport(id, input),
        keyImportStatus: id => m.keyImportStatus(id),
        cancelKeyImport: id => m.cancelKeyImport(id),
        checkSetup: input => m.checkSetup(input, port),
        saveDevice: i => m.saveDevice(i), removeDevice: id => m.removeDevice(id), exportBackup: p => m.exportBackup(p), importBackup: (text, p) => m.importBackup(text, p),
        state: () => ({ ...m.view(), port, network: networkView(port), webKey: store.get().webKey }),
        addProvider: i => m.addProvider(i), removeProvider: id => m.removeProvider(id),
        fetchModels: async (id, accountIds) => {
          try { return await m.fetchModels(id, accountIds); }
          catch (e) {
            // The browser treats a 401 as an expired web management session.
            if (e.status === 401 && accountIds !== undefined) throw new RouterError(502, e.message);
            throw e;
          }
        },
        addKey: (id, i) => m.addKey(id, i), updateKey: (id, p) => m.updateAccount(id, p), rotateKey: (id, k) => m.rotateKey(id, k),
        removeKey: id => m.removeAccount(id), checkKey: id => m.checkQuota(id), checkAll: () => m.checkAll(),
        saveConnection: i => m.addConnection(i), removeConnection: id => m.removeConnection(id), testConnection: id => m.testConnection(id, { port }),
        shareConnection: id => shareConnection(m, id, port),
        saveCombo: i => m.saveCombo(i), removeCombo: n => m.removeCombo(n), setLan: v => m.setAllowLan(v === true),
        setNotifications: s => m.setNotificationSettings(s),
      };
      if (!Object.hasOwn(actions, body.method)) throw new RouterError(400, 'Bu işlem masaüstü uygulamasından yapılmalıdır.');
      json(res, { data: await actions[body.method](...body.args) }); return true;
    }
    const asset = /^\/chat\/[a-zA-Z0-9_-]+$/.test(path) ? ['chat.html', 'text/html'] : assets.get(path);
    if (!asset) return false;
    if (!['GET', 'HEAD'].includes(req.method)) throw new RouterError(405, 'Yalnız GET veya HEAD.');
    const data = await readFile(new URL(`../renderer/${asset[0]}`, import.meta.url));
    res.writeHead(200, {
      'content-type': `${asset[1]}; charset=utf-8`, 'cache-control': 'no-store',
      'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    });
    res.end(req.method === 'HEAD' ? undefined : data); return true;
  };
}
