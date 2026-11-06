// OpenAI Chat Completions: ic format (kanonik istek) ve olay <-> chunk donusumu.
//
// Ic olaylar (tum adaptorler bunlari uretir):
//   {t:'text', v}              metin parcasi
//   {t:'reasoning', v}         dusunme/ozet parcasi
//   {t:'tool_start', index, id, name}
//   {t:'tool_args', index, v}  arguman JSON parcasi
//   {t:'done', finish:'stop'|'tool_calls'|'length', usage:{input,output,cached,reasoning}}
import { readSSE, uid } from '../util.mjs';
import { chatUsage, usageToChat } from '../usage-normalization.mjs';

/** OpenAI uyumlu saglayicinin SSE akisini ic olaylara cevirir. */
export async function* openaiStreamToEvents(response) {
  const toolIds = new Map();
  let finish = null, usage = null, sawTool = false;
  for await (const { data } of readSSE(response)) {
    if (data === '[DONE]') break;
    if (typeof data !== 'object' || !data) continue;
    if (data.error) throw Object.assign(new Error(data.error.message || 'Saglayici akis hatasi'), { status: 502, code: data.error.code });
    if (data.usage) usage = data.usage;
    for (const c of data.choices || []) {
      const d = c.delta || c.message || {};
      const reasoning = d.reasoning_content ?? d.reasoning ?? d.thinking;
      if (typeof reasoning === 'string' && reasoning) yield { t: 'reasoning', v: reasoning };
      if (typeof d.content === 'string' && d.content) yield { t: 'text', v: d.content };
      for (const call of d.tool_calls || []) {
        const index = call.index ?? 0;
        if (!toolIds.has(index)) {
          toolIds.set(index, call.id || uid('call_'));
          sawTool = true;
          yield { t: 'tool_start', index, id: toolIds.get(index), name: call.function?.name || '' };
        }
        if (call.function?.arguments) yield { t: 'tool_args', index, v: call.function.arguments };
      }
      if (c.finish_reason) finish = c.finish_reason;
    }
  }
  yield { t: 'done', finish: normFinish(finish, sawTool), usage: chatUsageToInternal(usage) };
}

export function normFinish(f, sawTool) {
  if (sawTool || f === 'tool_calls' || f === 'function_call') return 'tool_calls';
  if (f === 'length' || f === 'max_tokens') return 'length';
  return 'stop';
}

export function chatUsageToInternal(u) {
  return chatUsage(u);
}

/** Ic olaylar -> OpenAI chat.completion.chunk SSE metinleri. */
export async function* eventsToChatSSE(events, { model, includeUsage = true, reasoningField = 'reasoning_content' }) {
  const id = uid('chatcmpl-'), created = Math.floor(Date.now() / 1000);
  const chunk = (delta, finish = null, usage) => ({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) });
  yield `data: ${JSON.stringify(chunk({ role: 'assistant', content: '' }))}\n\n`;
  for await (const e of events) {
    if (e.t === 'text') yield `data: ${JSON.stringify(chunk({ content: e.v }))}\n\n`;
    else if (e.t === 'reasoning') yield `data: ${JSON.stringify(chunk({ [reasoningField]: e.v }))}\n\n`;
    else if (e.t === 'tool_start') yield `data: ${JSON.stringify(chunk({ tool_calls: [{ index: e.index, id: e.id, type: 'function', function: { name: e.name, arguments: '' } }] }))}\n\n`;
    else if (e.t === 'tool_args') yield `data: ${JSON.stringify(chunk({ tool_calls: [{ index: e.index, function: { arguments: e.v } }] }))}\n\n`;
    else if (e.t === 'done') {
      yield `data: ${JSON.stringify(chunk({}, e.finish))}\n\n`;
      if (includeUsage && e.usage) yield `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [], usage: usageToChat(e.usage) })}\n\n`;
    }
  }
  yield 'data: [DONE]\n\n';
}

/** Ic olaylari toplayip tek bir yanit nesnesine cevirir (stream:false). */
export async function collectEvents(events) {
  const out = { text: '', reasoning: '', tools: [], finish: 'stop', usage: null };
  const byIndex = new Map();
  for await (const e of events) {
    if (e.t === 'text') out.text += e.v;
    else if (e.t === 'reasoning') out.reasoning += e.v;
    else if (e.t === 'tool_start') { const t = { id: e.id, name: e.name, arguments: '' }; byIndex.set(e.index, t); out.tools.push(t); }
    else if (e.t === 'tool_args') { const t = byIndex.get(e.index); if (t) t.arguments += e.v; }
    else if (e.t === 'done') { out.finish = e.finish; out.usage = e.usage; }
  }
  return out;
}

export function collectedToChat(c, model) {
  const message = { role: 'assistant', content: c.text || (c.tools.length ? null : '') };
  if (c.reasoning) message.reasoning_content = c.reasoning;
  if (c.tools.length) message.tool_calls = c.tools.map(t => ({ id: t.id, type: 'function', function: { name: t.name, arguments: t.arguments || '{}' } }));
  return { id: uid('chatcmpl-'), object: 'chat.completion', created: Math.floor(Date.now() / 1000), model,
    choices: [{ index: 0, message, finish_reason: c.finish }], usage: usageToChat(c.usage) };
}

/** OpenAI uyumlu saglayiciya gidecek istegi hazirlar. */
export function chatForUpstream(req, model, { dropReasoning = false } = {}) {
  const body = { ...req, model, stream: true, stream_options: { include_usage: true } };
  delete body.metadata; delete body.store;
  if (dropReasoning) delete body.reasoning_effort;
  return body;
}
