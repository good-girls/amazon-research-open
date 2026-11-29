import { ResearchError, normalizeAsin, normalizeSite } from './config.js';

const HOUR_MS = 3600000;
const ACTIVE = new Set(['queued', 'running']);
const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'interrupted']);
const INPUT_FIELDS = new Set(['asin', 'site', 'keywords', 'intervalHours', 'enabled']);
const RESTART_ERROR = '进程在任务完成前退出；已恢复后续调度。';
const SENSITIVE_KEY = /cookie|token|authorization|password|passwd|secret|credential|headers?|api.?key/i;
const own = (value, key) => Object.hasOwn(value, key);
const iso = value => value == null ? null : new Date(Number(value)).toISOString();

function invalid(message, code = 'INVALID_MONITOR') { throw new ResearchError(code, message); }
function plainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
function exactObject(value, allowed) {
  if (!plainObject(value)) invalid('Monitor input must be a plain object.');
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !allowed.has(key)) invalid('Unknown monitor field.', 'INVALID_FIELD');
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor.enumerable || !own(descriptor, 'value')) invalid('Monitor fields must be enumerable data properties.');
  }
  return value;
}
function validId(id) {
  if (typeof id !== 'number' && (typeof id !== 'string' || !/^[1-9]\d*$/.test(id))) invalid('Monitor id must be a positive integer.');
  const value = Number(id);
  if (!Number.isSafeInteger(value) || value < 1) invalid('Monitor id must be a positive integer.');
  return value;
}
function validJobId(id) {
  if (typeof id !== 'string' || !id.trim() || id.length > 200 || /[\u0000-\u001f\u007f]/.test(id)) invalid('jobId must be a non-empty string of at most 200 characters.');
  return id;
}
function validLimit(value, maximum) {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) invalid(`limit must be an integer from 1 to ${maximum}.`);
  return value;
}
function millis(value) {
  const result = value instanceof Date ? value.getTime() : value;
  if (!Number.isSafeInteger(result) || Math.abs(result) > 8640000000000000 - 720 * HOUR_MS) invalid('Clock must return a valid epoch millisecond timestamp.', 'INVALID_TIME');
  return result;
}
function asinValue(value) {
  if (typeof value !== 'string') invalid('asin must be a string.');
  return normalizeAsin(value);
}
function siteValue(value) {
  if (typeof value !== 'string') invalid('site must be a string.');
  return normalizeSite(value.trim());
}
function intervalValue(value) {
  if (!Number.isInteger(value) || value < 1 || value > 720) invalid('intervalHours must be an integer from 1 to 720.');
  return value;
}
function keywordValues(value) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length < 1 || value.length > 10) invalid('keywords must contain 1 to 10 items.');
  for (const key of Reflect.ownKeys(value)) {
    if (key === 'length') continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length || !descriptor.enumerable || !own(descriptor, 'value')) invalid('keywords must contain only string items.');
  }
  const keywords = []; const seen = new Set();
  for (let index = 0; index < value.length; index += 1) {
    const item = Object.getOwnPropertyDescriptor(value, String(index))?.value;
    if (typeof item !== 'string') invalid('Each keyword must be a string.');
    const keyword = item.trim();
    if (!keyword || Array.from(keyword).length > 100 || /[\u0000-\u001f\u007f]/.test(keyword)) invalid('Each keyword must contain 1 to 100 characters without control characters.');
    const key = keyword.toLowerCase();
    if (!seen.has(key)) { seen.add(key); keywords.push(keyword); }
  }
  return keywords;
}
function configValues(input, partial = false) {
  exactObject(input, INPUT_FIELDS);
  if (!partial && (!own(input, 'asin') || !own(input, 'keywords'))) invalid('asin and keywords are required.');
  const value = {};
  if (own(input, 'asin')) value.asin = asinValue(input.asin);
  if (own(input, 'site')) value.site = siteValue(input.site);
  if (own(input, 'keywords')) value.keywords = keywordValues(input.keywords);
  if (own(input, 'intervalHours')) value.intervalHours = intervalValue(input.intervalHours);
  if (own(input, 'enabled')) {
    if (typeof input.enabled !== 'boolean') invalid('enabled must be boolean.');
    value.enabled = input.enabled;
  }
  if (!partial) {
    value.site ??= 'US'; value.intervalHours ??= 24; value.enabled ??= false;
  }
  return value;
}

