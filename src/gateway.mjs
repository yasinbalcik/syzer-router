// Yerel HTTP geçidi: OpenAI, Anthropic ve Gemini uyumlu uçlar.
//   /c/{connection}/v1/chat/completions   (OpenAI, Hermes/OpenCode/Cursor…)
//   /c/{connection}/v1/responses          (Codex CLI)
//   /c/{connection}/v1/messages           (Claude Code)
//   /c/{connection}/v1/models
//   /c/{connection}/v1beta/models (Gemini)
// Her bağlantının kendi model eşlemesi, combo'su ve isteğe bağlı kendi API anahtarı vardır.
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { RouterError, readSSE, sseLine } from './util.mjs';
import { openaiStreamToEvents, eventsToChatSSE, collectEvents, collectedToChat, chatForUpstream } from './formats/chat.mjs';
import { responsesToChat, eventsToResponsesSSE } from './formats/responses.mjs';
import { messagesToChat, eventsToMessagesSSE, estimateTokens } from './formats/anthropic.mjs';
import { activity } from './activity.mjs';
import { diagnose, recordDiagnosis, recordRequest } from './telemetry.mjs';
import { checkNetwork } from './network.mjs';
import { webHandler } from './web.mjs';
import { DeviceAccess } from './devices.mjs';
import { accountPlan } from './measurement-history.mjs';
import { geminiUsage } from './usage-normalization.mjs';

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));

async function readBody(req) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > 32 * 1024 * 1024) throw new RouterError(413, 'İstek çok büyük.'); chunks.push(c); }
  try { const v = JSON.parse(Buffer.concat(chunks).toString() || '{}'); if (!v || typeof v !== 'object') throw 0; return v; }
  catch { throw new RouterError(400, 'Geçersiz JSON.'); }
}
const sendJson = (res, status, value, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }); res.end(JSON.stringify(value)); };

export class Gateway {
  constructor({ store, pool, adapters, publicAccess }) { this.store = store; this.pool = pool; this.adapters = adapters; this.publicAccess = publicAccess; this.devices = pool ? (pool.devices ||= new DeviceAccess({ store, now: pool.now })) : null; }

  /** Bir baglantinin gelen model adini provider+model+combo zincirine cevirir. */
  resolveTargets(conn, requestedModel) {
    const d = this.store.get();
    const model = conn.models?.[requestedModel] || conn.defaultModel || requestedModel;
    // combo: "combo:isim" veya dogrudan combo adi
    const combo = d.combos.find(c => c.name === model || `combo:${c.name}` === model);
    const refs = combo ? combo.targets : [model];
    const targets = [];
    for (const ref of refs) {
      const [providerId, ...rest] = String(ref).split('/');
      const provider = d.providers.find(p => p.id === providerId);
      if (provider) targets.push({ provider, model: rest.join('/') });
    }
    if (!targets.length) throw new RouterError(400, `Model/sağlayıcı çözülemedi: "${model}". Bağlantının model eşlemesini kontrol edin.`);
    return targets;
  }

  /** Combo + hesap havuzu: ilk uygun provider+hesapla ic olay uretecini acar. */
  async open(conn, requestedModel, operation, { signal, decisions = [], gemini = false }) {
    const targets = this.resolveTargets(conn, requestedModel).filter(({ provider }) => !gemini || this.adapters[provider.type]?.gemini);
    if (!targets.length) throw new RouterError(400, 'Gemini Gateway için Gemini API veya Google OAuth modeli seçin.');
    let lastErr = null;
    for (const { provider, model } of targets) {
      try {
        const result = await this.pool.run(conn, provider, (account, adapter) =>
          operation(adapter, model, account, { provider, fetch: this.pool.fetch, signal, webBridge: this.pool.webBridge }), { signal, model, decisions });
        return { ...result, provider, model };
      } catch (err) {
        lastErr = err;
        if (err.status && ![429, 500, 502, 503, 529].includes(err.status) && err.code !== 'all_accounts_unavailable') throw err;
      }
    }
    throw lastErr || new RouterError(502, 'Hiçbir hedefe ulaşılamadı.');
  }

