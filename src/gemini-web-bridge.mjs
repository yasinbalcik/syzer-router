import { randomUUID, timingSafeEqual } from 'node:crypto';
import { RouterError } from './util.mjs';

const equal = (a, b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const json = (res, status, data) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(data)); };
const errors = {
  login_required: 'Gemini sekmesinde Google hesabınıza giriş yapın.',
  model_mismatch: 'Gemini sekmesindeki model, eklentide seçilen model adıyla eşleşmiyor.',
  page_changed: 'Gemini sayfasının yapısı değişmiş veya yanıt alanı bulunamıyor.',
  busy: 'Gemini sekmesi meşgul. Köprü için ayrı bir sekme kullanın.',
  timeout: 'Gemini Web yanıtı tamamlanmadı. İstek otomatik tekrarlanmadı.',
  cancelled: 'Gemini Web isteği iptal edildi.',
  tab_closed: 'Köprüye bağlanan Gemini sekmesi kapalı. Eklentiden yeniden bağlayın.',
  generation_failed: 'Gemini Web yanıt üretemedi; sekmedeki hata veya kota uyarısını kontrol edin.',
};

// Pairing keys only authorize this transport. Prompts/results never enter the store.
export class GeminiWebBridge {
  constructor({ store, pool, timeoutMs = 180000, pollMs = 20000, now = Date.now }) {
    this.store = store; this.pool = pool; this.timeoutMs = timeoutMs; this.pollMs = pollMs; this.now = now;
    this.jobs = new Map(); this.waiters = new Map(); this.seen = new Map();
  }
  view(id) {
    const seen = this.seen.get(id);
    return { connected: !!seen && seen.at > this.now() - 45000, lastSeen: seen?.at || null, modelLabel: seen?.modelLabel || null };
  }
  allowed(job) {
    const a = this.store.get().accounts[job.accountId];
    return !this.pool.maintenance && !!a && a.enabled !== false && a.secret === job.secret && this.store.get().providers.some(p => p.id === a.providerId && p.type === 'gemini-web');
  }
  finish(job, error, result) {
    if (!this.jobs.delete(job.id)) return;
    clearTimeout(job.timer); job.signal?.removeEventListener('abort', job.cancel);
    if (error) job.reject(error); else job.resolve(result);
    this.wake(job.accountId);
  }
  request(account, prompt, { signal } = {}) {
    signal?.throwIfAborted();
    if (!this.view(account.id).connected) throw new RouterError(503, 'Gemini Web eklentisi bağlı değil. Eklentiden köprüyü başlatın.', { code: 'gemini_web_offline' });
    if (typeof prompt !== 'string' || !prompt || prompt.length > 250000) throw new RouterError(413, 'Gemini Web metni çok uzun (en fazla 250.000 karakter).');
    if ([...this.jobs.values()].filter(j => j.accountId === account.id).length >= 4) throw new RouterError(503, 'Gemini Web kuyruğu dolu.');
    return new Promise((resolve, reject) => {
      const job = { id: randomUUID(), accountId: account.id, secret: this.store.get().accounts[account.id]?.secret, prompt, signal, resolve, reject, sent: false };
      job.cancel = () => this.finish(job, signal.reason || new DOMException('Cancelled', 'AbortError'));
      job.timer = setTimeout(() => this.finish(job, new RouterError(504, errors.timeout, { code: 'gemini_web_timeout' })), this.timeoutMs);
      this.jobs.set(job.id, job); signal?.addEventListener('abort', job.cancel, { once: true });
      if (signal?.aborted) job.cancel(); else this.wake(account.id);
    });
  }
  take(id) {
    const jobs = [...this.jobs.values()].filter(j => j.accountId === id);
    for (const job of jobs) if (!this.allowed(job)) this.finish(job, new RouterError(503, 'Gemini Web eşleştirmesi kaldırıldı veya duraklatıldı.'));
    const ready = [...this.jobs.values()].filter(j => j.accountId === id);
    if (ready.some(j => j.sent)) return null;
    const job = ready[0]; if (!job) return null;
    job.sent = true;
    return { id: job.id, prompt: job.prompt, timeoutMs: this.timeoutMs };
  }
  wake(id) {
    const waiter = this.waiters.get(id); if (!waiter) return;
    const job = this.take(id); if (job) waiter(job);
  }
  async authenticate(req) {
    if (this.pool.maintenance) throw new RouterError(503, 'Yedek işlemi sırasında köprü duraklatıldı.');
    const token = String(req.headers.authorization || '').replace(/^Bearer /i, '');
    if (!/^syz_bridge_[a-f0-9]{64}$/.test(token)) throw new RouterError(401, 'Köprü eşleştirmesi geçersiz.');
    for (const a of Object.values(this.store.get().accounts)) {
      if (a.enabled === false || !this.store.get().providers.some(p => p.id === a.providerId && p.type === 'gemini-web')) continue;
      const secret = await this.pool.secretOf(a.id);
      if (equal(secret.apiKey, token)) return a;
    }
    throw new RouterError(401, 'Köprü eşleştirmesi geçersiz veya kaldırılmış.');
  }
  async handle(req, res, url, port) {
    const peer = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    if (!['127.0.0.1', '::1'].includes(peer) || ![`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(req.headers.host)) throw new RouterError(403, 'Köprü yalnız bu bilgisayardan kullanılabilir.');
    const origin = req.headers.origin;
    if (origin && !/^chrome-extension:\/\/[a-p]{32}$/.test(origin)) throw new RouterError(403, 'Köprü kaynağı reddedildi.');
    if (origin) { res.setHeader('access-control-allow-origin', origin); res.setHeader('vary', 'Origin'); }
    if (req.method === 'OPTIONS') {
      res.setHeader('access-control-allow-methods', 'GET, POST'); res.setHeader('access-control-allow-headers', 'Authorization, Content-Type');
      res.writeHead(204); res.end(); return;
    }
    const account = await this.authenticate(req), id = account.id;
    this.seen.set(id, { ...this.seen.get(id), at: this.now() });
    if (url.pathname === '/api/gemini-web/poll' && req.method === 'GET') {
      if (this.waiters.has(id)) throw new RouterError(409, 'Bu eşleştirmeye zaten bir eklenti bağlı.');
      const job = this.take(id); if (job) return json(res, 200, job);
      await new Promise(resolve => {
        const done = value => { clearTimeout(timer); this.waiters.delete(id); res.removeListener('close', closed); if (!res.destroyed) json(res, 200, value || null); resolve(); };
        const closed = () => done(null), timer = setTimeout(() => done(null), this.pollMs);
        this.waiters.set(id, done); res.once('close', closed);
      });
      return;
    }
    if (url.pathname === '/api/gemini-web/job' && req.method === 'GET') {
      const job = this.jobs.get(url.searchParams.get('id'));
      return json(res, 200, { active: !!job && job.accountId === id && this.allowed(job) });
    }
    if (url.pathname !== '/api/gemini-web/result' || req.method !== 'POST') throw new RouterError(404, 'Köprü yolu bulunamadı.');
    let size = 0; const chunks = [];
    for await (const chunk of req) { size += chunk.length; if (size > 1024 * 1024) throw new RouterError(413, 'Köprü yanıtı çok büyük.'); chunks.push(chunk); }
    let body; try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch { throw new RouterError(400, 'Geçersiz köprü yanıtı.'); }
    const job = this.jobs.get(body?.id);
    if (!job || !job.sent || job.accountId !== id || !this.allowed(job)) throw new RouterError(409, 'Köprü isteği artık etkin değil.');
    if (body.errorCode) {
      const code = Object.hasOwn(errors, body.errorCode) ? body.errorCode : 'generation_failed';
      this.finish(job, new RouterError(503, errors[code], { code: `gemini_web_${code}` }));
    } else {
      if (typeof body.text !== 'string' || !body.text.trim()) throw new RouterError(400, 'Boş Gemini Web yanıtı.');
      const modelLabel = typeof body.modelLabel === 'string' ? body.modelLabel.slice(0, 100) : '';
      this.seen.set(id, { at: this.now(), modelLabel }); this.finish(job, null, { text: body.text, modelLabel });
    }
    json(res, 200, { ok: true });
  }
  close() {
    for (const done of this.waiters.values()) done(null);
    for (const job of [...this.jobs.values()]) this.finish(job, new RouterError(503, 'Gemini Web köprüsü kapandı.'));
    this.seen.clear();
  }
  revoke(id) {
    this.waiters.get(id)?.(null);
    for (const job of [...this.jobs.values()]) if (job.accountId === id) this.finish(job, new RouterError(503, 'Gemini Web eşleştirmesi kaldırıldı veya kapatıldı.'));
    this.seen.delete(id);
  }
}
