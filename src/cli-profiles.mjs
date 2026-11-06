// CLI profilleri: her bağlantı için izole bir ayar klasörü ve başlatıcı üretir.
// Orijinal ~/.codex, ~/.claude, opencode ayarlarına DOKUNULMAZ; ortam değişkenleriyle ayrı klasör kullanılır.
import { join } from 'node:path';

export const CLI_TARGETS = [
  { id: 'codex', name: 'Codex CLI', api: 'responses', note: 'CODEX_HOME ile izole çalışır.' },
  { id: 'claude', name: 'Claude Code', api: 'messages', note: 'CLAUDE_CONFIG_DIR ile izole çalışır.' },
  { id: 'opencode', name: 'OpenCode', api: 'chat', note: 'Seçtiğiniz projede bağlantı profiliyle açılır.' },
  { id: 'cursor', name: 'Cursor / Cline / Continue', api: 'chat', note: 'Ayarları elle girilir (OpenAI uyumlu).' },
  { id: 'hermes', name: 'Hermes', api: 'chat', note: '~/.hermes/config.yaml örneği.' },
  { id: 'gateway-openai', name: 'OpenAI uyumlu Gateway', api: 'chat', gateway: true, note: 'Chat Completions ve Responses API çıktıları.' },
  { id: 'gateway-anthropic', name: 'Anthropic uyumlu Gateway', api: 'messages', gateway: true, note: 'Messages API çıktısı.' },
];

const isWin = process.platform === 'win32';
const launcher = (name, env, cmd, dir) => {
  if (isWin) return { dir, path: join(dir, `${name}.cmd`), content: `@echo off\r\n` + Object.entries(env).map(([k, v]) => `set "${k}=${v}"`).join('\r\n') + `\r\n${cmd} %*\r\n` };
  return { dir, path: join(dir, `${name}.sh`), content: `#!/usr/bin/env bash\n` + Object.entries(env).map(([k, v]) => `export ${k}="${v}"`).join('\n') + `\nexec ${cmd} "$@"\n` };
};

