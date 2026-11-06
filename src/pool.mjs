// Hesap havuzu: bir baglanti/model icin hesap secimi, hata/limit halinde siradaki anahtara gecis,
// bakiye/kota takibi. API anahtarı ve OAuth hesapları.
import { RouterError } from './util.mjs';
import { activity, quotaAlert } from './activity.mjs';
import { diagnose, recordDiagnosis } from './telemetry.mjs';
import { remainingQuota } from './activity.mjs';
import { queryCustomQuota } from './provider-options.mjs';

const QUOTA_CODES = new Set(['insufficient_quota', 'quota_exceeded', 'usage_limit_reached', 'insufficient_balance', 'insufficient_credits', 'credit_balance_exhausted', 'billing_hard_limit_reached']);
const RATE_CODES = new Set(['rate_limit_exceeded', 'rate_limited', 'too_many_requests', 'overloaded_error', 'resource_exhausted']);

/** Hata limit/kota mi? Oyleyse hesabin ne zaman tekrar denenebilecegini dondurur. */
export function classify(err, now = Date.now(), model) {
  if ([400, 401, 403, 404].includes(err.status) && !QUOTA_CODES.has(String(err.code))) {
    if (err.status === 401) return { state: 'auth', until: now + 3600000, reason: 'auth' };
    if (err.status === 403) return { state: 'model_access', until: now + 3600000, reason: 'model_access', model:model || '' };
    return null;
  }
  const code = String(err.code || '').toLowerCase();
  const quota = QUOTA_CODES.has(code) || err.status === 402;
  if (!quota && err.status !== 429 && !RATE_CODES.has(code)) return null;
  let until = null;
  if (err.retryAfter != null) { const s = Number(err.retryAfter); until = Number.isFinite(s) ? now + Math.max(1, s) * 1000 : Date.parse(err.retryAfter); }
  if (!Number.isFinite(until) && err.resetAt) { const n = Number(err.resetAt); until = Number.isFinite(n) ? (n > 1e12 ? n : n * 1000) : Date.parse(err.resetAt); }
  if (!Number.isFinite(until) || until <= now || until > now + 32 * 86400000) until = quota ? now + 3600000 : now + 60000;
  return { state: quota ? 'exhausted' : 'cooldown', until, reason: quota ? 'quota' : 'rate_limit', code };
}

export class Pool {
  constructor({ store, adapters, fetch = globalThis.fetch, now = () => Date.now() }) {
    this.store = store; this.adapters = adapters; this.fetch = fetch; this.now = now;
    this._decrypted = new Map(); // accountId -> {secret, token}
    this._inflight = new Map();
  }

  blocked(accountId, now = this.now(), model) {
    const a = this.store.get().accounts[accountId];
    if (!a) return Infinity;
    if (a.enabled === false) return Infinity;
    if(a.authType!=='oauth' && a.apiKeyVerification?.status==='invalid')return Infinity;
    const u = this.store.get().usage[accountId];
    if (u && u.until && u.until > now) return u.until;
    if (model && u?.modelBlocks?.[model]?.until>now) return u.modelBlocks[model].until;
    return null;
  }

  /** Explicit connection order, legacy pin, or all provider accounts by priority. */
  accountOrder(conn, providerId) {
    const d = this.store.get();
    let ids;
    if (Array.isArray(conn?.accountIds)) ids = conn.accountIds.filter((id, i, ids) => ids.indexOf(id) === i && d.accounts[id]?.providerId === providerId);
    if (conn?.pinnedAccountId) return d.accounts[conn.pinnedAccountId]?.providerId === providerId ? [conn.pinnedAccountId] : [];
    ids ||= Object.values(d.accounts).filter(a => a.providerId === providerId)
      .sort((x, y) => (y.priority || 0) - (x.priority || 0) || x.createdAt - y.createdAt).map(a => a.id);
    const strategy = conn?.routingStrategy || 'ordered';
    if (strategy === 'ordered') return ids;
    const latency = id => { const rows = (d.analytics?.daily || []).filter(r => r.accountId === id); const count = rows.reduce((n,r) => n + r.latencyCount,0); return count ? rows.reduce((n,r) => n + r.latencyTotalMs,0) / count : 0; };
    const score = id => strategy === 'balanced' ? (d.accounts[id].stats?.requests || 0) + (this._inflight.get(id) || 0) : strategy === 'fastest' ? latency(id) : -(d.accounts[id].quota?.error ? -1 : remainingQuota(d.accounts[id].quota, this.now())?.percent ?? -1);
    return ids.sort((a,b) => score(a) - score(b));
  }

