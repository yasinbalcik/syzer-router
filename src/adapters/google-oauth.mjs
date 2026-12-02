import { randomUUID } from 'node:crypto';
import { RouterError, upstreamError } from '../util.mjs';
import { chatToGemini, geminiStreamToEvents } from '../formats/gemini.mjs';
import { googleBase, googleHeaders, googleRpc } from '../google.mjs';
import { googleQuota } from '../quota.mjs';

export default {
  type: 'google-code-assist',
  async stream(chat, model, account, { provider, fetch, signal }) {
    const { request, nameMap } = chatToGemini(chat);
    const r = await this.gemini(request, model, account, { provider, fetch, signal, stream: true });
    return geminiStreamToEvents(r, { nameMap, requireTerminal: true });
  },
  async gemini(request, model, account, { provider, fetch, signal, stream }) {
    const mode = provider.oauth.mode, { accessToken, projectId } = account.secret;
    if (!projectId) throw new RouterError(400, 'Google projesi eksik; Proje ID ile yeniden giriş yapın.');
    const id = randomUUID();
    const body = { model, project: projectId, request, ...(mode === 'antigravity' ? { requestId: id, userAgent: 'antigravity', requestType: 'agent' } : { user_prompt_id: id }) };
    const method = stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
    const r = await fetch(`${googleBase(mode)}/v1internal:${method}`, { method: 'POST', headers: { ...googleHeaders(mode, accessToken), accept: stream ? 'text/event-stream' : 'application/json' }, body: JSON.stringify(body), signal, redirect: 'error' });
    if (!r.ok) throw await upstreamError(r, provider.name);
    return r;
  },
  async models(account, { provider, fetch }) {
    const mode = provider.oauth.mode;
    try {
      const data = await googleRpc(mode, account.secret.accessToken, 'fetchAvailableModels', { project: account.secret.projectId }, { fetch });
      const models = data.models || {};
      const available = (id, model) => id && !id.endsWith('-disabled') && model?.disabled !== true && model?.isDisabled !== true;
      return Array.isArray(models) ? models.filter(m => available(m.id || m.name, m)).map(m => m.id || m.name)
        : Object.entries(models).filter(([id, model]) => available(id, model)).map(([id]) => id);
    } catch (err) {
      if (mode !== 'gemini-oauth' || ![404, 405, 501].includes(err.status)) throw err;
      // Code Assist deployments without catalog RPC use Gemini CLI's bundled choices.
      return ['gemini-2.5-pro', 'gemini-3.5-flash', 'gemini-3.1-flash-lite', 'gemini-3.1-pro-preview'];
    }
  },
  async quota(account, { provider, fetch }) {
    const rpc = method => googleRpc(provider.oauth.mode, account.secret.accessToken, method, { project: account.secret.projectId }, { fetch });
    if (provider.oauth.mode === 'antigravity') {
      try {
        const summary = googleQuota(await rpc('retrieveUserQuotaSummary'));
        if (summary.windows.length) return summary;
      } catch (err) { if (![404, 405, 501].includes(err.status)) throw err; }
    }
    return googleQuota(await rpc('retrieveUserQuota'));
  },
};
