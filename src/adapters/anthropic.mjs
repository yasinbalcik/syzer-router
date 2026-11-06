// Anthropic API (API anahtari) ve Anthropic uyumlu ozel uc noktalar.
import { RouterError, upstreamError } from '../util.mjs';
import { claudeQuota } from '../quota.mjs';
import { chatToMessages, messagesStreamToEvents } from '../formats/anthropic.mjs';

const join = (base, path) => base.replace(/\/+$/, '') + '/' + path.replace(/^\/+/, '');

export default {
  type: 'anthropic',
  headers(provider, account) {
    const headers = { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', ...(provider.headers || {}) };
    if (account.secret.accessToken) {
      delete headers['x-api-key']; headers.authorization = `Bearer ${account.secret.accessToken}`;
      if (provider.oauth?.mode === 'claude') headers['anthropic-beta'] = [...new Set([...(headers['anthropic-beta'] || '').split(',').filter(Boolean), 'oauth-2025-04-20'])].join(',');
    }
    else headers['x-api-key'] = account.secret.apiKey;
    return headers;
  },
  async stream(chat, model, account, { provider, fetch, signal }) {
    const r = await fetch(join(provider.baseUrl, 'messages'), {
      method: 'POST', headers: { ...this.headers(provider, account), accept: 'text/event-stream' },
      body: JSON.stringify(chatToMessages(chat, model)), signal, redirect: 'error',
    });
    if (!r.ok) throw await upstreamError(r, provider.name);
    return messagesStreamToEvents(r);
  },
  async models(account, { provider, fetch }) {
    const r = await fetch(join(provider.baseUrl, 'models?limit=1000'), { headers: this.headers(provider, account), signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw await upstreamError(r, provider.name);
    return ((await r.json()).data || []).map(m => m.id);
  },
  async quota(account, { provider, fetch }) {
    if (provider.oauth?.mode !== 'claude') return null;
    const r = await fetch('https://api.anthropic.com/api/oauth/usage', { headers: this.headers(provider, account), redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new RouterError(r.status, `Claude kullanım bilgisi alınamadı (HTTP ${r.status}).`, { retryAfter: r.headers.get('retry-after') });
    return claudeQuota(await r.json());
  },
};
