// Yerel HTTP geçidi: Hermes ve CLI'ların bağlandığı OpenAI/Anthropic uyumlu uçlar.
//   /c/{connection}/v1/chat/completions   (OpenAI, Hermes/OpenCode/Cursor…)
//   /c/{connection}/v1/responses          (Codex CLI)
//   /c/{connection}/v1/messages           (Claude Code)
//   /c/{connection}/v1/models
// Her bağlantının kendi model eşlemesi, combo'su ve isteğe bağlı kendi API anahtarı vardır.
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { RouterError, sseLine } from './util.mjs';
import { openaiStreamToEvents, eventsToChatSSE, collectEvents, collectedToChat, chatForUpstream } from './formats/chat.mjs';
import { responsesToChat, eventsToResponsesSSE } from './formats/responses.mjs';
import { messagesToChat, eventsToMessagesSSE, estimateTokens } from './formats/anthropic.mjs';
import { activity } from './activity.mjs';
import { diagnose, recordDiagnosis, recordRequest } from './telemetry.mjs';
import { checkNetwork } from './network.mjs';
import { webHandler } from './web.mjs';
import { DeviceAccess } from './devices.mjs';

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));

async function readBody(req) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > 32 * 1024 * 1024) throw new RouterError(413, 'İstek çok büyük.'); chunks.push(c); }
  try { const v = JSON.parse(Buffer.concat(chunks).toString() || '{}'); if (!v || typeof v !== 'object') throw 0; return v; }
  catch { throw new RouterError(400, 'Geçersiz JSON.'); }
}
const sendJson = (res, status, value, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }); res.end(JSON.stringify(value)); };

export class Gateway {
  constructor({ store, pool, adapters }) { this.store = store; this.pool = pool; this.adapters = adapters; this.devices = pool ? (pool.devices ||= new DeviceAccess({ store, now: pool.now })) : null; }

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
  async open(conn, requestedModel, toChat, { signal }) {
    const targets = this.resolveTargets(conn, requestedModel);
    let lastErr = null;
    for (const { provider, model } of targets) {
      try {
        const result = await this.pool.run(conn, provider, (account, adapter) =>
          adapter.stream(toChat, model, account, { provider, fetch: this.pool.fetch, signal, webBridge: this.pool.webBridge }), { signal, model });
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
    if (metadata.accountId) this.pool.scheduleQuotaRefresh?.(metadata.accountId);
    } finally { this.pool.completing--; }
  }

  handler() {
    return async (req, res) => {
      const port = this._port;
      const host = req.headers.host || '';
      let context = null;
      const controller = new AbortController();
      res.on('close', () => { if (!res.writableFinished) controller.abort(); });
      req.on('aborted', () => controller.abort());
      try {
        const bridgeUrl = new URL(req.url, 'http://localhost');
        if (bridgeUrl.pathname.startsWith('/api/gemini-web/') && this.pool?.webBridge) return await this.pool.webBridge.handle(req, res, bridgeUrl, port);
        checkNetwork(req, port, this.store.get().allowLan);
        const url = new URL(req.url, `http://${host || 'localhost'}`);
        res.setHeader('x-content-type-options', 'nosniff');
        if (this.web && await this.web(req, res, url)) return;
        if (this.pool?.maintenance) throw new RouterError(503, 'Yedek geri yükleniyor. Biraz sonra tekrar deneyin.');

        const route = url.pathname.match(/^\/c\/([a-zA-Z0-9_-]+)\/v1\/(chat\/completions|responses|messages|models)$/);
        if (!route) throw new RouterError(404, 'Yol bulunamadı. /c/{bağlantı}/v1/... kullanın.');
        const conn = this.store.get().connections.find(c => c.id === route[1] || c.slug === route[1]);
        if (!conn) throw new RouterError(404, 'Bağlantı bulunamadı.');

        // Yetki: baglantinin kendi anahtari varsa onu, yoksa genel gateway anahtarini kabul et.
        const cred = (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || req.headers['x-api-key'] || '';
        const keys = [this.store.get().gatewayKey, conn.apiKey].filter(Boolean);
        const device = keys.some(k => same(cred, k)) ? null : this.devices?.authenticate(cred, conn);
        if (!keys.some(k => same(cred, k)) && !device) throw new RouterError(401, 'API anahtarı geçersiz.');

        const kind = route[2];
        if (kind === 'models') return sendJson(res, 200, this.modelsList(conn));
        if (req.method !== 'POST') throw new RouterError(405, 'Yalnız POST.');
        context = { connectionId: conn.id, kind, started: performance.now(), at: this.pool.now(), phase: 'routing' };
        context.deviceRequest = this.devices?.start(device, { connectionId: conn.id, kind }, () => controller.abort());
        const body = await readBody(req);
        this.devices?.update(context.deviceRequest, { model: typeof body.model === 'string' ? body.model.slice(0, 200) : null });
        await this.devices?.acquire(device, context.deviceRequest, controller.signal);

        if (kind === 'chat/completions') return await this.handleChat(conn, body, res, controller, context);
        if (kind === 'responses') return await this.handleResponses(conn, body, res, controller, context);
        if (kind === 'messages') return await this.handleMessages(conn, body, res, controller, context);
      } catch (e) {
        if (context && !context.recorded) await this.recordCompletion(context, null, e, req.aborted || res.destroyed && !res.writableFinished);
        if (res.headersSent) { try { res.end(); } catch {} return; }
        const headers = e.retryAfter ? { 'retry-after': String(e.retryAfter) } : {};
        sendJson(res, e.status || 502, { error: { message: e.message, type: e.code || 'gateway_error', ...(e.code ? { code: e.code } : {}) } }, headers);
      }
    };
  }

  modelsList(conn) {
    const ids = new Set([...Object.keys(conn.models || {})]);
    if (conn.defaultModel) ids.add(conn.defaultModel);
    for (const c of this.store.get().combos) ids.add(c.name);
    return { object: 'list', data: [...ids].map(id => ({ id, object: 'model', created: 0, owned_by: 'syzer' })) };
  }

  async finish(res, conn, requested, toChat, make, controller, context) {
    const stream = !!toChat.stream;
    let usage = null, failure = null;
    try {
      const { events, accountId, label, model, provider } = await this.open(conn, requested, toChat, { signal: controller.signal });
      Object.assign(context, { accountId, providerId: provider.id, model, phase: 'upstream' });
      this.devices?.update(context.deviceRequest, { accountId, providerId: provider.id, model });
      const accountHeader = label || accountId || '';
      const header = { 'x-syzer-account': /[^\x20-\x7e]/.test(accountHeader) ? encodeURIComponent(accountHeader.toWellFormed()) : accountHeader, 'x-syzer-provider': provider.id, 'x-syzer-model': model };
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
  if (deps?.manager) gw.web = webHandler(deps, () => gw._port);
  const server = http.createServer(gw.handler());
  server.requestTimeout = 0;
  gw.attach = () => { gw._port = server.address().port; };
  server.on('listening', () => { gw._port = server.address().port; });
  server.on('close', () => deps.pool?.webBridge?.close());
  server._gateway = gw;
  return server;
}
