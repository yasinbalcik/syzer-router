// Google Gemini API (AI Studio API anahtari).
import { upstreamError } from '../util.mjs';
import { chatToGemini, geminiStreamToEvents } from '../formats/gemini.mjs';

const join = (base, path) => base.replace(/\/+$/, '') + '/' + path.replace(/^\/+/, '');

export default {
  type: 'gemini',
  headers(provider, account) {
    return { 'content-type': 'application/json', 'x-goog-api-key': account.secret.apiKey, ...(provider.headers || {}) };
  },
  async stream(chat, model, account, { provider, fetch, signal }) {
    const { request, nameMap } = chatToGemini(chat);
    const r = await this.gemini(request, model, account, { provider, fetch, signal, stream: true });
    return geminiStreamToEvents(r, { nameMap });
  },
  async gemini(request, model, account, { provider, fetch, signal, stream }) {
    const method = stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
    const r = await fetch(join(provider.baseUrl, `models/${encodeURIComponent(model)}:${method}`), {
      method: 'POST', headers: { ...this.headers(provider, account), accept: stream ? 'text/event-stream' : 'application/json' },
      body: JSON.stringify(request), signal, redirect: 'error',
    });
    if (!r.ok) throw await upstreamError(r, provider.name);
    return r;
  },
  async models(account, { provider, fetch }) {
    const r = await fetch(join(provider.baseUrl, 'models?pageSize=1000'), { headers: this.headers(provider, account), signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw await upstreamError(r, provider.name);
    return ((await r.json()).models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent')).map(m => m.name.replace(/^models\//, ''));
  },
  async quota() { return null; },
};
