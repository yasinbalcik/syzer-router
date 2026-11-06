// OpenAI Responses API (Codex CLI'in kullandigi format) <-> ic format.
import { readSSE, uid, textOf } from '../util.mjs';
import { normFinish } from './chat.mjs';
import { responsesUsage, usageToResponses } from '../usage-normalization.mjs';

// ---------------------------------------------------------------- gelen: Responses istek -> chat
export function responsesToChat(req) {
  const messages = [];
  const customTools = new Set();
  if (req.instructions) messages.push({ role: 'system', content: req.instructions });
  const input = typeof req.input === 'string' ? [{ type: 'message', role: 'user', content: req.input }] : (req.input || []);
  let pendingAssistant = null;
  const flush = () => { if (pendingAssistant) { messages.push(pendingAssistant); pendingAssistant = null; } };
  const assistant = () => (pendingAssistant ||= { role: 'assistant', content: null, tool_calls: [] });
  for (const item of input) {
    const type = item.type || (item.role ? 'message' : '');
    if (type === 'message') {
      if (item.role === 'assistant') {
        const text = textOf(item.content);
        if (text) { const a = assistant(); a.content = (a.content || '') + text; }
        continue;
      }
      flush();
      const role = item.role === 'developer' ? 'system' : item.role;
      if (typeof item.content === 'string') { messages.push({ role, content: item.content }); continue; }
      const parts = [];
      for (const p of item.content || []) {
        if (p.type === 'input_text' || p.type === 'text' || p.type === 'output_text') parts.push({ type: 'text', text: p.text || '' });
        else if (p.type === 'input_image') parts.push({ type: 'image_url', image_url: { url: p.image_url || p.url, ...(p.detail ? { detail: p.detail } : {}) } });
      }
      messages.push({ role, content: role === 'system' ? textOf(parts) : (parts.length === 1 && parts[0].type === 'text' ? parts[0].text : parts) });
    } else if (type === 'function_call' || type === 'custom_tool_call' || type === 'local_shell_call') {
      const a = assistant();
      const args = type === 'custom_tool_call' ? JSON.stringify({ input: item.input ?? '' })
        : type === 'local_shell_call' ? JSON.stringify(item.action || {}) : (item.arguments || '{}');
      a.tool_calls.push({ id: item.call_id || item.id || uid('call_'), type: 'function', function: { name: item.name || (type === 'local_shell_call' ? 'local_shell' : ''), arguments: args } });
    } else if (type === 'function_call_output' || type === 'custom_tool_call_output' || type === 'local_shell_call_output') {
      flush();
      const out = typeof item.output === 'string' ? item.output : (item.output?.content ?? JSON.stringify(item.output ?? ''));
      messages.push({ role: 'tool', tool_call_id: item.call_id, content: typeof out === 'string' ? out : textOf(out) });
    }
    // reasoning ogeleri baska saglayicilara tasinamaz; atlanir.
  }
  flush();
  for (const m of messages) if (m.role === 'assistant' && !m.tool_calls?.length) delete m.tool_calls;

  const tools = [];
  for (const t of req.tools || []) {
    if (t.type === 'function') tools.push({ type: 'function', function: { name: t.name, description: t.description || '', parameters: t.parameters || { type: 'object', properties: {} } } });
    else if (t.type === 'custom') {
      customTools.add(t.name);
      tools.push({ type: 'function', function: { name: t.name, description: (t.description || '') + (t.format?.definition ? '\n\nInput format:\n' + t.format.definition : ''),
        parameters: { type: 'object', properties: { input: { type: 'string', description: 'Raw tool input' } }, required: ['input'] } } });
    } else if (t.type === 'local_shell') {
      tools.push({ type: 'function', function: { name: 'local_shell', description: 'Run a shell command', parameters: { type: 'object', properties: { command: { type: 'array', items: { type: 'string' } }, workdir: { type: 'string' }, timeout_ms: { type: 'number' } }, required: ['command'] } } });
    }
  }
  const chat = { model: req.model, messages, stream: !!req.stream };
  if (tools.length) {
    chat.tools = tools;
    const tc = req.tool_choice;
    if (tc && typeof tc === 'object' && tc.name) chat.tool_choice = { type: 'function', function: { name: tc.name } };
    else if (tc) chat.tool_choice = tc;
    if (req.parallel_tool_calls !== undefined) chat.parallel_tool_calls = req.parallel_tool_calls;
  }
  if (req.max_output_tokens) chat.max_tokens = req.max_output_tokens;
  if (req.temperature !== undefined) chat.temperature = req.temperature;
  if (req.top_p !== undefined) chat.top_p = req.top_p;
  if (req.reasoning?.effort) chat.reasoning_effort = req.reasoning.effort;
  const fmt = req.text?.format;
  if (fmt?.type === 'json_schema') chat.response_format = { type: 'json_schema', json_schema: { name: fmt.name || 'output', schema: fmt.schema, strict: !!fmt.strict } };
  else if (fmt?.type === 'json_object') chat.response_format = { type: 'json_object' };
  return { chat, customTools };
}

