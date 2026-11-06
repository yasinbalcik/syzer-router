// Canonical totals include cache tokens in input and reasoning tokens in output.
// Optional counters remain absent when a provider did not report them.
export const nonnegative = value => Number.isFinite(value) && value >= 0 ? value : undefined;
const present = (name, value) => value === undefined ? {} : { [name]: value };

export function canonicalUsage(value) {
  if (!value || typeof value !== 'object') return null;
  const input = nonnegative(value.input), output = nonnegative(value.output);
  let cached = nonnegative(value.cached), cacheWrite = nonnegative(value.cacheWrite), reasoning = nonnegative(value.reasoning);
  if (input !== undefined && (cached ?? 0) + (cacheWrite ?? 0) > input) { cached = undefined; cacheWrite = undefined; }
  if (output !== undefined && reasoning !== undefined && reasoning > output) reasoning = undefined;
  const cost = nonnegative(value.cost), costUSD = nonnegative(value.costUSD);
  const costCurrency = typeof value.costCurrency === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,15}$/.test(value.costCurrency) ? value.costCurrency.toUpperCase() : undefined;
  return { input, output, ...(value.reported === false || input === undefined || output === undefined ? {reported:false} : {}),
    ...present('cached',cached), ...present('cacheWrite',cacheWrite), ...present('reasoning',reasoning),
    ...present('cost',cost), ...present('costCurrency',costCurrency), ...present('costUSD',costUSD) };
}

const rawCost = usage => ({ cost: usage.cost, costCurrency: usage.cost_currency ?? usage.currency, costUSD: usage.cost_usd, reported: usage.reported });
export function chatUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  return canonicalUsage({ input:usage.prompt_tokens ?? usage.input_tokens, output:usage.completion_tokens ?? usage.output_tokens,
    cached:usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens,
    cacheWrite:usage.prompt_tokens_details?.cache_write_tokens ?? usage.cache_creation_input_tokens,
    reasoning:usage.completion_tokens_details?.reasoning_tokens, ...rawCost(usage) });
}
export function responsesUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  return canonicalUsage({ input:usage.input_tokens, output:usage.output_tokens,
    cached:usage.input_tokens_details?.cached_tokens, cacheWrite:usage.input_tokens_details?.cache_write_tokens,
    reasoning:usage.output_tokens_details?.reasoning_tokens, ...rawCost(usage) });
}
export function anthropicUsage(usage) {
  const raw = usage && typeof usage === 'object' ? usage : {};
  const base = nonnegative(raw.input_tokens), cached = nonnegative(raw.cache_read_input_tokens), cacheWrite = nonnegative(raw.cache_creation_input_tokens);
  const inputValid = base !== undefined && (raw.cache_read_input_tokens == null || cached !== undefined) && (raw.cache_creation_input_tokens == null || cacheWrite !== undefined);
  return canonicalUsage({ input:inputValid ? base + (cached ?? 0) + (cacheWrite ?? 0) : undefined,
    output:raw.output_tokens, cached, cacheWrite, reasoning:raw.output_tokens_details?.reasoning_tokens, ...rawCost(raw) });
}
export function geminiUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const candidates = nonnegative(usage.candidatesTokenCount), reasoning = nonnegative(usage.thoughtsTokenCount);
  const outputValid = candidates !== undefined && (usage.thoughtsTokenCount == null || reasoning !== undefined);
  return canonicalUsage({ input:usage.promptTokenCount, output:outputValid ? candidates + (reasoning ?? 0) : undefined,
    cached:usage.cachedContentTokenCount, reasoning, ...rawCost(usage) });
}

function outputCost(usage) {
  return { ...present('cost',usage.cost), ...present('cost_currency',usage.costCurrency), ...present('cost_usd',usage.costUSD), ...(usage.reported === false ? {reported:false} : {}) };
}
export function usageToChat(value) {
  const u = canonicalUsage(value); if (!u) return null;
  const prompt = { ...present('cached_tokens',u.cached), ...present('cache_write_tokens',u.cacheWrite) };
  return { ...present('prompt_tokens',u.input), ...present('completion_tokens',u.output),
    ...(u.input !== undefined && u.output !== undefined ? {total_tokens:u.input+u.output} : {}),
    ...(Object.keys(prompt).length ? {prompt_tokens_details:prompt} : {}),
    ...(u.reasoning !== undefined ? {completion_tokens_details:{reasoning_tokens:u.reasoning}} : {}), ...outputCost(u) };
}
export function usageToResponses(value) {
  const u = canonicalUsage(value); if (!u) return null;
  const prompt = { ...present('cached_tokens',u.cached), ...present('cache_write_tokens',u.cacheWrite) };
  return { ...present('input_tokens',u.input), ...present('output_tokens',u.output),
    ...(u.input !== undefined && u.output !== undefined ? {total_tokens:u.input+u.output} : {}),
    ...(Object.keys(prompt).length ? {input_tokens_details:prompt} : {}),
    ...(u.reasoning !== undefined ? {output_tokens_details:{reasoning_tokens:u.reasoning}} : {}), ...outputCost(u) };
}
export function usageToAnthropic(value) {
  const u = canonicalUsage(value);
  if (!u) return { input_tokens:0, output_tokens:0, reported:false };
  return { input_tokens:u.input === undefined ? 0 : u.input-(u.cached ?? 0)-(u.cacheWrite ?? 0), output_tokens:u.output ?? 0,
    ...present('cache_read_input_tokens',u.cached), ...present('cache_creation_input_tokens',u.cacheWrite),
    ...(u.reasoning !== undefined ? {output_tokens_details:{reasoning_tokens:u.reasoning}} : {}), ...outputCost(u), reported:u.reported !== false };
}
