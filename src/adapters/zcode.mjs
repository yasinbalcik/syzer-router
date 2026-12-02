import openai from './openai.mjs';
import { zcodeProjectToken } from '../zcode.mjs';
import { zcodeQuota } from '../quota.mjs';
import { usageJson, requireUsage } from '../provider-usage.mjs';
import { RouterError } from '../util.mjs';

async function context(account, options) {
  const accessToken = await zcodeProjectToken(account.secret, { fetch: options.fetch, signal: options.signal });
  return { ...account, secret: { accessToken } };
}
export default {
  ...openai,
  type: 'zcode',
  async stream(chat, model, account, options) {
    return openai.stream.call(this, chat, model, await context(account, options), options);
  },
  async models(account, options) { return openai.models.call(this, await context(account, options), options); },
  async quota(account, { fetch }) {
    const token = await zcodeProjectToken(account.secret, { fetch });
    const data = await usageJson('https://api.z.ai/api/monitor/usage/quota/limit', { fetch, name: 'ZCode', headers: { authorization: token } });
    if (![0, 200, '0', '200'].includes(data.code) || data.success === false) throw new RouterError(502, 'ZCode kullanım servisi sorguyu reddetti. Coding Plan erişimini kontrol edin.');
    return requireUsage(zcodeQuota(data.data || {}), 'ZCode');
  },
};