  async secretOf(accountId) {
    const a = this.store.get().accounts[accountId];
    if (!a) throw new RouterError(404, 'Hesap bulunamadı.');
    const cached = this._decrypted.get(accountId);
    let secret = cached && cached.sig === a.secret ? cached.secret : await this.store.decryptSecret(a.secret);
    if (a.authType === 'oauth') {
      const provider = this.store.get().providers.find(p => p.id === a.providerId);
      secret = await this.oauth.refresh(accountId, secret, provider.oauth);
    }
    this._decrypted.set(accountId, { sig: this.store.get().accounts[accountId]?.secret, secret });
    return secret;
  }

  async markLimited(accountId, info) {
    await this.store.update(d => {
      const account=d.accounts[accountId];if(!account)return d;
      const at=this.now();
      if(info.reason==='model_access') {
        account.modelVerification={status:'denied',model:info.model,httpStatus:403,checkedAt:at,until:info.until};
        return {...d,usage:{...d.usage,[accountId]:{...(d.usage[accountId] || {}),modelBlocks:{...(d.usage[accountId]?.modelBlocks || {}),[info.model]:{...info,at}}}}};
      }
      if(info.reason==='auth' && account.authType!=='oauth')account.apiKeyVerification={status:'invalid',checkedAt:at,httpStatus:401,modelTested:true,reason:'Sağlayıcı gerçek model isteğinde anahtarı reddetti (401).'};
      return {...d,usage:{...d.usage,[accountId]:{...info,at,modelBlocks:d.usage[accountId]?.modelBlocks}}};
    });
  }

  async recordRouting(connId, accountId, attempts, details = {}) {
    await this.store.update(d => {
      const previous = d.routing?.[connId];
      const route = { accountId, attempts, at: this.now(), ...details };
      let next = { ...d, routing: { ...d.routing, [connId]: route } };
      if (!previous || previous.accountId !== accountId || previous.providerId !== details.providerId || previous.model !== details.model) next = activity(next, { type: previous ? 'route_changed' : 'route_started', connectionId: connId, previousAccountId: previous?.accountId, previousProviderId: previous?.providerId, ...route }, this.now());
      return next;
    });
  }

  /** Secili modeli, hata/limitte sonraki hesaba gecerek calistirir. operation(account, adapter, secret) ic olay uretecini dondurmeli. */
  async run(conn, provider, operation, { signal, model } = {}) {
    const adapter = this.adapters[provider.type];
    if (!adapter) throw new RouterError(400, `Bilinmeyen sağlayıcı türü: ${provider.type}`);
    const ids = this.accountOrder(conn, provider.id);
    if (!ids.length) throw new RouterError(400, `"${provider.name}" için hesap/anahtar eklenmemiş.`);
    let attempts = 0, lastErr = null;
    for (const id of ids) {
      signal?.throwIfAborted();
      if (this.blocked(id,this.now(),model) != null) continue;
      const account = this.store.get().accounts[id];
      attempts++;
      this._inflight.set(id, (this._inflight.get(id) || 0) + 1);
      let released = false;
      const release = () => { if (!released) { released = true; this._inflight.set(id, Math.max(0, (this._inflight.get(id) || 1) - 1)); } };
      try {
        const secret = await this.secretOf(id);
        const events = await operation({ ...account, secret }, adapter);
        await this.recordRouting(conn.id, id, attempts, { providerId: provider.id, model });
        if (this.store.get().usage[id]) await this.store.update(d => { const u = { ...d.usage }; const blocks=u[id]?.modelBlocks; if(blocks)u[id]={modelBlocks:blocks};else delete u[id]; return { ...d, usage: u }; });
        if (!events?.[Symbol.asyncIterator]) { release(); return { events, accountId: id, label: account.label }; }
        return { events: (async function* () { try { yield* events; } finally { release(); } })(), accountId: id, label: account.label };
      } catch (err) {
        release();
        const diagnostic = diagnose(err, { cancelled: !!signal?.aborted });
        err.syzerContext = { connectionId: conn.id, accountId: id, providerId: provider.id, model };
        err.syzerDiagnostic = diagnostic;
        const info = classify(err, this.now(),model);
        if (diagnostic.code !== 'cancelled') {
          await this.store.update(d => recordDiagnosis(activity(d, { type: info ? 'account_limited' : 'request_error', connectionId: conn.id, accountId: id, providerId: provider.id, model, reason: info?.reason, until: info?.until, diagnosis: diagnostic.title }, this.now()), err.syzerContext, diagnostic, this.now()));
          err.syzerRecorded = true;
        }
        if (!info || diagnostic.code === 'cancelled') throw err;
        await this.markLimited(id, { ...info, diagnostic });
        lastErr = err;
      }
    }
    // hicbiri hazir degil
    const d = this.store.get();
    const waits = ids.map(id => this.blocked(id,this.now(),model)).filter(t => Number.isFinite(t) && t > this.now());
    const e = new RouterError(429, `"${provider.name}" havuzundaki tüm hesaplar limitte veya hata veriyor.`, { code: 'all_accounts_unavailable' });
    const blockedId = ids.find(id => d.usage[id]?.diagnostic);
    e.syzerDiagnostic = lastErr?.syzerDiagnostic || d.usage[blockedId]?.diagnostic;
    e.syzerContext = lastErr?.syzerContext || { connectionId: conn.id, providerId: provider.id, accountId: blockedId, model };
    e.syzerRecorded = !!lastErr?.syzerRecorded;
    if (waits.length) e.retryAfter = Math.ceil((Math.min(...waits) - this.now()) / 1000);
    throw lastErr && !waits.length ? lastErr : e;
  }

