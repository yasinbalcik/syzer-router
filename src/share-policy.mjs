import { RouterError } from './util.mjs';

export function sharePolicy(input = {}) {
  const p = { public: true, durationMs: 0, renewDuration: false, tokenLimit: 0, requestLimit: 0, renewBudgetMs: 0 };
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !Object.hasOwn(p, k))) throw new RouterError(400, 'Geçersiz paylaşım ayarı.');
  Object.assign(p, input);
  for (const [key, max] of Object.entries({ durationMs: 366 * 86400000, tokenLimit: 1e12, requestLimit: 1e9, renewBudgetMs: 366 * 86400000 })) {
    if (!Number.isSafeInteger(p[key]) || p[key] < 0 || p[key] > max) throw new RouterError(400, 'Paylaşım sınırları geçersiz.');
  }
  if (p.public !== true || typeof p.renewDuration !== 'boolean') throw new RouterError(400, 'Paylaşım ayarı geçersiz.');
  return p;
}
export function shareBudget(device, now) {
  const policy = device.share;
  const periodStart = policy?.renewBudgetMs ? device.createdAt + Math.floor(Math.max(0, now - device.createdAt) / policy.renewBudgetMs) * policy.renewBudgetMs : device.createdAt;
  return device.shareUsage?.periodStart === periodStart ? device.shareUsage : { periodStart, tokens: 0, requests: 0, unknown: 0 };
}
export function checkShare(device, now, budget = false) {
  const p = device.share;
  if (!p) return;
  if (p.durationMs && !p.renewDuration && now >= (device.renewedAt || device.createdAt) + p.durationMs) throw new RouterError(403, 'Paylaşım süresi doldu.');
  if (!budget) return;
  const usage = shareBudget(device, now);
  if (p.requestLimit && usage.requests >= p.requestLimit) throw new RouterError(429, 'Paylaşımın istek limiti doldu.', { code: 'share_request_limit' });
  if (p.tokenLimit && (usage.tokens >= p.tokenLimit || usage.unknown > 0)) throw new RouterError(429, usage.unknown ? 'Token tüketimi bildirilmedi; limitli paylaşımı yönetici yenilemelidir.' : 'Paylaşımın token limiti doldu.', { code: 'share_token_limit' });
}
