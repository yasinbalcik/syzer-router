import { RouterError } from './util.mjs';

const SCOPES = ['https://www.googleapis.com/auth/cloud-platform', 'https://www.googleapis.com/auth/userinfo.email', 'https://www.googleapis.com/auth/userinfo.profile'];
// Installed-application client credentials are published with the upstream clients.
// They identify the application; user access/refresh tokens remain encrypted separately.
const CLIENTS = {
  'gemini-oauth': { id: '681255809395-oo8ft2oprdrnp9e3aqf6av3hmdib135j.apps.googleusercontent.com', secret: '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' },
  antigravity: { id: '1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com', secret: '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' },
};
export const isGoogleOAuth = mode => Object.hasOwn(CLIENTS, mode || '');
export const googleClientSecret = mode => CLIENTS[mode]?.secret;
export function googleOAuthConfig(mode) {
  const antigravity = mode === 'antigravity';
  return { mode, authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: 'https://oauth2.googleapis.com/token',
    clientId: CLIENTS[mode].id, scope: [...SCOPES, ...(antigravity ? ['https://www.googleapis.com/auth/cclog', 'https://www.googleapis.com/auth/experimentsandconfigs'] : [])].join(' '),
    callbackPort: 0, callbackHost: '127.0.0.1', callbackPath: antigravity ? '/oauth-callback' : '/oauth2callback' };
}

export function googleBase(mode) {
  return mode === 'antigravity' ? 'https://daily-cloudcode-pa.googleapis.com' : 'https://cloudcode-pa.googleapis.com';
}
export function googleHeaders(mode, accessToken) {
  return { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json',
    'user-agent': mode === 'antigravity' ? 'antigravity/hub/2.24.0 (aidev_client; os_type=windows; arch=amd64) SyzerRouter/0.1.0' : 'SyzerRouter/0.1.0' };
}

export async function googleRpc(mode, accessToken, method, body, { fetch = globalThis.fetch, signal } = {}) {
  const r = await fetch(`${googleBase(mode)}/v1internal:${method}`, { method: 'POST', headers: googleHeaders(mode, accessToken),
    body: JSON.stringify(body), signal: signal || AbortSignal.timeout(30000), redirect: 'error' });
  if (!r.ok) throw new RouterError(r.status, `Google ${method} isteği başarısız (HTTP ${r.status}). Hesabın erişimini ve proje ayarını kontrol edin.`, { retryAfter: r.headers.get('retry-after') });
  return r.json();
}

const projectOf = value => typeof value === 'string' ? value : value?.id;
export async function googleAccount(mode, tokens, { fetch = globalThis.fetch, projectId = '', expectedSubject, isActive = () => true } = {}) {
  const r = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', { headers: { authorization: `Bearer ${tokens.access_token}` }, signal: AbortSignal.timeout(30000), redirect: 'error' });
  if (!r.ok) throw new RouterError(401, `Google hesap bilgisi alınamadı (HTTP ${r.status}).`);
  const identity = await r.json();
  if (typeof identity.id !== 'string' || !identity.id) throw new RouterError(401, 'Google hesap kimliği doğrulanamadı.');
  if (expectedSubject && expectedSubject !== identity.id) throw new RouterError(400, 'Google hesabı önceki hesapla eşleşmiyor. Yeni hesabı ayrı ekleyin.');
  const metadata = mode === 'antigravity' ? { ideType: 'ANTIGRAVITY' } : { ideType: 'IDE_UNSPECIFIED', platform: 'PLATFORM_UNSPECIFIED', pluginType: 'GEMINI' };
  const rpc = (method, body) => { if (!isActive()) throw new RouterError(400, 'Google girişi iptal edildi.'); return googleRpc(mode, tokens.access_token, method, body, { fetch }); };
  const loaded = await rpc('loadCodeAssist', { metadata, ...(projectId ? { cloudaicompanionProject: projectId } : {}) });
  let project = projectOf(loaded.cloudaicompanionProject);
  if (!project && loaded.currentTier && projectId) project = projectId;
  if (!project) {
    const tier = loaded.currentTier || loaded.allowedTiers?.find(t => t.isDefault) || loaded.allowedTiers?.find(t => t.id === 'free-tier');
    if (tier?.privacyNotice?.showNotice || tier?.hasAcceptedTos === false) throw new RouterError(400, 'Önce resmi Gemini CLI / Antigravity uygulamasında hesap kurulumunu ve gösterilen koşulları tamamlayın.');
    if (!tier?.id) throw new RouterError(403, 'Bu Google hesabı için uygun kullanım katmanı bulunamadı. Resmi uygulamada hesap erişimini kontrol edin.');
    const userProjectRequired = tier.userDefinedCloudaicompanionProject ?? tier.id !== 'free-tier';
    if (userProjectRequired && !projectId) throw new RouterError(400, mode === 'gemini-oauth'
      ? 'Gemini CLI için Code Assist lisansı ve Google Cloud Proje ID gerekli. Kişisel Google AI / Gemini erişimi için bağlı Antigravity hesabındaki Gemini modellerini kullanın.'
      : 'Bu hesap için Google Cloud Proje ID gerekli. Giriş penceresinde proje bilgisini girin.');
    let op = await rpc('onboardUser', { tierId: tier.id, metadata, ...(userProjectRequired ? { cloudaicompanionProject: projectId } : {}) });
    for (let attempt = 0; !op.done && op.name && attempt < 12; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 500));
      if (!isActive()) throw new RouterError(400, 'Google girişi iptal edildi.');
      if (!/^operations\/[a-zA-Z0-9_./-]+$/.test(op.name) || op.name.includes('..')) throw new RouterError(502, 'Google proje işlemi geçersiz.');
      const status = await fetch(`${googleBase(mode)}/v1internal/${op.name}`, { headers: googleHeaders(mode, tokens.access_token), redirect: 'error', signal: AbortSignal.timeout(10000) });
      if (!status.ok) throw new RouterError(502, 'Google proje kurulumu sorgulanamadı.');
      op = await status.json();
    }
    if (op.error) throw new RouterError(403, 'Google proje kurulumu reddedildi. Resmi uygulamada hesap kurulumunu kontrol edin.');
    project = projectOf(op.response?.cloudaicompanionProject);
  }
  if (!project) throw new RouterError(400, 'Google Cloud Proje ID bulunamadı. Resmi uygulamada hesabı etkinleştirin veya giriş penceresine Proje ID girin.');
  return { subject: identity.id, email: identity.email, projectId: project };
}