  /** Bir hesabin bakiye/kota bilgisini gunceller. */
  scheduleQuotaRefresh(accountId, { delayMs = 2000, minIntervalMs = 30000 } = {}) {
    const d = this.store.get(), account = d.accounts[accountId];
    if (!account || d.providers.find(p => p.id === account.providerId)?.type !== 'codex-responses') return;
    this._quotaTimers ||= new Map(); this._quotaAutoAt ||= new Map();
    if (this._quotaTimers.has(accountId)) return;
    const wait = Math.max(delayMs, this._quotaAutoAt.has(accountId) ? this._quotaAutoAt.get(accountId) + minIntervalMs - this.now() : 0, (account.quota?.retryAt || 0) - this.now());
    const timer = setTimeout(() => {
      this._quotaTimers.delete(accountId);
      if (this.maintenance || !this.store.get().accounts[accountId]) return;
      this._quotaAutoAt.set(accountId, this.now());
      this.refreshQuota(accountId).catch(() => {});
    }, wait);
    timer.unref?.(); this._quotaTimers.set(accountId, timer);
  }

  async refreshQuota(accountId) {
    this._quotaPending ||= new Map();
    if (this._quotaPending.has(accountId)) return this._quotaPending.get(accountId);
    const pending = this._refreshQuota(accountId);
    this._quotaPending.set(accountId, pending);
    try { return await pending; } finally { this._quotaPending.delete(accountId); }
  }

  async _refreshQuota(accountId) {
    const d = this.store.get();
    const a = d.accounts[accountId]; if (!a) throw new RouterError(404, 'Hesap bulunamadı.');
    const provider = d.providers.find(p => p.id === a.providerId);
    const querySignature=JSON.stringify(provider?.quotaQuery);
    const adapter = this.adapters[provider?.type];
    if (!adapter?.quota && !provider?.quotaQuery) return { ok: true, supported: false, balance: null };
    if (a.quota?.retryAt > this.now()) return { ok: false, error: a.quota.error, retryAt: a.quota.retryAt };
    let credential = a.secret;
    try {
      const secret = await this.secretOf(accountId);
      credential = this.store.get().accounts[accountId]?.secret;
      const result = provider.quotaQuery ? await queryCustomQuota(provider,{...a,secret},adapter,this.fetch) : await adapter.quota({ ...a, secret }, { provider, fetch: this.fetch, now: this.now() });
      await this.store.update(dd => {
        if (!dd.accounts[accountId] || dd.accounts[accountId].secret !== credential || JSON.stringify(dd.providers.find(p=>p.id===a.providerId)?.quotaQuery)!==querySignature) return dd;
        const quota = { ...result, supported: result != null, checkedAt: this.now(), updatedAt: this.now() };
        return quotaAlert({ ...dd, accounts: { ...dd.accounts, [accountId]: { ...dd.accounts[accountId], quota } } }, accountId, quota, this.now());
      });
      return { ok: true, supported: result!=null, ...result };
    } catch (err) {
      const retry = Number(err.retryAfter);
      const retryMs = Number.isFinite(retry) ? retry * 1000 : Date.parse(err.retryAfter) - this.now();
      const retryAt = err.status === 429 ? this.now() + Math.max(300000, Number.isFinite(retryMs) ? retryMs : 0) : undefined;
      await this.store.update(dd => !dd.accounts[accountId] || dd.accounts[accountId].secret !== credential || JSON.stringify(dd.providers.find(p=>p.id===a.providerId)?.quotaQuery)!==querySignature ? dd : ({ ...dd, accounts: { ...dd.accounts, [accountId]: { ...dd.accounts[accountId], quota: { ...(dd.accounts[accountId].quota || {}), error: err.message, checkedAt: this.now(), retryAt } } } }));
      return { ok: false, error: err.message };
    }
  }
}