  async recordCompletion(context, usage, error, cancelled = false) {
    if (context.recorded) return;
    context.recorded = true;
    const metadata = { ...context, ...error?.syzerContext };
    const diagnostic = error?.syzerDiagnostic || (error ? diagnose(error, { phase: context.phase || 'routing', cancelled }) : null);
    const outcome = cancelled || diagnostic?.code === 'cancelled' ? 'cancelled' : error ? 'failure' : 'success';
    this.pool.completing = (this.pool.completing || 0) + 1;
    try {
    await this.devices?.finish(context.deviceRequest, usage, error, outcome === 'cancelled');
    const at = this.pool.now(), latencyMs = performance.now() - context.started;
    await this.store.update(d => {
      let next = recordRequest(d, metadata, usage, outcome, latencyMs, context.at, at);
      if (error && !error.syzerRecorded && outcome !== 'cancelled') next = recordDiagnosis(activity(next, { type: 'request_error', connectionId: metadata.connectionId, providerId: metadata.providerId, accountId: metadata.accountId, model: metadata.model, diagnosis: diagnostic.title }, at), metadata, diagnostic, at);
      const a = d.accounts[metadata.accountId];
      if(a && outcome==='failure'){
        const verification={status:diagnostic?.code==='model_access'?'denied':'error',model:metadata.model,httpStatus:Number(error?.status)||null,checkedAt:at,reason:diagnostic?.title};
        const invalid=diagnostic?.code==='authentication' && a.authType!=='oauth' ? {status:'invalid',checkedAt:at,httpStatus:Number(error?.status)||401,modelTested:true,reason:'Sağlayıcı gerçek model isteğinde anahtarı reddetti.'}:a.apiKeyVerification;
        next={...next,accounts:{...next.accounts,[a.id]:{...a,modelVerification:verification,apiKeyVerification:invalid}}};
      }
      if (a && outcome === 'success') {
        const s = a.stats || { requests: 0, input: 0, output: 0 };
        next = { ...next, accounts: { ...next.accounts, [a.id]: { ...a,apiKeyVerification:a.apiKeyVerification?.status==='invalid'?{status:'authenticated',checkedAt:at,httpStatus:200,modelTested:true}:a.apiKeyVerification, modelVerification:{status:'success',model:metadata.model,httpStatus:200,checkedAt:at},stats: { ...s, requests: s.requests + 1, input: s.input + (usage?.input || 0), output: s.output + (usage?.output || 0) }, lastUsed: at } } };
      }
      return next;
    });
    try { this.pool.history?.record(metadata, usage, outcome, latencyMs, context.at, at, this.store.get()); }
    catch { if (this.pool.history) this.pool.history.error = 'İstek ölçümü arşive yazılamadı.'; }
    if (metadata.accountId) this.pool.scheduleQuotaRefresh?.(metadata.accountId);
    } finally { this.pool.completing--; }
  }

