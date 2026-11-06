// Anthropic Messages API (Claude Code'un kullandigi format) <-> ic format.
import { readSSE, uid, textOf, parseDataUrl } from '../util.mjs';
import { normFinish } from './chat.mjs';
import { anthropicUsage, usageToAnthropic } from '../usage-normalization.mjs';

const EFFORT_BUDGET = { minimal: 1024, low: 4096, medium: 10000, high: 24000, xhigh: 32000 };

// ---------------------------------------------------------------- gelen: Messages istek -> chat
export function messagesToChat(req) {
  const messages = [];
  const sys = typeof req.system === 'string' ? req.system : textOf(req.system || []);
  if (sys) messages.push({ role: 'system', content: sys });
  for (const m of req.messages || []) {
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : (m.content || []);
    if (m.role === 'assistant') {
      const msg = { role: 'assistant', content: '' , tool_calls: [] };
      for (const b of blocks) {
        if (b.type === 'text') msg.content += b.text || '';
        else if (b.type === 'tool_use') msg.tool_calls.push({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } });
      }
      if (!msg.tool_calls.length) delete msg.tool_calls;
      if (!msg.content) msg.content = msg.tool_calls ? null : '';
      messages.push(msg);
      continue;
    }
    // user: once tool_result'lar (tool mesaji olarak), sonra metin/gorsel
    const parts = [];
    for (const b of blocks) {
      if (b.type === 'tool_result') {
        const c = typeof b.content === 'string' ? b.content : textOf((b.content || []).filter(x => x.type === 'text'));
        messages.push({ role: 'tool', tool_call_id: b.tool_use_id, content: (b.is_error ? '[error] ' : '') + c });
      } else if (b.type === 'text') parts.push({ type: 'text', text: b.text || '' });
      else if (b.type === 'image') {
        const s = b.source || {};
        const url = s.type === 'base64' ? `data:${s.media_type};base64,${s.data}` : s.url;
        if (url) parts.push({ type: 'image_url', image_url: { url } });
      } else if (b.type === 'document' && b.source?.type === 'text') parts.push({ type: 'text', text: b.source.data || '' });
    }
    if (parts.length) messages.push({ role: 'user', content: parts.every(p => p.type === 'text') ? parts.map(p => p.text).join('\n') : parts });
  }
  const chat = { model: req.model, messages, stream: !!req.stream };
  if (req.max_tokens) chat.max_tokens = req.max_tokens;
  if (req.temperature !== undefined) chat.temperature = req.temperature;
  if (req.top_p !== undefined) chat.top_p = req.top_p;
  if (req.stop_sequences?.length) chat.stop = req.stop_sequences;
  if (req.tools?.length) {
    chat.tools = req.tools.filter(t => t.input_schema || !t.type || t.type === 'custom')
      .map(t => ({ type: 'function', function: { name: t.name, description: t.description || '', parameters: t.input_schema || { type: 'object', properties: {} } } }));
    const tc = req.tool_choice;
    if (tc?.type === 'any') chat.tool_choice = 'required';
    else if (tc?.type === 'tool') chat.tool_choice = { type: 'function', function: { name: tc.name } };
    else if (tc?.type === 'none') chat.tool_choice = 'none';
    if (tc?.disable_parallel_tool_use) chat.parallel_tool_calls = false;
  }
  if (req.thinking?.type === 'enabled') {
    const b = req.thinking.budget_tokens || 0;
    chat.reasoning_effort = b >= 24000 ? 'high' : b >= 8000 ? 'medium' : 'low';
  }
  return chat;
}

