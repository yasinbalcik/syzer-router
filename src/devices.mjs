import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { RouterError } from './util.mjs';
import { localDay } from './telemetry.mjs';
import { sharePolicy, shareBudget, checkShare } from './share-policy.mjs';

const hash = key => createHash('sha256').update(key).digest('hex');
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const fail = (message, code = 'device_limit') => Object.assign(new RouterError(429, message), { code, retryAfter: 60 });

export function validateDevices(data) {
  if (data.devices === undefined) return [];
  const invalid = () => { throw new RouterError(400, 'Yedekteki cihaz izinleri veya sınırları geçersiz.'); };
  if (!Array.isArray(data.devices)) invalid();
  const ids = new Set(), hashes = new Set();
  const fields = new Set(['id', 'name', 'connectionIds', 'enabled', 'limits', 'keyHash', 'keyHint', 'createdAt', 'lastUsed', 'usage', 'minuteRequests', 'share', 'shareUsage', 'renewedAt']);
  const integer = n => Number.isSafeInteger(n) && n >= 0;
  for (const d of data.devices) {
    if (!d || typeof d !== 'object' || Array.isArray(d) || Object.keys(d).some(k => !fields.has(k))) invalid();
    if (typeof d.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(d.id) || ids.has(d.id)) invalid();
    if (typeof d.keyHash !== 'string' || !/^[a-f0-9]{64}$/.test(d.keyHash) || hashes.has(d.keyHash)) invalid();
    ids.add(d.id); hashes.add(d.keyHash);
    if (typeof d.name !== 'string' || !d.name.trim() || d.name.length > 100 || typeof d.enabled !== 'boolean') invalid();
    if (!Array.isArray(d.connectionIds) || !d.connectionIds.length || d.connectionIds.some(v => typeof v !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(v)) || new Set(d.connectionIds).size !== d.connectionIds.length) invalid();
    if (!d.limits || typeof d.limits !== 'object' || Array.isArray(d.limits) || Object.keys(d.limits).some(k => !['dailyTokens', 'rpm', 'concurrency', 'queueSize'].includes(k))) invalid();
    for (const [key, max] of Object.entries({ dailyTokens: 1e10, rpm: 10000, concurrency: 100, queueSize: 100 })) if (!integer(d.limits[key]) || d.limits[key] < (key === 'concurrency' ? 1 : 0) || d.limits[key] > max) invalid();
    if (!integer(d.createdAt) || d.lastUsed !== undefined && !integer(d.lastUsed) || typeof d.keyHint !== 'string' || !/^[a-f0-9]{6}$/.test(d.keyHint)) invalid();
    if (d.minuteRequests !== undefined && (!Array.isArray(d.minuteRequests) || d.minuteRequests.length > 10000 || d.minuteRequests.some(v => !integer(v)))) invalid();
    if (d.share !== undefined) sharePolicy(d.share);
    if (d.renewedAt !== undefined && !integer(d.renewedAt)) invalid();
    if (d.shareUsage !== undefined && (!d.shareUsage || Object.keys(d.shareUsage).some(k => !['periodStart','tokens','requests','unknown'].includes(k)) || !['periodStart','tokens','requests','unknown'].every(k => integer(d.shareUsage[k])))) invalid();
    if (d.usage !== undefined && (!d.usage || typeof d.usage.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d.usage.day) || !['tokens', 'requests', 'unknownUsage'].every(k => integer(d.usage[k])) || Object.keys(d.usage).some(k => !['day', 'tokens', 'requests', 'unknownUsage'].includes(k)))) invalid();
  }
  return data.devices;
}

