// Syzer Router kurulum/sağlık denetimi.
//   node scripts/doctor.mjs            yalnızca denetler
//   node scripts/doctor.mjs --install  eksikleri kurar (npm install) ve kendi kendini sınar
// Eski Node sürümlerinde de çalışsın diye üst düzey await ve fetch kullanılmaz.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, rmSync, statfsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import https from 'node:https';
import os from 'node:os';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const install = process.argv.includes('--install');
const isWin = process.platform === 'win32';
const PORT = Number(process.env.SYZER_PORT || 20138);
const MIN_NODE = 22;
const results = [];
const ok = (name, detail = '') => { results.push({ s: 'ok', name }); console.log(`  [TAMAM] ${name}${detail ? ' — ' + detail : ''}`); };
const warn = (name, detail, fix = '') => { results.push({ s: 'warn', name }); console.log(`  [UYARI] ${name} — ${detail}${fix ? '\n          Çözüm: ' + fix : ''}`); };
const fail = (name, detail, fix = '') => { results.push({ s: 'fail', name }); console.log(`  [HATA ] ${name} — ${detail}${fix ? '\n          Çözüm: ' + fix : ''}`); };

// Windows'ta npm bir .cmd dosyasıdır ve kabuk ister. Sabit argümanlarla tek komut metni verilir
// (argüman dizisi + shell:true Node'da DEP0190 uyarısı üretiyor).
const run = (cmd, args, opts = {}) => (isWin && opts.shell !== false)
  ? spawnSync([cmd, ...args].join(' '), { cwd: root, encoding: 'utf8', shell: true, ...opts })
  : spawnSync(cmd, args, { cwd: root, encoding: 'utf8', ...opts });

function checkNode() {
  const major = Number(process.versions.node.split('.')[0]);
  if (major >= MIN_NODE) ok('Node.js', `v${process.versions.node}`);
  else fail('Node.js', `v${process.versions.node} çok eski (en az ${MIN_NODE} gerekir)`, 'https://nodejs.org adresinden LTS sürümünü kurun veya: winget install OpenJS.NodeJS.LTS');
  return major >= MIN_NODE;
}

function checkNpm() {
  const r = run('npm', ['--version']);
  if (r.status === 0) { ok('npm', `v${r.stdout.trim()}`); return true; }
  fail('npm', 'bulunamadı', 'Node.js kurulumunu yeniden yapın (npm ile birlikte gelir).');
  return false;
}

function checkOs() {
  ok('İşletim sistemi', `${os.type()} ${os.release()} (${os.arch()})`);
  if (isWin) {
    const ps = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    if (existsSync(ps)) ok('Windows PowerShell', 'şifreleme (DPAPI) için gerekli, mevcut');
    else fail('Windows PowerShell', 'bulunamadı; API anahtarları şifrelenemez', 'Windows özelliklerinden PowerShell 5.1\'i etkinleştirin.');
  }
}

function checkDisk() {
  try {
    const s = statfsSync(root); const freeMb = Math.floor((s.bavail * s.bsize) / 1048576);
    if (freeMb >= 800) ok('Boş disk alanı', `${freeMb} MB`);
    else warn('Boş disk alanı', `${freeMb} MB (Electron için yaklaşık 400 MB gerekir)`, 'Disk alanı açın.');
  } catch { warn('Boş disk alanı', 'okunamadı'); }
}

function checkWritable() {
  try {
    const dir = join(root, '.write-test'); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'x'), '1'); rmSync(dir, { recursive: true, force: true });
    ok('Klasör yazma izni', root);
  } catch (e) { fail('Klasör yazma izni', e.message, 'Programı Masaüstü gibi yazılabilir bir klasöre taşıyın.'); }
  if (/OneDrive/i.test(root)) warn('OneDrive klasörü', 'Program OneDrive içinde; senkronizasyon node_modules\'u yavaşlatabilir', 'Mümkünse OneDrive dışında bir klasörde çalıştırın.');
}

function checkNetwork() {
  return new Promise(resolve => {
    const req = https.request({ host: 'registry.npmjs.org', path: '/', method: 'HEAD', timeout: 10000 }, res => { res.resume(); ok('İnternet / npm kayıt sunucusu', `HTTP ${res.statusCode}`); resolve(true); });
    req.on('timeout', () => req.destroy(new Error('zaman aşımı')));
    req.on('error', e => {
      if (existsSync(join(root, 'node_modules', 'electron', 'dist'))) { warn('İnternet / npm kayıt sunucusu', `erişilemedi (${e.message}) ama paketler zaten kurulu`); resolve(true); }
      else { fail('İnternet / npm kayıt sunucusu', `erişilemedi (${e.message})`, 'İnternet bağlantınızı, VPN/proxy ayarlarınızı veya güvenlik duvarını kontrol edin.'); resolve(false); }
    });
    req.end();
  });
}

function checkPort() {
  return new Promise(resolve => {
    const s = createServer();
    s.once('error', e => { warn(`Port ${PORT}`, e.code === 'EADDRINUSE' ? 'başka bir program kullanıyor (Syzer Router zaten açık olabilir)' : e.message, 'Başka bir port için: set SYZER_PORT=20200'); resolve(false); });
    s.once('listening', () => { s.close(() => { ok(`Port ${PORT}`, 'boş'); resolve(true); }); });
    s.listen(PORT, '127.0.0.1');
  });
}

