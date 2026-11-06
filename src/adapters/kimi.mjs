import openai from './openai.mjs';
import responses from './responses.mjs';
import anthropic from './anthropic.mjs';
import { authenticatedJson, deviceHeaders, kimiBase } from '../device-oauth.mjs';

const catalogs = new Map();
async function catalog(account, fetch) {
  const key = account.id || account.secret.deviceId;
  const existing = catalogs.get(key);
  if (existing?.token === account.secret.accessToken && existing.until > Date.now()) return existing.models;
  const data = await authenticatedJson(`${kimiBase(account.secret.region)}/models`, account.secret.accessToken, { fetch, headers: deviceHeaders('kimi', account.secret.deviceId) });
  const models = data.data || data.models || [];
  catalogs.set(key, { token: account.secret.accessToken, until: Date.now() + 60000, models });
  return models;
}
export default {
  ...openai,
  type: 'kimi',
  headers(provider, account) { return { ...openai.headers(provider, account), ...deviceHeaders('kimi', account.secret.deviceId), 'anthropic-version': '2023-06-01' }; },
  async stream(chat, model, account, options) {
    const models = await catalog(account, options.fetch);
    const protocol = models.find(m => m.id === model)?.protocol;
    const adapter = protocol === 'anthropic' ? anthropic : protocol === 'response' ? responses : openai;
    return adapter.stream.call(this, chat, model, account, { ...options, provider: { ...options.provider, baseUrl: kimiBase(account.secret.region) } });
  },
  async models(account, { fetch }) { return (await catalog(account, fetch)).map(m => m.id).filter(Boolean); },
  async quota(account, { fetch }) {
    const data = await authenticatedJson(`${kimiBase(account.secret.region)}/usages`, account.secret.accessToken, { fetch });
    const buckets = Object.entries(data.usages || {}).map(([modelId, q]) => ({ modelId,
      remainingFraction: Number(q?.limit) > 0 && Number.isFinite(Number(q.used)) ? Math.max(0, 1 - Number(q.used) / Number(q.limit)) : undefined }));
    return { buckets };
  },
};
