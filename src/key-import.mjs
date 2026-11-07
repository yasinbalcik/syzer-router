import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { newId } from './storage.mjs';
import { RouterError } from './util.mjs';
import { validateApiKey } from './api-key-validation.mjs';
import { adapters } from './adapters/index.mjs';

export const MAX_BULK_KEYS = 1000;
export const keyFingerprint = key => createHash('sha256').update(key).digest('hex');
const signature = provider => JSON.stringify(provider);
const ttl = 30 * 60 * 1000;

function controlCredential(provider) {
  // Use a well-formed but randomly invented credential, not just an invalid prefix.
  const host = new URL(provider.baseUrl).hostname, hex = bytes => randomBytes(bytes).toString('hex');
  if (host === 'openrouter.ai') return 'sk-or-v1-' + hex(32);
  if (host === 'api.deepseek.com') return 'sk-' + hex(16);
  if (host === 'api.openai.com') return 'sk-proj-' + hex(48);
  if (host === 'api.anthropic.com') return 'sk-ant-api03-' + hex(48);
  if (host === 'api.groq.com') return 'gsk_' + hex(26);
  if (host === 'api.x.ai') return 'xai-' + hex(40);
  if (host === 'integrate.api.nvidia.com') return 'nvapi-' + hex(40);
  if (host === 'api.mistral.ai') return hex(16);
  if (host === 'generativelanguage.googleapis.com') return 'AIza' + randomBytes(26).toString('base64url');
  return `syzer-invalid-${newId()}`;
}

function endpoint(provider) {
  const base = provider.baseUrl.replace(/\/+$/, ''), host = new URL(base).hostname;
  if (host === 'openrouter.ai' || provider.balance === 'openrouter') return { url: `${base}/key`, kind: 'openrouter' };
  if (host === 'api.deepseek.com' || provider.balance === 'deepseek') return { url: `${base.replace(/\/v1$/, '')}/user/balance`, kind: 'deepseek' };
  return { url: `${base}/models${provider.type === 'gemini' ? '?pageSize=1' : provider.type === 'anthropic' ? '?limit=1' : ''}`, kind: 'models' };
}

// Raw input cannot bypass checks: storage only accepts a completed preview job.
export function importKeys(manager, providerId, input = {}) {
  return manager.keyImports.commit(providerId, input.validationId);
}

