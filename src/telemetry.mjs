// Bounded local aggregates and safe diagnoses. No prompt, response or raw error text.
import { randomUUID } from 'node:crypto';
import { usageCost } from './usage-cost.mjs';

const quotaCodes = new Set(['insufficient_quota', 'quota_exceeded', 'usage_limit_reached', 'insufficient_balance', 'insufficient_credits', 'credit_balance_exhausted', 'billing_hard_limit_reached']);
const dayFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit' });
export function localDay(at) { const parts = Object.fromEntries(dayFormatter.formatToParts(at).map(p => [p.type, p.value])); return `${parts.year}-${parts.month}-${parts.day}`; }

export function diagnose(error, { phase = 'upstream', cancelled = false } = {}) {
  const status = Number(error?.status || 0), code = String(error?.code || '').toLowerCase(), cause = String(error?.cause?.code || error?.code || '').toUpperCase();
  const make = (code, title, detail, action, severity = 'warning') => ({ code, title, detail, action, severity, ...(status >= 400 && status <= 599 ? { status } : {}) });
  if (cancelled || error?.name === 'AbortError') return make('cancelled', 'İstek iptal edildi', 'Uygulama bağlantıyı kapattı. İstek otomatik olarak tekrarlanmadı.', 'none', 'info');
  if (['invalid_grant', 'token_expired', 'expired_token', 'session_expired'].includes(code)) return make('session_expired', 'Oturum süresi doldu', 'Sağlayıcılar bölümünde bu hesapla yeniden giriş yapın.', 'providers');
  if (status === 401 || ['invalid_token', 'authentication_error', 'unauthorized'].includes(code)) return make('authentication', 'Hesap doğrulanamadı', 'Abonelik hesabına yeniden giriş yapın veya API anahtarını kontrol edin.', 'providers');
  if (quotaCodes.has(code) || status === 402) return make('quota_exhausted', 'Kota veya bakiye doldu', 'Kota yenilenmesini bekleyin; bağlantıda başka hesaplar seçin veya yedek zinciri kullanın.', 'connection');
  if (status === 403 || ['model_access_denied', 'permission_denied'].includes(code)) return make('model_access', 'Model erişimi reddedildi', 'Hesabın bu modele erişimini kontrol edin veya erişebildiği başka bir model seçin.', 'connection');
  if (['model_not_found', 'unknown_model', 'unsupported_model'].includes(code) || status === 404 && phase === 'upstream') return make('model_missing', 'Model bulunamadı', 'Sağlayıcıdan model listesini yenileyip bağlantının modelini yeniden seçin.', 'connection');
  if (code === 'all_accounts_unavailable') return make('pool_unavailable', 'Uygun hesap kalmadı', 'Hesapların bekleme sürelerini ve erişimlerini kontrol edin; gerekirse bir yedek hesap ekleyin.', 'connection');
  if (status === 429 && code === 'model_capacity_exhausted') return make('model_capacity', 'Model kapasitesi geçici olarak dolu', 'Sağlayıcı bu model için yeni istek kabul edene kadar bekleyin.', 'connection');
  if (status === 503 || status === 529 || ['overloaded_error', 'server_overloaded'].includes(code)) return make('provider_busy', 'Sağlayıcı yoğun', 'Biraz sonra tekrar deneyin veya başka sağlayıcı içeren bir yedek zinciri seçin.', 'connection');
  if (status === 429 || ['rate_limit_exceeded', 'rate_limited', 'too_many_requests', 'resource_exhausted'].includes(code)) return make('rate_limit', 'İstek limiti aşıldı', 'Bekleme süresinin dolmasını bekleyin veya bağlantıya başka hesaplar ekleyin.', 'connection');
  if (error?.name === 'TimeoutError' || ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(cause)) return make('timeout', 'Yanıt süresi aşıldı', 'Ağ bağlantısını kontrol edin. Sorun sürerse başka bir model veya sağlayıcı deneyin.', 'connection');
  if (['ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_SOCKET'].includes(cause) || !status && error instanceof TypeError) return make('network', 'Ağ bağlantısı kurulamadı', 'İnternet, DNS, VPN ve sağlayıcı adresini kontrol edip bağlantı testini yeniden çalıştırın.', 'providers');
  if (phase === 'routing' || [400, 405, 413].includes(status)) return make('configuration', 'İstek veya yönlendirme geçersiz', 'Bağlantının modelini, hesap seçimini ve uygulamanın istek ayarlarını kontrol edin.', 'connection');
  return make('upstream_error', 'Sağlayıcı isteği tamamlayamadı', 'Bağlantı testini çalıştırın. Tekrarlanıyorsa başka bir model veya sağlayıcı kullanın.', 'connection', 'error');
}

