import { randomBytes, scrypt, createCipheriv, createDecipheriv } from 'node:crypto';
import { promisify } from 'node:util';
import { copyFile } from 'node:fs/promises';
import { RouterError } from './util.mjs';
import { validateDevices } from './devices.mjs';
import { Store } from './storage.mjs';
const derive = promisify(scrypt);
function passwordCheck(password) { if (typeof password !== 'string' || password.length < 12 || password.length > 1024) throw new RouterError(400, 'Yedek parolası en az 12, en fazla 1024 karakter olmalı.'); }
export async function exportBackup(store, password) {
  passwordCheck(password);
  const data = structuredClone(store.get());
  for (const a of Object.values(data.accounts)) a.secret = await store.decryptSecret(a.secret);
  const salt = randomBytes(16), iv = randomBytes(12), key = await derive(password, salt, 32);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const payload = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
  return JSON.stringify({ format: 'syzer-backup-v1', salt: salt.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), payload: payload.toString('base64') });
}
export async function importBackup(manager, text, password) {
  passwordCheck(password);
  if (typeof text !== 'string' || Buffer.byteLength(text) > 6 * 1024 * 1024) throw new RouterError(400, 'Yedek dosyası çok büyük veya geçersiz.');
  if (manager.pool.completing || manager.pool.devices?.runtimeView().active.length) throw new RouterError(409, 'Geri yüklemeden önce devam eden ve kuyruktaki isteklerin bitmesini bekleyin.');
  let data;
  try {
    const b = JSON.parse(text);
    if (b.format !== 'syzer-backup-v1') throw 0;
    const salt = Buffer.from(b.salt, 'base64'), iv = Buffer.from(b.iv, 'base64'), tag = Buffer.from(b.tag, 'base64');
    if (salt.length !== 16 || iv.length !== 12 || tag.length !== 16) throw 0;
    const decipher = createDecipheriv('aes-256-gcm', await derive(password, salt, 32), iv); decipher.setAuthTag(tag);
    data = JSON.parse(Buffer.concat([decipher.update(Buffer.from(b.payload, 'base64')), decipher.final()]).toString());
  } catch { throw new RouterError(400, 'Yedek açılamadı. Parola yanlış veya dosya değiştirilmiş.'); }
  if (!data || data.version !== 1 || !Array.isArray(data.providers) || !Array.isArray(data.connections) || !Array.isArray(data.combos) || !data.accounts || typeof data.accounts !== 'object' || Array.isArray(data.accounts) || typeof data.gatewayKey !== 'string') throw new RouterError(400, 'Yedek içeriği geçersiz.');
  const providers = new Set(data.providers.map(p => p.id));
  data.devices = validateDevices(data);
  if (providers.size !== data.providers.length || new Set(data.connections.map(c => c.id)).size !== data.connections.length || data.connections.some(c => typeof c.slug !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(c.slug)) || Object.entries(data.accounts).some(([id,a]) => !a || a.id !== id || !providers.has(a.providerId) || !a.secret || typeof a.secret !== 'object')) throw new RouterError(400, 'Yedekteki hesap veya bağlantı yapısı geçersiz.');
  for (const a of Object.values(data.accounts)) a.secret = await manager.store.encryptSecret(a.secret);
  // Recheck after slow key derivation/encryption before replacing the store.
  if (manager.pool.completing || manager.pool.devices?.runtimeView().active.length) throw new RouterError(409, 'Aktif istek varken geri yüklenemez.');
  if (manager.pool.maintenance) throw new RouterError(409, 'Başka bir geri yükleme sürüyor.');
  manager.pool.maintenance = true;
  try {
    const recovery = `${manager.store.path}.before-restore-${Date.now()}`;
    await copyFile(manager.store.path, recovery);
    manager.oauth.close();
    await manager.store.update(current => ({ ...Store.defaults(), ...data, webKey: current.webKey, allowLan: current.allowLan }));
    manager.pool._decrypted.clear();
    return { providers: data.providers.length, connections: data.connections.length, recovery };
  } finally { manager.pool.maintenance = false; }
}
