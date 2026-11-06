import { platform, arch, release } from 'node:os';
import { RouterError } from './util.mjs';

export const DEEPSEEK_PLATFORM = 'https://platform.deepseek.com';
export const deepseekOAuthConfig = () => ({ mode: 'deepseek', callbackPort: 0, callbackPath: '/oauth/callback' });
export function deepseekClientHeaders() {
  return { 'x-client-bundle-id': '', 'x-client-platform': platform() === 'win32' ? 'desktop-win' : platform() === 'darwin' ? 'desktop-mac' : 'web',
    'x-client-version': '0.1.0', 'x-client-locale': 'en_US', 'x-client-timezone-offset': String(-new Date().getTimezoneOffset() * 60) };
}
export function deepseekBrowserUrl(value, path) {
  let u; try { u = new URL(value); } catch { throw new RouterError(502, 'DeepSeek geçersiz tarayıcı adresi döndürdü.'); }
  if (u.origin !== DEEPSEEK_PLATFORM || u.pathname !== path || u.username || u.password || u.hash) throw new RouterError(502, 'DeepSeek tarayıcı adresi resmi giriş adresiyle eşleşmiyor.');
  return u.href;
}
export async function deepseekPlatform(path, { body, token, fetch = globalThis.fetch, signal } = {}) {
  const r = await fetch(`${DEEPSEEK_PLATFORM}${path}`, { method: body === undefined ? 'GET' : 'POST',
    headers: { ...deepseekClientHeaders(), 'content-type': 'application/json', ...(token ? { 'x-dsh-auth-token': token } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), redirect: 'error', signal: signal || AbortSignal.timeout(30000) });
  let data;
  try {
    const chunks = []; let size = 0;
    for await (const chunk of r.body || []) { size += chunk.length; if (size > 65536) throw new Error(); chunks.push(chunk); }
    data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch { throw new RouterError(r.status === 401 ? 401 : 502, `DeepSeek yanıtı okunamadı (HTTP ${r.status}).`); }
  if (r.status === 401 || data.code === 40003) throw new RouterError(401, 'DeepSeek oturumu sona erdi. Yeniden giriş yapın.');
  if (!r.ok || data.code !== 0 || data.data?.biz_code !== 0) {
    const code = Number.isInteger(data.data?.biz_code) ? data.data.biz_code : Number.isInteger(data.code) ? data.code : undefined;
    throw new RouterError(r.ok ? 502 : r.status, `DeepSeek hesap işlemi başarısız (HTTP ${r.status}${code === undefined ? '' : ` · kod ${code}`}).`);
  }
  return data.data.biz_data;
}
export async function initializeDeepseek(p, { fetch }) {
  const init = await deepseekPlatform('/auth-api/v0/dsh/auth_init', { fetch, body: {
    code_challenge: p.challenge, code_challenge_method: 'S256', state: p.state,
    redirect_uri: p.redirectUri, locale: 'en_US', login_source: 'desktop',
  } });
  if (typeof init?.authorize_id !== 'string' || !init.authorize_id || !Number.isFinite(init.expires_in) || init.expires_in <= 0) throw new RouterError(502, 'DeepSeek giriş başlangıç yanıtı geçersiz.');
  p.authorizeId = init.authorize_id;
  return { authorizationUrl: deepseekBrowserUrl(init.authorize_url, '/dsh/authorize'), timeout: Math.min(300000, init.expires_in * 1000) };
}
export async function exchangeDeepseek(p, code, { fetch, deviceId }) {
  const result = await deepseekPlatform('/auth-api/v0/dsh/auth_exchange', { fetch, body: {
    code, code_verifier: p.verifier, redirect_uri: p.redirectUri, device_id: deviceId,
    device_model: `${platform()}-${arch()}`, os_version: `${platform()} ${release()}`,
  } });
  if (typeof result?.token !== 'string' || !/^[\x21-\x7e]+$/.test(result.token)) throw new RouterError(502, 'DeepSeek hesap tokenı alınamadı.');
  const completionUrl = new URL(deepseekBrowserUrl(result.authorized_url, '/dsh/authorized'));
  completionUrl.searchParams.set('login_source', 'desktop');
  const user = result.user?.id ? result.user : await deepseekPlatform('/auth-api/v0/users/current', { fetch, token: result.token });
  if (p.previous?.subject && p.previous.subject !== user?.id) throw new RouterError(400, 'DeepSeek hesabı önceki hesapla eşleşmiyor. Yeni hesabı ayrı ekleyin.');
  return { secret: { sessionType: 'deepseek-account', sessionToken: result.token, issuer: DEEPSEEK_PLATFORM,
    subject: typeof user?.id === 'string' ? user.id : undefined }, label: user?.id_profile?.name || user?.email,
    completionUrl: completionUrl.href };
}
export const cancelDeepseek = (p, fetch) => deepseekPlatform('/auth-api/v0/dsh/auth_cancel', { fetch, body: { authorize_id: p.authorizeId, code_verifier: p.verifier }, signal: AbortSignal.timeout(10000) });