export class DeviceAccess {
  constructor({ store, now = Date.now }) { this.store = store; this.now = now; this.active = new Map(); this.queues = new Map(); this.slots = new Map(); this.aborters = new Map(); }
  view() {
    const day = localDay(this.now());
    return (this.store.get().devices || []).map(({ keyHash, minuteRequests, ...device }) => ({ ...device, ...(device.share ? { shareUsage: shareBudget(device, this.now()) } : {}), usage: device.usage?.day === day ? device.usage : { day, tokens: 0, requests: 0, unknownUsage: 0 } }));
  }
  runtimeView() { return { active: [...this.active.values()].map(r => ({ ...r })), recent: [...(this.store.get().requestHistory || [])].reverse() }; }
  async save(input) {
    if (!input || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 100) throw new RouterError(400, 'Cihaz adı gerekli (en fazla 100 karakter).');
    if (!Array.isArray(input.connectionIds) || !input.connectionIds.length || input.connectionIds.some(id => typeof id !== 'string')) throw new RouterError(400, 'En az bir bağlantı seçin.');
    const limits = { dailyTokens: 0, rpm: 0, concurrency: 2, queueSize: 20, ...input.limits };
    const share = input.share === undefined ? undefined : sharePolicy(input.share);
    for (const [key, max] of Object.entries({ dailyTokens: 1e10, rpm: 10000, concurrency: 100, queueSize: 100 })) if (!Number.isSafeInteger(limits[key]) || limits[key] < (key === 'concurrency' ? 1 : 0) || limits[key] > max) throw new RouterError(400, 'Geçersiz cihaz kullanım sınırı.');
    const id = input.id || `device_${randomUUID()}`, apiKey = input.id ? undefined : `syz_device_${randomBytes(24).toString('hex')}`;
    await this.store.update(d => {
      if (input.connectionIds.some(id => !d.connections.some(c => c.id === id))) throw new RouterError(400, 'Bağlantı bulunamadı.');
      const previous = (d.devices || []).find(v => v.id === id);
      if (input.id && !previous) throw new RouterError(404, 'Cihaz bulunamadı.');
      const device = { ...previous, id, name: input.name.trim(), connectionIds: [...new Set(input.connectionIds)], enabled: input.enabled !== false, limits, ...(share ? { share } : {}), ...(apiKey ? { keyHash: hash(apiKey), keyHint: apiKey.slice(-6), createdAt: this.now() } : {}) };
      return { ...d, devices: [...(d.devices || []).filter(v => v.id !== id), device] };
    });
    this._revokeDisallowed(id); this._drain(id);
    return { id, ...(apiKey ? { apiKey } : {}) };
  }
  async remove(id) { await this.store.update(d => ({ ...d, devices: (d.devices || []).filter(v => v.id !== id) })); this._revokeDisallowed(id); }
  async renew(id) {
    await this.store.update(d => {
      const device = (d.devices || []).find(v => v.id === id);
      if (!device?.share) throw new RouterError(404, 'Paylaşım bulunamadı.');
      device.renewedAt = this.now(); device.shareUsage = { ...shareBudget(device, this.now()), tokens: 0, requests: 0, unknown: 0 };
      return d;
    });
    this._drain(id);
  }
  authenticate(credential, connection) {
    const digest = hash(String(credential || ''));
    const device = (this.store.get().devices || []).find(d => equal(d.keyHash, digest));
    if (!device) return null;
    this._checkAccess(device.id, connection.id); return device;
  }
  _checkAccess(id, connectionId) {
    const d = (this.store.get().devices || []).find(d => d.id === id);
    if (!d || !d.enabled) throw new RouterError(403, 'Cihaz erişimi kapalı veya iptal edildi.');
    if (!d.connectionIds.includes(connectionId)) throw new RouterError(403, 'Bu cihazın bağlantıya erişimi yok.');
    checkShare(d, this.now());
    return d;
  }
  start(device, metadata, abort) {
    const row = { id: randomUUID(), deviceId: device?.id || null, deviceName: device?.name || 'Bağlantı anahtarı', connectionId: metadata.connectionId, kind: metadata.kind, model: null, at: this.now(), status: 'preparing' };
    this.active.set(row.id, row); if (abort) this.aborters.set(row.id, abort); return row;
  }
  update(row, patch) { if (row && this.active.has(row.id)) Object.assign(row, patch); }
  _checkLimit(device, data = this.store.get()) {
    const current = (data.devices || []).find(d => d.id === device.id);
    if (!current || !current.enabled) throw new RouterError(403, 'Cihaz erişimi kapalı veya iptal edildi.');
    checkShare(current, this.now(), true);
    const day = localDay(this.now());
    if (current.limits.dailyTokens && current.usage?.day === day && current.usage.tokens >= current.limits.dailyTokens) throw fail('Cihazın günlük token bütçesi doldu.', 'device_daily_budget');
    if (current.limits.rpm && (current.minuteRequests || []).filter(t => t > this.now() - 60000).length >= current.limits.rpm) throw fail('Cihazın dakika başına istek sınırı doldu.', 'device_rate_limit');
    return current;
  }
  async acquire(device, row, signal) {
    signal?.throwIfAborted();
    if (!device) { row.status = 'running'; return; }
    const current = this._checkAccess(device.id, row.connectionId); this._checkLimit(current);
    if ((this.slots.get(device.id) || 0) < current.limits.concurrency) return this._grant(current, row, signal);
    const queue = this.queues.get(device.id) || []; this.queues.set(device.id, queue);
    if (queue.length >= current.limits.queueSize) throw fail('Cihazın bekleme kuyruğu dolu.', 'device_queue_full');
    row.status = 'queued';
    await new Promise((resolve, reject) => {
      const item = { row, signal, resolve, reject, cleanup: null };
      const cancel = () => { const index = queue.indexOf(item); if (index >= 0) queue.splice(index, 1); item.cleanup(); reject(signal.reason || new DOMException('Cancelled', 'AbortError')); };
      const timer = setTimeout(() => { const index = queue.indexOf(item); if (index >= 0) queue.splice(index, 1); item.cleanup(); reject(fail('Kuyruk bekleme süresi doldu.', 'device_queue_timeout')); }, 120000);
      item.cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', cancel); };
      signal?.addEventListener('abort', cancel, { once: true }); queue.push(item);
    });
  }
  async _grant(device, row, signal) {
    signal?.throwIfAborted(); this._checkAccess(device.id, row.connectionId);
    this.slots.set(device.id, (this.slots.get(device.id) || 0) + 1); row.status = 'admitting';
    try {
      await this.store.update(d => {
        signal?.throwIfAborted(); const current = this._checkLimit(device, d); const day = localDay(this.now());
        if (!current.connectionIds.includes(row.connectionId)) throw new RouterError(403, 'Cihazın bağlantıya erişimi yok.');
        const usage = current.usage?.day === day ? current.usage : { day, tokens: 0, requests: 0, unknownUsage: 0 };
        const budget = shareBudget(current, this.now());
        return { ...d, devices: d.devices.map(v => v.id !== device.id ? v : { ...v, ...(v.share ? { shareUsage: { ...budget, requests: budget.requests + 1 } } : {}), lastUsed: this.now(), usage: { ...usage, requests: usage.requests + 1 }, minuteRequests: [...(v.minuteRequests || []).filter(t => t > this.now() - 60000), this.now()].slice(-10000) }) };
      });
      signal?.throwIfAborted(); row.status = 'running';
    } catch (error) { this.slots.set(device.id, Math.max(0, (this.slots.get(device.id) || 1) - 1)); row.status = 'rejected'; this._drain(device.id); throw error; }
  }
  _drain(id) {
    const queue = this.queues.get(id) || [], device = (this.store.get().devices || []).find(d => d.id === id);
    while (queue.length && device && (this.slots.get(id) || 0) < device.limits.concurrency) {
      const item = queue.shift(); item.cleanup(); this._grant(device, item.row, item.signal).then(item.resolve, item.reject);
    }
    if (!queue.length) this.queues.delete(id);
  }
  _revokeDisallowed(id) {
    const queue = this.queues.get(id) || [];
    for (const item of [...queue]) {
      try { this._checkAccess(id, item.row.connectionId); } catch (error) { queue.splice(queue.indexOf(item), 1); item.cleanup(); item.reject(error); }
    }
    for (const row of this.active.values()) if (row.deviceId === id) {
      try { this._checkAccess(id, row.connectionId); } catch { this.aborters.get(row.id)?.(); }
    }
  }
  async finish(row, usage, error, cancelled = false) {
    if (!row || !this.active.has(row.id)) return;
    this.active.delete(row.id); this.aborters.delete(row.id);
    const running = row.status === 'running';
    const known = usage?.reported !== false && Number.isFinite(usage?.input) && Number.isFinite(usage?.output) && usage.input >= 0 && usage.output >= 0;
    const outcome = cancelled ? 'cancelled' : error ? 'failure' : 'success';
    const completedAt = this.now(), day = localDay(completedAt);
    const history = { ...row, status: outcome, outcome, completedAt, latencyMs: Math.max(0, completedAt - row.at), inputTokens: known ? usage.input : null, outputTokens: known ? usage.output : null, usageKnown: known, error: error ? (cancelled ? 'İstek iptal edildi.' : 'İstek tamamlanamadı.') : null };
    try {
      await this.store.update(d => ({ ...d, requestHistory: [...(d.requestHistory || []), history].slice(-200), devices: (d.devices || []).map(v => {
        if (v.id !== row.deviceId || !running) return v;
        const usage = v.usage?.day === day ? v.usage : { day, tokens: 0, requests: 0, unknownUsage: 0 };
        const budget = shareBudget(v, this.now());
        return { ...v, ...(v.share ? { shareUsage: { ...budget, tokens: budget.tokens + (known ? history.inputTokens + history.outputTokens : 0), unknown: budget.unknown + (!known ? 1 : 0) } } : {}), usage: { ...usage, tokens: usage.tokens + (known ? history.inputTokens + history.outputTokens : 0), unknownUsage: usage.unknownUsage + (known ? 0 : 1) } };
      }) }));
    } finally {
      if (row.deviceId && running) this.slots.set(row.deviceId, Math.max(0, (this.slots.get(row.deviceId) || 1) - 1));
      if (row.deviceId) this._drain(row.deviceId);
    }
  }
}
