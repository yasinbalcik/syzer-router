// Open an interactive Windows terminal with a generated profile and an explicit project.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

const exec = promisify(execFile);
const literal = value => `'${String(value).replaceAll("'", "''")}'`;
const commands = new Set(['codex', 'claude', 'opencode']);

export async function launchCliProfile(profile, projectDir, { platform = process.platform, findCommand = exec, openTerminal = exec, inheritedEnv = process.env } = {}) {
  if (!profile.launch || !commands.has(profile.launch.command)) throw new Error('Bu uygulama için elle kurulum kullanın.');
  if (platform !== 'win32') throw new Error('Uygulamadan terminal başlatma şu anda Windows için kullanılabilir. Profil dosyalarını kullanabilirsiniz.');
  if (typeof projectDir !== 'string' || !isAbsolute(projectDir) || !await stat(projectDir).then(s => s.isDirectory(), () => false)) throw new Error('Geçerli bir proje klasörü seçin.');
  const systemRoot = inheritedEnv.SystemRoot || 'C:\\Windows';
  let executable;
  try {
    const { stdout } = await findCommand(join(systemRoot, 'System32', 'where.exe'), [profile.launch.command], { windowsHide: true, timeout: 5000 });
    for (const candidate of stdout.trim().split(/\r?\n/)) {
      if (isAbsolute(candidate) && /\.(exe|cmd|bat)$/i.test(candidate) && await stat(candidate).then(s => s.isFile(), () => false)) { executable = candidate; break; }
    }
  } catch { /* Return a useful, stable error instead of the shell output. */ }
  if (!executable) throw new Error(`${profile.launch.command} bilgisayarda bulunamadı. CLI kurulumunu yapıp Syzer Router’ı yeniden açın.`);
  // Paths are PowerShell literals; credentials travel only through the child environment.
  const args = (profile.launch.args || []).map(literal);
  const script = `$ErrorActionPreference = 'Stop'; Set-Location -LiteralPath ${literal(projectDir)}; & ${[literal(executable), ...args].join(' ')}`;
  const env = { ...inheritedEnv, ...profile.launch.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const powershell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  // A detached child with ignored stdio can exit on EOF without a visible console.
  // ShellExecute allocates an interactive console; only this short helper is hidden.
  // ProcessStartInfo keeps brackets in project paths literal (Start-Process treats them as wildcards).
  const helper = `$ErrorActionPreference = 'Stop'; $start = New-Object System.Diagnostics.ProcessStartInfo; $start.FileName = ${literal(powershell)}; $start.Arguments = '-NoLogo -NoProfile -NoExit -EncodedCommand ${encoded}'; $start.WorkingDirectory = ${literal(projectDir)}; $start.UseShellExecute = $true; $start.WindowStyle = 'Normal'; $terminal = [System.Diagnostics.Process]::Start($start); Start-Sleep -Milliseconds 600; $terminal.Refresh(); if ($terminal.HasExited) { throw 'Terminal hemen kapandı.' }; $terminal.Id`;
  const { stdout } = await openTerminal(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(helper, 'utf16le').toString('base64')], { cwd: projectDir, env, windowsHide: true, timeout: 10000 });
  const pid = Number(stdout.trim());
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Terminal başlatılamadı. Lütfen yeniden deneyin.');
  return { projectDir, command: profile.launch.command, pid };
}
