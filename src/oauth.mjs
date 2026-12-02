import http from 'node:http';
import { createHash, randomBytes, randomUUID, createPublicKey, verify } from 'node:crypto';
import { RouterError } from './util.mjs';
import { isGoogleOAuth, googleOAuthConfig, googleClientSecret, googleAccount } from './google.mjs';
import { deepseekOAuthConfig, initializeDeepseek, exchangeDeepseek, cancelDeepseek, DEEPSEEK_PLATFORM } from './deepseek-account.mjs';
import { isDeviceOAuth, deviceConfig, initializeDevice, deviceForm, finishDevice, copilotToken } from './device-oauth.mjs';
import { zcodeConfig, initializeZcode, pollZcode } from './zcode.mjs';

const random = () => randomBytes(32).toString('base64url');
const fail = message => new RouterError(400, message);
const CODEX = {
  authorizationUrl: 'https://auth.openai.com/api/accounts/authorize',
  tokenUrl: 'https://auth.openai.com/api/accounts/oauth/token',
  clientId: 'dynamic_agent_client',
  scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
  resource: 'https://api.openai.com/v1',
};
// Codex CLI OAuth is distinct from dynamically registered SIWC API clients.
const CODEX_CLI = {
  authorizationUrl: 'https://auth.openai.com/oauth/authorize', tokenUrl: 'https://auth.openai.com/oauth/token',
  clientId: 'app_EMoamEEZ73f0CkXaXp7hrann', scope: 'openid profile email offline_access',
  callbackPort: 1455, fallbackPort: 1457, mode: 'codex',
};
const CLAUDE = {
  authorizationUrl: 'https://claude.com/cai/oauth/authorize', tokenUrl: 'https://platform.claude.com/v1/oauth/token',
  clientId: '9d1c250a-e61b-44d9-88ed-5944d1962f5e', scope: 'user:profile user:inference',
  redirectUri: 'https://platform.claude.com/oauth/code/callback', tokenEncoding: 'json',
};
const GROK = {
  authorizationUrl: 'https://auth.x.ai/oauth2/authorize', tokenUrl: 'https://auth.x.ai/oauth2/token',
  clientId: 'b1a00492-073a-47ea-816f-4c329264a828',
  scope: 'openid profile email offline_access grok-cli:access api:access',
  callbackPath: '/callback', issuer: 'https://auth.x.ai', jwksUrl: 'https://auth.x.ai/.well-known/jwks.json',
};
const OAUTH_ERRORS = new Set(['invalid_request', 'invalid_grant', 'invalid_client', 'invalid_scope', 'unauthorized_client', 'unsupported_grant_type', 'access_denied', 'server_error', 'temporarily_unavailable', 'missing_required_parameter']);

function secureUrl(value, field) {
  let u; try { u = new URL(value); } catch { throw fail(`${field}: geçerli bir HTTPS adresi girin.`); }
  if (u.protocol !== 'https:' || u.username || u.password || u.hash) throw fail(`${field}: HTTPS gerekli; kullanıcı bilgisi ve fragment kullanılamaz.`);
  return u.href;
}

export function oauthConfig(input, { codex = false, mode } = {}) {
  if (mode === 'zcode') return zcodeConfig();
  if (isDeviceOAuth(mode)) return deviceConfig(mode);
  if (mode === 'deepseek') return deepseekOAuthConfig();
  if (isGoogleOAuth(mode)) return googleOAuthConfig(mode);
  if (codex) return { ...CODEX, mode: 'chatgpt', callbackPort: 0 };
  if (mode === 'codex') return { ...CODEX_CLI };
  if (mode === 'claude') return { ...CLAUDE, mode, callbackPort: 0 };
  if (mode === 'grok') return { ...GROK, mode, callbackPort: 0 };
  if (!input || typeof input.clientId !== 'string' || !input.clientId.trim()) throw fail('OAuth için servise kayıtlı Client ID gerekli.');
  const callbackPort = Number(input.callbackPort || 0);
  if (!Number.isInteger(callbackPort) || callbackPort < 0 || callbackPort > 65535) throw fail('Geçersiz OAuth callback portu.');
  return {
    mode: 'pkce', authorizationUrl: secureUrl(input.authorizationUrl, 'Yetkilendirme URL'),
    tokenUrl: secureUrl(input.tokenUrl, 'Token URL'), clientId: input.clientId.trim(),
    scope: String(input.scope || '').trim(), callbackPort,
  };
}

