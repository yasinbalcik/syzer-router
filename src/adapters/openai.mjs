// OpenAI uyumlu API anahtarli saglayicilar: DeepSeek, OpenRouter, NVIDIA, xAI, Groq, OpenAI, ozel.
import { upstreamError } from '../util.mjs';
import { openaiStreamToEvents, chatForUpstream, chatUsageToInternal } from '../formats/chat.mjs';

const join = (base, path) => base.replace(/\/+$/, '') + '/' + path.replace(/^\/+/, '');

export default {
  type: 'openai',
  kind: 'apikey',
  headers(provider, account) {
    return { 'content-type': 'application/json', ...(provider.headers || {}), authorization: 'Bearer ' + (account.secret.accessToken || account.secret.apiKey) };
  },
  async stream(chat, model, account, { provider, fetch, signal }) {
    const r = await fetch(join(provider.baseUrl, 'chat/completions'), {
      method: 'POST', headers: { ...this.headers(provider, account), accept: 'text/event-stream' },
      body: JSON.stringify(chatForUpstream(chat, model, { dropReasoning: provider.supportsReasoningEffort === false })), signal, redirect: 'error',
    });
    if (!r.ok) throw await upstreamError(r, provider.name);
    if (!String(r.headers.get('content-type')).includes('event-stream')) {
      // Bazi saglayicilar stream istegine duz JSON doner.
      const data = await r.json();
      return (async function* () {
        const m = data.choices?.[0]?.message || {};
        if (m.reasoning_content) yield { t: 'reasoning', v: m.reasoning_content };
        if (m.content) yield { t: 'text', v: m.content };
        for (const [i, tc] of (m.tool_calls || []).entries()) { yield { t: 'tool_start', index: i, id: tc.id, name: tc.function?.name }; yield { t: 'tool_args', index: i, v: tc.function?.arguments || '' }; }
        const u = data.usage;
        yield { t: 'done', finish: m.tool_calls?.length ? 'tool_calls' : (data.choices?.[0]?.finish_reason === 'length' ? 'length' : 'stop'), usage: chatUsageToInternal(u) };
      })();
    }
    return openaiStreamToEvents(r);
  },
  async models(account, { provider, fetch }) {
    const r = await fetch(join(provider.baseUrl, 'models'), { headers: this.headers(provider, account), signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw await upstreamError(r, provider.name);
    const data = await r.json();
    return (data.data || data.models || []).filter(m => !m.visibility || m.visibility === 'list').map(m => m.id || m.slug || m.name).filter(Boolean);
  },
  async quota(account, { provider, fetch }) {
    const h = this.headers(provider, account);
    if (provider.balance === 'deepseek') {
      const r = await fetch(join(provider.baseUrl.replace(/\/v1\/?$/, ''), 'user/balance'), { headers: h, signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw await upstreamError(r, provider.name);
      const d = await r.json();
      const b = d.balance_infos?.[0];
      return { available: d.is_available !== false, balance: b ? { amount: Number(b.total_balance), currency: b.currency } : null };
    }
    if (provider.balance === 'openrouter') {
      const r = await fetch(join(provider.baseUrl, 'key'), { headers: h, signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw await upstreamError(r, provider.name);
      const d = (await r.json()).data || {};
      const remaining = d.limit_remaining ?? (d.limit != null ? d.limit - (d.usage || 0) : null);
      let balance=null;
      if(d.is_management_key===true) {
        const credits=await fetch(join(provider.baseUrl,'credits'),{headers:h,redirect:'error',signal:AbortSignal.timeout(10000)});
        if(credits.ok){const value=(await credits.json()).data;if(Number.isFinite(value?.total_credits) && Number.isFinite(value?.total_usage))balance={amount:Math.max(0,value.total_credits-value.total_usage),currency:'USD'};}
        else await credits.body?.cancel();
      }
      return { source:'openrouter',available:remaining===null?null:remaining>0,balance,keyLimit:Number.isFinite(remaining)?{amount:Math.max(0,remaining),currency:'USD'}:null,usage:d.usage,
        note:balance?undefined:'Anahtar harcama limiti hesap bakiyesi değildir. Hesap kredilerini sorgulamak yönetim anahtarı gerektirir.' };
    }
    return null;
  },
};
