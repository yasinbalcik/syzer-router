import { RouterError } from './util.mjs';

// Usage errors never include upstream bodies, which may contain account identifiers.
export async function usageJson(url, { fetch, headers, name }) {
  const r = await fetch(url, { method: 'GET', headers: { accept: 'application/json', 'user-agent': 'SyzerRouter/0.1.2', ...headers },
    redirect: 'error', signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new RouterError(r.status, `${name} kullanım sorgusu başarısız (HTTP ${r.status}).`, { retryAfter: r.headers.get('retry-after') ?? undefined });
  let data; try { data = await r.json(); } catch { throw new RouterError(502, `${name} kullanım yanıtı geçersiz.`); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new RouterError(502, `${name} kullanım yanıtı geçersiz.`);
  return data;
}
export function requireUsage(quota, name) {
  if (!quota.windows.length && !quota.balance && !quota.extraUsage) throw new RouterError(502, `${name} yanıtında tanınan kullanım bilgisi bulunamadı.`);
  return quota;
}