// Tokens never cross IPC. Only the authorization URL and transaction status do.
export class OAuth {
  constructor({ store, fetch = globalThis.fetch, now = () => Date.now(), saveAccount }) {
    this.store = store; this.fetch = fetch; this.now = now; this.saveAccount = saveAccount;
    this.pending = new Map(); this.refreshing = new Map();
  }

  async start(provider, { label = '', accountId, retryId, projectId = '', region } = {}) {
    const config = provider.oauth;
    if (!config) throw fail('Bu sağlayıcı OAuth ile yapılandırılmamış.');
    // Limit outstanding listeners, including abandoned browser flows.
    if ([...this.pending.values()].filter(p => p.status === 'pending').length >= 8) throw fail('Önce bekleyen OAuth girişlerini kapatın.');
    const p = { id: random(), providerId: provider.id, config, state: random(), nonce: random(), verifier: random(), status: 'pending', label, accountId };
    if (projectId && !/^[a-zA-Z0-9_.:-]{1,128}$/.test(projectId)) throw fail('Geçersiz Google Cloud Proje ID.');
    p.projectId = projectId;
    if (accountId) {
      const a = this.store.get().accounts[accountId];
      if (!a || a.providerId !== provider.id || a.authType !== 'oauth') throw fail('OAuth hesabı bulunamadı.');
      p.previous = await this.store.decryptSecret(a.secret);
    }
    if (config.mode === 'chatgpt') {
      await this.store.update(d => ({ ...d, oauthHostId: d.oauthHostId || `urn:uuid:${randomUUID()}` }));
    }
    if (isDeviceOAuth(config.mode) || config.mode === 'zcode') {
      if (config.mode === 'kimi') p.config = deviceConfig('kimi', region || p.previous?.region || config.region || 'global');
      return this.startDevice(p);
    }
    if (config.redirectUri) p.redirectUri = config.redirectUri;
    else {
    const server = http.createServer((req, res) => { this.callback(p, req, res).catch(() => {
      this.finish(p, 'error', 'OAuth girişi tamamlanamadı.');
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Giriş tamamlanamadı. Syzer Router ekranını kontrol edin.');
    }); });
    p.server = server;
    const listen = port => new Promise((resolve, reject) => {
      const onError = err => { server.removeListener('listening', onReady); reject(err); };
      const onReady = () => { server.removeListener('error', onError); resolve(); };
      server.once('error', onError); server.once('listening', onReady); server.listen(port, '127.0.0.1');
    });
    // Google desktop OAuth accepts an OS-assigned loopback port. Never reuse
    // the legacy fixed port, including in providers saved by older versions:
    // a delayed redirect from an old tab must not reach the next login.
    try { await listen(isGoogleOAuth(config.mode) ? 0 : config.callbackPort); }
    catch (err) {
      if (err.code === 'EADDRINUSE' && config.fallbackPort && !isGoogleOAuth(config.mode)) {
        try { await listen(config.fallbackPort); }
        catch { throw fail('Codex giriş portları (1455 ve 1457) kullanımda. Diğer giriş penceresini kapatıp yeniden deneyin.'); }
      } else {
        server.close();
        if (isGoogleOAuth(config.mode)) throw fail('Google giriş dönüş sunucusu açılamadı. Güvenlik duvarını kontrol edip yeniden deneyin.');
        throw err;
      }
    }
    server.on('error', () => this.finish(p, 'error', 'OAuth callback sunucusu kapandı.'));
    const callbackHost = isGoogleOAuth(config.mode) ? '127.0.0.1' : config.callbackHost || '127.0.0.1';
    p.redirectUri = `http://${callbackHost}:${server.address().port}${config.callbackPath || '/auth/callback'}`;
    }
    if (config.mode === 'deepseek') {
      this.pending.set(p.id, p);
      try {
        p.challenge = createHash('sha256').update(p.verifier).digest('base64url');
        const init = await initializeDeepseek(p, { fetch: this.fetch });
        p.timer = setTimeout(() => this.finish(p, 'error', 'DeepSeek girişi zaman aşımına uğradı.'), init.timeout);
        p.timer.unref(); p.server.unref();
        return { id: p.id, authorizationUrl: init.authorizationUrl, redirectUri: p.redirectUri, manual: false };
      } catch (err) { this.loginError(p, err); throw err; }
    }
    const u = new URL(config.authorizationUrl);
    const retry = this.pending.get(retryId);
    p.clientId = p.previous?.clientId || (retry?.providerId === provider.id && retry.status === 'error' ? retry.issuedClientId : null) || config.clientId;
    const params = { client_id: p.clientId, response_type: 'code', redirect_uri: p.redirectUri, scope: config.scope,
      state: p.state, code_challenge: createHash('sha256').update(p.verifier).digest('base64url'), code_challenge_method: 'S256' };
    if (config.mode === 'chatgpt') {
      Object.assign(params, { nonce: p.nonce, resource: config.resource, ext_agent_host_id: this.store.get().oauthHostId });
      if (p.clientId === 'dynamic_agent_client') params.agent_name_hint = 'Syzer Router';
      if (p.previous?.idToken) params.id_token_hint = p.previous.idToken;
    }
    if (config.mode === 'claude') params.code = 'true';
    if (config.mode === 'codex') Object.assign(params, { id_token_add_organizations: 'true', codex_cli_simplified_flow: 'true', originator: 'syzer-router' });
    if (config.mode === 'grok') { params.nonce = p.nonce; params.referrer = 'syzer-router'; }
    if (isGoogleOAuth(config.mode)) Object.assign(params, { access_type: 'offline', prompt: accountId ? 'consent' : 'consent select_account',
      ...(p.previous?.email ? { login_hint: p.previous.email } : {}) });
    for (const [key, value] of Object.entries(params)) if (value) u.searchParams.set(key, value);
    this.pending.set(p.id, p);
    p.timer = setTimeout(() => this.finish(p, 'error', 'OAuth girişi zaman aşımına uğradı.'), 5 * 60_000);
    p.timer.unref(); p.server?.unref();
    return { id: p.id, authorizationUrl: u.href, redirectUri: p.redirectUri, manual: !!config.redirectUri };
  }

