export function usageCost(usage,provider,model) {
  if(!usage)return null;
  const amount=value=>typeof value==='number' && Number.isFinite(value) && value>=0;
  const router=provider?.balance==='openrouter' || /^https:\/\/openrouter\.ai\//.test(provider?.baseUrl || '');
  const reported=usage.costUSD ?? ((router || usage.costCurrency==='USD')?usage.cost:undefined);
  if(amount(reported))return {amount:reported,source:'reported'};
  // OAuth subscription usage is not an API bill. Never infer a bill from its tokens.
  if(provider?.oauth || usage.reported===false || !amount(usage.input) || !amount(usage.output))return null;
  const rates=provider?.pricing?.[model];
  if(!rates || !amount(rates.input) || !amount(rates.output))return null;
  const cached=usage.cached ?? 0, written=usage.cacheWrite ?? 0;
  if(!amount(cached) || !amount(written) || cached+written>usage.input || cached>0 && !amount(rates.cacheRead) || written>0 && !amount(rates.cacheWrite))return null;
  const cost=((usage.input-cached-written)*rates.input+usage.output*rates.output+cached*(rates.cacheRead??0)+written*(rates.cacheWrite??0))/1e6;
  return Number.isFinite(cost)?{amount:cost,source:'estimated'}:null;
}