export class BulkKeyImports {
  constructor(manager, { timeoutMs = 10000, intervalMs = 500, modelIntervalMs = 3100 } = {}) {
    this.manager = manager; this.timeoutMs = timeoutMs; this.intervalMs = intervalMs; this.modelIntervalMs = modelIntervalMs; this.jobs = new Map();
  }
  provider(id) {
    const p = this.manager.store.get().providers.find(p => p.id === id);
    if (!p || p.oauth || !adapters[p.type]?.headers) throw new RouterError(400, 'API anahtarlı bir sağlayıcı seçin.');
    return p;
  }
  get(id) {
    const job = this.jobs.get(id);
    if (!job) throw new RouterError(404, 'Kontrol sonucu bulunamadı veya süresi doldu. Anahtarları yeniden kontrol edin.');
    return job;
  }
  snapshot(job) {
    const counts = { valid: 0, invalid: 0, unverified: 0, duplicates: 0 };
    for (const row of job.results) counts[row.status === 'duplicate' ? 'duplicates' : row.status]++;
    return { id: job.id, state: job.state, total: job.total, processed: job.results.length, ...counts,
      source: job.source, modelCheckRequired: endpoint(job.provider).kind === 'openrouter', modelTested: job.results.some(r => r.modelTested), timeoutMs: this.timeoutMs, intervalMs: endpoint(job.provider).kind === 'openrouter' ? Math.max(this.intervalMs, this.modelIntervalMs) : this.intervalMs, results: job.results.map(r => ({ ...r })) };
  }
  status(id) { return this.snapshot(this.get(id)); }
  expire(job) {
    clearTimeout(job.expiry);
    job.expiry = setTimeout(() => { job.controller.abort(); job.entries = []; job.savedAccounts = []; this.jobs.delete(job.id); }, ttl);
    job.expiry.unref?.();
  }
  async start(providerId, { text, labelPrefix = '', accountIds } = {}) {
    const provider = this.provider(providerId);
    const saved = accountIds !== undefined;
    if ((saved ? !Array.isArray(accountIds) || !accountIds.length || accountIds.length > MAX_BULK_KEYS || new Set(accountIds).size !== accountIds.length || text !== undefined : typeof text !== 'string' || text.length > 900000) || typeof labelPrefix !== 'string' || labelPrefix.length > 100) throw new RouterError(400, 'Geçersiz toplu giriş.');
    const accounts = saved ? accountIds.map(id => this.manager.store.get().accounts[id]) : [];
    if (accounts.some(a => !a || a.providerId !== providerId || a.authType === 'oauth')) throw new RouterError(400, 'Bu sağlayıcının API anahtarlarını seçin.');
    const lines = saved ? accounts.map(a => ({ account: structuredClone(a) })) : text.split(/\r?\n/).map(raw => ({ raw }));
    const total = saved ? lines.length : lines.filter(s => s.raw.trim()).length;
    if (!total || total > MAX_BULK_KEYS) throw new RouterError(400, `Bir işlemde 1–${MAX_BULK_KEYS} anahtar girin.`);
    if ([...this.jobs.values()].some(j => j.state === 'checking' || j.state === 'saving')) throw new RouterError(409, 'Devam eden toplu işlemin bitmesini bekleyin veya kontrolü durdurun.');
    // Reserve before awaiting legacy-secret reads, preventing concurrent starts.
    const job = { id: newId('keys_'), providerId, provider: structuredClone(provider), signature: signature(provider), labelPrefix: labelPrefix.trim(),
      source: saved ? 'saved' : 'new', savedAccounts: accounts.map(a => ({id:a.id,secret:a.secret})), state: 'checking', total, results: [], entries: [], controller: new AbortController() };
    this.jobs.set(job.id, job);
    try {
      if (this.jobs.size > 5) {
        const old = this.jobs.values().next().value;
        clearTimeout(old.expiry); old.entries = []; this.jobs.delete(old.id);
      }
      const seen = new Set();
      for (const a of saved ? [] : Object.values(this.manager.store.get().accounts).filter(a => a.providerId === providerId && a.authType !== 'oauth')) {
        seen.add(a.keyFingerprint || keyFingerprint((await this.manager.store.decryptSecret(a.secret)).apiKey));
      }
      for (const [index, input] of lines.entries()) {
        if(saved){job.entries.push({line:index+1,label:input.account.label || '',accountId:input.account.id,savedSecret:input.account.secret});continue;}
        const raw = saved ? (await this.manager.store.decryptSecret(input.account.secret)).apiKey : input.raw;
        if (!saved && !raw.trim()) continue;
        const line = index + 1, separator = saved ? -1 : raw.indexOf('|'), label = saved ? input.account.label || '' : separator < 0 ? '' : raw.slice(0, separator).trim();
        try {
          if (!saved && label.length > 100) throw new RouterError(400, 'Ad en fazla 100 karakter olabilir.');
          const apiKey = validateApiKey(provider, separator < 0 ? raw : raw.slice(separator + 1)), fingerprint = keyFingerprint(apiKey);
          if (!saved && seen.has(fingerprint)) { job.results.push({ line, status: 'duplicate', reason: 'Tekrar veya zaten kayıtlı.' }); continue; }
          seen.add(fingerprint); job.entries.push({ line, label, apiKey, fingerprint });
        } catch (error) { job.results.push({ line, status: 'invalid', reason: error.message }); }
      }
      job.done = this.run(job).catch(() => {
        if (job.state === 'checking') { this.finishRemaining(job, 'Kontrol tamamlanamadı; yeniden deneyin.'); job.state = 'ready'; this.expire(job); }
      });
      return this.snapshot(job);
    } catch (error) { job.controller.abort(); job.entries = []; this.jobs.delete(job.id); throw error; }
  }
  unchanged(job) {
    const provider = this.provider(job.providerId);
    if (signature(provider) !== job.signature) throw new RouterError(409, 'Sağlayıcı değişti. Anahtarları yeniden kontrol edin.');
  }
  async request(job, apiKey, target) {
    this.unchanged(job);
    const signal = AbortSignal.any([job.controller.signal, AbortSignal.timeout(this.timeoutMs)]);
    try {
      const response = await this.manager.fetch(target.url, { method: 'GET', redirect: 'error', cache: 'no-store', signal,
        headers: { ...adapters[job.provider.type].headers(job.provider, { secret: { apiKey } }), 'cache-control': 'no-cache' } });
      if (!response.ok) {
        const retry = response.headers.get('retry-after');
        let rejected = response.status === 401;
        if (response.status === 400 && job.provider.type === 'gemini') {
          const error = await response.json().catch(() => null);
          rejected = error?.error?.details?.some(d => d.reason === 'API_KEY_INVALID') || false;
        } else await response.body?.cancel();
        return { status: rejected ? 'invalid' : 'unverified', code: response.status,
          retryMs: retry ? Math.max(0, /^\d+(?:\.\d+)?$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()) : 5000,
          reason: rejected ? `Sağlayıcı anahtarı reddetti (${response.status}).` : response.status === 429 ? 'İstek sınırına ulaşıldı (429); yeniden kontrol edin.' : `Doğrulanamadı (HTTP ${response.status}).` };
      }
      const body = await response.json();
      if(target.kind==='openrouter' && body?.data?.is_management_key===true)return {status:'invalid',code:200,reason:'Yönetim anahtarı model istekleri için kullanılamaz; bir model API anahtarı girin.'};
      const valid = target.kind === 'openrouter' ? body?.data && typeof body.data === 'object' && !Array.isArray(body.data) && typeof body.data.label === 'string' && body.data.label.length > 0
        : target.kind === 'deepseek' ? Array.isArray(body?.balance_infos) && typeof body.is_available === 'boolean'
        : Array.isArray(body?.data) || Array.isArray(body?.models);
      const verification = valid ? { status:'authenticated', checkedAt:Date.now(), endpoint:target.url, httpStatus:200, modelTested:false } : undefined;
      return { status: valid ? 'valid' : 'unverified', code: 200, verification, reason: valid ? 'Anahtar kimliği doğrulandı (HTTP 200); model isteği denenmedi.' : 'Beklenen API yanıtı alınamadı.' };
    } catch { return { status: 'unverified', reason: signal.aborted ? 'İstek zaman aşımına uğradı veya durduruldu.' : 'Ağ veya yanıt hatası; yeniden kontrol edin.' }; }
  }
  async probeModel(job, apiKey) {
    this.unchanged(job);
    const url = `${job.provider.baseUrl.replace(/\/+$/, '')}/chat/completions`, model = 'openrouter/free';
    const signal = AbortSignal.any([job.controller.signal, AbortSignal.timeout(this.timeoutMs)]);
    const checked = (status, httpStatus, reason) => ({ status, code: httpStatus, reason, modelTested: true,
      verification: { status: status === 'valid' ? 'authenticated' : status, checkedAt: Date.now(), endpoint: url, httpStatus, modelTested: true, model, reason } });
    try {
      const response = await this.manager.fetch(url, { method: 'POST', redirect: 'error', cache: 'no-store', signal,
        headers: adapters[job.provider.type].headers(job.provider, { secret: { apiKey } }),
        body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Say OK.' }], max_tokens: 8, stream: false }) });
      const body = await response.json().catch(() => null);
      // Never persist raw upstream text: it can contain credentials or request content.
      if (response.status === 401) return checked('invalid', 401, 'Sağlayıcı model isteğinde anahtarı reddetti (401).');
      if (response.status === 403 && /inference is blocked on this account/i.test(String(body?.error?.message || ''))) {
        return checked('invalid', 403, 'OpenRouter bu hesapta model kullanımını engellemiş. Anahtar kabul edilmedi; hesap sahibi OpenRouter desteğiyle iletişime geçmeli.');
      }
      if (!response.ok || body?.error) {
        const result = checked('unverified', response.status, response.status === 429 ? 'Model testi istek sınırına takıldı (429); daha sonra yeniden kontrol edin.' : `Gerçek model isteği doğrulanamadı (HTTP ${response.status}); anahtar kabul edilmedi.`);
        const retry = response.headers.get('retry-after');
        result.retryMs = retry ? Math.max(0, /^\d+(?:\.\d+)?$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()) : 5000;
        return result;
      }
      const valid = body?.choices?.some(c => c.message?.role === 'assistant' && ['stop', 'length'].includes(c.finish_reason) &&
        (typeof c.message.content === 'string' || typeof c.message.reasoning === 'string' || typeof c.message.reasoning_content === 'string'));
      return checked(valid ? 'valid' : 'unverified', response.status, valid ? 'Anahtar kimliği ve gerçek model yanıtı doğrulandı (openrouter/free).' : 'Beklenen model yanıtı alınamadı; anahtar kabul edilmedi.');
    } catch {
      return checked('unverified', null, signal.aborted ? 'Model testi zaman aşımına uğradı veya durduruldu; anahtar kabul edilmedi.' : 'Model testinde ağ veya yanıt hatası; anahtar kabul edilmedi.');
    }
  }
  async verifyForSave(provider, apiKey) {
    const target = endpoint(provider);
    if (target.kind !== 'openrouter') return null;
    const job = { providerId: provider.id, provider, signature: signature(provider), controller: new AbortController() };
    const control = await this.request(job, controlCredential(provider), target);
    if (control.status !== 'invalid' && ![401, 403].includes(control.code)) throw new RouterError(400, 'Doğrulama güvenilir değil; anahtar kaydedilmedi.');
    let result = await this.request(job, apiKey, target);
    if (result.status === 'valid') result = await this.probeModel(job, apiKey);
    if (result.status !== 'valid') throw new RouterError(400, result.reason);
    this.unchanged(job);
    return result.verification;
  }
  finishRemaining(job, reason) {
    const done = new Set(job.results.map(r => r.line));
    for (const entry of job.entries) if (!done.has(entry.line)) job.results.push({ line: entry.line, status: 'unverified', reason });
  }
  async run(job) {
    const target = endpoint(job.provider);
    if (job.entries.length) {
      // All endpoints must reject a synthetic invalid token before trusting success.
      const control = await this.request(job, controlCredential(job.provider), target);
      if (control.status !== 'invalid' && ![401, 403].includes(control.code)) this.finishRemaining(job, 'Doğrulama güvenilir değil: sağlayıcı geçersiz deneme anahtarını reddetmedi veya erişilemiyor.');
      else if (this.intervalMs > 0) await delay(this.intervalMs, undefined, { signal: job.controller.signal });
    }
    for (const entry of job.entries) {
      if (job.state !== 'checking') return;
      if (job.results.some(r => r.line === entry.line)) continue;
      if(job.source==='saved'){
        try{
          const account=this.manager.store.get().accounts[entry.accountId];
          if(!account || account.secret!==entry.savedSecret){job.results.push({line:entry.line,status:'unverified',reason:'Hesap veya anahtar kontrol sırasında değişti.'});continue;}
          const secret=await this.manager.store.decryptSecret(entry.savedSecret);
          if(job.state!=='checking')return;
          try{entry.apiKey=validateApiKey(job.provider,secret.apiKey);}catch(error){job.results.push({line:entry.line,status:'invalid',reason:error.message});continue;}
        }catch{job.results.push({line:entry.line,status:'unverified',reason:'Yerel anahtar çözülemedi; yeniden deneyin.'});continue;}
      }
      let result = await this.request(job, entry.apiKey, target);
      if (result.status === 'valid' && target.kind === 'openrouter' && job.state === 'checking') result = await this.probeModel(job, entry.apiKey);
      if(job.source==='saved')delete entry.apiKey;
      if (job.state !== 'checking') return;
      entry.verified = result.status === 'valid';
      entry.verification = result.verification;
      job.results.push({ line: entry.line, status: result.status, reason: result.reason, modelTested: !!result.modelTested });
      if (result.code === 429 && result.retryMs > 30000) { this.finishRemaining(job, 'Sağlayıcı uzun bekleme istedi; daha sonra yeniden kontrol edin.'); break; }
      const intervalMs = target.kind === 'openrouter' ? Math.max(this.intervalMs, this.modelIntervalMs) : this.intervalMs;
      const waitMs = result.code === 429 ? Math.max(intervalMs, result.retryMs || 5000) : intervalMs;
      if (job.results.length < job.total && waitMs > 0) await delay(waitMs, undefined, { signal: job.controller.signal });
    }
    if (job.state === 'checking') { job.state = 'ready'; this.expire(job); }
  }
  cancel(id) {
    const job = this.get(id);
    if (job.state === 'saving') throw new RouterError(409, 'Kayıt işlemi devam ediyor.');
    job.controller.abort(); this.finishRemaining(job, 'Kontrol durduruldu.');
    job.state = 'cancelled'; job.entries = []; job.savedAccounts = []; this.expire(job);
    return this.snapshot(job);
  }
  async commit(providerId, id) {
    const job = this.get(id);
    if (job.providerId !== providerId || job.state !== 'ready') throw new RouterError(409, 'Önce anahtar kontrolünü tamamlayın.');
    this.unchanged(job); clearTimeout(job.expiry); job.state = 'saving';
    try {
      if (job.source === 'saved') {
        let updated = 0;
        await this.manager.store.update(d => {
          const provider = d.providers.find(p=>p.id===providerId);
          if (!provider || signature(provider)!==job.signature) throw new RouterError(409, 'Sağlayıcı değişti. Yeniden kontrol edin.');
          for (const [i, saved] of job.savedAccounts.entries()) {
            const account=d.accounts[saved.id], result=job.results.find(r=>r.line===i+1), entry=job.entries.find(e=>e.line===i+1);
            if (!account || account.providerId!==providerId || account.secret!==saved.secret || !result) continue;
            account.apiKeyVerification=entry?.verification || {status:result.status,checkedAt:Date.now(),modelTested:false,reason:result.reason};updated++;
            if(entry?.verified && d.usage?.[saved.id]?.reason==='auth'){
              const blocks=d.usage[saved.id].modelBlocks;
              if(blocks)d.usage[saved.id]={modelBlocks:blocks};else delete d.usage[saved.id];
            }
          }
          return d;
        });
        const summary=this.snapshot(job);job.state='saved';job.entries=[];job.savedAccounts=[];this.expire(job);
        return {added:0,updated,invalid:summary.invalid,unverified:summary.unverified,duplicates:summary.duplicates,skipped:job.total-updated,accountIds:[]};
      }
      const store = this.manager.store, prepared = [], known = new Map();
      for (const a of Object.values(store.get().accounts).filter(a => a.providerId === providerId && a.authType !== 'oauth')) known.set(a.id, { secret: a.secret, fingerprint: a.keyFingerprint || keyFingerprint((await store.decryptSecret(a.secret)).apiKey) });
      for (const entry of job.entries.filter(e => e.verified)) prepared.push({ ...entry, id: newId('acc_'), secret: await store.encryptSecret({ apiKey: entry.apiKey }) });
      const ids = [];
      if (prepared.length) await store.update(d => {
        const provider = d.providers.find(p => p.id === providerId);
        if (!provider || signature(provider) !== job.signature) throw new RouterError(409, 'Sağlayıcı değişti. Yeniden kontrol edin.');
        const existing = new Set(Object.values(d.accounts).filter(a => a.providerId === providerId).map(a => a.keyFingerprint || (known.get(a.id)?.secret === a.secret ? known.get(a.id).fingerprint : null)).filter(Boolean));
        let count = Object.values(d.accounts).filter(a => a.providerId === providerId).length;
        for (const entry of prepared) {
          if (existing.has(entry.fingerprint)) continue;
          existing.add(entry.fingerprint); count++; ids.push(entry.id);
          d.accounts[entry.id] = { id: entry.id, providerId, label: entry.label || `${job.labelPrefix || job.provider.name} #${count}`, enabled: true, priority: 0, hint: '', authType: 'apikey', keyFingerprint: entry.fingerprint, secret: entry.secret, apiKeyVerification:entry.verification, createdAt: Date.now() };
        }
        return d;
      });
      const summary = this.snapshot(job);
      job.state = 'saved'; job.entries = []; this.expire(job);
      return { added: ids.length, skipped: job.total - ids.length, invalid: summary.invalid, unverified: summary.unverified, duplicates: summary.duplicates + summary.valid - ids.length, accountIds: ids };
    } catch (error) { job.state = 'ready'; this.expire(job); throw error; }
  }
}