  status(id) {
    const p = this.pending.get(id);
    if (!p) throw fail('OAuth giriş oturumu bulunamadı.');
    return { status: p.status, error: p.error, accountId: p.savedId, diagnostic: p.diagnostic,
      ...(p.device && p.status === 'pending' ? { userCode: p.device.userCode, verificationUri: p.device.verificationUri } : {}) };
  }

  async startDevice(p) {
    await this.store.update(d => ({ ...d, oauthDeviceId: d.oauthDeviceId || randomUUID() }));
    p.deviceId = this.store.get().oauthDeviceId;
    p.controller = new AbortController(); this.pending.set(p.id, p);
    try {
      const options = { fetch: this.fetch, signal: p.controller.signal, deviceId: p.deviceId };
      const device = p.config.mode === 'zcode' ? await initializeZcode(options) : await initializeDevice(p.config, options);
      if (p.status !== 'pending') throw fail('Hesap girişi iptal edildi.');
      p.device = device;
      p.timer = setTimeout(() => this.finish(p, 'error', 'Cihaz giriş kodunun süresi doldu. Yeniden giriş başlatın.'), p.device.expiresIn * 1000);
      p.timer.unref();
      this.scheduleDevice(p);
      return { id: p.id, authorizationUrl: p.device.authorizationUrl, manual: false, userCode: p.device.userCode, verificationUri: p.device.verificationUri };
    } catch (err) { this.loginError(p, err); throw err; }
  }

  scheduleDevice(p) {
    p.pollTimer = setTimeout(() => this.pollDevice(p), p.device.interval * 1000); p.pollTimer.unref();
  }

