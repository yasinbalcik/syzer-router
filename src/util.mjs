// Ortak yardimcilar: SSE okuma/yazma, kimlikler, hata tipi.
import { randomUUID } from 'node:crypto';

export class RouterError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; Object.assign(this, extra); }
}
export const uid = (prefix = '') => prefix + randomUUID().replaceAll('-', '').slice(0, 24);
export const now = () => Date.now();

/** fetch Response govdesinden SSE olaylarini {event,data} olarak okur. data JSON ise parse edilir. */
export async function* readSSE(response) {
  if (!response.body) return;
  const decoder = new TextDecoder();
  let buffer = '';
  const parse = frame => {
    let event = null; const data = [];
    for (const line of frame.split('\n')) {
      if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      else if (line.startsWith('event:')) event = line.slice(6).trim();
    }
    if (!data.length) return null;
    const raw = data.join('\n');
    if (raw.trim() === '[DONE]') return { event: event || 'done', data: '[DONE]' };
    try { return { event, data: JSON.parse(raw) }; } catch { return { event, data: raw }; }
  };
  for await (const bytes of response.body) {
    buffer = (buffer + decoder.decode(bytes, { stream: true })).replace(/\r\n/g, '\n');
    if (buffer.length > 32 * 1024 * 1024) throw new RouterError(502, 'Saglayici akis olayi cok buyuk.');
    let at;
    while ((at = buffer.indexOf('\n\n')) >= 0) {
      const frame = parse(buffer.slice(0, at)); buffer = buffer.slice(at + 2);
      if (frame) yield frame;
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) { const frame = parse(buffer); if (frame) yield frame; }
}

export const sseLine = (data, event) => (event ? `event: ${event}\n` : '') + `data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`;

/** Hata yanitini RouterError'a cevirir; kota/limit bilgilerini (retryAfter, resetAt, code) korur. */
export async function upstreamError(response, provider = 'Saglayici') {
  let text = ''; try { text = await response.text(); } catch {}
  let data = {}; try { data = JSON.parse(text); } catch {}
  const err = Array.isArray(data) ? data[0]?.error : data.error;
  const e = typeof err === 'object' && err ? err : {};
  const details = Array.isArray(e.details) ? e.details : [];
  const reason = details.find(d => d?.['@type'] === 'type.googleapis.com/google.rpc.ErrorInfo')?.reason;
  const googleReason = response.status === 429 && typeof reason === 'string' && /^[A-Z][A-Z0-9_]{0,62}$/.test(reason) ? reason : undefined;
  const code = googleReason ?? e.code ?? e.type ?? e.status ?? (typeof err === 'string' ? err : undefined) ?? data.type;
  const message = e.message || (typeof err === 'string' ? err : '') || text.slice(0, 500) || response.statusText;
  // Google RetryInfo
  let retryAfter = response.headers.get('retry-after') ?? undefined;
  const retry = details.find(d => String(d?.['@type'] || '').includes('RetryInfo'));
  if (!retryAfter && retry?.retryDelay) retryAfter = parseFloat(retry.retryDelay);
  const resetAt = e.resets_at ?? (e.resets_in_seconds ? Date.now() + e.resets_in_seconds * 1000 : undefined)
    ?? response.headers.get('x-ratelimit-reset') ?? response.headers.get('anthropic-ratelimit-unified-reset') ?? undefined;
  return new RouterError(response.status, `${provider}: ${String(message).slice(0, 1000)}`,
    { code: typeof code === 'string' ? code.toLowerCase() : code, retryAfter, resetAt, upstreamStatus: response.status });
}

export function textOf(content) {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return String(content.text ?? '');
  return content.map(p => typeof p === 'string' ? p : (p.type === 'text' || p.type === 'input_text' || p.type === 'output_text') ? (p.text || '') : '').join('');
}

/** data: URL -> {mime, data} */
export function parseDataUrl(url) {
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(url || '');
  if (!m) return null;
  return { mime: m[1] || 'application/octet-stream', data: m[2] ? m[3] : Buffer.from(decodeURIComponent(m[3])).toString('base64') };
}

export function decodeJwt(token) {
  try { return JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString()); } catch { return {}; }
}
