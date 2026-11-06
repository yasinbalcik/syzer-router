import { RouterError } from './util.mjs';

// Match the actual service, not its display name or OpenAI-compatible protocol.
// Custom endpoints may use their own token formats. These checks prove shape only.
const formats = {
  'openrouter.ai': ['OpenRouter', /^sk-or-v1-[a-f0-9]{64}$/, 'sk-or-v1- ve ardından 64 küçük harfli onaltılık karakter'],
  'api.deepseek.com': ['DeepSeek', /^sk-[a-fA-F0-9]{32}$/, 'sk- ve ardından 32 onaltılık karakter'],
  'api.openai.com': ['OpenAI', /^sk-(?!(?:or-|ant-|oat))[A-Za-z0-9_-]{20,}$/, 'sk- ile başlayan OpenAI API anahtarı (sk-proj- ve sk-svcacct- desteklenir)'],
  'api.anthropic.com': ['Anthropic', /^sk-ant-api\d{2}-[A-Za-z0-9_-]{20,}$/, 'sk-ant-api ile başlayan API anahtarı; OAuth belirteci kabul edilmez'],
  'api.groq.com': ['Groq', /^gsk_[A-Za-z0-9]{52}$/, 'gsk_ ve ardından 52 harf veya rakam'],
  'api.x.ai': ['xAI', /^xai-[A-Za-z0-9_-]{20,}$/, 'xai- ile başlayan API anahtarı'],
  'integrate.api.nvidia.com': ['NVIDIA NIM', /^nvapi-[A-Za-z0-9_-]{20,}$/, 'nvapi- ile başlayan API anahtarı'],
  'api.mistral.ai': ['Mistral', /^[A-Za-z0-9]{32}$/, '32 harf veya rakam'],
  'generativelanguage.googleapis.com': ['Gemini', /^(?:AIza[A-Za-z0-9_-]{35}|AQ\.[A-Za-z0-9_.-]{20,})$/, 'AIza ile başlayan standart anahtar veya AQ. ile başlayan auth anahtarı'],
};

export function validateApiKey(provider, input, { line } = {}) {
  const prefix = line ? `${line}. satır: ` : '';
  if (typeof input !== 'string' || input.length > 8192) throw new RouterError(400, `${prefix}Geçerli bir API anahtarı girin (en fazla 8192 karakter).`);
  const key = input.trim();
  if (!key || /[^\x21-\x7e]|[|"'`<>\\]/.test(key)) throw new RouterError(400, `${prefix}Anahtar boş olamaz; boşluk, kontrol karakteri, tırnak veya ayraç içeremez.`);
  let hostname;
  try { hostname = new URL(provider.baseUrl).hostname; } catch { /* Custom/legacy provider: basic token checks. */ }
  const format = formats[hostname];
  if (format && !format[1].test(key)) throw new RouterError(400, `${prefix}${format[0]} API anahtarı biçimi geçersiz. Beklenen: ${format[2]}.`);
  return key;
}
