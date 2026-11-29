import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store.js';
import { ResearchError } from '../src/config.js';
import { parseSearchPlacements, RankEvidenceStore } from '../src/rank-evidence.js';

const A = 'B0RANK0001'; const B = 'B0RANK0002'; const C = 'B0RANK0003';
const origin = Date.now() - 10 * 86400000;
const at = minutes => new Date(origin + minutes * 60000).toISOString();
const url = 'https://www.amazon.com/s?k=synthetic+coffee';
const context = (extra = {}) => ({ site: 'US', keyword: 'synthetic coffee', observedAt: at(0), url, ...extra });
const card = (asin, { attributes = '', title = 'Synthetic item', children = '', className = 's-result-item', component = 's-search-result' } = {}) => `<div class="${className}" ${component ? `data-component-type="${component}"` : ''} data-asin="${asin}" ${attributes}><h2><a href="/dp/${asin}">${title}</a></h2>${children}</div>`;
const html = (...cards) => `<!doctype html><html><head><title>Synthetic Search</title></head><body><main id="search">${cards.join('')}</main></body></html>`;
const placement = (asin = A, extra = {}) => ({ asin, channel: 'organic', position: 1, organicRank: 1, sponsoredRank: null, ...extra });
const snapshot = (extra = {}) => ({ ...context(), placements: [placement()], scannedCount: 1, ...extra });
function imported(extra = {}) {
  const observedAt = extra.observedAt || at(0);
  return { site: 'US', asin: A, keyword: 'synthetic coffee', observedAt, source: { kind: 'import', label: 'Synthetic supplied evidence', url: null, observedAt, timeBasis: 'user_supplied_observation' }, ...extra };
}
function open(t) {
  const store = new Store(); const evidence = new RankEvidenceStore(store.db);
  t.after(() => store.close()); return { store, evidence };
}
const code = expected => error => error instanceof ResearchError && error.code === expected;

test('first-page parser keeps the same ASIN in sponsored and organic positions without title-word guessing', () => {
  const parsed = parseSearchPlacements(html(
    card(A, { attributes: 'data-sponsored="true"', children: '<span class="puis-sponsored-label-text">Sponsored</span>' }),
    card(A, { title: 'Sponsored is a word in this product title' }),
    card(B, { attributes: 'data-sponsored="false"' })
  ), context());
  assert.deepEqual(parsed.placements, [
    { asin: A, channel: 'sponsored', position: 1, organicRank: null, sponsoredRank: 1 },
    { asin: A, channel: 'organic', position: 2, organicRank: 1, sponsoredRank: null },
    { asin: B, channel: 'organic', position: 3, organicRank: 2, sponsoredRank: null }
  ]);
  assert.equal(parsed.scannedCount, 3); assert.equal(parsed.page, 1);
  assert.equal(parsed.scope, 'first_page_search_sample'); assert.match(parsed.scopeNote, /not fixed marketplace-wide/);
  assert.equal(parsed.source.kind, 'public_page'); assert.equal(parsed.source.observedAt, at(0));
});

test('structural sponsored parent and label markers apply locally; siblings and generic titles stay independent', () => {
  const parsed = parseSearchPlacements(html(
    `<section data-component-type="sp-sponsored-result">${card(A)}</section>`,
    card(B, { children: '<span class="s-sponsored-label-text">Gesponsert</span>' }),
    card(C, { component: '', title: 'Sponsored coffee without a channel marker' }),
    card(A)
  ), context());
  assert.deepEqual(parsed.placements.map(p => p.channel), ['sponsored', 'sponsored', 'unknown', 'organic']);
  assert.equal(parsed.placements[1].sponsoredRank, 2); assert.equal(parsed.placements[3].organicRank, 1);
  assert.equal(parsed.placements[2].organicRank, null); assert.equal(parsed.placements[2].sponsoredRank, null);
});

