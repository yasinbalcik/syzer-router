import openai from './openai.mjs';
import { DEEPSEEK_PLATFORM, deepseekClientHeaders, deepseekPlatform } from '../deepseek-account.mjs';
import { RouterError } from '../util.mjs';

export default {
  ...openai,
  type: 'deepseek-account',
  headers(provider, account) {
    if (new URL(provider.baseUrl).origin !== 'https://api.deepseek.com' || account.secret.issuer !== DEEPSEEK_PLATFORM || !account.secret.sessionToken) throw new RouterError(401, 'DeepSeek hesap oturumu veya API adresi geçersiz.');
    return { ...deepseekClientHeaders(), 'content-type': 'application/json', 'x-dsh-auth-token': account.secret.sessionToken };
  },
  async quota(account, { fetch }) {
    const data = await deepseekPlatform('/api/v0/users/get_user_summary', { fetch, token: account.secret.sessionToken });
    const wallets = (data?.normal_wallets || []).filter(w => ['USD', 'CNY'].includes(w.currency) && Number.isFinite(Number(w.balance)));
    const wallet = wallets.find(w => w.currency === 'USD') || wallets[0];
    return { balance: wallet ? { amount: Number(wallet.balance), currency: wallet.currency } : null,
      wallets, bonusWallets: data?.bonus_wallets || [] };
  },
};
