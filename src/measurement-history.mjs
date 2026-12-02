// Append-only, content-free local measurements. Never store provider payloads or credentials.
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { localDay } from './telemetry.mjs';

const text = value => typeof value === 'string' ? value.slice(0, 160) : '';
const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
export function planValue(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_. -]{1,60}$/.test(value.trim())) return 'unknown';
  return value.trim().toLowerCase();
}
export function accountPlan(account) {
  const automatic = planValue(account?.quota?.plan || account?.detectedPlan);
  if (automatic !== 'unknown') return { plan: automatic, planSource: 'provider' };
  const manual = planValue(account?.manualPlan);
  return { plan: manual, planSource: manual === 'unknown' ? 'unknown' : 'manual' };
}
const sumSQL = `count(*) requests, sum(outcome='success') successes, sum(outcome='failure') failures,
 sum(outcome='cancelled') cancelled, count(input) usageKnown, coalesce(sum(input),0) inputTokens,
 coalesce(sum(output),0) outputTokens, count(distinct day) activeDays,
 avg(case when outcome='success' then latency end) latencyMs`;

export class MeasurementHistory {
  constructor(dir) {
    this.path = dir === ':memory:' ? dir : join(dir, 'measurements.sqlite');
    this.db = new DatabaseSync(this.path);
    if (this.path !== ':memory:') { try { chmodSync(this.path, 0o600); } catch {} }
    try { this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS requests (
        id TEXT PRIMARY KEY, at REAL NOT NULL, completedAt REAL NOT NULL, day TEXT NOT NULL,
        accountId TEXT NOT NULL, providerId TEXT NOT NULL, connectionId TEXT NOT NULL,
        model TEXT NOT NULL, plan TEXT NOT NULL, authType TEXT NOT NULL,
        outcome TEXT NOT NULL, input REAL, output REAL, latency REAL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS requests_time ON requests(at);
      CREATE INDEX IF NOT EXISTS requests_account_time ON requests(accountId,at);
      CREATE INDEX IF NOT EXISTS requests_dimensions ON requests(providerId,plan,model,day);
      CREATE TABLE IF NOT EXISTS snapshots (id INTEGER PRIMARY KEY, at REAL NOT NULL, accountId TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS periods (
        id TEXT PRIMARY KEY, accountId TEXT NOT NULL, providerId TEXT NOT NULL, plan TEXT NOT NULL,
        windowId TEXT NOT NULL, label TEXT NOT NULL, model TEXT NOT NULL, resetAt REAL NOT NULL,
        firstAt REAL NOT NULL, lastAt REAL NOT NULL, firstUsed REAL, lastUsed REAL,
        exhaustedAt REAL, planChanged INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS periods_account ON periods(accountId,windowId,resetAt);
      CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);`); }
    catch (error) { this.close(); throw error; }
    // Do not hold a Windows file handle while idle (backup/recovery and profile cleanup).
    if (this.path !== ':memory:') {
      this.close();
      for (const name of ['record', 'quota', 'report', 'periods', 'status', 'clear']) {
        const method = this[name].bind(this);
        this[name] = (...args) => {
          const owner = !this.db;
          if (owner) { this.db = new DatabaseSync(this.path); this.db.exec('PRAGMA busy_timeout=5000'); }
          try { return method(...args); } finally { if (owner) this.close(); }
        };
      }
    }
  }
  close() { if (this.db) { this.db.close(); this.db = null; } }
  status() { return { requests: this.db.prepare('SELECT count(*) n FROM requests').get().n, snapshots: this.db.prepare('SELECT count(*) n FROM snapshots').get().n, retention: 'until-deleted', error: this.error || null }; }
  clear() {
    this.db.exec('BEGIN; DELETE FROM requests; DELETE FROM snapshots; DELETE FROM periods; DELETE FROM metadata; COMMIT; PRAGMA wal_checkpoint(TRUNCATE); VACUUM;');
  }
  record(context, usage, outcome, latency, at, completedAt, data) {
    const account = data.accounts?.[context.accountId], provider = data.providers?.find(p => p.id === context.providerId);
    const plan = context.accountPlan || accountPlan(account);
    const known = usage?.reported !== false && number(usage?.input) !== null && number(usage?.output) !== null;
    const row = {
      id: context.measurementId || randomUUID(), at, completedAt, day: localDay(at),
      connectionId: text(context.connectionId), accountId: text(context.accountId), providerId: text(context.providerId),
      connectionName: text(data.connections?.find(c => c.id === context.connectionId)?.name),
      providerName: text(provider?.name), accountLabel: text(account?.label),
      model: text(context.model), requestedModel: text(context.requestedModel), ...plan,
      authType: account?.authType === 'oauth' ? 'oauth' : account ? 'apikey' : 'unknown',
      deviceId: text(context.deviceRequest?.deviceId), outcome,
      inputTokens: known ? usage.input : null, outputTokens: known ? usage.output : null,
      cached: number(usage?.cached), cacheWrite: number(usage?.cacheWrite), reasoning: number(usage?.reasoning),
      latencyMs: number(latency),
      unknownConsumption: !known && (outcome === 'success' || context.phase === 'upstream'),
      decisions: (context.decisions || []).slice(0, 100).map(d => ({ accountId: text(d.accountId), providerId: text(d.providerId), model: text(d.model), reason: text(d.reason), until: number(d.until) })),
    };
    this.db.prepare('INSERT OR IGNORE INTO requests VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
      row.id, at, completedAt, row.day, row.accountId, row.providerId, row.connectionId,
      row.model, row.plan, row.authType, outcome, row.inputTokens, row.outputTokens, row.latencyMs, JSON.stringify(row));
  }
  quota(account, quota, at) {
    if (!account || quota?.error) return;
    const plan = accountPlan({ ...account, quota });
    const windows = (quota.windows || []).slice(0, 100).map(w => ({
      id: text(w.id), label: text(w.label), model: text(w.modelId), group: text(w.group),
      used: number(w.usedPercent), resetAt: number(w.resetAt), windowSeconds: number(w.windowSeconds),
    }));
    this.db.exec('BEGIN');
    try {
      this.db.prepare('INSERT INTO snapshots(at,accountId,data) VALUES (?,?,?)').run(at, account.id, JSON.stringify({ ...plan, windows }));
      for (const w of windows) {
        if (!w.id || !w.resetAt || w.used === null || w.used > 100 || w.resetAt <= at) continue;
        const previous = this.db.prepare('SELECT * FROM periods WHERE accountId=? AND windowId=? AND abs(resetAt-?)<60000 ORDER BY firstAt DESC LIMIT 1').get(account.id, w.id, w.resetAt);
        if (previous) {
          this.db.prepare('UPDATE periods SET lastAt=?,lastUsed=?,exhaustedAt=coalesce(exhaustedAt,?),planChanged=? WHERE id=?').run(at, w.used, w.used >= 100 ? at : null, previous.planChanged || Number(previous.plan !== plan.plan), previous.id);
        } else {
          this.db.prepare('INSERT INTO periods VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(randomUUID(), account.id, account.providerId, plan.plan, w.id, w.label, w.model, w.resetAt, at, at, w.used, w.used, w.used >= 100 ? at : null, 0);
        }
      }
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  _where(filters = {}, alias = '') {
    const prefix = alias ? alias + '.' : '', clauses = [], args = [];
    for (const key of ['providerId', 'accountId', 'connectionId', 'model', 'plan', 'authType']) {
      if (filters[key]) { clauses.push(`${prefix}${key}=?`); args.push(String(filters[key]).slice(0, 160)); }
    }
    for (const [key, op] of [['from', '>='], ['to', '<=']]) if (filters[key]) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(filters[key])) throw new Error('Geçersiz tarih.');
      clauses.push(`${prefix}day${op}?`); args.push(filters[key]);
    }
    return { sql: clauses.length ? ' WHERE ' + clauses.join(' AND ') : '', args };
  }
  report(filters = {}) {
    const { sql, args } = this._where(filters);
    const offset = Math.max(0, Math.floor(Number(filters.offset) || 0)), limit = 100;
    const total = this.db.prepare(`SELECT ${sumSQL} FROM requests${sql}`).get(...args);
    const daily = this.db.prepare(`SELECT day, ${sumSQL} FROM requests${sql} GROUP BY day ORDER BY day DESC LIMIT 366`).all(...args).reverse();
    const groups = this.db.prepare(`SELECT providerId,plan,authType,model,${sumSQL},count(distinct accountId) accounts,count(distinct accountId||':'||day) accountDays FROM requests${sql} GROUP BY providerId,plan,authType,model ORDER BY requests DESC LIMIT 500`).all(...args);
    const requests = this.db.prepare(`SELECT data FROM requests${sql} ORDER BY at DESC,id DESC LIMIT ? OFFSET ?`).all(...args, limit, offset).map(r => JSON.parse(r.data));
    const options = this.db.prepare('SELECT DISTINCT providerId,accountId,model,plan,authType,connectionId FROM requests LIMIT 5000').all();
    return { total, daily, groups, requests, offset, limit, options, periods: this.periods(filters), status: this.status() };
  }
  periods(filters = {}) {
    const clauses = [], args = [];
    for (const key of ['providerId', 'accountId', 'plan']) if (filters[key]) { clauses.push(`p.${key}=?`); args.push(String(filters[key])); }
    if (filters.from) { clauses.push('p.lastAt>=?'); args.push(Date.parse(filters.from + 'T00:00:00+03:00')); }
    if (filters.to) { clauses.push('p.firstAt<?'); args.push(Date.parse(filters.to + 'T00:00:00+03:00') + 86400000); }
    for (const key of ['model', 'authType', 'connectionId']) if (filters[key]) {
      clauses.push(`EXISTS (SELECT 1 FROM requests f WHERE f.accountId=p.accountId AND f.at>=p.firstAt AND f.at<p.resetAt AND f.completedAt<=coalesce(p.exhaustedAt,p.lastAt) AND f.${key}=?)`);
      args.push(String(filters[key]));
    }
    // The whole shared window is evaluated before model filtering: never hide mixed-model usage.
    const periods = this.db.prepare(`WITH selected AS (SELECT p.* FROM periods p
      ${clauses.length ? 'WHERE ' + clauses.join(' AND ') : ''} ORDER BY p.firstAt DESC LIMIT 1000)
      SELECT p.*,count(distinct r.model) models,count(r.id) requests,
        sum(r.outcome='success') successes,sum(r.outcome='success' AND r.input IS NOT NULL) known,
        sum(coalesce(json_extract(r.data,'$.unknownConsumption'),0)) missingUsage,
        sum(r.input) input,sum(r.output) output,min(r.model) modelName,count(distinct r.plan) plans
        FROM selected p LEFT JOIN requests r ON r.accountId=p.accountId AND r.at>=p.firstAt
          AND r.at<p.resetAt AND r.completedAt<=coalesce(p.exhaustedAt,p.lastAt)
          AND (p.model='' OR r.model=p.model) GROUP BY p.id ORDER BY p.firstAt DESC`).all(...args);
    return periods.map(p => {
      const scopeKnown = !!p.model || p.windowId.startsWith('main:') || ['five_hour', 'seven_day'].includes(p.windowId);
      return {
        ...p, complete: scopeKnown && p.firstUsed === 0 && p.exhaustedAt !== null && p.models === 1 && p.successes > 0 && p.known === p.successes && !p.missingUsage && !p.planChanged && p.plans === 1,
        reason: !scopeKnown ? 'unknown_scope' : p.models > 1 ? 'mixed_models' : p.planChanged || p.plans > 1 ? 'plan_changed' : p.firstUsed !== 0 ? 'partial_start' : p.exhaustedAt === null ? 'not_exhausted' : p.known !== p.successes || p.missingUsage ? 'missing_usage' : !p.successes ? 'no_requests' : 'observed',
      };
    });
  }
}

export function openMeasurementHistory(dir) {
  try { return new MeasurementHistory(dir); }
  catch {
    // Analytics corruption must not disable the model gateway or reset provider accounts.
    const error = 'Ölçüm arşivi açılamadı. Hesaplar ve geçit korunuyor. Arşivi yedekleyip ölçüm geçmişini silerek yeniden oluşturabilirsiniz.';
    return {
      unavailable: true, error,
      status: () => ({ requests: null, snapshots: null, retention: 'until-deleted', unavailable: true, error }),
      record() {}, quota() {}, close() {},
      report: () => ({ total: { requests: 0, usageKnown: 0 }, daily: [], groups: [], requests: [], options: [], periods: [], status: { error }, offset: 0, limit: 100 }),
    };
  }
}