test('nested wrappers do not duplicate a placement while separate same-ASIN cards remain separate', () => {
  const nested = `<div class="s-result-item" data-component-type="s-search-result" data-asin="${A}">${card(A)}</div>`;
  const parsed = parseSearchPlacements(html(nested, card(A), `<div hidden>${card(B)}</div>`), context());
  assert.equal(parsed.scannedCount, 2); assert.deepEqual(parsed.placements.map(p => p.asin), [A, A]);
});

test('CAPTCHA, login and denied pages are explicit collection errors even if they contain apparent product cards', () => {
  for (const [blocked, expected] of [
    ['<form action="/errors/validateCaptcha"><input id="captchacharacters"></form>', 'CAPTCHA'],
    ['<form name="signIn"><input id="ap_email"></form>', 'SIGN_IN'],
    ['<html><title>Access Denied</title><body>Request blocked</body></html>', 'ACCESS_DENIED']
  ]) assert.throws(() => parseSearchPlacements(blocked + card(A), context()), code(expected));
});

test('link identity and sponsored carousel structure recover placements without guessing from title attributes', () => {
  const page = html(
    `<div data-component-type="s-search-result"><h2><a href="/dp/${A}">Synthetic recovered identity</a></h2></div>`,
    `<section data-component-type="sp-sponsored-products"><article data-asin="${B}"><a href="/dp/${B}"><img alt="Synthetic carousel product"></a></article></section>`,
    card(C, { children: '<span aria-label="Sponsored">Ad information</span>' }),
    card(A, { title: '<span aria-label="Sponsored">A product title</span>' })
  );
  const parsed = parseSearchPlacements(page, context());
  assert.deepEqual(parsed.placements.map(p => [p.asin, p.channel]), [[A, 'organic'], [B, 'sponsored'], [C, 'sponsored'], [A, 'organic']]);
});

test('empty, unrelated, malformed and later-page HTML cannot establish not-found evidence', () => {
  for (const page of ['<title>No results</title><p>No results for this query</p>', '<div data-asin="B0RANK0001"><h2>Unrelated recommendation</h2></div>', '<script type="application/ld+json">{"@type":"Product","sku":"B0RANK0001"}</script>'])
    assert.throws(() => parseSearchPlacements(page, context()), code('PARSER_EMPTY'));
  assert.throws(() => parseSearchPlacements(html(card('malformed')), context()), code('PARSER_INVALID'));
  assert.throws(() => parseSearchPlacements(html('<div class="s-result-item" data-asin="B0RANK0001"></div>'), context()), code('PARSER_INVALID'));
  assert.throws(() => parseSearchPlacements(html(card(A)), context({ page: 2 })), code('INVALID_PAGE'));
  assert.throws(() => parseSearchPlacements(html(card(A)), context({ url: `${url}&page=2` })), code('INVALID_PAGE'));
  assert.throws(() => parseSearchPlacements(html(card(A)), context({ url: `${url}&page=1&page=2` })), code('INVALID_PAGE'));
  assert.throws(() => parseSearchPlacements(html(card(A), '<div data-component-type="s-search-result"><h2>A product with missing identity</h2></div>'), context()), code('PARSER_INVALID'));
  assert.throws(() => parseSearchPlacements(html(card(A), '<span class="s-pagination-selected">2</span>'), context()), code('INVALID_PAGE'));
  assert.throws(() => parseSearchPlacements(html(card(A)), context({ url: 'https://www.amazon.de/s?k=coffee' })), code('INVALID_SEARCH_URL'));
});

