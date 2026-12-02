import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from './gateway.mjs';
import { RouterError } from './util.mjs';

export function tunnelURL(mode, line) {
  let value;
  if (mode === 'cloudflare') value = line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/i)?.[0];
  else { try { const log = JSON.parse(line); if (log.msg === 'started tunnel') value = log.url; } catch {} }
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash) return null;
    if (mode === 'ngrok' && !/\.(ngrok-free\.(app|dev)|ngrok\.(app|io|dev))$/.test(url.hostname)) return null;
    return url.origin;
  } catch { return null; }
}

export class TunnelController {
  constructor(deps, { spawnProcess = spawn, timeoutMs = 30000 } = {}) { this.deps = deps; this.spawn = spawnProcess; this.timeoutMs = timeoutMs; this.state = { status: 'stopped' }; }
  view() { return { ...this.state }; }
  async start(input = {}) {
    const mode = input.mode;
    if (!['cloudflare', 'ngrok'].includes(mode)) throw new RouterError(400, 'Tünel türü geçersiz.');
    if (this.run) throw new RouterError(409, 'Önce açık tüneli durdurun.');
    if (mode === 'ngrok' && (typeof input.token !== 'string' || !/^[a-zA-Z0-9_-]{10,300}$/.test(input.token))) throw new RouterError(400, 'Ücretsiz ngrok hesabınızın authtoken değerini girin.');
    const executable = input.executable || (mode === 'cloudflare' ? 'cloudflared' : 'ngrok');
    if (typeof executable !== 'string' || executable.length > 1000 || /[\r\n\0]/.test(executable) || /\.(cmd|bat|ps1)$/i.test(executable)) throw new RouterError(400, 'Yardımcı programın .exe yolunu kullanın.');
    const run = { access: { streaming: mode === 'ngrok', origin: null } };
    this.run = run; this.state = { status: 'starting', mode, streaming: run.access.streaming };
    try {
      run.dir = await mkdtemp(join(tmpdir(), 'syzer-tunnel-'));
      const config = join(run.dir, 'config.yml');
      await writeFile(config, mode === 'ngrok' ? `version: "2"\nauthtoken: ${JSON.stringify(input.token)}\nweb_addr: false\n` : '{}\n', { mode: 0o600 });
      if (run.cancelled) throw new RouterError(409, 'Tünel başlatma iptal edildi.');
      run.server = createServer({ ...this.deps, publicAccess: run.access });
      await new Promise((resolve, reject) => { run.server.once('error', reject); run.server.listen(0, '127.0.0.1', resolve); });
      if (run.cancelled) throw new RouterError(409, 'Tünel başlatma iptal edildi.');
      const target = `http://127.0.0.1:${run.server.address().port}`;
      const args = mode === 'cloudflare'
        ? ['tunnel', '--config', config, '--no-autoupdate', '--url', target]
        : ['http', target, '--config', config, '--inspect=false', '--log', 'stdout', '--log-format', 'json'];
      const origin = await new Promise((resolve, reject) => {
        let finished = false;
        const done = (error, url) => { if (finished) return; finished = true; clearTimeout(timer); error ? reject(error) : resolve(url); };
        const timer = setTimeout(() => done(new RouterError(504, 'Tünel adresi alınamadı. İnternet ve yardımcı program girişini kontrol edin.')), this.timeoutMs);
        run.cancel = () => done(new RouterError(409, 'Tünel başlatma iptal edildi.'));
        run.child = this.spawn(executable, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        for (const stream of [run.child.stdout, run.child.stderr]) {
          let buffer = '';
          stream.on('data', bytes => {
            buffer = (buffer + bytes.toString()).slice(-16384);
            const lines = buffer.split(/\r?\n/); buffer = lines.pop();
            for (const line of lines) { const url = tunnelURL(mode, line); if (url) done(null, url); }
            // cloudflared's URL banner may arrive without a newline.
            if (mode === 'cloudflare') { const url = tunnelURL(mode, buffer); if (url) done(null, url); }
          });
        }
        run.child.on('error', () => done(new RouterError(503, `${mode === 'cloudflare' ? 'cloudflared' : 'ngrok'} başlatılamadı. Programı kurun veya .exe yolunu belirtin.`)));
        run.child.on('exit', () => {
          if (!finished) done(new RouterError(503, 'Tünel kapandı. Yardımcı programın sürümünü, ağ erişimini ve giriş bilgisini kontrol edin.'));
          else if (this.run === run && !run.cancelled) { this.state = { status: 'error', mode, error: 'Tünel bağlantısı kapandı. Yeniden başlatın.' }; void this._dispose(run); }
        });
      });
      if (run.cancelled) throw new RouterError(409, 'Tünel başlatma iptal edildi.');
      run.access.origin = origin;
      this.state = { status: 'running', mode, origin, streaming: run.access.streaming, startedAt: Date.now() };
      return this.view();
    } catch (error) {
      await this._dispose(run);
      if (!run.stopping) this.state = { status: 'error', mode, error: error.message };
      throw error;
    }
  }
  async _dispose(run) {
    if (run.disposing) return run.disposing;
    run.cancelled = true; run.cancel?.();
    run.disposing = (async () => {
      if (run.child && run.child.exitCode === null) {
        await new Promise(resolve => { const timer = setTimeout(resolve, 1500); run.child.once('exit', () => { clearTimeout(timer); resolve(); }); run.child.kill(); });
      }
      if (run.server) { run.server.closeAllConnections(); await new Promise(resolve => run.server.close(resolve)); }
      if (run.dir) await rm(run.dir, { recursive: true, force: true });
      if (this.run === run) this.run = null;
    })();
    return run.disposing;
  }
  async stop() { if (this.run) { this.run.stopping = true; await this._dispose(this.run); } this.state = { status: 'stopped' }; return this.view(); }
}
