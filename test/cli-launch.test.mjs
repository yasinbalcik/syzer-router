import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, readdir, readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCliProfile } from '../src/cli-profiles.mjs';
import { launchCliProfile } from '../src/cli-launch.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'syzer-launch-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const projectDir = join(root, "[project] O'Brien & $(echo injected)");
  const executable = join(root, 'opencode.cmd');
  await mkdir(projectDir); await writeFile(executable, '@echo off');
  const profile = buildCliProfile('opencode', { slug: 'luna', baseUrl: 'http://127.0.0.1:20138/c/luna/v1', key: 'test-key', model: 'codex-oauth/gpt-6-luna', rootDir: root });
  return { root, projectDir, executable, profile };
}

test('OpenCode opens a visible terminal in the chosen project with session-only routing', async t => {
  const { projectDir, executable, profile } = await fixture(t);
  let terminalArgs;
  const inheritedEnv = { SystemRoot: 'C:\\Windows', ELECTRON_RUN_AS_NODE: '1', ORIGINAL: 'kept' };
  const result = await launchCliProfile(profile, projectDir, {
    platform: 'win32', inheritedEnv,
    findCommand: async (_file, args, options) => { assert.deepEqual(args, ['opencode']); assert.equal(options.windowsHide, true); return { stdout: `${executable}\r\n` }; },
    openTerminal: async (...args) => { terminalArgs = args; return { stdout: '12345\r\n' }; },
  });
  const [command, args, options] = terminalArgs;
  assert.match(command, /powershell\.exe$/i);
  const helper = Buffer.from(args.at(-1), 'base64').toString('utf16le');
  assert.match(helper, /\$start.UseShellExecute = \$true/);
  assert.match(helper, /\$start.WindowStyle = 'Normal'/);
  assert.match(helper, /if \(\$terminal.HasExited\)/);
  const encoded = helper.match(/-EncodedCommand ([A-Za-z0-9+/=]+)'/)[1];
  const script = Buffer.from(encoded, 'base64').toString('utf16le');
  assert.ok(script.includes(`Set-Location -LiteralPath '${projectDir.replaceAll("'", "''")}'`));
  assert.ok(script.endsWith(`& '${executable.replaceAll("'", "''")}'`));
  assert.ok(!script.includes('test-key'));
  assert.equal(options.cwd, projectDir);
  assert.equal(options.windowsHide, true, 'only the Start-Process helper is hidden');
  assert.equal(options.shell, undefined);
  assert.equal(options.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(inheritedEnv.ELECTRON_RUN_AS_NODE, '1');
  const config = JSON.parse(options.env.OPENCODE_CONFIG_CONTENT);
  assert.equal(config.model, 'syzer/codex-oauth/gpt-6-luna');
  assert.equal(config.provider.syzer.options.baseURL, 'http://127.0.0.1:20138/c/luna/v1');
  assert.equal(config.provider.syzer.options.apiKey, 'test-key');
  assert.ok(options.env.OPENCODE_CONFIG.endsWith('opencode.json'));
  assert.deepEqual(await readdir(projectDir), [], 'project files are never modified');
  assert.equal(result.pid, 12345);
  assert.equal(result.command, 'opencode');
});

test('launch rejects missing CLI, invalid projects and manual-only clients without opening a terminal', async t => {
  const { projectDir, profile } = await fixture(t);
  const options = { platform: 'win32', findCommand: async () => { throw new Error('not installed'); }, openTerminal: () => { throw new Error('must not spawn'); } };
  await assert.rejects(launchCliProfile(profile, projectDir, options), /opencode bilgisayarda bulunamadı/);
  await assert.rejects(launchCliProfile(profile, join(projectDir, 'missing'), options), /proje klasörü seçin/);
  await assert.rejects(launchCliProfile(profile, 'relative', options), /proje klasörü seçin/);
  await assert.rejects(launchCliProfile({ target: 'cursor' }, projectDir, options), /elle kurulum/);
});

test('Windows Codex keeps its existing home, bypasses the long daemon socket and replaces TERM=dumb', { skip: process.platform !== 'win32' }, async t => {
  const { root, projectDir, executable } = await fixture(t);
  const profile = buildCliProfile('codex', { slug: 'claude-code-gpt-6-luna', baseUrl: 'http://127.0.0.1:20138/c/luna/v1', key: 'test-key', model: 'codex-oauth/gpt-6-luna', rootDir: root });
  assert.equal(profile.launch.env.CODEX_HOME, join(root, 'clients', 'claude-code-gpt-6-luna', 'codex', 'codex-home'));
  const launcher = profile.files.find(f => f.path.endsWith('.cmd')).content;
  assert.match(launcher, /codex --no-daemon %\*/);
  assert.match(launcher, /set "TERM=xterm-256color"/);
  await launchCliProfile(profile, projectDir, {
    platform: 'win32', inheritedEnv: { TERM: 'dumb' }, findCommand: async () => ({ stdout: executable }),
    openTerminal: async (_exe, args, options) => {
      const helper = Buffer.from(args.at(-1), 'base64').toString('utf16le');
      const script = Buffer.from(helper.match(/-EncodedCommand ([A-Za-z0-9+/=]+)'/)[1], 'base64').toString('utf16le');
      assert.ok(script.endsWith("' '--no-daemon'"), 'the button passes the same daemon bypass as the standalone launcher');
      assert.equal(options.env.TERM, 'xterm-256color');
      return { stdout: '12345' };
    },
  });
});

test('terminal startup errors reach the UI instead of reporting success', async t => {
  const { projectDir, executable, profile } = await fixture(t);
  await assert.rejects(launchCliProfile(profile, projectDir, {
    platform: 'win32', findCommand: async () => ({ stdout: executable }),
    openTerminal: async () => { throw new Error('Terminal açılamadı'); },
  }), /Terminal açılamadı/);
});

test('Windows terminal has real interactive stdin/stdout and preserves project and profile', { skip: process.platform !== 'win32' }, async t => {
  const { root, projectDir, executable, profile } = await fixture(t);
  const probe = join(root, 'probe.cjs'), resultPath = join(root, 'result.json');
  await writeFile(probe, `require('node:fs').writeFileSync(process.env.SYZER_PROBE_RESULT, JSON.stringify({ cwd: process.cwd(), stdin: !!process.stdin.isTTY, stdout: !!process.stdout.isTTY, profile: process.env.OPENCODE_CONFIG }));`);
  await writeFile(executable, `@echo off\r\n"${process.execPath}" "${probe}"\r\n`);
  profile.launch.env.SYZER_PROBE_RESULT = resultPath;
  const terminal = await launchCliProfile(profile, projectDir, { findCommand: async () => ({ stdout: executable }) });
  try {
    let result;
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      try { result = JSON.parse(await readFile(resultPath, 'utf8')); break; } catch { await new Promise(resolve => setTimeout(resolve, 100)); }
    }
    assert.ok(result, 'the CLI command must actually execute');
    // Windows runners may provide TEMP in 8.3 form while PowerShell expands it.
    assert.equal(await realpath(result.cwd), await realpath(projectDir));
    assert.equal(result.stdin, true, 'terminal must not receive EOF from ignored stdin');
    assert.equal(result.stdout, true, 'TUI must have a real console');
    assert.equal(result.profile, profile.launch.env.OPENCODE_CONFIG);
  } finally { try { process.kill(terminal.pid); } catch {} }
});