test('one search snapshot records both channels and explicit checked-ASIN sample misses', t => {
  const { evidence } = open(t);
  const parsed = parseSearchPlacements(html(card(A, { attributes: 'data-sponsored="true"' }), card(A), card(B)), context());
  assert.deepEqual(evidence.recordSearch({ ...parsed, checkedAsins: [A, C] }), { snapshots: 1, placements: 3, observations: 3, notFound: 1, duplicates: 0 });
  const row = evidence.keywordRows({ asin: A }).rows[0];
  assert.equal(row.organicRank, 1); assert.equal(row.sponsoredRank, 1); assert.equal(row.presence, 'observed');
  assert.equal(row.observations, 1); assert.equal(row.placements.length, 2);
  const missing = evidence.keywordRows({ asin: C }).rows[0];
  assert.equal(missing.presence, 'not_found_in_sample'); assert.equal(missing.organicRank, null); assert.equal(missing.sponsoredRank, null);
  assert.equal(missing.firstSeenAt, null); assert.equal(missing.lastSeenAt, null); assert.equal(missing.lastCheckedAt, at(0));
  assert.match(missing.scopeNote, /not unindexed/);
  assert.deepEqual(evidence.coverage({ asin: A }).counts, { keywords: 1, observations: 1, searchSnapshots: 1, checks: 1, observed: 1, notFoundInSample: 0, imported: 0, placements: 2 });
});

test('identical cached searches are idempotent; later checks against that snapshot add no duplicate placements', t => {
  const { evidence } = open(t);
  evidence.recordSearch(snapshot({ checkedAsins: [B] }));
  assert.deepEqual(evidence.recordSearch(snapshot({ checkedAsins: [B, B] })), { snapshots: 0, placements: 0, observations: 0, notFound: 0, duplicates: 1 });
  assert.deepEqual(evidence.recordSearch(snapshot({ checkedAsins: [C] })), { snapshots: 0, placements: 0, observations: 1, notFound: 1, duplicates: 1 });
  assert.equal(evidence.rankHistory({ asin: A, keyword: 'synthetic coffee' }).length, 1);
  evidence.recordSearch(snapshot({ observedAt: at(1) }));
  assert.equal(evidence.rankHistory({ asin: A, keyword: 'synthetic coffee' }).length, 2);
  assert.equal(evidence.coverage({ asin: A }).counts.placements, 2);
});

test('latest sample miss clears both old ranks and keeps null history discontinuities rather than zero', t => {
  const { evidence } = open(t);
  evidence.recordSearch(snapshot());
  evidence.recordSearch(snapshot({ observedAt: at(2), placements: [placement(B)], checkedAsins: [A] }));
  // A late write of older evidence must not become current by insertion order.
  evidence.recordSearch(snapshot({ observedAt: at(1), placements: [placement(A)] }));
  const row = evidence.keywordRows({ asin: A }).rows[0];
  assert.equal(row.presence, 'not_found_in_sample'); assert.equal(row.organicRank, null); assert.equal(row.sponsoredRank, null);
  assert.equal(row.firstSeenAt, at(0)); assert.equal(row.lastSeenAt, at(1)); assert.equal(row.lastCheckedAt, at(2));
  assert.equal(row.observations, 3);
  const history = evidence.rankHistory({ asin: A, keyword: 'SYNTHETIC coffee' });
  assert.deepEqual(history.map(row => [row.observedAt, row.organicRank, row.sponsoredRank, row.presence]), [
    [at(0), 1, null, 'observed'], [at(1), 1, null, 'observed'], [at(2), null, null, 'not_found_in_sample']
  ]);
});

test('search storage is atomic when a SQLite insert fails after snapshot and placements were written', t => {
  const { store, evidence } = open(t);
  store.db.exec(`CREATE TRIGGER fail_synthetic_evidence BEFORE INSERT ON rank_evidence WHEN NEW.asin='${B}' BEGIN SELECT RAISE(ABORT,'synthetic insert failure'); END;`);
  assert.throws(() => evidence.recordSearch(snapshot({ checkedAsins: [B] })), /synthetic insert failure/);
  for (const table of ['rank_search_snapshots', 'rank_search_placements', 'rank_evidence'])
    assert.equal(store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0);
});