  async pollDevice(p) {
    if (p.status !== 'pending' || p.polling) return;
    clearTimeout(p.pollTimer); p.polling = true;
    try {
      const options = { fetch: this.fetch, signal: p.controller.signal, deviceId: p.deviceId };
      if (p.config.mode === 'zcode') {
        const account = await pollZcode(p.device, options, p.previous);
        if (p.status !== 'pending') return;
        if (!account) { this.scheduleDevice(p); return; }
        p.savedId = await this.saveAccount(p.providerId, { secret: account.secret, label: p.label || account.label, accountId: p.accountId, isActive: () => p.status === 'pending' });
        this.finish(p, 'complete'); return;
      }
      const result = await deviceForm(p.config, { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: p.device.deviceCode }, options);
      if (p.status !== 'pending') return;
      if (result.ok && result.data.access_token) {
        const account = await finishDevice(p.config, result.data, options, p.previous);
        if (p.status !== 'pending') return;
        p.savedId = await this.saveAccount(p.providerId, { secret: account.secret, label: p.label || account.label, accountId: p.accountId, isActive: () => p.status === 'pending' });
        this.finish(p, 'complete'); return;
      }
      const code = result.data.error;
      if (code === 'slow_down') p.device.interval += 5;
      else if (code !== 'authorization_pending') throw new RouterError(401, code === 'access_denied' ? 'Hesap girişi onaylanmadı.' : code === 'expired_token' ? 'Cihaz giriş kodunun süresi doldu.' : `Cihaz girişi başarısız (HTTP ${result.status}).`);
      this.scheduleDevice(p);
    } catch (err) { if (p.status === 'pending') this.loginError(p, err); }
    finally { p.polling = false; }
  }

  finish(p, status, error) {
    if (p.status !== 'pending') return;
    if (p.config.mode === 'deepseek' && status !== 'complete' && p.authorizeId && p.verifier) cancelDeepseek(p, this.fetch).catch(() => {});
    p.status = status; p.error = error; clearTimeout(p.timer); p.server?.close();
    clearTimeout(p.pollTimer); p.controller?.abort(); delete p.device;
    delete p.verifier; delete p.previous;
    const cleanup = setTimeout(() => this.pending.delete(p.id), 5 * 60_000); cleanup.unref();
  }

  cancel(id) { const p = this.pending.get(id); if (p) this.finish(p, 'cancelled'); }
  cancelProvider(providerId) { for (const p of this.pending.values()) if (p.providerId === providerId) this.cancel(p.id); }
  close() { for (const p of this.pending.values()) this.cancel(p.id); }