// ---------------------------------------------------------------- giden: ic olaylar -> Messages SSE
export async function* eventsToMessagesSSE(events, { model, stream = true }) {
  const id = uid('msg_');
  const content = [];
  let idx = -1, cur = null, usage = null, finish = 'stop';
  const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  const out = [];
  const emit = s => { if (stream) out.push(s); };
  const close = () => { if (!cur) return; if (cur.type === 'tool_use') { try { cur.block.input = JSON.parse(cur.buf || '{}'); } catch { cur.block.input = {}; } }
    if (cur.type === 'thinking') emit(ev('content_block_delta', { index: idx, delta: { type: 'signature_delta', signature: '' } }));
    emit(ev('content_block_stop', { index: idx })); cur = null; };
  const open = (type, block) => { close(); idx++; content.push(block); cur = { type, block, buf: '' };
    emit(ev('content_block_start', { index: idx, content_block: type === 'tool_use' ? { ...block, input: {} } : type === 'thinking' ? { type: 'thinking', thinking: '', signature: '' } : { type: 'text', text: '' } })); };
  // SDKs require both counters here. They are placeholders until final usage;
  // the extension prevents a downstream Syzer gateway from treating them as measured.
  emit(ev('message_start', { message: { id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: {input_tokens:0,output_tokens:0,reported:false} } }));
  const tools = new Map();
  const drain = function* () { while (out.length) yield out.shift(); };
  for await (const e of events) {
    if (e.t === 'text') {
      if (cur?.type !== 'text') open('text', { type: 'text', text: '' });
      cur.block.text += e.v; emit(ev('content_block_delta', { index: idx, delta: { type: 'text_delta', text: e.v } }));
    } else if (e.t === 'reasoning') {
      if (cur?.type !== 'thinking') open('thinking', { type: 'thinking', thinking: '', signature: '' });
      cur.block.thinking += e.v; emit(ev('content_block_delta', { index: idx, delta: { type: 'thinking_delta', thinking: e.v } }));
    } else if (e.t === 'tool_start') {
      open('tool_use', { type: 'tool_use', id: e.id?.startsWith('toolu_') ? e.id : e.id || uid('toolu_'), name: e.name, input: {} });
      tools.set(e.index, { c: cur, i: idx });
    } else if (e.t === 'tool_args') {
      const t = tools.get(e.index); if (!t) continue;
      t.c.buf += e.v;
      if (t.c === cur) emit(ev('content_block_delta', { index: t.i, delta: { type: 'input_json_delta', partial_json: e.v } }));
    } else if (e.t === 'done') { usage = e.usage; finish = e.finish; }
    yield* drain();
  }
  close();
  const stop = finish === 'tool_calls' ? 'tool_use' : finish === 'length' ? 'max_tokens' : 'end_turn';
  const u = usageToAnthropic(usage);
  if (stream) {
    emit(ev('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: u }));
    emit(ev('message_stop', {}));
    yield* drain();
  } else {
    yield JSON.stringify({ id, type: 'message', role: 'assistant', model, content: content.filter(b => b.type !== 'thinking' || b.thinking), stop_reason: stop, stop_sequence: null, usage: u });
  }
}

export function estimateTokens(req) {
  return Math.ceil(JSON.stringify([req.system, req.messages, req.tools]).length / 4);
}

// ---------------------------------------------------------------- giden (Claude adaptoru): chat -> Messages istek
export function chatToMessages(chat, model, { systemPrefix = '', defaultMaxTokens = 16000 } = {}) {
  const system = [];
  if (systemPrefix) system.push({ type: 'text', text: systemPrefix });
  const messages = [];
  const pushBlocks = (role, blocks) => {
    const last = messages.at(-1);
    if (last && last.role === role) last.content.push(...blocks); else messages.push({ role, content: blocks });
  };
  for (const m of chat.messages || []) {
    if (m.role === 'system' || m.role === 'developer') { const t = textOf(m.content); if (t) system.push({ type: 'text', text: t }); continue; }
    if (m.role === 'tool') { pushBlocks('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: textOf(m.content) || '(empty)' }]); continue; }
    if (m.role === 'assistant') {
      const blocks = [];
      const t = textOf(m.content); if (t) blocks.push({ type: 'text', text: t });
      for (const tc of m.tool_calls || []) { let input = {}; try { input = JSON.parse(tc.function?.arguments || '{}'); } catch {} blocks.push({ type: 'tool_use', id: tc.id, name: tc.function?.name, input }); }
      if (blocks.length) pushBlocks('assistant', blocks);
      continue;
    }
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : (m.content || []).map(p => {
      if (p.type === 'image_url') { const d = parseDataUrl(p.image_url?.url || p.image_url); return d ? { type: 'image', source: { type: 'base64', media_type: d.mime, data: d.data } } : { type: 'image', source: { type: 'url', url: p.image_url?.url } }; }
      return { type: 'text', text: p.text || '' };
    });
    pushBlocks('user', blocks.filter(b => b.type !== 'text' || b.text));
  }
  if (system.length) system[system.length - 1].cache_control = { type: 'ephemeral' };
  const body = { model, messages, system, max_tokens: chat.max_tokens || chat.max_completion_tokens || defaultMaxTokens, stream: true };
  if (chat.temperature !== undefined && !chat.reasoning_effort) body.temperature = chat.temperature;
  if (chat.stop) body.stop_sequences = [].concat(chat.stop);
  if (chat.tools?.length) {
    body.tools = chat.tools.filter(t => t.type === 'function').map(t => ({ name: t.function.name, description: t.function.description || '', input_schema: t.function.parameters || { type: 'object', properties: {} } }));
    const tc = chat.tool_choice;
    if (tc === 'required') body.tool_choice = { type: 'any' };
    else if (tc === 'none') body.tool_choice = { type: 'none' };
    else if (tc && typeof tc === 'object') body.tool_choice = { type: 'tool', name: tc.function?.name };
    if (chat.parallel_tool_calls === false) body.tool_choice = { ...(body.tool_choice || { type: 'auto' }), disable_parallel_tool_use: true };
  }
  if (chat.reasoning_effort && EFFORT_BUDGET[chat.reasoning_effort]) {
    const budget = EFFORT_BUDGET[chat.reasoning_effort];
    body.thinking = { type: 'enabled', budget_tokens: budget };
    if (body.max_tokens <= budget) body.max_tokens = budget + 4096;
  }
  return body;
}

/** Anthropic SSE -> ic olaylar */
export async function* messagesStreamToEvents(response) {
  const blocks = new Map();
  let n = 0, rawUsage = {}, stop = null;
  for await (const { event, data } of readSSE(response)) {
    if (typeof data !== 'object' || !data) continue;
    const t = data.type || event;
    if (t === 'message_start') {
      rawUsage = { ...rawUsage, ...data.message?.usage };
    } else if (t === 'content_block_start') {
      const b = data.content_block || {};
      if (b.type === 'tool_use') { const i = n++; blocks.set(data.index, { type: 'tool', i }); yield { t: 'tool_start', index: i, id: b.id, name: b.name }; }
      else blocks.set(data.index, { type: b.type });
      if (b.type === 'text' && b.text) yield { t: 'text', v: b.text };
    } else if (t === 'content_block_delta') {
      const d = data.delta || {}, b = blocks.get(data.index);
      if (d.type === 'text_delta') yield { t: 'text', v: d.text || '' };
      else if (d.type === 'thinking_delta') yield { t: 'reasoning', v: d.thinking || '' };
      else if (d.type === 'input_json_delta' && b?.type === 'tool') yield { t: 'tool_args', index: b.i, v: d.partial_json || '' };
    } else if (t === 'message_delta') {
      stop = data.delta?.stop_reason || stop;
      if (data.usage) rawUsage = { ...rawUsage, ...data.usage };
    } else if (t === 'error') {
      const err = data.error || {};
      throw Object.assign(new Error(err.message || 'Claude akis hatasi'), { status: err.type === 'rate_limit_error' ? 429 : err.type === 'overloaded_error' ? 529 : 502, code: err.type });
    }
  }
  yield { t: 'done', finish: normFinish(stop === 'tool_use' ? 'tool_calls' : stop === 'max_tokens' ? 'length' : 'stop', n > 0), usage: anthropicUsage(rawUsage) };
}