test('import associates only explicit ASINs and preserves supplied ranks, metric units and provenance', t => {
  const { evidence } = open(t);
  assert.deepEqual(evidence.recordImport([
    imported({ organicRank: 19, sponsoredRank: 3, searchVolume: 250, cpc: 0.72, cpcCurrency: 'EUR', searchVolumePeriod: '2026-01', cpcPeriod: '2026-Q1' }),
    { kind: 'keyword', record: imported({ asin: B, keyword: 'second phrase' }) },
    { keyword: 'unassociated candidate', site: 'US', observedAt: at(0) },
    { kind: 'product', record: { asin: C } }
  ]), { imported: 2, duplicates: 0, skipped: 2 });
  const row = evidence.keywordRows({ asin: A }).rows[0];
  assert.equal(row.organicRank, 19); assert.equal(row.sponsoredRank, 3); assert.equal(row.presence, 'imported');
  assert.equal(row.searchVolume, 250); assert.equal(row.cpc, 0.72); assert.equal(row.cpcCurrency, 'EUR');
  assert.equal(row.searchVolumePeriod, '2026-01'); assert.equal(row.cpcPeriod, '2026-Q1');
  assert.equal(row.source.label, 'Synthetic supplied evidence'); assert.equal(row.metricSource.kind, 'import');
  assert.equal(row.lastCheckedAt, null);
  const unknown = evidence.keywordRows({ asin: B }).rows[0];
  for (const field of ['organicRank', 'sponsoredRank', 'searchVolume', 'cpc', 'cpcCurrency', 'searchVolumePeriod', 'cpcPeriod', 'metricSource']) assert.equal(unknown[field], null);
  assert.equal(evidence.keywordRows({ asin: C }).total, 0);
});

test('undated content reimports preserve the original import time; explicitly dated observations remain distinct', t => {
  const { evidence } = open(t);
  const make = minute => imported({ observedAt: at(minute), organicRank: 7, cpc: 0.9, source: { kind: 'import', label: 'Same file', inputFile: 'rank.csv', row: 1, observedAt: at(minute), timeBasis: 'import_time' } });
  assert.deepEqual(evidence.recordImport([make(0)]), { imported: 1, duplicates: 0, skipped: 0 });
  assert.deepEqual(evidence.recordImport([make(10)]), { imported: 0, duplicates: 1, skipped: 0 });
  const history = evidence.rankHistory({ asin: A, keyword: 'synthetic coffee' });
  assert.equal(history.length, 1); assert.equal(history[0].observedAt, at(0)); assert.equal(history[0].source.observedAt, at(0));
  evidence.recordImport([imported({ observedAt: at(20), organicRank: 7, cpc: 0.9 })]);
  assert.equal(evidence.rankHistory({ asin: A, keyword: 'synthetic coffee' }).length, 2);
});

test('metric-only and import-time rows cannot erase a public miss; metric provenance stays separate', t => {
  const { evidence } = open(t);
  evidence.recordSearch(snapshot());
  evidence.recordSearch(snapshot({ observedAt: at(2), placements: [placement(B)], checkedAsins: [A] }));
  evidence.recordImport([imported({ observedAt: at(3), searchVolume: 100, cpc: 1.5, cpcCurrency: 'EUR', searchVolumePeriod: 'supplied window' })]);
  evidence.recordImport([imported({ observedAt: at(4), organicRank: 9, source: { kind: 'import', observedAt: at(4), timeBasis: 'import_time', label: 'Undated rank claim' } })]);
  const row = evidence.keywordRows({ asin: A }).rows[0];
  assert.equal(row.presence, 'not_found_in_sample'); assert.equal(row.organicRank, null);
  assert.equal(row.source.kind, 'public_page'); assert.equal(row.source.observedAt, at(2));
  assert.equal(row.cpc, 1.5); assert.equal(row.cpcCurrency, 'EUR'); assert.equal(row.metricSource.kind, 'import');
  assert.equal(row.metricSource.observedAt, at(3));
  assert.equal(row.lastCheckedAt, at(2));
  // An actually dated supplied rank is distinct, newer evidence, with its own source.
  evidence.recordImport([imported({ observedAt: at(5), organicRank: 8 })]);
  assert.equal(evidence.keywordRows({ asin: A }).rows[0].presence, 'imported');
  assert.equal(evidence.keywordRows({ asin: A }).rows[0].organicRank, 8);
});

