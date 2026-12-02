// Sifreli yerel kayit. Windows'ta DPAPI (kullaniciya bagli), diger sistemlerde makineye
// ozel bir anahtar dosyasi + AES-256-GCM. Gizli alanlar (API anahtarlari) sifreli blob olarak tutulur.
import { mkdir, readFile, rename, chmod, open, copyFile, stat, readdir, unlink } from 'node:fs/promises';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync, randomUUID, createHash } from 'node:crypto';

const isWin = process.platform === 'win32';
export const BACKUP_POLICY=Object.freeze({intervalMs:5*60*1000,recentCopies:12,dailyCopies:7});
const archivePattern=/^(?:recent-\d{13}-[a-f0-9-]{36}|daily-\d{4}-\d{2}-\d{2})\.json$/;
const backupDay=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Istanbul',year:'numeric',month:'2-digit',day:'2-digit'});
const criticalHash=data=>createHash('sha256').update(JSON.stringify({
  gatewayKey:data.gatewayKey,webKey:data.webKey,providers:data.providers,combos:data.combos,allowLan:data.allowLan,notificationSettings:data.notificationSettings,
  accounts:Object.fromEntries(Object.entries(data.accounts || {}).map(([id,{stats,quota,lastUsed,apiKeyVerification,modelVerification,...account}])=>[id,account])),
  connections:(data.connections || []).map(({test,...connection})=>connection),
  devices:(data.devices || []).map(({usage,minuteRequests,lastUsed,shareUsage,...device})=>device),
})).digest('hex');