// ---------------------------------------------------------------- giden: ic olaylar -> Responses SSE
export async function* eventsToResponsesSSE(events, { model, customTools = new Set(), stream = true }) {
  const respId = uid('resp_'), created = Math.floor(Date.now() / 1000);
  const output = [];
  let seq = 0;
  const base = status => ({ id: respId, object: 'response', created_at: created, status, model, output, parallel_tool_calls: true, tool_choice: 'auto', tools: [] });
  const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: seq++, ...data })}\n\n`;
  let cur = null; // {kind, item, index, text}
  const tools = new Map();
  const close = function* () {
    if (!cur) return;
    const i = cur.index;
    if (cur.kind === 'message') {
      cur.item.content = [{ type: 'output_text', text: cur.text, annotations: [] }];
      yield ev('response.output_text.done', { item_id: cur.item.id, output_index: i, content_index: 0, text: cur.text });
      yield ev('response.content_part.done', { item_id: cur.item.id, output_index: i, content_index: 0, part: cur.item.content[0] });
    } else if (cur.kind === 'reasoning') {
      cur.item.summary = [{ type: 'summary_text', text: cur.text }];
      yield ev('response.reasoning_summary_text.done', { item_id: cur.item.id, output_index: i, summary_index: 0, text: cur.text });
      yield ev('response.reasoning_summary_part.done', { item_id: cur.item.id, output_index: i, summary_index: 0, part: cur.item.summary[0] });
    } else if (cur.kind === 'tool') {
      const it = cur.item;
      if (it.type === 'custom_tool_call') {
        let input = cur.text; try { input = JSON.parse(cur.text).input ?? cur.text; } catch {}
        it.input = input;
        yield ev('response.custom_tool_call_input.done', { item_id: it.id, output_index: i, input });
      } else {
        it.arguments = cur.text;
        yield ev('response.function_call_arguments.done', { item_id: it.id, output_index: i, arguments: cur.text });
      }
    }
    cur.item.status = 'completed';
    yield ev('response.output_item.done', { output_index: i, item: cur.item });
    cur = null;
  };
  const open = function* (kind, item) {
    yield* close();
    const index = output.length; output.push(item);
    cur = { kind, item, index, text: '' };
    yield ev('response.output_item.added', { output_index: index, item });
    if (kind === 'message') yield ev('response.content_part.added', { item_id: item.id, output_index: index, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
    if (kind === 'reasoning') yield ev('response.reasoning_summary_part.added', { item_id: item.id, output_index: index, summary_index: 0, part: { type: 'summary_text', text: '' } });
  };
  const chunks = [];
  const push = function* (gen) { for (const s of gen) { if (stream) yield s; else chunks.push(s); } };
  yield* push((function* () { yield ev('response.created', { response: base('in_progress') }); yield ev('response.in_progress', { response: base('in_progress') }); })());
  let finalUsage = null, finish = 'stop';
  for await (const e of events) {
    if (e.t === 'text') {
      if (cur?.kind !== 'message') yield* push(open('message', { id: uid('msg_'), type: 'message', status: 'in_progress', role: 'assistant', content: [] }));
      cur.text += e.v;
      yield* push([ev('response.output_text.delta', { item_id: cur.item.id, output_index: cur.index, content_index: 0, delta: e.v })]);
    } else if (e.t === 'reasoning') {
      if (cur?.kind !== 'reasoning') yield* push(open('reasoning', { id: uid('rs_'), type: 'reasoning', summary: [] }));
      cur.text += e.v;
      yield* push([ev('response.reasoning_summary_text.delta', { item_id: cur.item.id, output_index: cur.index, summary_index: 0, delta: e.v })]);
    } else if (e.t === 'tool_start') {
      const custom = customTools.has(e.name);
      const item = custom ? { id: uid('ctc_'), type: 'custom_tool_call', status: 'in_progress', call_id: e.id, name: e.name, input: '' }
        : { id: uid('fc_'), type: 'function_call', status: 'in_progress', call_id: e.id, name: e.name, arguments: '' };
      yield* push(open('tool', item));
      tools.set(e.index, cur);
    } else if (e.t === 'tool_args') {
      const c = tools.get(e.index);
      if (!c) continue;
      c.text += e.v;
      if (c === cur && c.item.type === 'function_call') yield* push([ev('response.function_call_arguments.delta', { item_id: c.item.id, output_index: c.index, delta: e.v })]);
    } else if (e.t === 'done') { finalUsage = e.usage; finish = e.finish; }
  }
  yield* push(close());
  const final = { ...base(finish === 'length' ? 'incomplete' : 'completed'),
    ...(finish === 'length' ? { incomplete_details: { reason: 'max_output_tokens' } } : {}),
    usage: usageToResponses(finalUsage) };
  if (stream) yield ev(finish === 'length' ? 'response.incomplete' : 'response.completed', { response: final });
  else yield JSON.stringify(final);
}

// ---------------------------------------------------------------- giden (Codex adaptoru): chat -> Responses istek
export function chatToResponses(chat, model, { instructions = '' } = {}) {
  const input = [];
  const sys = [];
  for (const m of chat.messages || []) {
    if (m.role === 'system' || m.role === 'developer') { sys.push(textOf(m.content)); continue; }
    if (m.role === 'user') {
      const content = typeof m.content === 'string' ? [{ type: 'input_text', text: m.content }]
        : (m.content || []).map(p => p.type === 'image_url' ? { type: 'input_image', image_url: p.image_url?.url || p.image_url } : { type: 'input_text', text: p.text || '' });
      input.push({ type: 'message', role: 'user', content });
    } else if (m.role === 'assistant') {
      const text = textOf(m.content);
      if (text) input.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });
      for (const tc of m.tool_calls || []) input.push({ type: 'function_call', call_id: tc.id, name: tc.function?.name, arguments: tc.function?.arguments || '{}' });
    } else if (m.role === 'tool') {
      input.push({ type: 'function_call_output', call_id: m.tool_call_id, output: textOf(m.content) });
    }
  }
  const body = { model, instructions: [instructions, ...sys].filter(Boolean).join('\n\n') || 'You are a helpful assistant.', input,
    store: false, stream: true, include: ['reasoning.encrypted_content'], parallel_tool_calls: chat.parallel_tool_calls ?? true };
  if (chat.tools?.length) {
    body.tools = chat.tools.filter(t => t.type === 'function').map(t => ({ type: 'function', name: t.function.name, description: t.function.description || '', parameters: t.function.parameters || { type: 'object', properties: {} }, strict: false }));
    const tc = chat.tool_choice;
    body.tool_choice = tc && typeof tc === 'object' ? { type: 'function', name: tc.function?.name } : (tc || 'auto');
  }
  body.reasoning = { summary: 'auto', ...(chat.reasoning_effort ? { effort: chat.reasoning_effort } : {}) };
  const rf = chat.response_format;
  if (rf?.type === 'json_schema') body.text = { format: { type: 'json_schema', name: rf.json_schema?.name || 'output', schema: rf.json_schema?.schema || {}, strict: !!rf.json_schema?.strict } };
  return body;
}

/** Responses SSE akisini ic olaylara cevirir. Limit bilgisi icin onRateLimits cagrilir. */
export async function* responsesStreamToEvents(response, { onRateLimits, requireTerminal = false } = {}) {
  const index = new Map();
  let n = 0, sawTool = false, usage = null, finish = 'stop', terminal = false;
  for await (const { event, data } of readSSE(response)) {
    if (data === '[DONE]') break;
    if (typeof data !== 'object' || !data) continue;
    const t = data.type || event || '';
    if (t.includes('rate_limits')) { onRateLimits?.(data); continue; }
    if (t === 'response.output_text.delta') yield { t: 'text', v: data.delta || '' };
    else if (t === 'response.reasoning_summary_text.delta' || t === 'response.reasoning_text.delta') yield { t: 'reasoning', v: data.delta || '' };
    else if (t === 'response.output_item.added' && ['function_call', 'custom_tool_call'].includes(data.item?.type)) {
      const i = n++; index.set(data.item.id, i); sawTool = true;
      yield { t: 'tool_start', index: i, id: data.item.call_id || uid('call_'), name: data.item.name || '' };
      if (data.item.arguments) yield { t: 'tool_args', index: i, v: data.item.arguments };
    } else if (t === 'response.function_call_arguments.delta') {
      const i = index.get(data.item_id); if (i !== undefined) yield { t: 'tool_args', index: i, v: data.delta || '' };
    } else if (t === 'response.custom_tool_call_input.delta') {
      const i = index.get(data.item_id); if (i !== undefined) yield { t: 'tool_args', index: i, v: data.delta || '' };
    } else if (t === 'response.completed' || t === 'response.incomplete') {
      terminal = true;
      const r = data.response || {};
      if (t === 'response.incomplete') finish = 'length';
      const u = r.usage;
      if (u) usage = responsesUsage(u);
    } else if (t === 'response.failed' || t === 'error') {
      const err = data.response?.error || data.error || data;
      throw Object.assign(new Error(err.message || 'Codex akis hatasi'), { status: /limit|quota/i.test(err.code || err.type || '') ? 429 : 502, code: err.code || err.type, resetAt: err.resets_at, retryAfter: err.resets_in_seconds });
    }
  }
  if (requireTerminal && !terminal) throw Object.assign(new Error('Responses akışı tamamlanmadan bağlantı kapandı.'), { status: 502 });
  yield { t: 'done', finish: normFinish(finish, sawTool), usage };
}