test('unspecified import time basis cannot replace a public check and malformed source objects fail cleanly', t => {
  const { evidence } = open(t);
  evidence.recordSearch(snapshot({ placements: [placement(B)], checkedAsins: [A] }));
  evidence.recordImport([imported({ observedAt: at(1), organicRank: 4, source: { kind: 'import', label: 'Time basis unspecified' } })]);
  assert.equal(evidence.keywordRows({ asin: A }).rows[0].presence, 'not_found_in_sample');
  assert.equal(evidence.rankHistory({ asin: A, keyword: 'synthetic coffee' })[1].timeBasis, 'import_time');
  assert.throws(() => evidence.recordImport([imported({ source: new Date() })]), code('INVALID_EVIDENCE'));
  const cycle = { kind: 'import' }; cycle.self = cycle;
  assert.throws(() => evidence.recordImport([imported({ source: cycle })]), code('INVALID_EVIDENCE'));
  let deep = { label: 'Deep source' };
  for (let level = 0; level < 14; level++) deep = { nested: deep };
  assert.throws(() => evidence.recordImport([imported({ source: deep })]), code('EVIDENCE_TOO_LARGE'));
});

test('metrics select one supplied record and never splice unrelated CPC currency or periods', t => {
  const { evidence } = open(t);
  evidence.recordImport([imported({ cpc: 1.2, cpcCurrency: 'EUR', cpcPeriod: '2025 annual', searchVolume: 200 })]);
  evidence.recordImport([imported({ observedAt: at(1), searchVolume: 300, searchVolumePeriod: 'weekly' })]);
  const row = evidence.keywordRows({ asin: A }).rows[0];
  assert.equal(row.searchVolume, 300); assert.equal(row.searchVolumePeriod, 'weekly');
  assert.equal(row.cpc, null); assert.equal(row.cpcCurrency, null); assert.equal(row.cpcPeriod, null);
  assert.equal(row.metricSource.observedAt, at(1));
});

test('site, ASIN and keyword isolation applies to latest rows, history and coverage', t => {
  const { evidence } = open(t);
  evidence.recordSearch(snapshot());
  evidence.recordSearch(snapshot({ site: 'DE', url: 'https://www.amazon.de/s?k=synthetic+coffee', observedAt: at(1), placements: [placement(B)], checkedAsins: [A] }));
  evidence.recordImport([imported({ asin: B, organicRank: 3 }), imported({ keyword: 'other phrase', organicRank: 5 })]);
  assert.equal(evidence.keywordRows({ asin: A, site: 'US' }).total, 2);
  assert.equal(evidence.keywordRows({ asin: A, site: 'DE' }).rows[0].presence, 'not_found_in_sample');
  assert.equal(evidence.keywordRows({ asin: B, site: 'US' }).rows[0].organicRank, 3);
  assert.equal(evidence.rankHistory({ asin: A, site: 'US', keyword: 'synthetic coffee' }).length, 1);
  assert.equal(evidence.coverage({ asin: A, site: 'DE' }).counts.observed, 0);
  assert.equal(evidence.coverage({ asin: C, site: 'US' }).first, null);
});

test('days and limits bound returned data, while totals and summary cover matching keywords', t => {
  const { evidence } = open(t);
  const old = new Date(Date.now() - 40 * 86400000).toISOString();
  evidence.recordImport([imported({ observedAt: old, keyword: 'old only', organicRank: 2 }), imported({ keyword: 'fresh one' }), imported({ keyword: 'fresh two' })]);
  const limited = evidence.keywordRows({ asin: A, limit: 1 });
  assert.equal(limited.rows.length, 1); assert.equal(limited.total, 2); assert.equal(limited.summary.keywords, 2); assert.equal(limited.summary.imported, 2);
  assert.equal(evidence.keywordRows({ asin: A, days: 60 }).total, 3);
  assert.equal(evidence.rankHistory({ asin: A, keyword: 'old only' }).length, 0);
  assert.equal(evidence.rankHistory({ asin: A, keyword: 'old only', days: 60 }).length, 1);
  evidence.recordSearch(snapshot({ observedAt: at(5) })); evidence.recordSearch(snapshot({ observedAt: at(6) })); evidence.recordSearch(snapshot({ observedAt: at(7) }));
  assert.deepEqual(evidence.rankHistory({ asin: A, keyword: 'synthetic coffee', limit: 2 }).map(row => row.observedAt), [at(6), at(7)]);
});