function dpapi(mode, value) {
  const script = mode === 'encrypt'
    ? 'Add-Type -AssemblyName System.Security; $s=[Console]::In.ReadToEnd(); $b=[Text.Encoding]::UTF8.GetBytes($s); $p=[Security.Cryptography.ProtectedData]::Protect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); "bytes-v1:"+[Convert]::ToBase64String($p)'
    : 'Add-Type -AssemblyName System.Security; $s=[Console]::In.ReadToEnd(); if($s.StartsWith("bytes-v1:")){ $b=[Convert]::FromBase64String($s.Substring(9)); $p=[Security.Cryptography.ProtectedData]::Unprotect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Text.Encoding]::UTF8.GetString($p) }';
  return new Promise((resolve, reject) => {
    const psHome = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0');
    const child = spawn(join(psHome, 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop'; " + script], { windowsHide: true, env: { ...process.env, PSModulePath: join(psHome, 'Modules') } });
    const out = []; child.stdout.on('data', d => out.push(d)); child.stderr.resume();
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(Buffer.concat(out).toString().trim()) : reject(new Error('Windows kimlik deposu açılamadı.')));
    child.stdin.end(value);
  });
}

// Windows disi: makineye ozel anahtar dosyasindan tureyen AES-256-GCM.
function localKey(dir) {
  const path = join(dir, '.syzer-key');
  if (existsSync(path)) return scryptSync(readFileSync(path), 'syzer-router/v1', 32);
  const seed = randomBytes(32); writeFileSync(path, seed, { mode: 0o600 });
  return scryptSync(seed, 'syzer-router/v1', 32);
}
async function aesEncrypt(dir, text) {
  const key = localKey(dir), iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return 'aesgcm-v1:' + Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}
async function aesDecrypt(dir, blob) {
  const raw = Buffer.from(blob.slice('aesgcm-v1:'.length), 'base64');
  const key = localKey(dir), d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
}

const encrypt = (dir, text) => isWin ? dpapi('encrypt', text) : aesEncrypt(dir, text);
const decrypt = (dir, blob) => isWin ? dpapi('decrypt', blob) : aesDecrypt(dir, blob);

export class Store {
  constructor(dir,{now=Date.now}={}) { this.dir = dir; this.path = join(dir, 'config.json'); this.data = null; this._chain = Promise.resolve();this._now=now;this._lastSnapshotAt=0;this.backupDir=join(dir,'backups'); }

  static defaults() {
    return { version: 1, gatewayKey: 'syz_' + randomBytes(24).toString('hex'), providers: [], accounts: {}, connections: [], combos: [], usage: {}, routing: {}, activity: [], notificationSettings: { enabled: true, threshold: 20 }, quotaAlertState: {}, pendingNotifications: [], analytics: { startedAt: null, timeZone: 'Europe/Istanbul', daily: [] }, diagnostics: [] };
  }

  async load() {
    await mkdir(this.dir, { recursive: true });
    const archives=await this._archives();
    this._lastSnapshotAt=Math.max(0,...archives.map(file=>Number(file.match(/recent-(\d{13})-/)?.[1]) || 0));
    const candidates=[this.path,this.path+'.tmp',this.path+'.bak',this.path+'.bak.tmp',...archives];
    if (!candidates.some(p=>existsSync(p))) { this.data = { ...Store.defaults(), webKey: 'syz_web_' + randomBytes(24).toString('hex') }; await this._write(this.data); return this.data; }
    let plain,selected;
    const backups=await Promise.all(candidates.slice(1).map(async file=>({file,at:await stat(file).then(s=>s.mtimeMs,()=>0)})));
    for(const file of [this.path,...backups.sort((a,b)=>b.at-a.at).map(b=>b.file)]){
      try{const parsed=await this._read(file);plain=parsed.data;this._lastGoodEnvelope=parsed.raw;selected=file;break;}catch{/* Never expose decrypted content or replace corrupt data with defaults. */}
    }
    if(!selected){const error=new Error(`Ayar dosyası bozulmuş veya şifresi çözülemiyor. Hesaplar sıfırlanmadı. Kurtarma için bir Syzer Router yedeği gerekir.\n${this.path}`);error.code='STORE_CORRUPT';throw error;}
    if(selected!==this.path){
      if(existsSync(this.path))await copyFile(this.path,`${this.path}.corrupt-${Date.now()}-${randomUUID().slice(0,8)}`);
      await this._durableWrite(this.path+'.recovering',this._lastGoodEnvelope);
      await rename(this.path+'.recovering',this.path);
      this.recoveredFrom=selected;
    }
    this.data = { ...Store.defaults(), ...plain };
    if (!this.data.webKey) { this.data.webKey = 'syz_web_' + randomBytes(24).toString('hex'); await this._write(this.data); }
    else await this._snapshot(await this._encode(this.data),this._now());
    this._lastCriticalHash=criticalHash(this.data);
    return this.data;
  }

  async _write(data) {
    await mkdir(this.dir,{recursive:true});
    const env=await this._encode(data),now=this._now(),hash=criticalHash(data);
    // Flush two independent files before replacement: interrupted writes retain a known-good copy.
    await this._durableWrite(this.path+'.bak.tmp',this._lastGoodEnvelope || env);
    await rename(this.path+'.bak.tmp',this.path+'.bak');
    // Keep history independently of the two frequently replaced live files.
    if(!this._lastSnapshotAt || hash!==this._lastCriticalHash || now<this._lastSnapshotAt || now-this._lastSnapshotAt>=BACKUP_POLICY.intervalMs)await this._snapshot(env,now);
    await this._durableWrite(this.path+'.tmp',env);
    await rename(this.path + '.tmp', this.path);
    this._lastGoodEnvelope=env;
    this._lastCriticalHash=hash;
    try { await chmod(this.path, 0o600); } catch {}
  }

  async _encode(data){const payload=await encrypt(this.dir,JSON.stringify(data));return JSON.stringify({format:isWin?'windows-dpapi-v1':'aesgcm-v1',payload,sha256:createHash('sha256').update(payload).digest('hex')});}
  async _archives(){return (await readdir(this.backupDir).catch(error=>{if(error.code==='ENOENT')return [];throw error;})).filter(name=>archivePattern.test(name)).map(name=>join(this.backupDir,name));}
  async _snapshot(envelope,now){
    await mkdir(this.backupDir,{recursive:true});
    const parts=Object.fromEntries(backupDay.formatToParts(now).map(p=>[p.type,p.value]));
    const recent=join(this.backupDir,`recent-${String(now).padStart(13,'0')}-${randomUUID()}.json`),daily=join(this.backupDir,`daily-${parts.year}-${parts.month}-${parts.day}.json`);
    for(const file of [recent,daily]){await this._durableWrite(file+'.tmp',envelope);await rename(file+'.tmp',file);}
    const files=await this._archives();
    for(const [prefix,limit]of [['recent-',BACKUP_POLICY.recentCopies],['daily-',BACKUP_POLICY.dailyCopies]]){
      const current=prefix==='recent-'?recent:daily;
      const matching=files.filter(file=>file!==current && file.slice(this.backupDir.length+1).startsWith(prefix)).sort().reverse();
      for(const file of matching.slice(limit-1))await unlink(file);
    }
    this._lastSnapshotAt=now;
  }

  async _durableWrite(file,text){const handle=await open(file,'w',0o600);try{await handle.writeFile(text,'utf8');await handle.sync();}finally{await handle.close();}}
  async _read(file){
    const raw=(await readFile(file,'utf8')).replace(/^\uFEFF/,'');
    const env=JSON.parse(raw);
    if(!env || !['plain','windows-dpapi-v1','aesgcm-v1'].includes(env.format))throw new Error('Invalid envelope');
    if(env.sha256 && (typeof env.payload!=='string' || createHash('sha256').update(env.payload).digest('hex')!==env.sha256))throw new Error('Checksum mismatch');
    const data=env.format==='plain'?env.payload:JSON.parse(await decrypt(this.dir,env.payload));
    if(!data || data.version!==1 || typeof data.gatewayKey!=='string' || !Array.isArray(data.providers) || !Array.isArray(data.connections) || !Array.isArray(data.combos) || !data.accounts || typeof data.accounts!=='object' || Array.isArray(data.accounts))throw new Error('Invalid configuration');
    return {raw,data};
  }

  /** Seri (atomik) guncelleme: transform(data) -> yeni data. */
  update(transform) {
    const run = this._chain.then(async () => { const next = transform(structuredClone(this.data)); await this._write(next); this.data = next; return next; });
    this._chain = run.catch(() => {});
    return run;
  }

  get() { return this.data; }
  protectionStatus(){return {...BACKUP_POLICY,lastSnapshotAt:this._lastSnapshotAt,recovered:!!this.recoveredFrom};}

  // --- gizli alan sifreleme (hesap API anahtarlari)
  encryptSecret(obj) { return encrypt(this.dir, JSON.stringify(obj)); }
  async decryptSecret(blob) { return JSON.parse(await decrypt(this.dir, blob)); }
}

export const newId = (p = '') => p + randomUUID().replaceAll('-', '').slice(0, 20);