/** Retain a bounded message, never stack traces, headers or error details. */
export function sanitizeError(value) {
  let message = typeof value === 'string' ? value : 'Monitor job failed.';
  if (value && typeof value === 'object') {
    const descriptor = Object.getOwnPropertyDescriptor(value, 'message');
    if (typeof descriptor?.value === 'string') message = descriptor.value;
  }
  // Header/cookie values may contain spaces and multiple semicolon-delimited
  // credentials, so remove the entire remainder of a sensitive message line.
  message = message.replace(/\b(?:Bearer|Basic)\s+[^\s,;]+/gi, '[redacted credential]');
  message = message.replace(/\b(?:(?:set[-_])?cookies?|(?:proxy[-_])?authorization|(?:access|refresh|security|auth|session|csrf|x-amz-security)[-_]?token|token|(?:api|secret)[-_]?key|password|passwd|session[-_]?id)["']?\s*[:=][^\r\n]*/gi, '[redacted credential]');
  message = message.replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[redacted]@');
  message = message.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted credential]');
  return message.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, 1000);
}
function summaryText(input) {
  if (input == null) return null;
  const seen = new WeakSet();
  function safe(value, depth) {
    if (value == null || typeof value === 'boolean') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string') return sanitizeError(value).slice(0, 300);
    if (typeof value !== 'object' || depth > 4 || seen.has(value)) return null;
    seen.add(value);
    if (Array.isArray(value)) return value.slice(0, 20).map(item => safe(item, depth + 1));
    if (!plainObject(value)) return null;
    const result = Object.create(null);
    for (const key of Object.keys(value).slice(0, 30)) {
      if (SENSITIVE_KEY.test(key) || ['__proto__', 'constructor', 'prototype'].includes(key)) continue;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (own(descriptor, 'value')) result[key.slice(0, 100)] = safe(descriptor.value, depth + 1);
    }
    return result;
  }
  try {
    const encoded = JSON.stringify(safe(input, 0));
    return Buffer.byteLength(encoded) <= 10000 ? encoded : null;
  } catch { return null; }
}
function withRunId(monitor, runId) {
  // Internal claim identity stays out of JSON responses and the fixed UI shape.
  Object.defineProperty(monitor, 'runId', { value: Number(runId), enumerable: false });
  return monitor;
}