  async callback(p, req, res) {
    const reply = (status, text) => { res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' }); res.end(text); };
    const u = new URL(req.url, p.redirectUri);
    if (req.method !== 'GET' || u.pathname !== new URL(p.redirectUri).pathname) return reply(404, 'Bulunamadı.');
    if (req.headers.host !== new URL(p.redirectUri).host) return reply(400, 'Geçersiz callback host.');
    if (u.searchParams.getAll('state').length !== 1 || u.searchParams.get('state') !== p.state) return reply(400, 'Geçersiz OAuth state. Bu dönüş açık giriş oturumuyla eşleşmiyor. Eski giriş sekmelerini kapatıp Syzer Router üzerinden yeni giriş başlatın.');
    if (p.status !== 'pending' || p.consumed) return reply(409, 'Bu giriş zaten işlendi.');
    p.consumed = true;
    try {
      if (u.searchParams.has('error')) throw fail('OAuth izni verilmedi. Tekrar giriş yapabilirsiniz.');
      const code = u.searchParams.get('code');
      if (!code || u.searchParams.getAll('code').length !== 1) throw fail('OAuth yetkilendirme kodu eksik veya tekrarlı.');
      await this.complete(p, code, u.searchParams.get('client_id'));
      if (p.completionUrl && p.status === 'complete') { res.writeHead(302, { location: p.completionUrl, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }); res.end(); return; }
      reply(200, 'Giriş tamamlandı. Bu sekmeyi kapatıp Syzer Router’a dönebilirsiniz.');
    } catch (err) {
      this.loginError(p, err);
      reply(400, 'Giriş tamamlanamadı. Ayrıntılar Syzer Router ekranında.');
    }
  }

  loginError(p, err) {
    p.diagnostic = err.diagnostic;
    this.finish(p, 'error', err instanceof RouterError ? err.message : 'OAuth bağlantısı başarısız. Tekrar deneyin.');
  }

  async submit(id, input) {
    const p = this.pending.get(id);
    if (!p || p.status !== 'pending' || p.consumed) throw fail('Bu OAuth girişi sona erdi. Yeniden başlayın.');
    if (!p.config.redirectUri) throw fail('Bu giriş tarayıcı dönüşüyle tamamlanır.');
    const text = String(input || '').trim();
    if (!text || text.length > 8192) throw fail('Tarayıcının verdiği giriş kodunu yapıştırın.');
    let code, state;
    if (/^https?:\/\//i.test(text)) {
      const url = new URL(text), redirect = new URL(p.redirectUri);
      if (url.origin !== redirect.origin || url.pathname !== redirect.pathname) throw fail('Giriş kodu adresi eşleşmiyor.');
      code = url.searchParams.get('code'); state = url.searchParams.get('state');
    } else [code, state] = text.split('#');
    if (!code || (state && state !== p.state)) throw fail('Giriş kodu veya OAuth state eşleşmiyor.');
    p.consumed = true;
    try { await this.complete(p, code); return this.status(id); }
    catch (err) { this.loginError(p, err); return this.status(id); }
  }

  async complete(p, code, issued) {
      if (p.config.mode === 'deepseek') {
        await this.store.update(d => ({ ...d, deepseekDeviceId: d.deepseekDeviceId || randomUUID() }));
        const result = await exchangeDeepseek(p, code, { fetch: this.fetch, deviceId: this.store.get().deepseekDeviceId });
        if (p.status !== 'pending') throw fail('DeepSeek girişi iptal edildi veya süresi doldu.');
        p.savedId = await this.saveAccount(p.providerId, { secret: result.secret, label: p.label || result.label, accountId: p.accountId, isActive: () => p.status === 'pending' });
        p.completionUrl = result.completionUrl;
        this.finish(p, 'complete'); return;
      }
      if (p.config.mode === 'chatgpt') {
        if (p.clientId === 'dynamic_agent_client') {
          if (!issued || issued === 'dynamic_agent_client') throw fail('ChatGPT istemci kaydı tamamlanmadı.');
          p.clientId = issued;
        } else if (issued && issued !== p.clientId) throw fail('OAuth istemci kimliği eşleşmiyor.');
      }
      p.issuedClientId = p.clientId === 'dynamic_agent_client' ? undefined : p.clientId;
      const fields = { grant_type: 'authorization_code', client_id: p.clientId, code, code_verifier: p.verifier, redirect_uri: p.redirectUri };
      if (p.config.mode === 'claude') fields.state = p.state;
      const data = await this.token(p.config, fields);
      let identity;
      if (isGoogleOAuth(p.config.mode)) {
        identity = await googleAccount(p.config.mode, data, { fetch: this.fetch, projectId: p.projectId || p.previous?.projectId || '', expectedSubject: p.previous?.subject, isActive: () => p.status === 'pending' });
        if (p.previous?.subject && p.previous.subject !== identity.subject) throw fail('Google hesabı önceki hesapla eşleşmiyor. Yeni hesabı ayrı ekleyin.');
        if (!data.refresh_token && !p.previous?.refreshToken) throw fail('Google yenileme izni eksik. Google hesabınızda uygulama erişimini kaldırıp yeniden giriş yapın.');
      }
      if (['chatgpt', 'grok', 'codex'].includes(p.config.mode)) {
        identity = await this.validateIdentity(data.id_token, p);
        if (p.config.mode === 'chatgpt' && !String(data.scope || '').split(' ').includes('chatgpt.tokens.use.direct')) throw fail('ChatGPT planı kullanım izni verilmedi.');
        if (p.previous?.subject && p.previous.subject !== identity.sub) throw fail('Giriş yapılan hesap önceki hesapla eşleşmiyor.');
      }
      if (p.config.mode === 'claude' && data.scope && !data.scope.split(' ').includes('user:inference')) throw fail('Claude model erişim izni verilmedi.');
      const accountId = identity?.['https://api.openai.com/auth']?.chatgpt_account_id;
      if (p.config.mode === 'codex' && (typeof accountId !== 'string' || !accountId)) throw fail('Codex hesabı çalışma alanı kimliği içermiyor. Başka bir hesap veya çalışma alanıyla giriş yapın.');
      const secret = { ...this.credentials(data, isGoogleOAuth(p.config.mode) ? p.previous : undefined), clientId: p.clientId, subject: identity?.sub || identity?.subject, email: identity?.email, idToken: data.id_token, accountId,
        ...(identity?.projectId ? { projectId: identity.projectId } : {}) };
      if (p.status !== 'pending') throw fail('Giriş iptal edildi veya süresi doldu.');
      p.savedId = await this.saveAccount(p.providerId, { secret, label: p.label || identity?.email, accountId: p.accountId, isActive: () => p.status === 'pending' });
      this.finish(p, 'complete');
  }

  async token(config, fields) {
    const body = new URLSearchParams(fields);
    if (isGoogleOAuth(config.mode)) body.set('client_secret', googleClientSecret(config.mode));
    if (config.resource) body.set('resource', config.resource);
    const json = config.tokenEncoding === 'json' || (config.mode === 'codex' && fields.grant_type === 'refresh_token');
    const r = await this.fetch(config.tokenUrl, { method: 'POST', headers: { 'content-type': json ? 'application/json' : 'application/x-www-form-urlencoded', accept: 'application/json' }, body: json ? JSON.stringify(Object.fromEntries(body)) : body.toString(), redirect: 'error', signal: AbortSignal.timeout(30_000) });
    // Never surface remote error descriptions: they may contain credentials.
    if (!r.ok) {
      let payload; try { payload = await r.json(); } catch {}
      const remoteCode = typeof payload?.error === 'string' ? payload.error : payload?.error?.code;
      const errorCode = OAUTH_ERRORS.has(remoteCode) ? remoteCode : undefined;
      const hint = errorCode === 'invalid_grant' ? 'Giriş kodu kabul edilmedi veya süresi doldu. Yeni giriş başlatın.' : errorCode === 'invalid_client' ? 'OAuth istemci kaydı kabul edilmedi.' : r.status === 429 ? 'Giriş servisi yoğun. Biraz sonra tekrar deneyin.' : 'OAuth token alınamadı; yeniden giriş yapın.';
      throw new RouterError(r.status === 400 || r.status === 401 ? 401 : 502, `${hint} (HTTP ${r.status}${errorCode ? ` · ${errorCode}` : ''})`, { diagnostic: { stage: 'token', httpStatus: r.status, errorCode } });
    }
    const data = await r.json();
    if (typeof data.access_token !== 'string' || !data.access_token || !/^bearer$/i.test(data.token_type || (['claude', 'grok', 'codex'].includes(config.mode) ? 'Bearer' : ''))) throw fail('Geçersiz OAuth token yanıtı.');
    if (config.mode === 'codex' && data.expires_in == null) {
      // Access-token claims are used only to schedule refresh, never to authorize identity.
      let exp; try { exp = JSON.parse(Buffer.from(data.access_token.split('.')[1], 'base64url')).exp; } catch {}
      if (!Number.isFinite(exp)) throw fail('Codex token geçerlilik süresi okunamadı.');
      data.expires_in = Math.floor(exp - this.now() / 1000);
    }
    return data;
  }

  credentials(data, previous = {}) {
    const seconds = Number(data.expires_in);
    if (!Number.isFinite(seconds) || seconds <= 0) throw fail('OAuth token süresi (expires_in) eksik veya geçersiz.');
    return { ...previous, accessToken: data.access_token, refreshToken: data.refresh_token || previous.refreshToken,
      expiresAt: this.now() + seconds * 1000, scope: data.scope ?? previous.scope };
  }

  async validateIdentity(jwt, p) {
    try {
      const parts = jwt.split('.');
      if (parts.length !== 3) throw new Error();
      const header = JSON.parse(Buffer.from(parts[0], 'base64url'));
      const claims = JSON.parse(Buffer.from(parts[1], 'base64url'));
      const grok = p.config.mode === 'grok';
      if (header.alg !== (grok ? 'ES256' : 'RS256')) throw new Error();
      const r = await this.fetch(grok ? GROK.jwksUrl : 'https://auth.openai.com/.well-known/jwks.json', { redirect: 'error', signal: AbortSignal.timeout(30_000) });
      if (!r.ok) throw new Error();
      const key = (await r.json()).keys.find(k => k.kid === header.kid && k.kty === (grok ? 'EC' : 'RSA') && (!k.use || k.use === 'sig'));
      const publicKey = key && createPublicKey({ key, format: 'jwk' });
      if (!key || !verify(grok ? 'sha256' : 'RSA-SHA256', Buffer.from(parts.slice(0, 2).join('.')), grok ? { key: publicKey, dsaEncoding: 'ieee-p1363' } : publicKey, Buffer.from(parts[2], 'base64url'))) throw new Error();
      const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      if (claims.iss !== (grok ? GROK.issuer : 'https://auth.openai.com') || !audiences.includes(p.clientId) || (p.config.mode !== 'codex' && claims.nonce !== p.nonce) || typeof claims.sub !== 'string' || !claims.sub || !Number.isFinite(claims.exp) || claims.exp * 1000 <= this.now()) throw new Error();
      return claims;
    } catch { throw fail('OAuth kimlik doğrulaması başarısız. Yeniden giriş yapın.'); }
  }

  async refresh(accountId, previous, config) {
    if (config?.mode === 'zcode') {
      if (previous.sessionType !== 'zcode' || !previous.accessToken || !previous.subject) throw new RouterError(401, 'ZCode hesabına yeniden giriş yapın.');
      return previous; // ZCode CLI sessions resolve fresh business/project tokens at the adapter boundary.
    }
    if (config?.mode === 'deepseek') {
      if (previous.sessionType !== 'deepseek-account' || previous.issuer !== DEEPSEEK_PLATFORM || !previous.sessionToken) throw new RouterError(401, 'DeepSeek hesabına yeniden giriş yapın.');
      return previous; // Platform account grants have no proactive refresh flow.
    }
    if (previous.expiresAt > this.now() + 60_000) return previous;
    if (this.refreshing.has(accountId)) return this.refreshing.get(accountId);
    const run = (async () => {
      const originalSecret = this.store.get().accounts[accountId]?.secret;
      if (!originalSecret) throw new RouterError(401, 'OAuth hesabı silindi.');
      previous = await this.store.decryptSecret(originalSecret);
      if (previous.expiresAt > this.now() + 60_000) return previous;
      let next;
      if (config.mode === 'copilot') {
        if (!previous.githubToken) throw new RouterError(401, 'GitHub hesabına yeniden giriş yapın.');
        next = await copilotToken(previous.githubToken, { fetch: this.fetch }, previous);
      } else {
        if (!previous.refreshToken) throw new RouterError(401, 'OAuth oturumu sona erdi. Yeniden giriş yapın.');
        const fields = { grant_type: 'refresh_token', client_id: previous.clientId, refresh_token: previous.refreshToken };
        if (config.mode === 'claude') fields.scope = previous.scope || config.scope;
        if (config.mode === 'kimi' || config.mode === 'opencode-go') {
          const result = await deviceForm(deviceConfig(config.mode, previous.region || 'global'), fields, { fetch: this.fetch, deviceId: previous.deviceId });
          if (!result.ok || !result.data.access_token || result.data.token_type && !/^bearer$/i.test(result.data.token_type)) throw new RouterError([400, 401, 403].includes(result.status) ? 401 : result.status === 429 ? 429 : 502, 'Hesap oturumu yenilenemedi; yeniden deneyin veya yeniden giriş yapın.');
          next = this.credentials(result.data, previous);
          if (config.mode === 'opencode-go' && result.data.org_id != null) {
            if (typeof result.data.org_id !== 'string' || result.data.org_id !== previous.orgId) throw new RouterError(401, 'OpenCode çalışma alanı değişti. Yeniden giriş yapın.');
          }
        } else next = this.credentials(await this.token(config, fields), previous);
      }
      if (config.mode === 'chatgpt' && !String(next.scope || '').split(' ').includes('chatgpt.tokens.use.direct')) throw new RouterError(401, 'ChatGPT planı kullanım izni sona erdi.');
      const secret = await this.store.encryptSecret(next);
      await this.store.update(d => {
        if (!d.accounts[accountId] || d.accounts[accountId].secret !== originalSecret) throw new RouterError(401, 'OAuth hesabı değişti; isteği yeniden deneyin.');
        return { ...d, accounts: { ...d.accounts, [accountId]: { ...d.accounts[accountId], secret, expiresAt: next.expiresAt } } };
      });
      return next;
    })();
    this.refreshing.set(accountId, run);
    try { return await run; } finally { this.refreshing.delete(accountId); }
  }
}
