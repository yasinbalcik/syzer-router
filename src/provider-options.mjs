import { RouterError } from './util.mjs';

const pathPattern = /^(?!.*(?:__proto__|prototype|constructor))(?:[A-Za-z0-9_-]+)(?:\.[A-Za-z0-9_-]+)*$/;
export function providerOptions(input, baseUrl) {
  const result = {};
  if ('quotaQuery' in input) {
    if (!input.quotaQuery) result.quotaQuery = null;
    else {
      const q=input.quotaQuery;
      if(typeof q!=='object' || Array.isArray(q) || typeof q.url!=='string' || !q.url.trim())throw new RouterError(400,'Geçerli bir bakiye sorgu adresi girin.');
      let base,url;try{base=new URL(baseUrl);url=new URL(q.url,base);}catch{throw new RouterError(400,'Bakiye sorgu adresi geçersiz.');}
      if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.hash || (url.origin!==base.origin && (q.allowCrossOrigin!==true || url.protocol!=='https:'))) throw new RouterError(400,'Bakiye adresi aynı sunucuda olmalı; farklı HTTPS sunucusuna anahtar göndermek için açık izin verin.');
      if (typeof q.balancePath!=='string' || !pathPattern.test(q.balancePath) || q.balancePath.length>150 || typeof q.currency!=='string' || !q.currency.trim() || q.currency.length>24 || !Number.isFinite(q.multiplier??1) || (q.multiplier??1)<=0 || (q.multiplier??1)>1e9) throw new RouterError(400,'Bakiye alanı, birim veya çarpan geçersiz.');
      result.quotaQuery={url:url.href,balancePath:q.balancePath,currency:q.currency.trim(),multiplier:q.multiplier??1,allowCrossOrigin:q.allowCrossOrigin===true};
    }
  }
  if ('pricing' in input) {
    const prices=input.pricing;
    if (!prices || typeof prices!=='object' || Array.isArray(prices) || Object.keys(prices).length>200) throw new RouterError(400,'Model fiyatları geçersiz.');
    result.pricing={};
    for(const [model,rates] of Object.entries(prices)) {
      if (!model || model.length>200 || ['__proto__','constructor','prototype'].includes(model) || !rates || typeof rates!=='object' || Array.isArray(rates) || !Number.isFinite(rates.input) || !Number.isFinite(rates.output) || Object.entries(rates).some(([key,value])=>!['input','output','cacheRead','cacheWrite'].includes(key) || !Number.isFinite(value) || value<0 || value>1e9)) throw new RouterError(400,'Her model için geçerli giriş/çıkış fiyatı girin (USD / 1 milyon token).');
      result.pricing[model]={...rates};
    }
  }
  return result;
}

export async function queryCustomQuota(provider, account, adapter, fetch) {
  const q=providerOptions({quotaQuery:provider.quotaQuery},provider.baseUrl).quotaQuery;
  const response=await fetch(q.url,{method:'GET',headers:adapter.headers(provider,account),redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)});
  if (!response.ok) {await response.body?.cancel();throw new RouterError(response.status,`Özel bakiye sorgusu başarısız (HTTP ${response.status}).`,{retryAfter:response.headers.get('retry-after')});}
  let data;try{data=await response.json();}catch{throw new RouterError(502,'Bakiye yanıtı geçerli JSON değil.');}
  let value=data;
  for(const key of q.balancePath.split('.')) {if(value===null || typeof value!=='object' || !Object.hasOwn(value,key))throw new RouterError(502,'Yapılandırılan bakiye alanı yanıtta bulunamadı.');value=value[key];}
  const number=typeof value==='number'?value:typeof value==='string' && value.trim()?Number(value):NaN;
  const amount=number*q.multiplier;
  if(!Number.isFinite(amount) || amount<0)throw new RouterError(502,'Bakiye alanı geçerli bir tutar değil.');
  return {available:amount>0,balance:{amount,currency:q.currency},source:'custom'};
}
