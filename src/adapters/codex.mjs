import responses from './responses.mjs';
import { RouterError, upstreamError } from '../util.mjs';
import { codexQuota } from '../quota.mjs';

export default {
  ...responses,
  type: 'codex-responses',
  async quota(account, { provider, fetch, now }) {
    const r = await fetch('https://chatgpt.com/backend-api/wham/usage', { headers: this.headers(provider, account), redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new RouterError(r.status, `Codex kullanım bilgisi alınamadı (HTTP ${r.status}).`, { retryAfter: r.headers.get('retry-after') });
    const quota = codexQuota(await r.json(), now);
    if (!quota.windows.some(w => Number.isFinite(w.usedPercent))) throw new RouterError(502, 'Codex kullanım servisi ölçülebilir dönem bilgisi döndürmedi. Son başarılı ölçüm korunuyor.');
    return quota;
  },
  headers(provider, account) {
    if (!account.secret.accountId) throw new Error('Codex çalışma alanı kimliği eksik; yeniden giriş yapın.');
    return { ...responses.headers(provider, account), 'ChatGPT-Account-Id': account.secret.accountId, originator: 'syzer-router' };
  },
  async models(account, { provider, fetch }) {
    const url = `${provider.baseUrl.replace(/\/+$/, '')}/models?client_version=0.166.0`;
    const r = await fetch(url, { headers: this.headers(provider, account), redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw await upstreamError(r, provider.name);
    const data = await r.json();
    return (data.models || data.data || []).filter(m => !m.visibility || m.visibility === 'list').map(m => m.slug || m.id).filter(Boolean);
  },
};