export function buildCliProfile(target, { slug, baseUrl, key, model, rootDir }) {
  if (['gateway-openai', 'gateway-anthropic'].includes(target)) {
    const root = baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
    const anthropic = target === 'gateway-anthropic';
    const headers = anthropic ? { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' } : { authorization: `Bearer ${key}`, 'content-type': 'application/json' };
    const messages = [{ role: 'user', content: 'Merhaba' }];
    const requests = anthropic
      ? [{ name: 'Messages', url: `${root}/v1/messages`, method: 'POST', headers, body: { model, max_tokens: 1024, messages, stream: false } }]
      : [{ name: 'Chat Completions', url: `${root}/v1/chat/completions`, method: 'POST', headers, body: { model, messages, stream: false } },
        { name: 'Responses', url: `${root}/v1/responses`, method: 'POST', headers, body: { model, input: 'Merhaba', stream: false } }];
    return { target, files: [], instructions: 'Base URL, API anahtarı ve modeli diğer uygulamanızın sağlayıcı ayarlarına girin. İstek ve yanıtlar seçilen API protokolünde işlenir.',
      gateway: { protocol: anthropic ? 'anthropic' : 'openai', baseUrl: anthropic ? root : `${root}/v1`, apiKey: key, model, modelsUrl: `${root}/v1/models`, requests } };
  }
  const dir = join('clients', slug, target);
  const abs = p => join(rootDir, p);
  if (target === 'codex') {
    const home = abs(join(dir, 'codex-home'));
    // Windows' Unix control socket cannot fit inside deeply nested isolated homes.
    // Keep the existing profile/history in place and run the TUI without that daemon.
    const args = isWin ? ['--no-daemon'] : [];
    const env = { CODEX_HOME: home, SYZER_KEY: key, ...(isWin ? { TERM: 'xterm-256color' } : {}) };
    const config = `# Syzer Router — izole Codex profili. Orijinal ~/.codex'e dokunmaz.\nmodel = "${model}"\nmodel_provider = "syzer"\n\n[model_providers.syzer]\nname = "Syzer Router"\nbase_url = "${baseUrl}"\nwire_api = "responses"\nenv_key = "SYZER_KEY"\n`;
    return { target, instructions: `Bu bağlantıyı Codex CLI'da kullanmak için üretilen "${slug}-codex" başlatıcısını çalıştır. Kendi CODEX_HOME klasörünü kullanır; normal codex kurulumun etkilenmez.`,
      launch: { command: 'codex', args, env },
      files: [
        { dir: join(dir, 'codex-home'), path: join(dir, 'codex-home', 'config.toml'), content: config },
        launcher(`${slug}-codex`, env, ['codex', ...args].join(' '), dir),
      ] };
  }
  if (target === 'claude') {
    // Anthropic clients append /v1/messages to the base URL themselves.
    baseUrl = baseUrl.replace(/\/v1\/?$/, '');
    const cfg = abs(join(dir, 'claude-config'));
    const settings = JSON.stringify({ env: { ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_AUTH_TOKEN: key, ANTHROPIC_MODEL: model, ANTHROPIC_DEFAULT_SONNET_MODEL: model, API_TIMEOUT_MS: '600000', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' } }, null, 2);
    return { target, instructions: `"${slug}-claude" başlatıcısı Claude Code'u izole CLAUDE_CONFIG_DIR ile açar. Normal ~/.claude kurulumun değişmez.`,
      launch: { command: 'claude', env: { CLAUDE_CONFIG_DIR: cfg, ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_AUTH_TOKEN: key, ANTHROPIC_MODEL: model } },
      files: [
        { dir: join(dir, 'claude-config'), path: join(dir, 'claude-config', 'settings.json'), content: settings },
        launcher(`${slug}-claude`, { CLAUDE_CONFIG_DIR: cfg, ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_AUTH_TOKEN: key, ANTHROPIC_MODEL: model }, 'claude', dir),
      ] };
  }
  if (target === 'opencode') {
    const config = JSON.stringify({ $schema: 'https://opencode.ai/config.json', provider: { syzer: { npm: '@ai-sdk/openai-compatible', name: 'Syzer Router', options: { baseURL: baseUrl, apiKey: key }, models: { [model]: {} } } }, model: `syzer/${model}` }, null, 2);
    const env = { OPENCODE_CONFIG: abs(join(dir, 'opencode.json')), OPENCODE_CONFIG_CONTENT: config };
    return { target, instructions: 'Proje klasörünü seçip OpenCode’u başlatın. Bağlantı profili bu oturuma uygulanır; proje klasörüne ayar dosyası kopyalamanız gerekmez.',
      launch: { command: 'opencode', env },
      files: [{ dir, path: join(dir, 'opencode.json'), content: config }] };
  }
  if (target === 'hermes') {
    const yaml = `# ~/.hermes/config.yaml içine ekle\nmodel:\n  default: ${model}\n  provider: custom\n  base_url: ${baseUrl}\n  api_key: ${key}\n  context_length: 200000\n`;
    return { target, instructions: `Hermes'te "Custom endpoint" seç: Base URL ${baseUrl}, anahtar yukarıdaki değer. Ya da config.yaml örneğini kullan.`,
      files: [{ dir, path: join(dir, 'hermes-config.yaml'), content: yaml }] };
  }
  // cursor ve benzeri: elle giriş; sadece bilgi dosyası
  return { target, instructions: `OpenAI uyumlu bir sağlayıcı olarak ekle:\n  Base URL: ${baseUrl}\n  API key: ${key}\n  Model: ${model}`,
    files: [{ dir, path: join(dir, 'connection.txt'), content: `Base URL: ${baseUrl}\nAPI key: ${key}\nModel: ${model}\n` }] };
}