test('SQL metacharacters, literal LIKE wildcards and XSS-shaped keywords stay inert local evidence', t => {
  const { store, evidence } = open(t);
  const dangerous = `<img src=x onerror=alert(1)> '); DROP TABLE observations;-- 100%_proof!`;
  evidence.recordImport([imported({ keyword: dangerous }), imported({ keyword: '100percentXproof' })]);
  const result = evidence.keywordRows({ asin: A, query: '100%_proof!' });
  assert.equal(result.total, 1); assert.equal(result.rows[0].keyword, dangerous);
  assert.equal(evidence.keywordRows({ asin: A, query: "' OR 1=1 --" }).total, 0);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='observations'").get().n, 1);
  assert.equal(evidence.rankHistory({ asin: A, keyword: dangerous }).length, 1);
  assert.throws(() => evidence.recordImport([imported({ source: { kind: 'import', url: 'javascript:alert(1)' } })]), code('INVALID_URL'));
});

test('future, impossible and timezone-free times are rejected before any import writes', t => {
  const { evidence } = open(t);
  const future = new Date(Date.now() + 6 * 60000).toISOString();
  assert.throws(() => evidence.recordSearch(snapshot({ observedAt: future })), code('FUTURE_OBSERVATION'));
  assert.throws(() => parseSearchPlacements(html(card(A)), context({ observedAt: future })), code('FUTURE_OBSERVATION'));
  assert.throws(() => evidence.recordImport([imported(), imported({ observedAt: future })]), code('FUTURE_OBSERVATION'));
  for (const observedAt of ['2026-02-30T12:00:00Z', '2026-01-01T12:00:00', 'not a time'])
    assert.throws(() => evidence.recordImport([imported({ observedAt })]), code('INVALID_OBSERVATION_TIME'));
  assert.equal(evidence.coverage({ asin: A }).counts.observations, 0);
  const offset = at(0).replace('Z', '+00:00');
  evidence.recordImport([imported({ observedAt: offset })]);
  assert.equal(evidence.rankHistory({ asin: A, keyword: 'synthetic coffee' })[0].observedAt, at(0));
});

test('input caps and malformed channel ranks cannot create incomplete absence evidence', t => {
  const { evidence } = open(t);
  assert.throws(() => evidence.recordSearch(snapshot({ placements: [], scannedCount: 0 })), code('PARSER_EMPTY'));
  assert.throws(() => evidence.recordSearch(snapshot({ scannedCount: 2 })), code('INVALID_EVIDENCE'));
  assert.throws(() => evidence.recordSearch(snapshot({ placements: [placement(A, { organicRank: 0 })] })), code('INVALID_EVIDENCE'));
  assert.throws(() => evidence.recordSearch(snapshot({ placements: [placement(A, { channel: 'unknown' })] })), code('INVALID_EVIDENCE'));
  assert.throws(() => evidence.recordSearch(snapshot({ checkedAsins: Array(501).fill(B) })), code('INVALID_EVIDENCE'));
  assert.throws(() => evidence.recordImport(Array(10001).fill(imported())), code('EVIDENCE_TOO_LARGE'));
  assert.throws(() => evidence.recordImport([imported({ organicRank: 0 })]), code('INVALID_EVIDENCE'));
  assert.throws(() => evidence.recordImport([imported({ cpc: -1 })]), code('INVALID_EVIDENCE'));
  assert.throws(() => evidence.recordImport([imported({ searchVolume: 1.5 })]), code('INVALID_EVIDENCE'));
  assert.throws(() => evidence.recordImport([imported({ source: { kind: 'import', label: 'x'.repeat(16385) } })]), code('EVIDENCE_TOO_LARGE'));
  for (const invalid of [{ limit: 501 }, { days: 0 }, { days: 3651 }, { limit: 1.2 }]) assert.throws(() => evidence.keywordRows({ asin: A, ...invalid }), code('INVALID_EVIDENCE'));
  assert.equal(evidence.coverage({ asin: A }).counts.observations, 0);
});

