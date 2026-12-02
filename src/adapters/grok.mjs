import responses from './responses.mjs';
import { grokQuota } from '../quota.mjs';
import { usageJson } from '../provider-usage.mjs';

// Grok Build sessions use the CLI proxy, not the public API-key endpoint.
export default {
  ...responses,
  type: 'grok-responses',
  headers(provider, account) {
    const headers = responses.headers(provider, account);
    headers['X-XAI-Token-Auth'] = 'xai-grok-cli';
    if (account.secret.subject) headers['x-userid'] = account.secret.subject;
    return headers;
  },
  async quota(account, { fetch, provider }) {
    const data = await usageJson('https://cli-chat-proxy.grok.com/v1/billing?format=credits', { fetch, name: 'Grok',
      headers: { ...this.headers(provider, account), 'x-grok-client-version': '1.0.45' } });
    return grokQuota(data);
  },
};
