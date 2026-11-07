import { RouterError, uid } from '../util.mjs';

export function webPrompt(chat) {
  if (!Array.isArray(chat.messages) || !chat.messages.length) throw new RouterError(400, 'Gemini Web için mesaj gerekli.');
  const messages = chat.messages.map(m => {
    let content = m.content;
    if (Array.isArray(content)) {
      if (content.some(p => p.type !== 'text' || typeof p.text !== 'string')) throw new RouterError(400, 'Gemini Web köprüsü şu an yalnız metin destekliyor.');
      content = content.map(p => p.text).join('\n');
    }
    if (content != null && typeof content !== 'string') throw new RouterError(400, 'Geçersiz Gemini Web mesajı.');
    return { role: m.role, content: content || '', ...(m.tool_calls ? { tool_calls: m.tool_calls } : {}), ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}) };
  });
  const tools = chat.tools || [];
  if (tools.some(t => t.type !== 'function' || !t.function?.name)) throw new RouterError(400, 'Gemini Web yalnız function türündeki araçları destekliyor.');
  const toolMode = tools.length && chat.tool_choice !== 'none';
  const instructions = toolMode ?
    'You are responding to an API conversation. Follow its system and developer messages. Available tools are listed below. To call tools, respond ONLY with ONE fenced json code block: start with ```json on its own line, then {"syzer_tool_calls":[{"name":"allowed_tool_name","arguments":{}}]}, then end with ``` on its own line. NEVER output bare/unfenced tool JSON: the web Markdown renderer corrupts escapes and underscores in source code. Use valid JSON escaping for quotes, backslashes and newlines inside string values; preserve source code indentation and identifiers such as __file__ and __name__ exactly. Use an actual tool name and all required arguments from the provided schemas. Arguments must be JSON objects. Do not execute tools yourself. After receiving tool results continue the conversation. For a final answer respond with ordinary text. Never invent tool results.' :
    'Respond to the last user message in the API conversation below. Follow its system and developer instructions. Return only the assistant response.';
  return `${instructions}\n${toolMode ? `TOOLS:\n${JSON.stringify(tools)}\nTOOL CHOICE:\n${JSON.stringify(chat.tool_choice || 'auto')}\n` : ''}CONVERSATION (JSON):\n${JSON.stringify(messages)}`;
}

export function webReply(text, chat) {
  const tools = chat.tool_choice === 'none' ? [] : (chat.tools || []);
  const required = tools.length && (chat.tool_choice === 'required' || chat.tool_choice && typeof chat.tool_choice === 'object');
  const normalized = text.trim().replace(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i, '$1').trim();
  const fenced = /^```(?:json)?[ \t]*\r?\n[\s\S]*\r?\n```$/i.test(text.trim());
  let body; try { body = JSON.parse(normalized); } catch { /* Only ordinary text may fall back to a final answer. */ }
  const claimsTools = body && Object.hasOwn(body, 'syzer_tool_calls') || /^\{\s*["“']syzer_tool_calls["”']\s*:/.test(normalized);
  if (claimsTools && !tools.length) throw new RouterError(502, 'Gemini Web araç çağrısı döndürdü ama bu istekte kullanılabilir araç tanımı yok.', { code: 'gemini_web_tool_format' });
  if (claimsTools && !body) throw new RouterError(502, 'Gemini Web araç çağrısı geçerli JSON değil. Kod web biçimlendirmesinde bozulmuş olabilir; araç yanıtı json kod bloğunda üretilmeli. Çağrı çalıştırılmadı.', { code: 'gemini_web_tool_format' });
  if (claimsTools && !fenced) throw new RouterError(502, 'Gemini Web araç çağrısı korumalı json kod bloğunda değil. Kaynak kod web biçimlendirmesinde değişmiş olabileceği için çağrı çalıştırılmadı.', { code: 'gemini_web_tool_format' });
  if (!tools.length || !body || !Object.hasOwn(body, 'syzer_tool_calls')) {
    if (required) throw new RouterError(502, 'Gemini Web istenen araç çağrısını üretmedi.');
    return [{ t: 'text', v: text }, { t: 'done', finish: 'stop', usage: null }];
  }
  if (!Array.isArray(body.syzer_tool_calls) || !body.syzer_tool_calls.length || body.syzer_tool_calls.length > 16) throw new RouterError(502, 'Geçersiz Gemini Web araç yanıtı.');
  const events = [];
  for (const [index, call] of body.syzer_tool_calls.entries()) {
    if (!call || !tools.some(t => t.function.name === call.name) || (chat.tool_choice && typeof chat.tool_choice === 'object' && call.name !== chat.tool_choice.function?.name) || !call.arguments || typeof call.arguments !== 'object' || Array.isArray(call.arguments)) throw new RouterError(502, 'Gemini Web izin verilen araç biçimini kullanmadı.');
    events.push({ t: 'tool_start', index, id: uid('call_'), name: call.name }, { t: 'tool_args', index, v: JSON.stringify(call.arguments) });
  }
  return [...events, { t: 'done', finish: 'tool_calls', usage: null }];
}

export default {
  type: 'gemini-web', kind: 'web',
  async models() { return ['browser-selected']; },
  async stream(chat, model, account, { webBridge, signal }) {
    if (model !== 'browser-selected') throw new RouterError(400, 'Gemini Web modeli browser-selected olmalı; gerçek modeli Gemini sekmesinden seçin.');
    if (!webBridge) throw new RouterError(503, 'Gemini Web köprüsü bu süreçte başlatılmamış.');
    const result = await webBridge.request(account, webPrompt(chat), { signal });
    const events = webReply(result.text, chat);
    return (async function* () { yield* events; })();
  },
};