test('additive construction preserves old 0.2 observations and cache byte-for-byte, including reopen', t => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  db.exec(`CREATE TABLE observations(id INTEGER PRIMARY KEY,kind TEXT,site TEXT,entity TEXT,observed_at TEXT,digest TEXT,payload TEXT);
    CREATE TABLE http_cache(url TEXT PRIMARY KEY,body TEXT,content_type TEXT,fetched_at TEXT,expires_at INTEGER);`);
  const payload = JSON.stringify({ asin: A, title: 'Old 0.2 item' });
  db.prepare('INSERT INTO observations VALUES(1,?,?,?,?,?,?)').run('product', 'US', A, at(0), 'old-digest', payload);
  db.prepare('INSERT INTO http_cache VALUES(?,?,?,?,?)').run(url, '<p>Old cached page</p>', 'text/html', at(0), 1234);
  const before = { observations: db.prepare('SELECT * FROM observations').all(), cache: db.prepare('SELECT * FROM http_cache').all() };
  const evidence = new RankEvidenceStore(db); evidence.recordSearch(snapshot());
  const reopened = new RankEvidenceStore(db);
  assert.equal(reopened.keywordRows({ asin: A }).rows.length, 1);
  assert.deepEqual(db.prepare('SELECT * FROM observations').all(), before.observations);
  assert.deepEqual(db.prepare('SELECT * FROM http_cache').all(), before.cache);
  assert.equal(db.prepare('PRAGMA table_info(http_cache)').all().some(column => column.name === 'final_url'), false);
});

test('savepoints compose with an existing transaction without committing the caller transaction', t => {
  const { store, evidence } = open(t);
  store.db.exec('BEGIN'); evidence.recordSearch(snapshot());
  assert.equal(evidence.coverage({ asin: A }).counts.observations, 1);
  store.db.exec('ROLLBACK');
  assert.equal(evidence.coverage({ asin: A }).counts.observations, 0);
});

test('generic result cards recover linked identity instead of silently recording a checked-ASIN miss', t => {
  const { evidence } = open(t);
  const generic = `<div class="s-result-item"><h2><a href="/dp/${B}">Visible generic product</a></h2></div>`;
  const parsed = parseSearchPlacements(html(card(A), generic, '<div class="s-result-item">Search widget</div>'), context());
  assert.deepEqual(parsed.placements.map(row => [row.asin, row.channel]), [[A, 'organic'], [B, 'unknown']]);
  evidence.recordSearch({ ...parsed, checkedAsins: [B] });
  const row = evidence.keywordRows({ asin: B }).rows[0];
  assert.equal(row.presence, 'observed'); assert.equal(row.organicRank, null); assert.equal(row.sponsoredRank, null);
  assert.equal(row.placements[0].position, 2);
  assert.throws(() => parseSearchPlacements(html(card(A), '<div class="s-result-item"><h2>Unrecoverable product</h2></div>'), context()), code('PARSER_INVALID'));
});

