// OpenAI Responses API (API anahtari): gpt-5-codex gibi yalniz /v1/responses uzerinden calisan modeller.
// xAI ve diger Responses uyumlu saglayicilar icin de kullanilabilir.
import { upstreamError } from '../util.mjs';
import { chatToResponses, responsesStreamToEvents } from '../formats/responses.mjs';
import openai from './openai.mjs';

const join = (base, path) => base.replace(/\/+$/, '') + '/' + path.replace(/^\/+/, '');
const REASONING_MODELS = /^(o\d|gpt-5|codex|grok-4)/i;

export default {
  ...openai,
  type: 'openai-responses',
  async stream(chat, model, account, { provider, fetch, signal }) {
    const body = chatToResponses(chat, model);
    if (account.secret.accessToken) { body.store = false; body.stream = true; }
    // Dusunme parametreleri yalniz dusunen modellerde kabul edilir.
    if (!chat.reasoning_effort && !REASONING_MODELS.test(model)) { delete body.reasoning; delete body.include; }
    const r = await fetch(join(provider.baseUrl, 'responses'), {
      method: 'POST', headers: { ...this.headers(provider, account), accept: 'text/event-stream' },
      body: JSON.stringify(body), signal, redirect: 'error',
    });
    if (!r.ok) throw await upstreamError(r, provider.name);
    return responsesStreamToEvents(r, { requireTerminal: !!account.secret.accessToken });
  },
};