function electronBinary() {
  const pathTxt = join(root, 'node_modules', 'electron', 'path.txt');
  if (!existsSync(pathTxt)) return null;
  try { const rel = readFileSafe(pathTxt); const bin = join(root, 'node_modules', 'electron', 'dist', rel); return existsSync(bin) ? bin : null; } catch { return null; }
}
function readFileSafe(p) { return run(process.execPath, ['-e', `process.stdout.write(require('fs').readFileSync(${JSON.stringify(p)},'utf8'))`], { shell: false }).stdout.trim(); }

function installPackages() {
  console.log('\n  Paketler kuruluyor (npm install)… bu birkaç dakika sürebilir.\n');
  const r = run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error'], { stdio: 'inherit' });
  if (r.status !== 0) fail('Paket kurulumu', `npm install hata verdi (kod ${r.status})`, 'Yukarıdaki hata iletisine bakın; internet/proxy veya antivirüs engeli olabilir. Tekrar deneyin.');
  return r.status === 0;
}

async function checkAppModules() {
  try {
    const { pathToFileURL } = await import('node:url');
    for (const f of ['manager.mjs', 'gateway.mjs']) await import(pathToFileURL(join(root, 'src', f)).href);
    ok('Uygulama modülleri', 'yüklenebiliyor');
  } catch (e) { fail('Uygulama modülleri', e.message, 'Klasörü yeniden indirip Kur.cmd\'yi çalıştırın.'); }
}

async function checkDpapiAndStore() {
  try {
    const { Store } = await import(new URL('../src/storage.mjs', import.meta.url));
    const dir = join(os.tmpdir(), 'syzer-doctor-' + process.pid); mkdirSync(dir, { recursive: true });
    const st = new Store(dir); await st.load();
    const blob = await st.encryptSecret({ apiKey: 'test-123' });
    const back = await st.decryptSecret(blob);
    rmSync(dir, { recursive: true, force: true });
    if (back.apiKey === 'test-123' && !String(blob).includes('test-123')) ok('Anahtar şifreleme', isWin ? 'Windows DPAPI çalışıyor' : 'AES-256-GCM çalışıyor');
    else fail('Anahtar şifreleme', 'şifreleme turu doğrulanamadı');
  } catch (e) { fail('Anahtar şifreleme', e.message, isWin ? 'PowerShell\'in çalışabildiğinden ve kurumsal bir kısıtlama olmadığından emin olun.' : ''); }
}

function selfTest() {
  console.log('\n  Kendi kendine test çalıştırılıyor…');
  const files = readdirSync(join(root, 'test')).filter(f => f.endsWith('.test.mjs')).map(f => join('test', f));
  const r = run(process.execPath, ['--test', '--test-reporter=tap', ...files], { shell: false });
  const out = (r.stdout || '');
  const num = k => (out.match(new RegExp('^(?:# |ℹ )' + k + ' (\\d+)', 'm')) || [])[1];
  const pass = num('pass'), failed = num('fail');
  if (r.status === 0) ok('Kendi kendine test', pass ? `${pass} test geçti` : 'tüm testler geçti');
  else fail('Kendi kendine test', `${failed ?? '?'} test başarısız`, 'Çıktıyı gönderin: npm test');
}

async function main() {
  console.log(`\n  Syzer Router ${install ? 'kurulum' : 'denetim'} — ${new Date().toLocaleString('tr-TR')}\n`);
  const nodeOk = checkNode();
  if (!nodeOk) return finish();
  checkOs(); checkDisk(); checkWritable();
  const npmOk = checkNpm();
  const net = await checkNetwork();

  let bin = electronBinary();
  if (install && npmOk && net) {
    installPackages(); bin = electronBinary(); // güncel değilse yeniler, güncelse hızlı geçer
    if (!bin && existsSync(join(root, 'node_modules', 'electron', 'install.js'))) {
      console.log('\n  Electron programı indiriliyor (yeniden deneniyor)…\n');
      run(process.execPath, [join(root, 'node_modules', 'electron', 'install.js')], { stdio: 'inherit', shell: false });
      bin = electronBinary();
    }
  }
  else if (!bin && !install) fail('Electron', 'kurulu değil', 'Kur.cmd dosyasını çalıştırın.');
  if (bin) ok('Electron', 'kurulu');
  else if (install) fail('Electron', 'kurulum tamamlanmadı (electron.exe indirilemedi)', 'Antivirüs/proxy electron indirmesini engelliyor olabilir; tekrar deneyin veya ELECTRON_MIRROR ayarlayın.');

  await checkPort();
  await checkAppModules();
  await checkDpapiAndStore();
  if (install && bin) selfTest();
  finish();
}

function finish() {
  const bad = results.filter(r => r.s === 'fail').length, warns = results.filter(r => r.s === 'warn').length;
  console.log('\n  ' + '-'.repeat(52));
  if (bad) console.log(`  SONUÇ: ${bad} sorun var. Yukarıdaki "Çözüm" satırlarına bakın, sonra Kur.cmd'yi tekrar çalıştırın.`);
  else console.log(`  SONUÇ: Her şey hazır.${warns ? ` (${warns} uyarı)` : ''} Başlatmak için Baslat.cmd dosyasını çalıştırın.`);
  console.log('');
  process.exit(bad ? 1 : 0);
}

main().catch(e => { console.log('  Beklenmeyen hata: ' + (e.stack || e)); process.exit(2); });
