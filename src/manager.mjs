// Yönetim mantığı: provider/hesap/bağlantı/combo CRUD + CLI profil üretimi.
// Hem Electron IPC hem de testler bunu çağırır. Hiçbir gizli değer dışarı döndürülmez.
import { join, isAbsolute } from 'node:path';
import { mkdir, writeFile, copyFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { Store, newId } from './storage.mjs';
import { adapters, templates } from './adapters/index.mjs';
import { RouterError } from './util.mjs';
import { buildCliProfile, CLI_TARGETS } from './cli-profiles.mjs';
import { OAuth, oauthConfig } from './oauth.mjs';
import { Gateway } from './gateway.mjs';
import { activity, notificationDefaults, remainingQuota } from './activity.mjs';
import { DeviceAccess } from './devices.mjs';
import { exportBackup, importBackup } from './backup.mjs';
import { networkView } from './network.mjs';
import { importKeys, keyFingerprint, MAX_BULK_KEYS, BulkKeyImports } from './key-import.mjs';
import { validateApiKey } from './api-key-validation.mjs';
import { providerOptions } from './provider-options.mjs';
import { randomBytes } from 'node:crypto';
import { GeminiWebBridge } from './gemini-web-bridge.mjs';
import { openMeasurementHistory, accountPlan, planValue } from './measurement-history.mjs';
import { TunnelController } from './tunnels.mjs';

const slugify = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || newId();

export class Manager {
  constructor({ store, pool, dir, fetch = globalThis.fetch }) {
    this.store = store; this.pool = pool; this.dir = dir; this.fetch = fetch;
    this.keyImports = new BulkKeyImports(this);
    this.oauth = new OAuth({ store, fetch, now: pool.now, saveAccount: (pid, input) => this.saveOAuthAccount(pid, input) });
    pool.oauth = this.oauth;
    pool.devices ||= new DeviceAccess({ store, now: pool.now });
  }

  // ---- genel görünüm (gizli alanlar olmadan)
  view() {
    const d = this.store.get();
    const accountsByProvider = {};
    for (const a of Object.values(d.accounts)) (accountsByProvider[a.providerId] ||= []).push(this.accountView(a));
    return {
      capabilities: { workspaceProjects: true, capacityInsights: !!this.pool.history, publicSharing: true, orderedAccountPools: true, routerExperience: true, usageInsights: true, gatewayExpansion: true, bulkKeys: true, bulkKeyValidation: true, savedKeyValidation: true },
      measurementHistory: this.pool.history?.status(),
      tunnel: this.tunnel?.view() || { status: 'stopped' },
      limits: { bulkKeys: MAX_BULK_KEYS },
      backupProtection:this.store.protectionStatus?.() || null,
      gatewayKey: d.gatewayKey,
      devices: this.pool.devices.view(),
      requests: this.pool.devices.runtimeView(),
      templates,
      cliTargets: CLI_TARGETS,
      providers: d.providers.map(p => ({ ...p, accounts: (accountsByProvider[p.id] || []).sort((x, y) => (y.priority || 0) - (x.priority || 0) || x.createdAt - y.createdAt) })),
      connections: d.connections.map(c => this.connectionView(c)),
      combos: d.combos,
      allowLan: !!d.allowLan,
      notificationSettings: { ...notificationDefaults, ...d.notificationSettings },
      analytics: { ...(d.analytics || { startedAt: null, daily: [] }), timeZone: 'Europe/Istanbul', retentionDays: 90, daily: (d.analytics?.daily || []).map(r => ({ ...r, connectionName: d.connections.find(c => c.id === r.connectionId)?.name || 'Silinmiş bağlantı', providerName: d.providers.find(p => p.id === r.providerId)?.name || r.providerId || 'Yönlendirme öncesi', accountLabel: d.accounts[r.accountId]?.label || (r.accountId ? 'Silinmiş hesap' : 'Hesap seçilmedi') })) },
      diagnostics: (d.diagnostics || []).slice().reverse().map(r => ({ ...r, connectionName: d.connections.find(c => c.id === r.connectionId)?.name || 'Silinmiş bağlantı', providerName: d.providers.find(p => p.id === r.providerId)?.name || r.providerId || 'Yerel geçit', accountLabel: d.accounts[r.accountId]?.label || null })),
      activity: (d.activity || []).slice().reverse().map(e => ({ ...e, connectionName: d.connections.find(c => c.id === e.connectionId)?.name || 'Silinmiş bağlantı', accountLabel: d.accounts[e.accountId]?.label || 'Silinmiş hesap', providerName: d.providers.find(p => p.id === e.providerId)?.name || e.providerId, previousAccountLabel: d.accounts[e.previousAccountId]?.label || null, previousProviderName: d.providers.find(p => p.id === e.previousProviderId)?.name || null })),
    };
  }

  connectionView(c) {
    const d = this.store.get(), now = this.pool.now();
    const last = d.routing[c.id];
    let candidates = [];
    try {
      const targets = new Gateway({ store: this.store }).resolveTargets(c, c.defaultModel || Object.keys(c.models || {})[0]);
      candidates = targets.flatMap(({ provider, model }) => this.pool.accountOrder(c, provider.id).map(id => ({ account: d.accounts[id], provider, model })).filter(x => x.account?.enabled !== false));
    } catch { /* Invalid routing is surfaced by the connection test. */ }
    const available = x=>this.pool.blocked(x.account.id,now,x.model)==null;
    const next = candidates.find(available);
    const lastAccount = last && d.accounts[last.accountId];
    const lastQuota=lastAccount?this.accountView(lastAccount).quota:null;
    return { ...c, runtime: {
      ...(last ? { ...last, accountLabel: lastAccount?.label || 'Silinmiş hesap', providerName: d.providers.find(p => p.id === last.providerId)?.name || last.providerId, quota: lastQuota, remaining: remainingQuota(lastQuota, now), blocked: lastAccount && this.pool.blocked(lastAccount.id,now,last.model) != null } : {}),
      ready: !!next, eligibleCount: candidates.filter(available).length,
      next: next ? { accountId: next.account.id, accountLabel: next.account.label, providerName: next.provider.name, model: next.model, quota: this.accountView(next.account).quota } : null,
      cooldowns: candidates.filter(x => !available(x)).map(x => ({ accountId: x.account.id, label: x.account.label, until: Number.isFinite(this.pool.blocked(x.account.id,now,x.model))?this.pool.blocked(x.account.id,now,x.model):null, reason: x.account.apiKeyVerification?.status==='invalid'?'auth':d.usage[x.account.id]?.reason || d.usage[x.account.id]?.modelBlocks?.[x.model]?.reason || 'disabled' })),
    } };
  }

  accountView(a) {
    const u = this.store.get().usage[a.id];
    const now = Date.now();
    const provider=this.store.get().providers.find(p=>p.id===a.providerId);
    const quota=provider?.balance==='openrouter' && a.quota?.balance && a.quota.source!=='openrouter' ? {...a.quota,balance:null,keyLimit:a.quota.balance,note:'Önceki anahtar limiti verisi; hesap bakiyesi doğrulanmadı.'} : a.quota;
    return { id: a.id, providerId: a.providerId, label: a.label, enabled: a.enabled !== false, priority: a.priority || 0,
      createdAt: a.createdAt, lastUsed: a.lastUsed, stats: a.stats || { requests: 0, input: 0, output: 0 },
      ...accountPlan(a), manualPlan: a.manualPlan || '',
      quota: quota || null, webBridge: provider?.type === 'gemini-web' ? this.pool.webBridge?.view(a.id) : undefined, modelVerification:a.modelVerification || null, apiKeyVerification: a.apiKeyVerification || null, hint: a.hint || '', authType: a.authType || 'apikey', expiresAt: a.expiresAt, projectId: a.projectId, region: a.region,
      blocked: u && u.until > now ? { until: u.until, reason: u.reason } : null };
  }

  // ---- providers
  capacityReport(filters) { return this.pool.history.report(filters); }
  startTunnel(input) { return this.tunnel.start(input); }
  stopTunnel() { return this.tunnel.stop(); }
  async saveShare(input) {
    if (!input?.share) throw new RouterError(400, 'Paylaşım ayarları gerekli.');
    return this.pool.devices.save(input);
  }
  renewShare(id) { return this.pool.devices.renew(id); }
  async clearMeasurements() {
    if (this.pool.completing || this.pool.devices.runtimeView().active.length) throw new RouterError(409, 'Ölçümleri silmeden önce aktif isteklerin bitmesini bekleyin.');
    if (this.pool.history.unavailable) {
      for (const suffix of ['', '-wal', '-shm']) await rm(join(this.dir, 'measurements.sqlite' + suffix), { force: true });
      this.pool.history = openMeasurementHistory(this.dir);
      if (this.pool.history.unavailable) throw new RouterError(500, 'Ölçüm arşivi oluşturulamadı. Klasör izinlerini kontrol edin.');
    } else this.pool.history.clear();
    await this.store.update(d => ({ ...d, analytics: { startedAt: null, timeZone: 'Europe/Istanbul', daily: [] }, requestHistory: [] }));
  }
  saveDevice(input) { return this.pool.devices.save(input); }
  removeDevice(id) { return this.pool.devices.remove(id); }
  exportBackup(password) { return exportBackup(this.store, password); }
  importBackup(text, password) { return importBackup(this, text, password); }
  async checkSetup({ connectionId, origin, apiKey, protocol = 'openai' }, port) {
    const conn = this.store.get().connections.find(c => c.id === connectionId);
    const network = networkView(port);
    if (!conn || ![network.localUrl, ...network.urls].includes(origin) || !['openai','anthropic','gemini'].includes(protocol)) throw new RouterError(400, 'Geçersiz bağlantı veya ağ adresi.');
    const profile = buildCliProfile(`gateway-${protocol}`, { slug: conn.slug, baseUrl: `${origin}/c/${conn.slug}/v1`, key: apiKey, model: conn.defaultModel || Object.keys(conn.models || {})[0] }).gateway;
    const steps = [], signal = AbortSignal.timeout(25000);
    try {
      const headers = protocol === 'gemini' ? { 'x-goog-api-key': apiKey } : { authorization: `Bearer ${apiKey}` };
      const models = await this.fetch(profile.modelsUrl, { headers, signal });
      steps.push({ label:'Ağ ve adres', ok: ![403,404].includes(models.status), detail: models.status === 403 ? 'LAN erişimini ve seçilen ağ adresini kontrol edin.' : 'Gateway yanıt verdi.' });
      if (!models.ok) { steps.push({ label:'API anahtarı', ok:false, detail: models.status === 401 ? 'Bu bağlantının veya izinli cihazın API anahtarını kullanın. Web yönetim anahtarı geçerli değildir.' : `HTTP ${models.status}. Adresi ve erişim iznini kontrol edin.` }); return {ok:false,steps}; }
      await models.arrayBuffer(); steps.push({label:'API anahtarı',ok:true,detail:'Anahtar ve bağlantı izni doğrulandı.'});
      const request = profile.requests[0];
      const input = protocol === 'gemini'
        ? { ...request.body, generationConfig: { maxOutputTokens: 256 } }
        : { ...request.body, max_tokens: 16 };
      const response = await this.fetch(request.url, {method:'POST',headers:request.headers,body:JSON.stringify(input),signal});
      const body = await response.json();
      const ok = response.ok && !!(body.choices?.length || body.content?.length || body.candidates?.length);
      steps.push({label:'Model ve protokol',ok,detail:ok ? 'Küçük bir gerçek model isteği tamamlandı.' : `HTTP ${response.status}. Model erişimi, hesap kotası veya cihaz sınırını kontrol edin.`});
    } catch { steps.push({label:'Bağlantı',ok:false,detail:signal.aborted ? 'Yanıt süresi aşıldı.' : 'Adrese erişilemiyor. Ağ, port ve programın açık olduğunu kontrol edin.'}); }
    return {ok:steps.every(s=>s.ok),steps};
  }
  async addProvider(input) {
    const tpl = templates.find(t => t.id === input.template);
    const base = tpl || {};
    const type = input.type || base.type;
    if (!adapters[type]) throw new RouterError(400, 'Geçersiz sağlayıcı türü.');
    const baseUrl = (input.baseUrl || base.baseUrl || '').trim();
    if (!baseUrl) throw new RouterError(400, 'Base URL gerekli.');
    let id = input.id || (tpl && !tpl.id.startsWith('custom') ? tpl.id : slugify(input.name || base.name || type));
    const automaticCustomId = !input.id && (!tpl || tpl.id.startsWith('custom')) && !input.overwrite;
    const oauth = base.oauthMode ? oauthConfig(input.oauth, { codex: base.oauthMode === 'chatgpt', mode: base.oauthMode }) : undefined;
    if (oauth && new URL(baseUrl).protocol !== 'https:') throw new RouterError(400, 'OAuth API adresi HTTPS olmalı.');
    if (oauth && oauth.mode !== 'pkce' && baseUrl.replace(/\/+$/, '') !== base.baseUrl) throw new RouterError(400, 'Hazır OAuth sağlayıcısının API adresi değiştirilemez.');
    const provider = { id, name: input.name || base.name || id, type, baseUrl: baseUrl.replace(/\/+$/, ''), oauth,
      headers: input.headers || {}, balance: input.balance ?? base.balance, supportsReasoningEffort: input.supportsReasoningEffort, ...providerOptions(input,baseUrl) };
    await this.store.update(d => {
      if (automaticCustomId) {
        const stem = id;
        for (let n = 2; d.providers.some(p => p.id === id); n++) {
          const suffix = `-${n}`; id = stem.slice(0, 40 - suffix.length) + suffix;
        }
      }
      if (d.providers.some(p => p.id === id) && !input.overwrite) throw new RouterError(409, 'Bu kimlikte sağlayıcı zaten var.');
      return { ...d, providers: [...d.providers.filter(p => p.id !== id), { ...provider, id }] };
    });
    return id;
  }

  async removeProvider(id) {
    this.oauth.cancelProvider(id);
    for (const account of Object.values(this.store.get().accounts)) if (account.providerId === id) this.pool.webBridge?.revoke(account.id);
    await this.store.update(d => {
      const accounts = { ...d.accounts };
      for (const a of Object.values(d.accounts)) if (a.providerId === id) delete accounts[a.id];
      return { ...d, providers: d.providers.filter(p => p.id !== id), accounts };
    });
  }

  async updateProvider(id,input) {
    await this.store.update(d=>{
      const provider=d.providers.find(p=>p.id===id);if(!provider)throw new RouterError(404,'Sağlayıcı bulunamadı.');
      const before=JSON.stringify(provider.quotaQuery);Object.assign(provider,providerOptions(input,provider.baseUrl));
      if(before!==JSON.stringify(provider.quotaQuery))for(const account of Object.values(d.accounts).filter(a=>a.providerId===id)) account.quota=null;
      return d;
    });
    return id;
  }

  // ---- hesaplar / API anahtarları
  async pairGeminiWeb(providerId) {
    if (!this.store.get().providers.some(p => p.id === providerId && p.type === 'gemini-web')) throw new RouterError(400, 'Gemini Web sağlayıcısı seçin.');
    const token = 'syz_bridge_' + randomBytes(32).toString('hex');
    const accountId = await this.addKey(providerId, { apiKey: token, label: 'Gemini Web tarayıcı oturumu' });
    return { accountId, token };
  }
  addKeys(providerId, input) { return importKeys(this, providerId, input); }
  startKeyImport(providerId, input) { return this.keyImports.start(providerId, input); }
  keyImportStatus(id) { return this.keyImports.status(id); }
  cancelKeyImport(id) { return this.keyImports.cancel(id); }
  async addKey(providerId, { label, apiKey, priority = 0, hint = '' }) {
    const d = this.store.get();
    const provider = d.providers.find(p => p.id === providerId);
    if (!provider) throw new RouterError(404, 'Sağlayıcı bulunamadı.');
    if (provider.oauth) throw new RouterError(400, 'Bu sağlayıcıya OAuth ile giriş yapın.');
    apiKey = validateApiKey(provider, apiKey);
    if (provider.type === 'gemini-web' && !/^syz_bridge_[a-f0-9]{64}$/.test(apiKey)) throw new RouterError(400, 'Gemini Web için Tarayıcıyı eşleştir düğmesini kullanın.');
    const verification = await this.keyImports.verifyForSave(provider, apiKey);
    const id = newId('acc_');
    const secret = await this.store.encryptSecret({ apiKey: apiKey.trim() });
    const count = Object.values(d.accounts).filter(a => a.providerId === providerId).length;
    const account = { id, providerId, label: label || `${provider.name} #${count + 1}`, enabled: true, priority, hint, secret, ...(verification ? { apiKeyVerification: verification } : {}), keyFingerprint: keyFingerprint(apiKey.trim()), createdAt: Date.now() };
    await this.store.update(dd => ({ ...dd, accounts: { ...dd.accounts, [id]: account } }));
    this.pool.refreshQuota(id).catch(() => {});
    return id;
  }

  async updateAccount(id, patch) {
    await this.store.update(d => {
      if (!d.accounts[id]) throw new RouterError(404, 'Hesap bulunamadı.');
      const allow = ['label', 'enabled', 'priority', 'hint', 'manualPlan'];
      if ('manualPlan' in patch && patch.manualPlan !== '' && planValue(patch.manualPlan) === 'unknown') throw new RouterError(400, 'Geçersiz hesap türü.');
      const next = { ...d.accounts[id] };
      for (const k of allow) if (k in patch) next[k] = patch[k];
      return { ...d, accounts: { ...d.accounts, [id]: next } };
    });
    if (patch.enabled === false) this.pool.webBridge?.revoke(id);
  }

  async rotateKey(id, apiKey) {
    const data = this.store.get(), account = data.accounts[id];
    if (!account) throw new RouterError(404, 'Hesap bulunamadı.');
    if (account.authType === 'oauth') throw new RouterError(400, 'OAuth hesabına yeniden giriş yapın.');
    const provider = data.providers.find(p => p.id === account.providerId);
    if (!provider) throw new RouterError(404, 'Sağlayıcı bulunamadı.');
    apiKey = validateApiKey(provider, apiKey);
    const verification = await this.keyImports.verifyForSave(provider, apiKey);
    const secret = await this.store.encryptSecret({ apiKey: apiKey.trim() });
    await this.store.update(d => { if (!d.accounts[id]) throw new RouterError(404, 'Hesap bulunamadı.'); const usage={...d.usage};delete usage[id];return { ...d,usage,accounts: { ...d.accounts, [id]: { ...d.accounts[id], secret, keyFingerprint: keyFingerprint(apiKey.trim()), apiKeyVerification:verification,modelVerification:null, quota:null } } }; });
    this.pool._decrypted.delete(id);
    return this.pool.refreshQuota(id);
  }

  async removeAccount(id) {
    this.pool.webBridge?.revoke(id);
    await this.store.update(d => { const a = { ...d.accounts }, u = { ...d.usage }; delete a[id]; delete u[id]; return { ...d, accounts: a, usage: u }; });
    this.pool._decrypted.delete(id);
  }

  async checkQuota(id) { return this.pool.refreshQuota(id); }
  async startOAuth(providerId, input = {}) {
    const provider = this.store.get().providers.find(p => p.id === providerId);
    if (!provider) throw new RouterError(404, 'Sağlayıcı bulunamadı.');
    return this.oauth.start(provider, input);
  }

  async saveOAuthAccount(providerId, { secret, label, accountId, isActive = () => true }) {
    const id = accountId || newId('acc_');
    const encrypted = await this.store.encryptSecret(secret);
    await this.store.update(d => {
      if (!isActive()) throw new RouterError(400, 'OAuth girişi iptal edildi veya süresi doldu.');
      const provider = d.providers.find(p => p.id === providerId);
      if (!provider?.oauth || (accountId && !d.accounts[id])) throw new RouterError(404, 'Sağlayıcı veya hesap artık mevcut değil.');
      const count = Object.values(d.accounts).filter(a => a.providerId === providerId).length;
      const account = { ...(d.accounts[id] || { id, providerId, enabled: true, priority: 0, createdAt: Date.now() }),
        label: label || d.accounts[id]?.label || `${provider.name} #${count + 1}`, authType: 'oauth', secret: encrypted,modelVerification:null, expiresAt: secret.expiresAt, projectId: secret.projectId, region: secret.region };
      const usage = { ...d.usage }; delete usage[id];
      return { ...d, accounts: { ...d.accounts, [id]: account }, usage };
    });
    this.pool._decrypted.delete(id);
    return id;
  }
  async checkAll({ enabledOnly = false } = {}) { const out = {}; for (const a of Object.values(this.store.get().accounts)) { if (enabledOnly && a.enabled === false) continue; out[a.id] = await this.pool.refreshQuota(a.id); } return out; }

  async fetchModels(providerId, accountIds) {
    const d = this.store.get();
    const provider = d.providers.find(p => p.id === providerId);
    const adapter = adapters[provider?.type];
    if (!adapter?.models) return [];
    const query = async account => {
      const secret = await this.pool.secretOf(account.id);
      return adapter.models({ ...account, secret }, { provider, fetch: this.fetch });
    };
    if (accountIds !== undefined) {
      if (!Array.isArray(accountIds) || !accountIds.length || accountIds.some(id => typeof id !== 'string' ||
        !Object.hasOwn(d.accounts, id) || d.accounts[id].providerId !== providerId || d.accounts[id].enabled === false)) {
        throw new RouterError(400, 'Bu sağlayıcıdan etkin hesaplar seçin.');
      }
      const results = await Promise.allSettled([...new Set(accountIds)].map(id => query(d.accounts[id])));
      if (results.every(result => result.status === 'rejected')) throw results[0].reason;
      return [...new Set(results.flatMap(result => result.status === 'fulfilled' ? result.value : []))];
    }
    const account = Object.values(d.accounts).find(a => a.providerId === providerId && a.enabled !== false);
    if (!account) throw new RouterError(400, provider.oauth ? 'Önce OAuth ile giriş yapın.' : 'Önce bir API anahtarı ekleyin.');
    const models = await query(account);
    await this.store.update(dd => ({ ...dd, providers: dd.providers.map(p => p.id === providerId ? { ...p, catalog: models } : p) }));
    return models;
  }

  // ---- bağlantılar (endpoint)
  async addConnection(input) {
    const existing = this.store.get().connections.find(c => c.id === input.id);
    const id = existing ? input.id : newId('conn_');
    const slug = slugify(input.slug || input.name);
    let accountIds = existing?.accountIds ?? (existing?.pinnedAccountId ? [existing.pinnedAccountId] : null);
    if (Object.hasOwn(input, 'pinnedAccountId')) accountIds = input.pinnedAccountId ? [input.pinnedAccountId] : null;
    if (Object.hasOwn(input, 'accountIds')) accountIds = input.accountIds;
    if (accountIds !== null && (!Array.isArray(accountIds) || !accountIds.length || accountIds.some(id => typeof id !== 'string') || new Set(accountIds).size !== accountIds.length)) throw new RouterError(400, 'En az bir hesap seçin; hesaplar tekrarlanmamalı.');
    if (accountIds?.some(id => !this.store.get().accounts[id])) throw new RouterError(400, 'Seçilen hesaplardan biri artık mevcut değil. Hesap seçimini güncelleyin.');
    const { runtime: _runtime, ...saved } = existing || {};
    const routingStrategy = input.routingStrategy ?? existing?.routingStrategy ?? 'ordered';
    if (!['ordered', 'balanced', 'fastest', 'quota'].includes(routingStrategy)) throw new RouterError(400, 'Geçersiz yönlendirme seçeneği.');
    const conn = { ...saved, id, slug, name: input.name || slug, defaultModel: input.defaultModel || '', models: input.models || {},
      accountIds, routingStrategy, pinnedAccountId: accountIds?.length === 1 ? accountIds[0] : null, apiKey: input.apiKey || null, cli: input.cli || null };
    if (Object.hasOwn(input, 'projectDir')) {
      if (typeof input.projectDir !== 'string' || input.projectDir.length > 4096 || /[\x00-\x1f]/.test(input.projectDir) || input.projectDir && !isAbsolute(input.projectDir)) throw new RouterError(400, 'Proje klasörü tam bir dosya yolu olmalı.');
      if (input.projectDir) conn.lastProjectDir = input.projectDir;
      else delete conn.lastProjectDir;
    }
    if (existing && conn.cli !== existing.cli) delete conn.lastCli;
    await this.store.update(d => {
      if (d.connections.some(c => c.slug === slug && c.id !== id)) throw new RouterError(409, 'Bu adlı bağlantı zaten var.');
      return { ...d, connections: [...d.connections.filter(c => c.id !== id), conn] };
    });
    return id;
  }
  async removeConnection(id) { await this.store.update(d => ({ ...d, connections: d.connections.filter(c => c.id !== id) })); }

  async recordLaunch(id, { target, projectDir }) {
    if (!CLI_TARGETS.some(t => t.id === target)) throw new RouterError(400, 'Geçersiz uygulama.');
    await this.store.update(d => {
      if (!d.connections.some(c => c.id === id)) throw new RouterError(404, 'Bağlantı bulunamadı.');
      return activity({ ...d, connections: d.connections.map(c => c.id === id ? { ...c, lastProjectDir: projectDir, lastCli: target, launchedAt: this.pool.now() } : c) }, { type: 'launched', connectionId: id, target }, this.pool.now());
    });
  }

  async testConnection(id, { port, fetch = globalThis.fetch } = {}) {
    this._connectionTests ||= new Map();
    if (this._connectionTests.has(id)) return this._connectionTests.get(id);
    const pending = this._testConnection(id, { port, fetch });
    this._connectionTests.set(id, pending);
    try { return await pending; } finally { this._connectionTests.delete(id); }
  }

  async _testConnection(id, { port, fetch }) {
    const d = this.store.get(), conn = d.connections.find(c => c.id === id);
    if (!conn) throw new RouterError(404, 'Bağlantı bulunamadı.');
    const started = Date.now(), steps = [];
    const model = conn.defaultModel || Object.keys(conn.models || {})[0];
    const base = `http://127.0.0.1:${port}/c/${conn.slug}/v1`;
    const headers = { authorization: `Bearer ${conn.apiKey || d.gatewayKey}`, 'content-type': 'application/json' };
    const signal = AbortSignal.timeout(45000);
    let stage = 'gateway';
    const labels = { gateway: 'Yerel geçit', routing: 'Model ve hesaplar', model: 'Model yanıtı' };
    try {
      const health = await fetch(`${base}/models`, { headers, signal });
      if (!health.ok) throw new RouterError(health.status, 'Geçit bağlantısı başarısız.');
      await health.arrayBuffer();
      steps.push({ id: stage, label: labels[stage], ok: true, detail: 'Geçide erişildi ve bağlantı anahtarı doğrulandı.' });
      stage = 'routing';
      const targets = new Gateway({ store: this.store }).resolveTargets(conn, model);
      if (!targets.some(t => t.model && this.pool.accountOrder(conn, t.provider.id).some(id => this.store.get().accounts[id]?.enabled !== false))) throw new RouterError(400, 'Geçerli model ve etkin hesap bulunamadı.');
      steps.push({ id: stage, label: labels[stage], ok: true, detail: `${targets.length} model hedefi ve hesap yönlendirmesi hazır.` });
      stage = 'model';
      const response = await fetch(`${base}/chat/completions`, { method: 'POST', headers, signal, body: JSON.stringify({ model, stream: false, max_tokens: 16, messages: [{ role: 'user', content: 'Reply with OK.' }] }) });
      if (!response.ok) {
        const accounts = targets.flatMap(t => this.pool.accountOrder(conn, t.provider.id)).filter(id => this.store.get().accounts[id]?.enabled !== false);
        const authBlocked = accounts.length && accounts.every(id => this.store.get().usage[id]?.reason === 'auth');
        throw new RouterError(authBlocked ? 401 : response.status, 'Model isteği başarısız.');
      }
      const data = await response.json();
      if (!data.choices?.length) throw new RouterError(502, 'Model geçerli yanıt döndürmedi.');
      steps.push({ id: stage, label: labels[stage], ok: true, detail: 'Küçük bir gerçek model isteği başarıyla tamamlandı.' });
    } catch (e) {
      const detail = e.name === 'TimeoutError' || signal.aborted ? 'Yanıt süresi aşıldı. Tekrar deneyin.' : stage === 'gateway' ? 'Yerel geçide erişilemedi. Syzer Router’ın açık olduğunu kontrol edin.' : [401, 403].includes(e.status) ? 'Hesap girişi veya model erişim izni gerekli. Sağlayıcıdan yeniden giriş yapın.' : [402, 429].includes(e.status) ? 'Hesap kotası, bakiyesi veya kullanım limiti dolu. Yedek hesapları kontrol edin.' : e.status === 400 || e.status === 404 ? 'Model adını ve seçilen hesapları kontrol edin.' : 'Sağlayıcı yanıtı alınamadı. Bağlantınızı kontrol edip tekrar deneyin.';
      steps.push({ id: stage, label: labels[stage], ok: false, detail });
    }
    const result = { ok: steps.length === 3 && steps.every(s => s.ok), checkedAt: this.pool.now(), latencyMs: Date.now() - started, steps };
    await this.store.update(d => activity({ ...d, connections: d.connections.map(c => c.id === id ? { ...c, test: result } : c) }, { type: 'connection_test', connectionId: id, ok: result.ok, stage, latencyMs: result.latencyMs }, this.pool.now()));
    return result;
  }

  async setNotificationSettings({ enabled, threshold }) {
    if (typeof enabled !== 'boolean' || !Number.isInteger(threshold) || threshold < 1 || threshold > 99) throw new RouterError(400, 'Bildirim eşiği 1–99 arasında olmalı.');
    await this.store.update(d => ({ ...d, notificationSettings: { enabled, threshold }, quotaAlertState: {}, pendingNotifications: [] }));
  }

  async takeNotifications() {
    let pending = [];
    if (!this.store.get().pendingNotifications?.length) return pending;
    await this.store.update(d => { pending = d.notificationSettings?.enabled === false ? [] : (d.pendingNotifications || []).map(n => ({ ...n, accountLabel: d.accounts[n.accountId]?.label || 'Hesap' })); return { ...d, pendingNotifications: [] }; });
    return pending;
  }

  // ---- combo (yedek zinciri)
  async saveCombo({ name, targets }) {
    const n = String(name || '').trim();
    if (!/^[a-zA-Z0-9_.:-]{1,60}$/.test(n)) throw new RouterError(400, 'Geçersiz combo adı.');
    if (!Array.isArray(targets) || !targets.length) throw new RouterError(400, 'En az bir hedef gerekli.');
    await this.store.update(d => ({ ...d, combos: [...d.combos.filter(c => c.name !== n), { name: n, targets }] }));
  }
  async removeCombo(name) { await this.store.update(d => ({ ...d, combos: d.combos.filter(c => c.name !== name) })); }

  async setAllowLan(v) { await this.store.update(d => ({ ...d, allowLan: !!v })); }

  // ---- CLI profili uygula (izole klasör; orijinal ayarlara dokunulmaz)
  async applyCli(connId, { target, port, write = true }) {
    const d = this.store.get();
    const conn = d.connections.find(c => c.id === connId);
    if (!conn) throw new RouterError(404, 'Bağlantı bulunamadı.');
    const key = conn.apiKey || d.gatewayKey;
    const baseUrl = `http://127.0.0.1:${port}/c/${conn.slug}/v1`;
    const model = conn.defaultModel || Object.keys(conn.models || {})[0] || 'model';
    let antigravity = false;
    if (target === 'codex') {
      try {
        const [primary] = new Gateway({ store: this.store }).resolveTargets(conn, model);
        antigravity = primary.provider.oauth?.mode === 'antigravity';
      } catch (error) {
        if (!(error instanceof RouterError) || error.status !== 400) throw error;
      }
    }
    const profile = buildCliProfile(target, { slug: conn.slug, baseUrl, key, model, rootDir: this.dir, antigravity });
    if (write) {
      for (const f of profile.files) { await mkdir(join(this.dir, f.dir), { recursive: true }); await writeFile(join(this.dir, f.path), f.content, 'utf8'); }
    }
    return profile;
  }
}

export async function createApp({ dir, fetch = globalThis.fetch, now } = {}) {
  const store = new Store(dir); await store.load();
  // Upgrade old manually configured placeholders only while they have no accounts.
  const upgrades = templates.filter(t => ['claude', 'grok', 'codex'].includes(t.oauthMode));
  const needsUpgrade = (p, d) => upgrades.some(t => t.id === p.id && t.oauthMode !== p.oauth?.mode) && ['pkce', 'chatgpt'].includes(p.oauth?.mode) && !Object.values(d.accounts).some(a => a.providerId === p.id);
  if (store.get().providers.some(p => needsUpgrade(p, store.get()))) {
    await store.update(d => ({ ...d, providers: d.providers.map(p => {
      const t = upgrades.find(t => t.id === p.id);
      if (!t || !needsUpgrade(p, d)) return p;
      return { ...p, name: t.name, type: t.type, baseUrl: t.baseUrl, oauth: oauthConfig(null, { mode: t.oauthMode }) };
    }) }));
  }
  const { Pool } = await import('./pool.mjs');
  const pool = new Pool({ store, adapters, fetch, now });
  pool.history = openMeasurementHistory(dir);
  pool.webBridge = new GeminiWebBridge({ store, pool, now });
  const manager = new Manager({ store, pool, dir, fetch });
  manager.tunnel = new TunnelController({ store, pool, manager, adapters });
  return { store, pool, manager, adapters };
}
