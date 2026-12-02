import { createHash } from 'node:crypto';
import openai from './openai.mjs';
import { opencodeQuota } from '../quota.mjs';
import { usageJson, requireUsage } from '../provider-usage.mjs';

export default {
  ...openai,
  type: 'opencode-go',
  headers(provider, account) {
    return { ...openai.headers(provider, account), 'user-agent': 'SyzerRouter/0.1.2', 'x-org-id': account.secret.orgId };
  },
  async stream(chat, model, account, options) {
    // The first user turn identifies a conversation across subsequent requests.
    const session = createHash('sha256').update(JSON.stringify([account.id, chat.messages?.find(m => m.role === 'user') || chat.messages?.[0]])).digest('hex');
    const adapter = { ...this, headers: (provider, a) => ({ ...this.headers(provider, a), 'x-opencode-session': session }) };
    return openai.stream.call(adapter, chat, model, account, options);
  },
  async quota(account, { fetch }) {
    const headers = { authorization: `Bearer ${account.secret.accessToken}`, 'x-opencode-org-id': account.secret.orgId };
    const read = url => usageJson(url, { fetch, headers, name: 'OpenCode Go' });
    let data;
    try { data = await read('https://opencode.ai/inference/go/v1/usage'); }
    catch (err) {
      if (![404, 405].includes(err.status)) throw err;
      data = await read('https://opencode.ai/zen/go/v1/usage');
    }
    return requireUsage(opencodeQuota(data), 'OpenCode Go');
  },
};
