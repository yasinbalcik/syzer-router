// Provider quota payloads are reduced to displayable data; no identity/token payloads are stored.
const numeric = value => value !== null && value !== '' && value !== undefined && Number.isFinite(Number(value)) ? Number(value) : undefined;
const percent = value => { const n = numeric(value); return n === undefined ? undefined : Math.max(0, Math.min(100, n)); };
export function quotaTime(value) {
  if (value == null || value === '') return undefined;
  const n = numeric(value);
  const ms = n === undefined ? Date.parse(value) : n < 1e12 ? n * 1000 : n;
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}
export function periodLabel(seconds, fallback = 'Kullanım dönemi') {
  const n = numeric(seconds);
  if (n === 18000) return '5 saatlik';
  if (n === 604800) return 'Haftalık';
  if (n === 86400) return 'Günlük';
  if (n > 0 && n % 86400 === 0) return `${n / 86400} günlük`;
  if (n > 0 && n % 3600 === 0) return `${n / 3600} saatlik`;
  return fallback;
}
export function quotaWindow({ id, label, group, usedPercent, remainingPercent, resetAt, ...rest }) {
  const used = percent(usedPercent), remaining = percent(remainingPercent);
  const reset = typeof resetAt === 'number' ? resetAt : quotaTime(resetAt);
  return { id, label, ...(group ? { group } : {}), ...rest,
    ...(used !== undefined ? { usedPercent: used, remainingPercent: 100 - used }
      : remaining !== undefined ? { usedPercent: 100 - remaining, remainingPercent: remaining } : {}),
    ...(Number.isFinite(reset) && reset > 0 ? { resetAt: reset } : {}) };
}
export function claudeQuota(data) {
  const windows = [];
  for (const [key, q] of Object.entries(data)) {
    if (!q || numeric(q.utilization) === undefined || key === 'extra_usage') continue;
    const weekly = key.startsWith('seven_day'), session = key === 'five_hour';
    const group = weekly && key !== 'seven_day' ? key.slice(10).replaceAll('_', ' ') : undefined;
    windows.push(quotaWindow({ id: key, label: session ? '5 saatlik' : weekly ? 'Haftalık' : key.replaceAll('_', ' '), group,
      usedPercent: q.utilization, resetAt: q.resets_at, windowSeconds: session ? 18000 : weekly ? 604800 : undefined }));
  }
  const extra = data.extra_usage;
  return { windows, ...(extra?.is_enabled ? { extraUsage: { used: numeric(extra.used_credits), limit: numeric(extra.monthly_limit), currency: extra.currency, usedPercent: percent(extra.utilization) } } : {}) };
}
export function codexQuota(data, now = Date.now()) {
  const windows = [];
  const add = (limits, prefix, group) => {
    if (!limits) return;
    for (const [key, q] of Object.entries(limits)) {
      if (!q || typeof q !== 'object' || !['primary_window', 'secondary_window', 'five_hour', 'weekly', 'primary', 'secondary'].includes(key)) continue;
      const seconds = numeric(q.limit_window_seconds);
      const resetAt = quotaTime(q.reset_at ?? q.reset_time_ms) ?? (numeric(q.reset_after_seconds) !== undefined ? now + Number(q.reset_after_seconds) * 1000 : undefined);
      windows.push(quotaWindow({ id: `${prefix}:${key}`, group, label: periodLabel(seconds, key === 'five_hour' ? '5 saatlik' : key === 'weekly' ? 'Haftalık' : 'Kullanım dönemi'),
        windowSeconds: seconds, usedPercent: q.used_percent, remainingPercent: q.percent_left, resetAt }));
    }
  };
  add(data.rate_limit || data.rate_limits, 'main');
  add(data.code_review_rate_limit, 'review', 'Kod inceleme');
  for (const [i, limit] of (data.additional_rate_limits || []).entries()) add(limit.rate_limit, `extra-${i}`, limit.limit_name || limit.metered_feature || 'Ek kota');
  return { windows, plan: data.plan_type, ...(data.credits ? { credits: { unlimited: !!data.credits.unlimited, balance: numeric(data.credits.balance) } } : {}) };
}
export function googleQuota(data) {
  const windows = [];
  const buckets = [];
  const add = (q, index, group) => {
    const remaining = numeric(q.remainingFraction);
    const label = ({ weekly: 'Haftalık', '5h': '5 saatlik', daily: 'Günlük' })[q.window] || q.displayName || q.modelId || 'Model kotası';
    windows.push(quotaWindow({ id: q.bucketId || `${group || 'model'}-${index}`, label, group,
      remainingPercent: remaining === undefined ? undefined : remaining * 100, resetAt: q.resetTime,
      ...(q.window ? { window: q.window } : {}), ...(q.modelId ? { modelId: q.modelId } : {}) }));
    buckets.push({ modelId: q.modelId || q.bucketId, remainingFraction: remaining, resetTime: q.resetTime });
  };
  for (const group of data.groups || []) (group.buckets || []).forEach((q, i) => add(q, i, group.displayName));
  (data.buckets || []).forEach((q, i) => add(q, i));
  return { windows, buckets };
}
