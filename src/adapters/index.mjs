import openai from './openai.mjs';
import anthropic from './anthropic.mjs';
import gemini from './gemini.mjs';
import responses from './responses.mjs';
import grok from './grok.mjs';
import codex from './codex.mjs';
import googleOauth from './google-oauth.mjs';
import deepseekAccount from './deepseek-account.mjs';
import kimi from './kimi.mjs';
import copilot from './copilot.mjs';
import geminiWeb from './gemini-web.mjs';
import zcode from './zcode.mjs';
import opencodeGo from './opencode-go.mjs';
export const adapters = { openai, 'openai-responses': responses, 'grok-responses': grok, 'codex-responses': codex, 'google-code-assist': googleOauth, 'deepseek-account': deepseekAccount, 'gemini-web': geminiWeb, zcode, 'opencode-go': opencodeGo, kimi, copilot, anthropic, gemini };

// Hazır sağlayıcı şablonları: API anahtarı veya OAuth / PKCE.
export const templates = [
  { id: 'zcode', name: 'ZCode (Z.AI OAuth)', type: 'zcode', baseUrl: 'https://api.z.ai/api/coding/paas/v4', oauthMode: 'zcode', oauthNote: 'Z.AI hesabınızla tarayıcıda giriş yapın. Coding Plan erişimi gerekir. Model erişimi için hesabınızda zcode-api-key yoksa oluşturulur; kısa ömürlü proje tokenı bellekte tutulur.' },
  { id: 'opencode-go', name: 'OpenCode Go (OAuth)', type: 'opencode-go', baseUrl: 'https://opencode.ai/inference/go/v1', oauthMode: 'opencode-go', oauthNote: 'OpenCode hesabınızla tarayıcıda cihaz kodunu onaylayın. Girişte seçilen çalışma alanı ve Go aboneliğiniz kullanılır.' },
  { id: 'gemini-web', name: 'Gemini Web (Deneysel köprü)', type: 'gemini-web', baseUrl: 'https://gemini.google.com', oauthNote: 'Chrome/Edge eklentisiyle ayrı bir Gemini sekmesini bağlayın. Web üyeliğiniz ve sekmede seçtiğiniz model kullanılır. Resmi API değildir; metin ve deneysel araç çağrıları desteklenir, token/kota ölçümü yoktur.' },
  { id: 'kimi', name: 'Kimi Code (OAuth)', type: 'kimi', baseUrl: 'https://api.kimi.ai/coding/v1', oauthMode: 'kimi', oauthNote: 'Kimi hesabınızla cihaz kodunu onaylayın. Global (.ai) veya Çin (.com) hesabınızı giriş penceresinde seçin; Kimi Code erişimi gerekir.' },
  { id: 'github-copilot', name: 'GitHub Copilot (OAuth)', type: 'copilot', baseUrl: 'https://api.githubcopilot.com', oauthMode: 'copilot', oauthNote: 'GitHub hesabınızla cihaz kodunu onaylayın. GitHub girişi sonrasında Copilot model erişimi ayrıca doğrulanır; uygun Copilot planı veya kurum izni gerekir.' },
  { id: 'antigravity', name: 'Antigravity (Google OAuth)', type: 'google-code-assist', baseUrl: 'https://daily-cloudcode-pa.googleapis.com', oauthMode: 'antigravity', oauthNote: 'Google hesabınızla tarayıcıda giriş yapın. Antigravity erişimi ve hesap kurulumunun tamamlanmış olması gerekir.' },
  { id: 'deepseek-oauth', name: 'DeepSeek (Hesap girişi · OAuth)', type: 'deepseek-account', baseUrl: 'https://api.deepseek.com/v1', oauthMode: 'deepseek', oauthNote: 'DeepSeek Platform hesabınızı tarayıcıdan bağlayın. Resmi Harness PKCE hesap akışı kullanılır; API anahtarı girmeniz gerekmez. Hesabın API erişimi ve bakiyesi geçerlidir.' },
  { id: 'codex-oauth', name: 'Codex (ChatGPT OAuth)', type: 'codex-responses', baseUrl: 'https://chatgpt.com/backend-api/codex', oauthMode: 'codex' },
  { id: 'claude-oauth', name: 'Claude (OAuth)', type: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', oauthMode: 'claude', oauthNote: 'Claude hesabınızla tarayıcıda giriş yapın, ardından gösterilen giriş kodunu buraya yapıştırın. Hesabınızın model erişim izinleri geçerlidir.' },
  { id: 'grok-oauth', name: 'Grok (OAuth)', type: 'grok-responses', baseUrl: 'https://cli-chat-proxy.grok.com/v1', oauthMode: 'grok', oauthNote: 'Grok hesabınızla tarayıcıda giriş yapın. Giriş tamamlanınca otomatik dönülür; Grok Build erişimi olan hesap gerekir.' },
  { id: 'deepseek', name: 'DeepSeek', type: 'openai', baseUrl: 'https://api.deepseek.com/v1', balance: 'deepseek' },
  { id: 'openrouter', name: 'OpenRouter', type: 'openai', baseUrl: 'https://openrouter.ai/api/v1', balance: 'openrouter' },
  { id: 'nvidia', name: 'NVIDIA NIM', type: 'openai', baseUrl: 'https://integrate.api.nvidia.com/v1' },
  { id: 'xai', name: 'Grok (xAI API)', type: 'openai', baseUrl: 'https://api.x.ai/v1' },
  { id: 'openai', name: 'OpenAI API (sohbet modelleri)', type: 'openai', baseUrl: 'https://api.openai.com/v1' },
  { id: 'codex', name: 'Codex (OpenAI API, Responses: gpt-5-codex vb.)', type: 'openai-responses', baseUrl: 'https://api.openai.com/v1' },
  { id: 'groq', name: 'Groq', type: 'openai', baseUrl: 'https://api.groq.com/openai/v1' },
  { id: 'mistral', name: 'Mistral', type: 'openai', baseUrl: 'https://api.mistral.ai/v1' },
  { id: 'claude', name: 'Claude (Anthropic API)', type: 'anthropic', baseUrl: 'https://api.anthropic.com/v1' },
  { id: 'gemini', name: 'Gemini (Google API)', type: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' },
  { id: 'custom-openai', name: 'Özel (OpenAI uyumlu)', type: 'openai', baseUrl: '' },
  { id: 'custom-anthropic', name: 'Özel (Anthropic uyumlu)', type: 'anthropic', baseUrl: '' },
];
