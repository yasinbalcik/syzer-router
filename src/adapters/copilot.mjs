import openai from './openai.mjs';
import responses from './responses.mjs';
import anthropic from './anthropic.mjs';
import { copilotEndpoint, authenticatedJson, deviceHeaders } from '../device-oauth.mjs';

const catalogs = new Map();
async function catalog(account, fetch) {
  const key = account.id || account.secret.subject;
  const previous = catalogs.get(key);
  if (previous?.token === account.secret.accessToken && previous.until > Date.now()) return previous.models;
  const data = await authenticatedJson(`${copilotEndpoint(account.secret.apiEndpoint)}/models`, account.secret.accessToken, { fetch, headers: deviceHeaders('copilot') });
  const models = data.data || data.models || [];
  catalogs.set(key, { token: account.secret.accessToken, until: Date.now() + 60000, models });
  return models;
}

export default {
  ...openai,
  type: 'copilot',
  headers(provider, account) { return { ...openai.headers(provider, account), ...deviceHeaders('copilot'), 'Copilot-Integration-Id': 'vscode-chat', 'anthropic-version': '2023-06-01' }; },
  async stream(chat, model, account, options) {
    const provider = { ...options.provider, baseUrl: copilotEndpoint(account.secret.apiEndpoint) };
    const endpoints = (await catalog(account, options.fetch)).find(m => m.id === model)?.supported_endpoints || [];
    let adapter = openai;
    if (!endpoints.includes('/chat/completions')) {
      if (endpoints.includes('/responses')) adapter = responses;
      else if (endpoints.includes('/v1/messages') || endpoints.includes('/messages')) {
        adapter = anthropic;
        if (endpoints.includes('/v1/messages')) provider.baseUrl += '/v1';
      }
    }
    return adapter.stream.call(this, chat, model, account, { ...options, provider });
  },
  async models(account, options) {
    return (await catalog(account, options.fetch)).filter(m => m.model_picker_enabled !== false && m.capabilities?.type !== 'embeddings').map(m => m.id).filter(Boolean);
  },
  async quota(account, { fetch }) {
    const data = await authenticatedJson('https://api.github.com/copilot_internal/user', account.secret.githubToken, { fetch, headers: deviceHeaders('copilot') });
    const buckets = Object.entries(data.quota_snapshots || {}).map(([modelId, q]) => ({ modelId,
      remainingFraction: q?.unlimited ? 1 : Number(q?.entitlement) > 0 ? Math.max(0, Number(q.remaining) / Number(q.entitlement)) : undefined }));
    return { buckets };
  },
};
