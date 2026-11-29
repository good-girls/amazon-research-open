import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { ResearchError } from './config.js';

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, stable(value[k])]));
  return value;
}
export class Store {
  constructor(filename = ':memory:') {
    if (filename !== ':memory:') mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(filename);
    this.transactionNumber = 0;
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS observations (
        id INTEGER PRIMARY KEY, kind TEXT NOT NULL, site TEXT NOT NULL, entity TEXT NOT NULL,
        observed_at TEXT NOT NULL, digest TEXT NOT NULL UNIQUE, payload TEXT NOT NULL,
        stored_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
      CREATE INDEX IF NOT EXISTS observations_lookup ON observations(kind,site,entity,observed_at);
      CREATE TABLE IF NOT EXISTS http_cache (url TEXT PRIMARY KEY, body TEXT NOT NULL, content_type TEXT, fetched_at TEXT NOT NULL, expires_at INTEGER NOT NULL, final_url TEXT);`);
    if (!this.db.prepare("PRAGMA table_info(http_cache)").all().some(column=>column.name==='final_url')) this.db.exec("ALTER TABLE http_cache ADD COLUMN final_url TEXT");
  }
  add(kind, record) {
    if (!['product','review','keyword'].includes(kind)) throw new ResearchError('INVALID_KIND', 'Unsupported record kind.');
    const entity = kind === 'product' ? record.asin : kind === 'review' ? `${record.asin || 'unknown'}:${record.id}` : record.keyword.toLowerCase();
    const payload = JSON.stringify(record);
    let identityRecord=record;
    if (record.source?.kind==='import' && record.source?.timeBasis==='import_time') {
      // Re-reading an unchanged file without an observation timestamp is not a
      // new historical observation. Keep the first import time, dedupe content.
      const {observedAt:ignoredTime,...rest}=record;
      const {observedAt:ignoredSourceTime,...restSource}=record.source;
      identityRecord={...rest,source:restSource};
      if (record.metricSource?.timeBasis==='import_time') {
        const {observedAt:ignoredMetricTime,...metricSource}=record.metricSource;
        identityRecord.metricSource=metricSource;
      }
    }
    const digest = createHash('sha256').update(JSON.stringify(stable({ kind, record:identityRecord }))).digest('hex');
    const result = this.db.prepare('INSERT OR IGNORE INTO observations(kind,site,entity,observed_at,digest,payload) VALUES(?,?,?,?,?,?)')
      .run(kind, record.site, entity, record.observedAt, digest, payload);
    return Number(result.changes);
  }
  transaction(run) {
    const name = `store_${++this.transactionNumber}`;
    this.db.exec(`SAVEPOINT ${name}`);
    try { const result = run(); this.db.exec(`RELEASE ${name}`); return result; }
    catch (error) { this.db.exec(`ROLLBACK TO ${name}`); this.db.exec(`RELEASE ${name}`); throw error; }
  }
  addBatch(records) {
    return this.transaction(() => {
      const counts = { product: 0, review: 0, keyword: 0, duplicates: 0 };
      for (const { kind, record } of records) { const added = this.add(kind, record); counts[kind] += added; counts.duplicates += 1 - added; }
      return counts;
    });
  }
  list(kind, { site, asin, asins, query, limit = 100, latest = true, sourceLabel } = {}) {
    const clauses = ['kind=?']; const params = [kind];
    if (site) { clauses.push('site=?'); params.push(site); }
    if (asin) {
      if (kind === 'product') { clauses.push('entity=?'); params.push(asin); }
      else { clauses.push("json_extract(payload,'$.asin')=?"); params.push(asin); }
    }
    if (asins) {
      if (!asins.length) return [];
      const column=kind==='product'?'entity':"json_extract(payload,'$.asin')";
      clauses.push(`${column} IN (${asins.map(()=>'?').join(',')})`);params.push(...asins);
    }
    if (sourceLabel) { clauses.push("json_extract(payload,'$.source.label')=?"); params.push(sourceLabel); }
    // Latest observations are chosen before keyword filtering so obsolete titles never reappear.
    const sql = latest
      ? `SELECT payload FROM (SELECT payload,observed_at,id,ROW_NUMBER() OVER(PARTITION BY site,entity${kind==='keyword'?",CASE WHEN json_extract(payload,'$.source.kind')='import' THEN 'import' ELSE 'observed' END":''} ORDER BY observed_at DESC,id DESC) AS rn FROM observations WHERE ${clauses.join(' AND ')}) WHERE rn=1 ORDER BY observed_at DESC,id DESC`
      : `SELECT payload FROM observations WHERE ${clauses.join(' AND ')} ORDER BY observed_at ASC,id ASC`;
    const rows = this.db.prepare(sql).all(...params).map(row => JSON.parse(row.payload));
    const terms = query ? query.toLowerCase().split(/\s+/).filter(Boolean) : [];
    return rows.filter(row => {
      const haystack = [row.asin,row.title,row.brand,row.keyword,...(row.bullets || [])].join(' ').toLowerCase();
      return terms.every(term => haystack.includes(term));
    }).slice(latest ? 0 : -limit, latest ? limit : undefined);
  }
  cacheGet(url, now = Date.now()) {
    const row = this.db.prepare('SELECT * FROM http_cache WHERE url=? AND expires_at>?').get(url, now);
    return row ? { body: row.body, contentType: row.content_type, fetchedAt: row.fetched_at, cached: true, url: row.final_url || url } : null;
  }
  cacheSet(url, { body, contentType, fetchedAt, url: finalUrl }, ttl) {
    this.db.prepare('INSERT OR REPLACE INTO http_cache(url,body,content_type,fetched_at,expires_at,final_url) VALUES(?,?,?,?,?,?)')
      .run(url, body, contentType || '', fetchedAt, Date.now() + ttl, finalUrl || url);
    // Keep the cache bounded by age and entry count; observations remain durable.
    this.db.prepare('DELETE FROM http_cache WHERE expires_at < ?').run(Date.now());
    this.db.exec('DELETE FROM http_cache WHERE url IN (SELECT url FROM http_cache ORDER BY fetched_at DESC LIMIT -1 OFFSET 200)');
  }
  stats() {
    const counts = Object.fromEntries(this.db.prepare('SELECT kind,COUNT(*) AS count FROM observations GROUP BY kind').all().map(r => [r.kind, Number(r.count)]));
    return { observations: counts, cacheEntries: Number(this.db.prepare('SELECT COUNT(*) AS n FROM http_cache').get().n) };
  }
  close() { this.db.close(); }
}