/** Durable state on Store.db. Call recoverInterrupted() once at process boot. */
export class MonitorStore {
  constructor(db, { now = () => Date.now() } = {}) {
    this.db = db?.db || db;
    if (!this.db || typeof this.db.prepare !== 'function' || typeof this.db.exec !== 'function') invalid('MonitorStore requires a DatabaseSync database.', 'INVALID_DATABASE');
    if (typeof now !== 'function') invalid('now must be a function.');
    this.now = now;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS monitors (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        asin TEXT NOT NULL, site TEXT NOT NULL, keywords TEXT NOT NULL,
        interval_hours INTEGER NOT NULL CHECK(interval_hours BETWEEN 1 AND 720),
        enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
        next_run_at INTEGER, last_run_at INTEGER, last_status TEXT,
        last_error TEXT, last_job_id TEXT, active_run_id INTEGER,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS monitors_due ON monitors(enabled,next_run_at);
      CREATE TABLE IF NOT EXISTS monitor_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, monitor_id INTEGER NOT NULL,
        job_id TEXT, status TEXT NOT NULL CHECK(status IN ('queued','running','succeeded','failed','cancelled','interrupted')),
        queued_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER,
        error TEXT, summary TEXT, config TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS monitor_runs_monitor ON monitor_runs(monitor_id,id DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS monitor_runs_one_active ON monitor_runs(monitor_id) WHERE status IN ('queued','running');
      CREATE UNIQUE INDEX IF NOT EXISTS monitor_runs_job ON monitor_runs(job_id) WHERE job_id IS NOT NULL;
    `);
  }
  _now() { return millis(this.now()); }
  _transaction(run) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = run(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  _raw(id) { return this.db.prepare('SELECT * FROM monitors WHERE id=?').get(id); }
  _row(row) {
    if (!row) return null;
    return {
      id: Number(row.id), asin: row.asin, site: row.site, keywords: JSON.parse(row.keywords),
      intervalHours: Number(row.interval_hours), enabled: Boolean(row.enabled),
      nextRunAt: iso(row.next_run_at), lastRunAt: iso(row.last_run_at),
      lastStatus: row.last_status, lastError: row.last_error, lastJobId: row.last_job_id,
      createdAt: iso(row.created_at), updatedAt: iso(row.updated_at)
    };
  }
  _active(row, runId) {
    if (!row || row.active_run_id == null || (runId !== undefined && Number(row.active_run_id) !== validId(runId))) return null;
    return this.db.prepare("SELECT * FROM monitor_runs WHERE id=? AND monitor_id=? AND status IN ('queued','running')").get(row.active_run_id, row.id) || null;
  }
  _jobAvailable(jobId, runId) {
    const existing = this.db.prepare('SELECT id FROM monitor_runs WHERE job_id=?').get(jobId);
    return !existing || Number(existing.id) === Number(runId);
  }
  create(input) {
    const value = configValues(input); const now = this._now();
    return this._transaction(() => {
      if (Number(this.db.prepare('SELECT COUNT(*) AS n FROM monitors').get().n) >= 20) invalid('At most 20 monitors are allowed.', 'MONITOR_LIMIT');
      const result = this.db.prepare(`INSERT INTO monitors
        (asin,site,keywords,interval_hours,enabled,next_run_at,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?)`).run(value.asin, value.site, JSON.stringify(value.keywords), value.intervalHours, Number(value.enabled), value.enabled ? now : null, now, now);
      return this.get(Number(result.lastInsertRowid));
    });
  }
  update(id, patch) {
    const monitorId = validId(id); const value = configValues(patch, true); const now = this._now();
    return this._transaction(() => {
      const row = this._raw(monitorId);
      if (!row) return null;
      if (!Object.keys(value).length) return this._row(row);
      const enabled = value.enabled ?? Boolean(row.enabled);
      const interval = value.intervalHours ?? Number(row.interval_hours);
      let next = row.next_run_at;
      if (!enabled || ACTIVE.has(row.last_status)) next = null;
      else if (!row.enabled || own(value, 'intervalHours')) next = row.last_run_at == null ? now : Math.max(now, Number(row.last_run_at) + interval * HOUR_MS);
      this.db.prepare(`UPDATE monitors SET asin=?,site=?,keywords=?,interval_hours=?,enabled=?,next_run_at=?,updated_at=? WHERE id=?`)
        .run(value.asin ?? row.asin, value.site ?? row.site, own(value, 'keywords') ? JSON.stringify(value.keywords) : row.keywords,
          interval, Number(enabled), next, now, monitorId);
      return this.get(monitorId);
    });
  }
  // Deleting configuration affects future scheduling only. The queue owner is
  // responsible for cancelling the current job before deletion if desired.
  remove(id) { return Number(this.db.prepare('DELETE FROM monitors WHERE id=?').run(validId(id)).changes) > 0; }
  get(id) { return this._row(this._raw(validId(id))); }
  list(filters = {}) {
    exactObject(filters, new Set(['asin', 'site']));
    const clauses = []; const params = [];
    if (own(filters, 'asin')) { clauses.push('asin=?'); params.push(asinValue(filters.asin)); }
    if (own(filters, 'site')) { clauses.push('site=?'); params.push(siteValue(filters.site)); }
    return this.db.prepare(`SELECT * FROM monitors${clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''} ORDER BY id`).all(...params).map(row => this._row(row));
  }
  _claim(row, now, manual) {
    if (!row || ACTIVE.has(row.last_status) || this.db.prepare("SELECT 1 FROM monitor_runs WHERE monitor_id=? AND status IN ('queued','running')").get(row.id)) return null;
    if (!manual && (!row.enabled || row.next_run_at == null || Number(row.next_run_at) > now)) return null;
    const config = JSON.stringify({ asin: row.asin, site: row.site, keywords: JSON.parse(row.keywords), intervalHours: Number(row.interval_hours) });
    const result = this.db.prepare("INSERT INTO monitor_runs(monitor_id,status,queued_at,config) VALUES(?,'queued',?,?)").run(row.id, now, config);
    const runId = Number(result.lastInsertRowid);
    this.db.prepare("UPDATE monitors SET last_status='queued',last_error=NULL,last_job_id=NULL,active_run_id=?,next_run_at=NULL,updated_at=? WHERE id=?").run(runId, now, row.id);
    return withRunId(this.get(row.id), runId);
  }
  claim(id, options = {}) {
    const monitorId = validId(id); exactObject(options, new Set(['manual']));
    if (own(options, 'manual') && typeof options.manual !== 'boolean') invalid('manual must be boolean.');
    const now = this._now();
    return this._transaction(() => this._claim(this._raw(monitorId), now, options.manual === true));
  }
  claimDue(options = {}) {
    exactObject(options, new Set(['limit']));
    const limit = validLimit(options.limit ?? 1, 20); const now = this._now();
    return this._transaction(() => {
      const rows = this.db.prepare(`SELECT * FROM monitors m WHERE enabled=1 AND next_run_at<=?
        AND (last_status IS NULL OR last_status NOT IN ('queued','running'))
        AND NOT EXISTS(SELECT 1 FROM monitor_runs r WHERE r.monitor_id=m.id AND r.status IN ('queued','running'))
        ORDER BY next_run_at,id LIMIT ?`).all(now, limit);
      return rows.map(row => this._claim(row, now, false)).filter(Boolean);
    });
  }
  markQueued(id, jobId, { runId } = {}) {
    const monitorId = validId(id); const job = validJobId(jobId); const now = this._now();
    return this._transaction(() => {
      const row = this._raw(monitorId); const run = this._active(row, runId);
      if (!run || (run.job_id == null && runId === undefined) || (run.job_id != null && run.job_id !== job) || !this._jobAvailable(job, run.id)) return null;
      if (run.job_id === job) return this._row(row);
      this.db.prepare('UPDATE monitor_runs SET job_id=? WHERE id=?').run(job, run.id);
      this.db.prepare('UPDATE monitors SET last_job_id=?,updated_at=? WHERE id=? AND active_run_id=?').run(job, now, monitorId, run.id);
      return this.get(monitorId);
    });
  }
  markRunning(id, jobId, { runId } = {}) {
    const monitorId = validId(id); const suppliedJob = jobId === undefined ? undefined : validJobId(jobId); const now = this._now();
    return this._transaction(() => {
      const row = this._raw(monitorId); const run = this._active(row, runId);
      if (!run) return null;
      const job = suppliedJob ?? run.job_id;
      if (!job || (run.job_id == null && runId === undefined) || (run.job_id != null && run.job_id !== job) || !this._jobAvailable(job, run.id)) return null;
      if (run.status === 'running') return this._row(row);
      this.db.prepare("UPDATE monitor_runs SET status='running',job_id=?,started_at=? WHERE id=?").run(job, now, run.id);
      this.db.prepare("UPDATE monitors SET last_status='running',last_job_id=?,updated_at=? WHERE id=? AND active_run_id=?").run(job, now, monitorId, run.id);
      return this.get(monitorId);
    });
  }
  finish(id, options = {}) {
    const monitorId = validId(id);
    exactObject(options, new Set(['status', 'error', 'summary', 'jobId', 'runId']));
    if (!TERMINAL.has(options.status)) invalid('finish status must be terminal.');
    const job = options.jobId === undefined ? undefined : validJobId(options.jobId);
    const error = options.error == null ? null : sanitizeError(options.error);
    const summary = summaryText(options.summary); const now = this._now();
    return this._transaction(() => {
      const row = this._raw(monitorId); const run = this._active(row, options.runId);
      // An unbound claim can only be released by its claimant (enqueue failure).
      // A bound queue job always needs its matching id, including cancellation.
      if (!run || (job !== undefined ? run.job_id !== job : run.job_id != null || options.runId === undefined)) return null;
      const next = row.enabled ? now + Number(row.interval_hours) * HOUR_MS : null;
      this.db.prepare('UPDATE monitor_runs SET status=?,finished_at=?,error=?,summary=? WHERE id=?').run(options.status, now, error, summary, run.id);
      this.db.prepare(`UPDATE monitors SET last_run_at=?,last_status=?,last_error=?,next_run_at=?,active_run_id=NULL,updated_at=?
        WHERE id=? AND active_run_id=?`).run(now, options.status, error, next, now, monitorId, run.id);
      return this.get(monitorId);
    });
  }
  runs(id, options = {}) {
    const monitorId = validId(id); exactObject(options, new Set(['limit']));
    const limit = validLimit(options.limit ?? 50, 1000);
    return this.db.prepare('SELECT * FROM monitor_runs WHERE monitor_id=? ORDER BY id DESC LIMIT ?').all(monitorId, limit).map(row => ({
      id: Number(row.id), monitorId: Number(row.monitor_id), jobId: row.job_id, status: row.status,
      queuedAt: iso(row.queued_at), startedAt: iso(row.started_at), finishedAt: iso(row.finished_at),
      error: row.error, summary: row.summary == null ? null : JSON.parse(row.summary), config: JSON.parse(row.config)
    }));
  }
  recoverInterrupted() {
    const now = this._now();
    return this._transaction(() => {
      const runs = this.db.prepare("SELECT * FROM monitor_runs WHERE status IN ('queued','running') ORDER BY id").all();
      for (const run of runs) {
        this.db.prepare("UPDATE monitor_runs SET status='interrupted',finished_at=?,error=? WHERE id=?").run(now, RESTART_ERROR, run.id);
        const row = this._raw(run.monitor_id);
        if (!row || Number(row.active_run_id) !== Number(run.id)) continue;
        const next = row.enabled ? now + Number(row.interval_hours) * HOUR_MS : null;
        this.db.prepare(`UPDATE monitors SET last_status='interrupted',last_error=?,last_run_at=?,next_run_at=?,active_run_id=NULL,updated_at=?
          WHERE id=? AND active_run_id=?`).run(RESTART_ERROR, now, next, now, row.id, run.id);
      }
      return runs.length;
    });
  }
}

/** In-process scheduler. Only enqueue() can start collection; stop() clears it. */
export class MonitorScheduler {
  constructor({ store, enqueue, paused = false, offline = false, intervalMs = 60000, now,
    limit = 1, setIntervalFn = globalThis.setInterval, clearIntervalFn = globalThis.clearInterval } = {}) {
    if (!store || typeof store.claimDue !== 'function' || typeof store.finish !== 'function') invalid('MonitorScheduler requires a MonitorStore.', 'INVALID_SCHEDULER');
    if (typeof enqueue !== 'function') invalid('MonitorScheduler requires an enqueue function.', 'INVALID_SCHEDULER');
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 1) invalid('intervalMs must be a positive integer.');
    for (const value of [paused, offline]) if (typeof value !== 'boolean' && typeof value !== 'function') invalid('paused and offline must be booleans or functions.');
    if (typeof setIntervalFn !== 'function' || typeof clearIntervalFn !== 'function') invalid('Timer hooks must be functions.');
    this.store = store; this.enqueue = enqueue; this.paused = paused; this.offline = offline;
    this.intervalMs = intervalMs; this.now = now ?? store.now ?? (() => Date.now()); this.limit = validLimit(limit, 20);
    if (typeof this.now !== 'function') invalid('now must be a function.');
    this.setIntervalFn = setIntervalFn; this.clearIntervalFn = clearIntervalFn;
    this.timer = null; this.started = false; this.stopped = false; this.ticking = null;
    this.lastTickAt = null; this.lastError = null;
  }
  _flag(value) { return typeof value === 'function' ? Boolean(value()) : value; }
  _reason() { return this.stopped ? 'stopped' : this._flag(this.offline) ? 'offline' : this._flag(this.paused) ? 'paused' : null; }
  start() {
    if (this.started) return this.status();
    this.stopped = false;
    this.timer = this.setIntervalFn(() => { void this.tick().catch(() => {}); }, this.intervalMs);
    this.timer?.unref?.(); this.started = true;
    return this.status();
  }
  stop() {
    if (this.timer !== null) this.clearIntervalFn(this.timer);
    this.timer = null; this.started = false; this.stopped = true;
    return this.status();
  }
  tick() {
    if (this.ticking) return this.ticking;
    const task = Promise.resolve().then(() => this._tick());
    this.ticking = task;
    const clear = () => { if (this.ticking === task) this.ticking = null; };
    task.then(clear, clear);
    return task;
  }
  async _tick() {
    let enqueued = 0; let failed = 0;
    try {
      const reason = this._reason();
      if (reason) return { enqueued, failed, skipped: true, reason };
      this.lastTickAt = iso(millis(this.now())); this.lastError = null;
      for (let count = 0; count < this.limit; count += 1) {
        if (this._reason()) break;
        // Claim one at a time so stop/pause while enqueue awaits never creates
        // queued history for later monitors that were not actually submitted.
        const [monitor] = this.store.claimDue({ limit: 1 });
        if (!monitor) break;
        const runId = monitor.runId;
        try {
          const copy = structuredClone(monitor);
          if (runId !== undefined) withRunId(copy, runId);
          const result = this.enqueue(copy);
          // Synchronous JobQueue.submit can be bound before its drain microtask.
          const job = result && typeof result.then === 'function' ? await result : result;
          validJobId(job?.id);
          const bound = this.store.markQueued(monitor.id, job.id, { runId });
          if (!bound && ACTIVE.has(this.store.get(monitor.id)?.lastStatus)) invalid('Queue job could not be bound to its claimed monitor.', 'INVALID_MONITOR_JOB');
          enqueued += 1;
        } catch (error) {
          failed += 1;
          this.store.finish(monitor.id, { status: 'failed', error, runId, summary: { stage: 'enqueue' } });
        }
      }
      return { enqueued, failed, skipped: false };
    } catch (error) {
      this.lastError = sanitizeError(error); throw error;
    }
  }
  status() {
    return { started: this.started, paused: this._flag(this.paused), offline: this._flag(this.offline),
      intervalMs: this.intervalMs, ticking: Boolean(this.ticking), lastTickAt: this.lastTickAt, lastError: this.lastError };
  }
}