  handler() {
    return async (req, res) => {
      const port = this._port;
      const host = req.headers.host || '';
      let context = null, gemini = false;
      const controller = new AbortController();
      res.on('close', () => { if (!res.writableFinished) controller.abort(); });
      req.on('aborted', () => controller.abort());
      try {
        const bridgeUrl = new URL(req.url, 'http://localhost');
        if (!this.publicAccess && bridgeUrl.pathname.startsWith('/api/gemini-web/') && this.pool?.webBridge) return await this.pool.webBridge.handle(req, res, bridgeUrl, port);
        if (this.publicAccess) {
          const peer = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
          const allowed = [`http://127.0.0.1:${port}`, this.publicAccess.origin].filter(Boolean);
          if (!['127.0.0.1', '::1'].includes(peer) || !allowed.some(v => new URL(v).host === host) || req.headers.origin && !allowed.includes(req.headers.origin)) throw new RouterError(403, 'Paylaşım kaynağı geçersiz.');
          if (bridgeUrl.pathname === '/api/public-info' && req.method === 'GET') return sendJson(res, 200, { streaming: this.publicAccess.streaming });
        } else checkNetwork(req, port, this.store.get().allowLan);
        const url = new URL(req.url, `http://${host || 'localhost'}`);
        res.setHeader('x-content-type-options', 'nosniff');
        if (this.web && await this.web(req, res, url)) return;
        if (this.pool?.maintenance) throw new RouterError(503, 'Yedek geri yükleniyor. Biraz sonra tekrar deneyin.');

        const native = url.pathname.match(/^\/c\/([a-zA-Z0-9_-]+)\/v1beta\/models(?:\/(.+):(generateContent|streamGenerateContent))?$/);
        gemini = !!native;
        const route = native || url.pathname.match(/^\/c\/([a-zA-Z0-9_-]+)\/v1\/(chat\/completions|responses|messages|models)$/);
        if (!route) throw new RouterError(404, 'Yol bulunamadı. /c/{bağlantı}/v1/... kullanın.');
        const conn = this.store.get().connections.find(c => c.id === route[1] || c.slug === route[1]);
        if (!conn) throw new RouterError(404, 'Bağlantı bulunamadı.');

        // Yetki: baglantinin kendi anahtari varsa onu, yoksa genel gateway anahtarini kabul et.
        const cred = (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || req.headers['x-api-key'] ||
          (gemini ? req.headers['x-goog-api-key'] || url.searchParams.get('key') : '') || '';
        const keys = this.publicAccess ? [] : [this.store.get().gatewayKey, conn.apiKey].filter(Boolean);
        const device = keys.some(k => same(cred, k)) ? null : this.devices?.authenticate(cred, conn);
        if (!keys.some(k => same(cred, k)) && !device) throw new RouterError(401, 'API anahtarı geçersiz.');
        if (this.publicAccess && !device?.share?.public) throw new RouterError(403, 'Bu giriş için ayrı bir public paylaşım anahtarı gerekli.');

        const kind = gemini ? native[3] || 'models' : route[2];
        if (kind === 'models') {
          if (req.method !== 'GET') throw new RouterError(405, 'Yalnız GET.');
          return sendJson(res, 200, gemini ? { models: this.geminiModels(conn) } : this.modelsList(conn));
        }
        if (req.method !== 'POST') throw new RouterError(405, 'Yalnız POST.');
        context = { connectionId: conn.id, kind, started: performance.now(), at: this.pool.now(), phase: 'routing', decisions: [] };
        context.deviceRequest = this.devices?.start(device, { connectionId: conn.id, kind }, () => controller.abort());
        const body = await readBody(req);
        const stream = gemini ? kind === 'streamGenerateContent' : body.stream;
        let requested = body.model;
        if (gemini) {
          try { requested = decodeURIComponent(native[2]); }
          catch { throw new RouterError(400, 'Model adresi geçersiz.'); }
          if (!Array.isArray(body.contents) || !body.contents.length) throw new RouterError(400, 'Gemini isteğinde contents alanı gerekli.');
        }
        if (this.publicAccess && stream && !this.publicAccess.streaming) {
          const alternative = gemini ? 'generateContent kullanın' : 'stream:false kullanın';
          throw new RouterError(400, `Cloudflare Quick Tunnel akış desteklemez. ${alternative} veya ngrok seçin.`, { code: 'streaming_unavailable' });
        }
        if (this.publicAccess && requested && !this.modelsList(conn).data.some(m => m.id === requested)) throw new RouterError(403, 'Bu model paylaşım kapsamında değil.');
        context.requestedModel = requested;
        this.devices?.update(context.deviceRequest, { model: typeof requested === 'string' ? requested.slice(0, 200) : null });
        await this.devices?.acquire(device, context.deviceRequest, controller.signal);

        if (gemini) return await this.handleGemini(conn, requested, body, stream, url.searchParams.get('alt') === 'sse', res, controller, context);
        if (kind === 'chat/completions') return await this.handleChat(conn, body, res, controller, context);
        if (kind === 'responses') return await this.handleResponses(conn, body, res, controller, context);
        if (kind === 'messages') return await this.handleMessages(conn, body, res, controller, context);
      } catch (e) {
        if (context && !context.recorded) await this.recordCompletion(context, null, e, req.aborted || res.destroyed && !res.writableFinished);
        if (res.headersSent) { try { res.end(); } catch {} return; }
        const headers = e.retryAfter ? { 'retry-after': String(e.retryAfter) } : {};
        sendJson(res, e.status || 502, gemini ? geminiError(e) : { error: { message: e.message, type: e.code || 'gateway_error', ...(e.code ? { code: e.code } : {}) } }, headers);
      }
    };
  }

  modelsList(conn) {
    const ids = new Set([...Object.keys(conn.models || {})]);
    if (conn.defaultModel) ids.add(conn.defaultModel);
    if (!this.publicAccess) for (const c of this.store.get().combos) ids.add(c.name);
    return { object: 'list', data: [...ids].map(id => ({ id, object: 'model', created: 0, owned_by: 'syzer' })) };
  }

  geminiModels(conn) {
    const ids = new Set(Object.keys(conn.models || {}));
    if (conn.defaultModel) ids.add(conn.defaultModel);
    return [...ids].filter(id => {
      try {
        return this.resolveTargets(conn, id).some(({ provider }) => this.adapters[provider.type]?.gemini);
      } catch (error) {
        if (error.status !== 400) throw error;
        return false;
      }
    }).map(id => ({ name: `models/${id}`, displayName: id, supportedGenerationMethods: ['generateContent', 'streamGenerateContent'] }));
  }

  routedHeaders(context, { accountId, label, model, provider }) {
    Object.assign(context, { accountId, providerId: provider.id, model, phase: 'upstream', accountPlan: accountPlan(this.store.get().accounts[accountId]) });
    this.devices?.update(context.deviceRequest, { accountId, providerId: provider.id, model });
    const accountHeader = label || accountId || '';
    return this.publicAccess ? {} : { 'x-syzer-account': /[^\x20-\x7e]/.test(accountHeader) ? encodeURIComponent(accountHeader.toWellFormed()) : accountHeader, 'x-syzer-provider': provider.id, 'x-syzer-model': model };
  }

  async finish(res, conn, requested, toChat, make, controller, context) {
    const stream = !!toChat.stream;
    let usage = null, failure = null;
    try {
      const route = await this.open(conn, requested, (adapter, model, account, options) =>
        adapter.stream(toChat, model, account, options), { signal: controller.signal, decisions: context.decisions });
      const { events, model } = route;
      const header = this.routedHeaders(context, route);
      if (!stream) {
        const collected = await collectEvents(events);
        usage = collected.usage;
        if (controller.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
        const payload = await make.json(collected, model);
        await this.recordCompletion(context, usage, null);
        return sendJson(res, 200, payload, header);
      }
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', 'x-accel-buffering': 'no', ...header });
      const tap = (async function* () { for await (const e of events) { if (e.t === 'done') usage = e.usage; yield e; } })();
      for await (const chunk of make.sse(tap, model)) { controller.signal.throwIfAborted(); res.write(chunk); }
      controller.signal.throwIfAborted();
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      await this.recordCompletion(context, usage, failure, !!failure && controller.signal.aborted);
      if (stream && res.headersSent) res.end();
    }
  }

  async handleGemini(conn, requested, body, stream, sse, res, controller, context) {
    const { signal } = controller;
    let usage = null, wroteFrame = false;
    const writeFrame = async frame => {
      const chunk = sse ? sseLine(frame) : `${wroteFrame ? ',' : '['}${JSON.stringify(frame)}`;
      wroteFrame = true;
      if (!res.write(chunk)) await once(res, 'drain', { signal });
    };
    try {
      const { model: _model, ...request } = body;
      const route = await this.open(conn, requested, async (adapter, model, account, options) => {
        const response = await adapter.gemini(request, model, account, { ...options, stream });
        return geminiFrames(response, stream);
      }, { signal, decisions: context.decisions, gemini: true });
      const headers = this.routedHeaders(context, route);
      let payload;
      for await (const frame of route.events) {
        signal.throwIfAborted();
        if (frame.usageMetadata) usage = geminiUsage(frame.usageMetadata);
        if (!stream) { payload = frame; continue; }
        if (!res.headersSent) res.writeHead(200, { 'content-type': sse ? 'text/event-stream; charset=utf-8' : 'application/json; charset=utf-8', 'cache-control': 'no-cache', 'x-accel-buffering': 'no', ...headers });
        await writeFrame(frame);
      }
      signal.throwIfAborted();
      await this.recordCompletion(context, usage, null);
      if (!stream) return sendJson(res, 200, payload, headers);
      res.end(sse ? undefined : ']');
    } catch (error) {
      await this.recordCompletion(context, usage, error, signal.aborted);
      if (!res.headersSent) throw error;
      if (!res.destroyed && !signal.aborted) { await writeFrame(geminiError(error)); res.end(sse ? undefined : ']'); }
    }
  }

  handleChat(conn, body, res, controller, context) {
    const requested = body.model;
    return this.finish(res, conn, requested, { ...body, model: requested }, {
      json: (c, model) => collectedToChat(c, model),
      sse: (events, model) => eventsToChatSSE(events, { model }),
    }, controller, context);
  }

  handleResponses(conn, body, res, controller, context) {
    const { chat, customTools } = responsesToChat(body);
    return this.finish(res, conn, body.model, chat, {
      json: (c, model) => firstOf(eventsToResponsesSSE(fromCollected(c), { model, customTools, stream: false })),
      sse: (events, model) => eventsToResponsesSSE(events, { model, customTools, stream: true }),
    }, controller, context);
  }

  handleMessages(conn, body, res, controller, context) {
    const chat = messagesToChat(body);
    const inputTokens = estimateTokens(body);
    return this.finish(res, conn, body.model, chat, {
      json: (c, model) => firstOf(eventsToMessagesSSE(fromCollected(c), { model, stream: false, inputTokens })),
      sse: (events, model) => eventsToMessagesSSE(events, { model, stream: true, inputTokens }),
    }, controller, context);
  }
}

function geminiError(error) {
  const code = error.status || 502;
  const status = { 400: 'INVALID_ARGUMENT', 401: 'UNAUTHENTICATED', 403: 'PERMISSION_DENIED', 404: 'NOT_FOUND', 429: 'RESOURCE_EXHAUSTED', 503: 'UNAVAILABLE' }[code] || 'INTERNAL';
  return { error: { code, status, message: error.message } };
}

async function* geminiFrames(response, stream) {
  const frames = stream ? readSSE(response) : [{ data: await response.json() }];
  let terminal = false;
  for await (const { data } of frames) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new RouterError(502, 'Google geçersiz bir Gemini yanıtı döndürdü.');
    const frame = data.response ?? data;
    if (frame?.error) {
      const code = Number(frame.error.code);
      throw new RouterError(Number.isInteger(code) && code >= 400 && code <= 599 ? code : 502, frame.error.message || 'Gemini yanıtı kesildi.');
    }
    if (!frame || typeof frame !== 'object' || (!Array.isArray(frame.candidates) && !frame.promptFeedback && !frame.usageMetadata)) throw new RouterError(502, 'Google geçersiz bir Gemini yanıtı döndürdü.');
    terminal ||= !!(frame.promptFeedback?.blockReason || frame.candidates?.some(candidate => candidate.finishReason && candidate.finishReason !== 'FINISH_REASON_UNSPECIFIED'));
    yield frame;
  }
  if (stream && !terminal) throw new RouterError(502, 'Google yanıtı tamamlanmadan bağlantı kesildi.');
}

// stream:false iken: toplanmis sonucu tekrar ic olaylara cevirip tek nesne ureten uretece ver.
async function* fromCollected(c) {
  if (c.reasoning) yield { t: 'reasoning', v: c.reasoning };
  if (c.text) yield { t: 'text', v: c.text };
  for (const [i, t] of c.tools.entries()) { yield { t: 'tool_start', index: i, id: t.id, name: t.name }; if (t.arguments) yield { t: 'tool_args', index: i, v: t.arguments }; }
  yield { t: 'done', finish: c.finish, usage: c.usage };
}
async function firstOf(gen) { let out = ''; for await (const s of gen) out = s; return JSON.parse(out); }

export function createServer(deps) {
  const gw = new Gateway(deps);
  if (deps?.manager) gw.web = webHandler(deps, () => gw._port, !!deps.publicAccess);
  const server = http.createServer(gw.handler());
  server.requestTimeout = 0;
  gw.attach = () => { gw._port = server.address().port; };
  server.on('listening', () => { gw._port = server.address().port; });
  if (!deps?.publicAccess) server.on('close', () => deps.pool?.webBridge?.close());
  server._gateway = gw;
  return server;
}
