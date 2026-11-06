// Gemini generateContent (Antigravity / Cloud Code Assist) <-> ic format.
import { readSSE, uid, textOf, parseDataUrl } from '../util.mjs';
import { normFinish } from './chat.mjs';
import { geminiUsage } from '../usage-normalization.mjs';

const EFFORT_BUDGET = { minimal: 512, low: 2048, medium: 8192, high: 24576, xhigh: 32768 };
const DROP_KEYS = new Set(['$schema', '$id', '$ref', '$defs', 'definitions', 'default', 'examples', 'title', 'additionalProperties', 'strict', 'propertyNames', 'patternProperties', 'exclusiveMinimum', 'exclusiveMaximum']);

/** Gemini'nin kabul etmedigi JSON Schema alanlarini temizler. */
export function cleanSchema(schema, defs = schema?.$defs || schema?.definitions || {}) {
  if (Array.isArray(schema)) return schema.map(s => cleanSchema(s, defs));
  if (!schema || typeof schema !== 'object') return schema;
  if (schema.$ref) { const ref = defs[schema.$ref.split('/').pop()]; return ref ? cleanSchema(ref, defs) : { type: 'object' }; }
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (DROP_KEYS.has(k)) continue;
    if (k === 'const') { out.enum = [v]; continue; }
    if (k === 'type' && Array.isArray(v)) { const t = v.filter(x => x !== 'null'); out.type = t[0] || 'string'; if (v.includes('null')) out.nullable = true; continue; }
    out[k] = (k === 'properties') ? Object.fromEntries(Object.entries(v || {}).map(([pk, pv]) => [pk, cleanSchema(pv, defs)])) : cleanSchema(v, defs);
  }
  if (out.type === 'object' && out.properties && !Object.keys(out.properties).length) delete out.properties;
  return out;
}

const safeName = n => String(n || 'tool').replace(/[^a-zA-Z0-9_.:-]/g, '_').replace(/^([^a-zA-Z_])/, '_$1').slice(0, 64);