test('metric chronology follows its own observation date and keeps the selected metric record intact', t => {
  const { evidence } = open(t);
  evidence.recordImport([
    imported({ observedAt: at(1), organicRank: 4, searchVolume: 200, cpc: 1.2, cpcCurrency: 'EUR', searchVolumePeriod: 'fresh volume period', cpcPeriod: 'fresh CPC period', metricSource: { observedAt: at(3), label: 'Fresher metrics', timeBasis: 'user_supplied_observation' } }),
    imported({ observedAt: at(4), organicRank: 2, searchVolume: 100, cpc: 2.4, cpcCurrency: 'USD', searchVolumePeriod: 'stale volume period', cpcPeriod: 'stale CPC period', metricSource: { observedAt: at(2), label: 'Older metrics', timeBasis: 'user_supplied_observation' } })
  ]);
  const row = evidence.keywordRows({ asin: A }).rows[0];
  assert.equal(row.organicRank, 2); assert.equal(row.source.observedAt, at(4));
  assert.equal(row.searchVolume, 200); assert.equal(row.searchVolumePeriod, 'fresh volume period');
  assert.equal(row.cpc, 1.2); assert.equal(row.cpcCurrency, 'EUR'); assert.equal(row.cpcPeriod, 'fresh CPC period');
  assert.equal(row.metricSource.observedAt, at(3)); assert.equal(row.metricSource.label, 'Fresher metrics');
  evidence.recordImport([imported({ observedAt: at(5), searchVolume: 300, metricSource: { observedAt: at(3), label: 'Same metric date, later record' } })]);
  const tied = evidence.keywordRows({ asin: A }).rows[0];
  assert.equal(tied.searchVolume, 300); assert.equal(tied.cpc, null); assert.equal(tied.cpcCurrency, null);
  assert.equal(tied.metricSource.label, 'Same metric date, later record');
});

test('all-time queries include evidence older than the numeric 3650-day maximum', t => {
  const { evidence } = open(t);
  const old = new Date(Date.now() - 4000 * 86400000).toISOString();
  evidence.recordImport([imported({ observedAt: old, organicRank: 2 })]);
  assert.equal(evidence.keywordRows({ asin: A, days: 3650 }).total, 0);
  const all = evidence.keywordRows({ asin: A, days: 'all' });
  assert.equal(all.total, 1); assert.equal(all.summary.days, 'all'); assert.equal(all.summary.organicKeywords, 1);
  assert.equal(all.rows[0].observedAt, old); assert.equal(all.summary.observations, 1);
  assert.equal(evidence.rankHistory({ asin: A, keyword: 'synthetic coffee', days: 3650 }).length, 0);
  assert.equal(evidence.rankHistory({ asin: A, keyword: 'synthetic coffee', days: 'all' })[0].observedAt, old);
  for (const days of ['ALL', 'all ', '3650']) assert.throws(() => evidence.keywordRows({ asin: A, days }), code('INVALID_EVIDENCE'));
});

test('channel summary counts cover more than 500 matching keywords and use each latest rank state', t => {
  const { evidence } = open(t);
  evidence.recordImport(Array.from({ length: 502 }, (_, index) => imported({ keyword: `batch ${index}`, organicRank: index % 2 === 0 ? index + 1 : null, sponsoredRank: index % 3 === 0 ? index + 1 : null })));
  for (let index = 0; index < 10; index++) evidence.recordSearch(snapshot({ keyword: `batch ${index}`, observedAt: at(1), placements: [placement(B)], checkedAsins: [A] }));
  const result = evidence.keywordRows({ asin: A });
  assert.equal(result.rows.length, 500); assert.equal(result.total, 502); assert.equal(result.summary.keywords, 502);
  assert.equal(result.summary.organicKeywords, 246); assert.equal(result.summary.sponsoredKeywords, 164);
  assert.equal(result.summary.notFoundInSample, 10);
  const filtered = evidence.keywordRows({ asin: A, query: 'batch 0', limit: 1 });
  assert.equal(filtered.total, 1); assert.equal(filtered.summary.organicKeywords, 0); assert.equal(filtered.summary.sponsoredKeywords, 0);
  const empty = evidence.keywordRows({ asin: C }).summary;
  assert.equal(empty.organicKeywords, 0); assert.equal(empty.sponsoredKeywords, 0);
});