export function recordDiagnosis(d, context, diagnostic, at) {
  if (diagnostic.code === 'cancelled') return d;
  const key = JSON.stringify([context.connectionId, context.providerId || null, context.accountId || null, context.model || null, diagnostic.code]);
  const rows = [...(d.diagnostics || [])];
  const index = rows.findIndex(r => r.key === key && !r.resolvedAt);
  const previous = index < 0 ? null : rows.splice(index, 1)[0];
  rows.push({ id: previous?.id || randomUUID(), key, connectionId: context.connectionId, providerId: context.providerId || null, accountId: context.accountId || null, model: context.model || null, ...diagnostic, firstAt: previous?.firstAt || at, lastAt: at, occurrences: (previous?.occurrences || 0) + 1 });
  return { ...d, diagnostics: rows.slice(-100) };
}

export function recordRequest(d, context, usage, outcome, latencyMs, at, completedAt = at) {
  const day = localDay(at), cutoff = localDay(at - 89 * 86400000);
  const key = JSON.stringify([day, context.connectionId, context.providerId || null, context.accountId || null, context.model || null]);
  const rows = (d.analytics?.daily || []).filter(r => r.day >= cutoff);
  let row = rows.find(r => r.key === key);
  if (row) { rows.splice(rows.indexOf(row), 1); row = { ...row }; }
  else row = { key, day, connectionId: context.connectionId, providerId: context.providerId || null, accountId: context.accountId || null, model: context.model || null, requests: 0, successes: 0, failures: 0, cancelled: 0, inputTokens: 0, outputTokens: 0, usageKnown: 0, latencyTotalMs: 0, latencyCount: 0 };
  row.requests++; row[outcome === 'success' ? 'successes' : outcome === 'cancelled' ? 'cancelled' : 'failures']++;
  if (usage?.reported !== false && Number.isFinite(usage?.input) && Number.isFinite(usage?.output) && usage.input >= 0 && usage.output >= 0) { row.usageKnown++; row.inputTokens += usage.input; row.outputTokens += usage.output; }
  for(const [field,total,known] of [['cached','cacheReadTokens','cacheReadKnown'],['cacheWrite','cacheWriteTokens','cacheWriteKnown'],['reasoning','reasoningTokens','reasoningKnown']]) {
    if(Number.isFinite(usage?.[field]) && usage[field]>=0){row[total]=(row[total]||0)+usage[field];row[known]=(row[known]||0)+1;}
  }
  const provider=d.providers?.find(p=>p.id===context.providerId),cost=usageCost(usage,provider,context.model);
  if(cost){const amount=cost.source==='reported'?'reportedCostUSD':'estimatedCostUSD',count=cost.source==='reported'?'reportedCostKnown':'estimatedCostKnown';row[amount]=(row[amount]||0)+cost.amount;row[count]=(row[count]||0)+1;}
  if (outcome === 'success' && Number.isFinite(latencyMs)) { row.latencyTotalMs += Math.max(0, latencyMs); row.latencyCount++; }
  let next = { ...d, analytics: { startedAt: d.analytics?.startedAt || at, timeZone: 'Europe/Istanbul', daily: [...rows, row].slice(-5000) } };
  if (outcome === 'success') next = { ...next, diagnostics: (next.diagnostics || []).map(r => !r.resolvedAt && r.lastAt <= completedAt && r.connectionId === context.connectionId && r.accountId === context.accountId && r.model === context.model ? { ...r, resolvedAt: completedAt } : r) };
  return next;
}
