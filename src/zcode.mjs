// ZCode's public CLI polling contract; account credentials stay separate from inference PATs.
import { randomBytes } from 'node:crypto';
import { RouterError } from './util.mjs';

const BASE = 'https://zcode.z.ai/api/v1';
const BIZ = 'https://api.z.ai';
const invalid = () => new RouterError(502, 'ZCode hesap servisi geçersiz yanıt döndürdü.');
const text = v => typeof v === 'string' && v.trim().length > 0;
export const zcodeConfig = () => ({ mode: 'zcode' });
async function request(url, { fetch, signal, token, body, raw = false }) {
  signal?.throwIfAborted();
  const r = await fetch(url, { method: body === undefined ? 'GET' : 'POST', redirect: 'error',
    headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'SyzerRouter/0.1.2', ...(token ? { authorization: raw ? token : `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000) });
  let d; try { d = await r.json(); } catch { throw invalid(); }
  signal?.throwIfAborted();
  if (!r.ok || ![0, 200, '0', '200'].includes(d?.code) || d.success === false) {
    throw new RouterError(d?.code === 3004 ? 401 : r.ok ? 502 : r.status, d?.code === 3004 ? 'ZCode giriş süresi doldu. Yeniden giriş yapın.' : `ZCode hesap isteği başarısız (HTTP ${r.status}).`);
  }
  if (!d.data || typeof d.data !== 'object') throw invalid();
  return d.data;
}
export async function initializeZcode(options) {
  const pollToken = randomBytes(32).toString('hex');
  const d = await request(`${BASE}/oauth/cli/init`, { ...options, token: pollToken, body: { provider: 'zai' } });
  let u; try { u = new URL(d.authorize_url); } catch { throw invalid(); }
  if (u.protocol !== 'https:' || !['zcode.z.ai', 'chat.z.ai', 'z.ai', 'api.z.ai'].includes(u.hostname) || u.username || u.password || u.port || u.hash) throw invalid();
  const lifetime = d.expires_at - (Number.isFinite(d.server_time) ? d.server_time : Date.now() / 1000);
  if (!text(d.flow_id) || !Number.isFinite(lifetime) || lifetime <= 0 || !Number.isFinite(d.poll_interval_sec) || d.poll_interval_sec < 1) throw invalid();
  return { flowId: d.flow_id, pollToken, authorizationUrl: u.href, expiresIn: Math.min(lifetime, 1800), interval: Math.min(d.poll_interval_sec, 60) };
}
export async function pollZcode(device, options, previous) {
  const d = await request(`${BASE}/oauth/cli/poll/${encodeURIComponent(device.flowId)}`, { ...options, token: device.pollToken });
  if (d.status === 'pending') return null;
  if (d.status === 'failed') throw new RouterError(401, 'ZCode girişi onaylanmadı. Yeniden deneyin.');
  const accessToken = d.zai?.access_token || d.zai?.accessToken;
  if (d.status !== 'ready' || !text(d.token) || !text(d.user?.user_id) || !text(accessToken)) throw invalid();
  if (previous?.subject && previous.subject !== d.user.user_id) throw new RouterError(400, 'ZCode hesabı önceki hesapla eşleşmiyor.');
  const secret = { sessionType: 'zcode', accessToken, subject: d.user.user_id };
  // Verify model access before persisting the login. PATs remain only in memory.
  await zcodeProjectToken(secret, options);
  return { secret, label: d.user.name || d.user.email };
}

// Weak keys tie cached project tokens to the decrypted account lifetime.
const projects = new WeakMap();
export async function zcodeProjectToken(secret, options) {
  const old = projects.get(secret);
  if (old?.expiresAt > Date.now() + 120000) return old.token;
  if (old?.pending) return old.pending;
  const pending = (async () => {
    const login = await request(`${BIZ}/api/auth/z/login`, { ...options, body: { token: secret.accessToken } });
    const token = login.access_token || login.accessToken;
    if (!text(token)) throw invalid();
    const customer = await request(`${BIZ}/api/biz/customer/getCustomerInfo`, { ...options, token, raw: true });
    const orgs = customer.organizations?.filter(o => text(o.organizationId) && o.projects?.some(p => text(p.projectId) && String(p.projectType) !== '2'));
    const org = orgs?.find(o => o.organizationName?.includes('默认机构')) || orgs?.[0];
    const ps = org?.projects.filter(p => text(p.projectId) && String(p.projectType) !== '2');
    const project = ps?.find(p => p.projectName?.includes('默认项目')) || ps?.[0];
    if (!org || !project) throw new RouterError(403, 'ZCode Coding Plan projesi bulunamadı.');
    const url = `${BIZ}/api/biz/v1/organization/${encodeURIComponent(org.organizationId)}/projects/${encodeURIComponent(project.projectId)}/api_keys`;
    const keys = await request(url, { ...options, token });
    if (!Array.isArray(keys)) throw invalid();
    const key = keys.find(k => k.name === 'zcode-api-key') || await request(url, { ...options, token, body: { name: 'zcode-api-key', usageScene: 1 } });
    if (!text(key.apiKey)) throw invalid();
    const started = Date.now();
    const pat = await request(`${url}/${encodeURIComponent(key.apiKey)}/access_tokens`, { ...options, token, body: { clientType: 'zcode', clientVersion: '0.1.2' } });
    const expiresAt = Math.min(pat.expiresAt * 1000, started + pat.expiresIn * 1000);
    if (pat.enable === false) throw new RouterError(403, 'ZCode proje erişimi kapalı.');
    if (!text(pat.accessToken) || pat.tokenType !== 'Bearer' || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) throw invalid();
    projects.set(secret, { token: pat.accessToken, expiresAt });
    return pat.accessToken;
  })();
  projects.set(secret, { pending });
  try { return await pending; } catch (err) { projects.delete(secret); throw err; }
}
