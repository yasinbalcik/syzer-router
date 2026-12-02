import { platform, arch, release } from 'node:os';
import { RouterError } from './util.mjs';

const CONFIGS = {
  'opencode-go': { mode: 'opencode-go', deviceUrl: 'https://opencode.ai/console/auth/device/code', tokenUrl: 'https://opencode.ai/console/auth/device/token', clientId: 'opencode-cli', tokenEncoding: 'json' },
  kimi: { mode: 'kimi', deviceUrl: 'https://auth.kimi.com/api/oauth/device_authorization', tokenUrl: 'https://auth.kimi.com/api/oauth/token', clientId: '17e5f671-d194-4dfb-9706-5516cb48c098' },
  copilot: { mode: 'copilot', deviceUrl: 'https://github.com/login/device/code', tokenUrl: 'https://github.com/login/oauth/access_token', clientId: 'Iv1.b507a08c87ecfe98', scope: 'read:user' },
};
export const isDeviceOAuth = mode => Object.hasOwn(CONFIGS, mode || '');
export function deviceConfig(mode, region = 'global') {
  if (mode !== 'kimi') return { ...CONFIGS[mode] };
  if (!['global', 'mainland-cn'].includes(region)) throw new RouterError(400, 'Geçersiz Kimi bölgesi.');
  const origin = region === 'global' ? 'https://auth.kimi.ai' : 'https://auth.kimi.com';
  return { ...CONFIGS.kimi, region, deviceUrl: `${origin}/api/oauth/device_authorization`, tokenUrl: `${origin}/api/oauth/token` };
}
export const kimiBase = (region = 'global') => region === 'mainland-cn' ? 'https://api.kimi.com/coding/v1' : 'https://api.kimi.ai/coding/v1';
const ascii = value => value.replace(/[^\x20-\x7e]/g, '');
export function deviceHeaders(mode, deviceId) {
  return { accept: 'application/json', 'user-agent': 'SyzerRouter/0.1.0', ...(mode === 'kimi' ? {
    'X-Msh-Platform': 'kimi_cli', 'X-Msh-Version': '0.1.0', 'X-Msh-Device-Id': deviceId,
    'X-Msh-Device-Model': ascii(`${platform()} ${release()} ${arch()}`), 'X-Msh-Os-Version': ascii(release()), 'X-Msh-Device-Name': 'Syzer Router',
  } : { 'Editor-Version': 'syzer-router/0.1.0', 'Editor-Plugin-Version': 'syzer-router/0.1.0' }) };
}
async function readJson(r, allowArray = false) {
  try { const data = await r.json(); if (data && typeof data === 'object' && (allowArray || !Array.isArray(data))) return data; } catch {}
  throw new RouterError(502, `Hesap servisi geçersiz yanıt döndürdü (HTTP ${r.status}).`);
}
export async function deviceForm(config, fields, { fetch, signal, deviceId }) {
  const json = config.tokenEncoding === 'json';
  const body = { client_id: config.clientId, ...fields, ...(config.mode === 'opencode-go' && !fields.grant_type ? { supports_org_scope: true } : {}) };
  const r = await fetch(fields.grant_type ? config.tokenUrl : config.deviceUrl, { method: 'POST',
    headers: { ...deviceHeaders(config.mode, deviceId), 'content-type': json ? 'application/json' : 'application/x-www-form-urlencoded' },
    body: json ? JSON.stringify(body) : new URLSearchParams(body).toString(),
    redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000) });
  return { status: r.status, ok: r.ok, data: await readJson(r) };
}
function browserUri(value, mode) {
  let u; try {
    if (typeof value !== 'string' || !value.trim()) throw new Error();
    // OpenCode Console returns root-relative verification paths (/console/device).
    u = mode === 'opencode-go' ? new URL(value, 'https://opencode.ai/console/') : new URL(value);
  } catch { throw new RouterError(502, 'Geçersiz cihaz onay adresi.'); }
  const allowed = mode === 'opencode-go' ? ['opencode.ai'] : mode === 'copilot' ? ['github.com'] : ['auth.kimi.com', 'www.kimi.com', 'kimi.com', 'www.kimi.ai', 'kimi.ai', 'auth.kimi.ai'];
  if (u.protocol !== 'https:' || !allowed.includes(u.hostname) || u.username || u.password || u.hash || u.port) throw new RouterError(502, 'Cihaz onay adresi sağlayıcıyla eşleşmiyor.');
  return u.href;
}
export async function initializeDevice(config, options) {
  const result = await deviceForm(config, config.scope ? { scope: config.scope } : {}, options);
  const d = result.data;
  if (!result.ok || typeof d.device_code !== 'string' || !d.device_code || typeof d.user_code !== 'string' || !d.user_code || !Number.isFinite(d.expires_in) || d.expires_in <= 0) throw new RouterError(502, `Cihaz girişi başlatılamadı (HTTP ${result.status}).`);
  return { deviceCode: d.device_code, userCode: d.user_code,
    verificationUri: browserUri(d.verification_uri || d.verification_uri_complete, config.mode),
    authorizationUrl: browserUri(d.verification_uri_complete || d.verification_uri, config.mode),
    expiresIn: Math.min(d.expires_in, 1800), interval: Math.max(1, Number(d.interval) || 5) };
}
export async function authenticatedJson(url, token, { fetch, signal, headers = {}, allowArray = false }) {
  const r = await fetch(url, { headers: { ...headers, authorization: `Bearer ${token}`, accept: 'application/json' }, redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000) });
  if (!r.ok) throw new RouterError(r.status, `Hesap veya model erişimi alınamadı (HTTP ${r.status}). Aboneliği ve hesap iznini kontrol edin.`);
  return readJson(r, allowArray);
}
export function copilotEndpoint(value = 'https://api.githubcopilot.com') {
  let u; try { u = new URL(value); } catch { throw new RouterError(502, 'Geçersiz Copilot API adresi.'); }
  if (u.protocol !== 'https:' || !(u.hostname === 'api.githubcopilot.com' || u.hostname.endsWith('.githubcopilot.com')) || u.username || u.password || u.port || u.search || u.hash || !['/', ''].includes(u.pathname)) throw new RouterError(502, 'Copilot API adresi resmi alan adıyla eşleşmiyor.');
  return u.origin;
}
export async function copilotToken(githubToken, options, previous = {}) {
  const d = await authenticatedJson('https://api.github.com/copilot_internal/v2/token', githubToken, { ...options, headers: deviceHeaders('copilot') });
  const expiresAt = Number(d.expires_at) * 1000;
  if (typeof d.token !== 'string' || !d.token || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) throw new RouterError(401, 'Copilot model erişim tokenı alınamadı. Copilot erişimini kontrol edin.');
  return { ...previous, githubToken, accessToken: d.token, expiresAt, apiEndpoint: copilotEndpoint(d.endpoints?.api) };
}
export async function finishDevice(config, data, options, previous) {
  if (typeof data.access_token !== 'string' || !data.access_token) throw new RouterError(502, 'Hesap erişim tokenı eksik.');
  if (data.token_type && !/^bearer$/i.test(data.token_type)) throw new RouterError(502, 'Desteklenmeyen hesap token türü.');
  if (config.mode === 'opencode-go') {
    if (!Number.isFinite(data.expires_in) || data.expires_in <= 0 || typeof data.refresh_token !== 'string' || !data.refresh_token) throw new RouterError(502, 'OpenCode yenileme izni veya token süresi eksik.');
    const user = await authenticatedJson('https://opencode.ai/console/api/user', data.access_token, options);
    const orgs = await authenticatedJson('https://opencode.ai/console/api/orgs', data.access_token, { ...options, allowArray: true });
    if (typeof user.id !== 'string' || !user.id || !Array.isArray(orgs)) throw new RouterError(502, 'OpenCode hesap bilgileri geçersiz.');
    if (previous?.subject && previous.subject !== user.id) throw new RouterError(400, 'OpenCode hesabı önceki hesapla eşleşmiyor.');
    const org = data.org_id == null ? orgs.filter(o => typeof o?.id === 'string' && typeof o.name === 'string').sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))[0] : orgs.find(o => o.id === data.org_id);
    if (!org?.id) throw new RouterError(403, 'OpenCode çalışma alanı bulunamadı.');
    return { secret: { accessToken: data.access_token, refreshToken: data.refresh_token, expiresAt: Date.now() + data.expires_in * 1000, subject: user.id, orgId: org.id, clientId: config.clientId }, label: user.email || org.name };
  }
  if (config.mode === 'copilot') {
    const user = await authenticatedJson('https://api.github.com/user', data.access_token, options);
    if (!user.id || !user.login) throw new RouterError(401, 'GitHub hesap kimliği doğrulanamadı.');
    if (previous?.subject && previous.subject !== String(user.id)) throw new RouterError(400, 'GitHub hesabı önceki hesapla eşleşmiyor.');
    const secret = await copilotToken(data.access_token, options, { subject: String(user.id), clientId: config.clientId });
    return { secret, label: user.login };
  }
  if (!Number.isFinite(Number(data.expires_in)) || Number(data.expires_in) <= 0 || typeof data.refresh_token !== 'string' || !data.refresh_token) throw new RouterError(502, 'Kimi yenileme tokenı veya geçerlilik süresi eksik.');
  const user = await authenticatedJson(`${kimiBase(config.region)}/me`, data.access_token, options);
  const subject = user.user_id || user.global_id;
  if (typeof subject !== 'string' || !subject) throw new RouterError(401, 'Kimi hesap kimliği doğrulanamadı.');
  if (previous?.subject && previous.subject !== subject) throw new RouterError(400, 'Kimi hesabı önceki hesapla eşleşmiyor.');
  return { secret: { accessToken: data.access_token, refreshToken: data.refresh_token, expiresAt: Date.now() + Number(data.expires_in) * 1000,
    clientId: config.clientId, subject, deviceId: options.deviceId, region: config.region }, label: user.nickname || user.email };
}