export function chatToGemini(chat, { systemPrefix = '' } = {}) {
  const contents = [];
  const sys = [];
  const names = new Map(); // tool_call_id -> name
  const nameMap = new Map(); // guvenli ad -> orijinal ad
  const push = (role, parts) => { const last = contents.at(-1); if (last && last.role === role) last.parts.push(...parts); else contents.push({ role, parts }); };
  for (const m of chat.messages || []) {
    if (m.role === 'system' || m.role === 'developer') { const t = textOf(m.content); if (t) sys.push(t); continue; }
    if (m.role === 'assistant') {
      const parts = [];
      const t = textOf(m.content); if (t) parts.push({ text: t });
      for (const tc of m.tool_calls || []) {
        let args = {}; try { args = JSON.parse(tc.function?.arguments || '{}'); } catch {}
        const name = safeName(tc.function?.name); names.set(tc.id, name);
        parts.push({ functionCall: { name, args, id: tc.id }, thoughtSignature: 'skip_thought_signature_validator' });
      }
      if (parts.length) push('model', parts);
      continue;
    }
    if (m.role === 'tool') {
      const name = names.get(m.tool_call_id) || 'tool';
      const raw = textOf(m.content);
      let response; try { const v = JSON.parse(raw); response = v && typeof v === 'object' && !Array.isArray(v) ? v : { result: v }; } catch { response = { result: raw }; }
      push('user', [{ functionResponse: { name, id: m.tool_call_id, response } }]);
      continue;
    }
    const parts = typeof m.content === 'string' ? [{ text: m.content }] : (m.content || []).map(p => {
      if (p.type === 'image_url') { const d = parseDataUrl(p.image_url?.url || p.image_url); return d ? { inlineData: { mimeType: d.mime, data: d.data } } : { text: `[image: ${p.image_url?.url}]` }; }
      return { text: p.text || '' };
    });
    push('user', parts.filter(p => p.text !== ''));
  }
  const request = { contents };
  const allSys = [systemPrefix, ...sys].filter(Boolean);
  if (allSys.length) request.systemInstruction = { role: 'user', parts: allSys.map(text => ({ text })) };
  const gen = {};
  if (chat.max_tokens || chat.max_completion_tokens) gen.maxOutputTokens = chat.max_tokens || chat.max_completion_tokens;
  if (chat.temperature !== undefined) gen.temperature = chat.temperature;
  if (chat.top_p !== undefined) gen.topP = chat.top_p;
  if (chat.stop) gen.stopSequences = [].concat(chat.stop);
  if (chat.reasoning_effort && EFFORT_BUDGET[chat.reasoning_effort]) {
    gen.thinkingConfig = { thinkingBudget: EFFORT_BUDGET[chat.reasoning_effort], includeThoughts: true };
    if (gen.maxOutputTokens && gen.maxOutputTokens <= gen.thinkingConfig.thinkingBudget) gen.maxOutputTokens = gen.thinkingConfig.thinkingBudget + 4096;
  } else gen.thinkingConfig = { includeThoughts: true };
  if (chat.response_format?.type === 'json_schema') { gen.responseMimeType = 'application/json'; gen.responseSchema = cleanSchema(chat.response_format.json_schema?.schema || {}); }
  else if (chat.response_format?.type === 'json_object') gen.responseMimeType = 'application/json';
  request.generationConfig = gen;
  if (chat.tools?.length) {
    request.tools = [{ functionDeclarations: chat.tools.filter(t => t.type === 'function').map(t => {
      const name = safeName(t.function.name); nameMap.set(name, t.function.name);
      const params = cleanSchema(t.function.parameters || { type: 'object' });
      return { name, description: t.function.description || '', parameters: params?.properties ? params : { type: 'object', properties: { _placeholder: { type: 'boolean', description: 'Placeholder. Always pass true.' } } } };
    }) }];
    const tc = chat.tool_choice;
    if (tc === 'required') request.toolConfig = { functionCallingConfig: { mode: 'ANY' } };
    else if (tc === 'none') request.toolConfig = { functionCallingConfig: { mode: 'NONE' } };
    else if (tc && typeof tc === 'object') request.toolConfig = { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: [safeName(tc.function?.name)] } };
  }
  return { request, nameMap };
}

/** Gemini SSE (Antigravity'de {response:{...}} sarmali olabilir) -> ic olaylar */
export async function* geminiStreamToEvents(response, { nameMap = new Map(), requireTerminal = false } = {}) {
  let n = 0, finish = null, usage = null;
  for await (const { data } of readSSE(response)) {
    if (typeof data !== 'object' || !data) continue;
    const r = data.response || data;
    if (r.error) throw Object.assign(new Error(r.error.message || 'Gemini akis hatasi'), { status: r.error.code || 502, code: r.error.status });
    for (const c of r.candidates || []) {
      for (const p of c.content?.parts || []) {
        if (p.functionCall) {
          const i = n++;
          yield { t: 'tool_start', index: i, id: p.functionCall.id || uid('call_'), name: nameMap.get(p.functionCall.name) || p.functionCall.name };
          yield { t: 'tool_args', index: i, v: JSON.stringify(p.functionCall.args || {}) };
        } else if (typeof p.text === 'string' && p.text) yield p.thought ? { t: 'reasoning', v: p.text } : { t: 'text', v: p.text };
      }
      if (c.finishReason) finish = c.finishReason;
    }
    const u = r.usageMetadata;
    if (u) usage = geminiUsage(u);
  }
  if (requireTerminal && !finish) throw Object.assign(new Error('Google yanıtı tamamlanmadan bağlantı kesildi.'), { status: 502 });
  yield { t: 'done', finish: normFinish(finish === 'MAX_TOKENS' ? 'length' : 'stop', n > 0), usage };
}
