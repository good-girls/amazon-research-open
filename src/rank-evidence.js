import * as cheerio from 'cheerio';
import { createHash } from 'node:crypto';
import { ResearchError, normalizeAsin, normalizeSite, SITES } from './config.js';
import { detectBlocked } from './parsers.js';

const MAX_PLACEMENTS = 500;
const MAX_IMPORT_ROWS = 10000;
const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
const MAX_SOURCE_BYTES = 16384;
const MAX_RANK = 1000000;
const SAMPLE_SCOPE = 'first_page_search_sample';
const SAMPLE_NOTE = 'Positions and channel ranks describe one observed first search page only. They vary with time, location and page layout; they are not fixed marketplace-wide ranks. Not found means not found in this parsed sample, not unindexed or absent from Amazon.';
const LOCAL_NOTE = 'Local ASIN/keyword evidence only, scoped to this marketplace. This is not a complete reverse keyword lookup, traffic share or a sales estimate.';
const IMPORT_NOTE = 'Imported ranks and metrics are user-supplied evidence, not independently verified. Unknown values, currencies and time periods remain null.';
const CARD_SELECTOR = '[data-component-type="s-search-result"], .s-result-item, [data-component-type="sp-sponsored-result"][data-asin], [data-component-type="sp-sponsored-result"] [data-asin], [data-component-type="sp-sponsored-products"] [data-asin], .AdHolder [data-asin]';
let transactionNumber = 0;

function fail(code, message) { throw new ResearchError(code, message); }
function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function text(value, label, max, { optional = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (optional) return null;
    fail('INVALID_EVIDENCE', `${label} is required.`);
  }
  if (typeof value !== 'string' || Array.from(value).length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value))
    fail('INVALID_EVIDENCE', `${label} must be text of at most ${max} characters without control characters.`);
  const result = value.replace(/\s+/gu, ' ').trim();
  if (!result && !optional) fail('INVALID_EVIDENCE', `${label} must not be empty.`);
  return result || null;
}
function keywordValue(value) { return text(value, 'keyword', 300); }
function keywordKey(value) { return value.normalize('NFKC').toLowerCase(); }
function time(value, label = 'observedAt') {
  if (typeof value !== 'string') fail('INVALID_OBSERVATION_TIME', `${label} must be an ISO 8601 timestamp with timezone.`);
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/);
  if (!match) fail('INVALID_OBSERVATION_TIME', `${label} must be an ISO 8601 timestamp with timezone.`);
  const [, y, mo, d, h, mi, s] = match.map(Number);
  const monthDays = [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const timestamp = Date.parse(value);
  if (mo < 1 || mo > 12 || d < 1 || d > monthDays[mo - 1] || h > 23 || mi > 59 || s > 59 || !Number.isFinite(timestamp))
    fail('INVALID_OBSERVATION_TIME', `${label} is not a valid timestamp.`);
  if (timestamp > Date.now() + 5 * 60 * 1000) fail('FUTURE_OBSERVATION', `${label} is more than five minutes in the future; future records cannot become current evidence.`);
  return new Date(timestamp).toISOString();
}
function integer(value, label, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail('INVALID_EVIDENCE', `${label} must be an integer from ${min} to ${max}.`);
  return value;
}
function numberOrNull(value, label, { integer: whole = false, min = 0, max = 1e12 } = {}) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (whole && !Number.isSafeInteger(value)))
    fail('INVALID_EVIDENCE', `Invalid ${label}; use a number${whole ? ' with no fractional part' : ''} from ${min} to ${max}, or null.`);
  return value;
}
function rank(value, label) { return numberOrNull(value, label, { integer: true, min: 1, max: MAX_RANK }); }
function safeUrl(value, { site, search = false } = {}) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 4096) fail('INVALID_URL', 'Evidence URL must be an absolute HTTP(S) URL of at most 4096 characters.');
  let url;
  try { url = new URL(value); } catch { fail('INVALID_URL', 'Evidence URL must be an absolute HTTP(S) URL.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) fail('INVALID_URL', 'Evidence URLs must use HTTP(S) without credentials.');
  if (search) {
    const domain = SITES[site].domain.replace(/^www\./, '');
    if (![domain, `www.${domain}`].includes(url.hostname) || !/^\/s\/?$/.test(url.pathname))
      fail('INVALID_SEARCH_URL', 'A search snapshot URL must identify the selected Amazon marketplace search page.');
    if (url.searchParams.getAll('page').some(value => value !== '1')) fail('INVALID_PAGE', 'Only the first search page can supply rank evidence.');
  }
  return url.href;
}
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (object(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  return value;
}
function digest(value) { return createHash('sha256').update(JSON.stringify(stable(value))).digest('hex'); }
function importedSource(value, observedAt) {
  if (value !== undefined && value !== null && !object(value)) fail('INVALID_EVIDENCE', 'source must be an evidence object.');
  let json;
  try { json = JSON.stringify(value || {}); } catch { fail('INVALID_EVIDENCE', 'source must be serializable JSON.'); }
  if (typeof json !== 'string') fail('INVALID_EVIDENCE', 'source must be a serializable evidence object.');
  if (Buffer.byteLength(json) > MAX_SOURCE_BYTES) fail('EVIDENCE_TOO_LARGE', 'source evidence exceeds 16 KiB.');
  const source = JSON.parse(json);
  if (!object(source)) fail('INVALID_EVIDENCE', 'source must serialize to an evidence object.');
  const checkDepth = (item, depth) => {
    if (depth > 12) fail('EVIDENCE_TOO_LARGE', 'source evidence nesting exceeds 12 levels.');
    if (item && typeof item === 'object') for (const child of Object.values(item)) checkDepth(child, depth + 1);
  };
  checkDepth(source, 0);
  if (source.observedAt != null) time(source.observedAt, 'source.observedAt');
  if (source.url != null) source.url = safeUrl(source.url);
  if (source.kind && source.kind !== 'import') source.suppliedKind ??= source.kind;
  source.kind = 'import';
  source.observedAt = observedAt;
  // A timestamp without an explicit observation-time basis is still only an
  // import timestamp; it must not supersede a completed public search check.
  source.timeBasis = source.timeBasis === 'user_supplied_observation' ? 'user_supplied_observation' : 'import_time';
  return source;
}
function searchSource(url, observedAt) {
  return { kind: 'public_page', url, observedAt, page: 1, scope: SAMPLE_SCOPE, label: 'Observed first-page search sample' };
}
function assertFirstPage(page) {
  if (page !== 1) fail('INVALID_PAGE', 'Only the first search page can supply rank evidence.');
}
function visible($, node) {
  return !$(node).parents().addBack().toArray().some(parent => {
    const item = $(parent);
    return item.attr('hidden') !== undefined || item.attr('aria-hidden') === 'true' || /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)(?:\s*!important)?\s*(?:;|$)/i.test(item.attr('style') || '');
  });
}
function structuralSponsored($, node) {
  const structural = '[data-sponsored="true"], [data-is-sponsored="true"], [data-component-type="sp-sponsored-result"], [data-component-type="sp-sponsored-products"], [data-component-type="s-sponsored-result"], .AdHolder, .s-sponsored-result, .sp-sponsored-result';
  // Ancestor markers matter for sponsored carousels. A sibling ad marker must
  // never turn the entire search result container into an advertising block.
  if ($(node).parents().addBack().is(structural)) return true;
  const labels = '.puis-sponsored-label-text, .s-sponsored-label-text, [data-component-type="sp-sponsored-result"], [data-sponsored="true"], [data-is-sponsored="true"], .puis-sponsored-label-info-icon, .s-sponsored-label-info-icon, [data-cy="sponsored-label"], span[aria-label="Sponsored"], [role="note"][aria-label="Sponsored"]';
  return $(node).find(labels).toArray().some(marker => visible($, marker)
    && !$(marker).parentsUntil(node).toArray().some(parent => $(parent).is(`${CARD_SELECTOR}, h2, [role="heading"]`)));
}

/** Offline first-page parser. A failed/empty parse is a collection failure and
 * cannot be passed to recordSearch as evidence of an ASIN's absence. */
export function parseSearchPlacements(html, { site = 'US', keyword, url, observedAt = new Date().toISOString(), page = 1 } = {}) {
  if (typeof html !== 'string' || Buffer.byteLength(html) > MAX_IMPORT_BYTES) fail('EVIDENCE_TOO_LARGE', 'Search HTML must be text under 10 MiB.');
  const blocked = detectBlocked(html);
  if (blocked) throw new ResearchError(blocked.code, blocked.message, { evidenceRecorded: false });
  assertFirstPage(page);
  site = normalizeSite(site); keyword = keywordValue(keyword); observedAt = time(observedAt);
  url = safeUrl(url, { site, search: true });
  const $ = cheerio.load(html);
  const selectedPage = $('.s-pagination-selected, .a-pagination .a-selected, [aria-current="page"]').first().text().trim();
  if (/^\d+$/.test(selectedPage) && Number(selectedPage) !== 1) fail('INVALID_PAGE', 'The supplied HTML identifies a later search page.');
  const nodes = $(CARD_SELECTOR).toArray().filter(node => {
    const card = $(node);
    if (!visible($, node) || (!card.attr('data-asin') && card.find(CARD_SELECTOR).length)) return false;
    return !card.parents(CARD_SELECTOR).toArray().some(parent => $(parent).attr('data-asin'));
  });
  if (nodes.length > MAX_PLACEMENTS) fail('EVIDENCE_TOO_LARGE', `At most ${MAX_PLACEMENTS} first-page placements are supported; no truncated absence evidence was recorded.`);
  const placements = [];
  let organicRank = 0; let sponsoredRank = 0;
  for (const node of nodes) {
    const card = $(node);
    const linkedAsin = card.find('a[href]').toArray().map(link => String($(link).attr('href') || '').match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})(?:[/?#]|$)/i)?.[1]).find(Boolean);
    const asin = String(card.attr('data-asin') || linkedAsin || '').trim().toUpperCase();
    if (!asin) {
      if (card.find('h2, [data-cy="title-recipe"], a[href*="/dp/"], a[href*="/gp/product/"]').length)
        fail('PARSER_INVALID', 'A product-like search card has no recoverable ASIN; the partial sample cannot establish absence.');
      continue; // Empty search widgets are not product placements.
    }
    if (!/^[A-Z0-9]{10}$/.test(asin)) fail('PARSER_INVALID', 'A search product card has an unrecognizable ASIN; the sample cannot establish absence.');
    const identifiable = card.find('h2').text().trim() || card.find('a[href*="/dp/"] img, a[href*="/gp/product/"] img').attr('alt')?.trim() || card.find('a[href*="/dp/"], a[href*="/gp/product/"]').length;
    if (!identifiable) fail('PARSER_INVALID', 'A search product card could not be identified; the sample cannot establish absence.');
    const sponsored = structuralSponsored($, node);
    const organic = !sponsored && (card.attr('data-sponsored') === 'false' || card.attr('data-is-sponsored') === 'false' || card.attr('data-component-type') === 's-search-result');
    const channel = sponsored ? 'sponsored' : organic ? 'organic' : 'unknown';
    placements.push({ asin, channel, position: placements.length + 1, organicRank: organic ? ++organicRank : null, sponsoredRank: sponsored ? ++sponsoredRank : null });
  }
  if (!placements.length) fail('PARSER_EMPTY', 'No identifiable search placements were parsed. Empty results and parser failures are not absence evidence.');
  return { site, keyword, url, observedAt, page: 1, placements, scannedCount: placements.length, scope: SAMPLE_SCOPE, scopeNote: SAMPLE_NOTE, source: searchSource(url, observedAt) };
}

function normalizePlacements(placements, scannedCount) {
  if (!Array.isArray(placements) || !placements.length) fail('PARSER_EMPTY', 'An empty search sample cannot establish absence.');
  integer(placements.length, 'placements length', 1, MAX_PLACEMENTS);
  integer(scannedCount, 'scannedCount', 1, MAX_PLACEMENTS);
  if (scannedCount !== placements.length) fail('INVALID_EVIDENCE', 'scannedCount must equal the full placements count; truncated samples cannot establish absence.');
  let organic = 0; let sponsored = 0;
  return placements.map((placement, index) => {
    if (!object(placement) || !['organic', 'sponsored', 'unknown'].includes(placement.channel)) fail('INVALID_EVIDENCE', 'Each placement needs an organic, sponsored or unknown channel.');
    const position = integer(placement.position, 'position', 1, MAX_PLACEMENTS);
    if (position !== index + 1) fail('INVALID_EVIDENCE', 'Placements must be complete and ordered with consecutive sample positions beginning at 1.');
    const organicRank = placement.channel === 'organic' ? ++organic : null;
    const sponsoredRank = placement.channel === 'sponsored' ? ++sponsored : null;
    if ((placement.organicRank ?? null) !== organicRank || (placement.sponsoredRank ?? null) !== sponsoredRank)
      fail('INVALID_EVIDENCE', 'Channel ranks must match consecutive positions within their observed channel, with null for the other channel.');
    return { asin: normalizeAsin(placement.asin), channel: placement.channel, position, organicRank, sponsoredRank };
  });
}
function normalizeImported(row) {
  if (!object(row)) fail('INVALID_EVIDENCE', 'Each imported keyword record must be an object.');
  if (!row.asin) return null;
  const site = normalizeSite(row.site || 'US'); const asin = normalizeAsin(row.asin);
  const keyword = keywordValue(row.keyword); const observedAt = time(row.observedAt);
  const source = importedSource(row.source, observedAt);
  const cpcCurrency = text(row.cpcCurrency, 'cpcCurrency', 3, { optional: true });
  if (cpcCurrency && !/^[A-Z]{3}$/.test(cpcCurrency)) fail('INVALID_EVIDENCE', 'cpcCurrency must be an uppercase three-letter code or null.');
  const normalized = {
    site, asin, keyword, keywordKey: keywordKey(keyword), observedAt,
    organicRank: rank(row.organicRank, 'organicRank'), sponsoredRank: rank(row.sponsoredRank, 'sponsoredRank'),
    searchVolume: numberOrNull(row.searchVolume, 'searchVolume', { integer: true }),
    cpc: numberOrNull(row.cpc, 'cpc', { max: 1e9 }), cpcCurrency,
    searchVolumePeriod: text(row.searchVolumePeriod, 'searchVolumePeriod', 100, { optional: true }),
    cpcPeriod: text(row.cpcPeriod, 'cpcPeriod', 100, { optional: true }), source
  };
  normalized.hasMetrics = ['searchVolume', 'cpc', 'cpcCurrency', 'searchVolumePeriod', 'cpcPeriod'].some(field => normalized[field] !== null);
  normalized.metricSource = normalized.hasMetrics ? (row.metricSource ? importedSource(row.metricSource, row.metricSource.observedAt ? time(row.metricSource.observedAt, 'metricSource.observedAt') : observedAt) : source) : null;
  const identity = { ...normalized, keyword: normalized.keywordKey };
  if (source.timeBasis === 'import_time') {
    delete identity.observedAt;
    identity.source = { ...identity.source }; delete identity.source.observedAt;
    if (identity.metricSource?.timeBasis === 'import_time') { identity.metricSource = { ...identity.metricSource }; delete identity.metricSource.observedAt; }
  }
  normalized.digest = digest({ kind: 'import', ...identity });
  return normalized;
}
function withTransaction(db, fn) {
  const name = `rank_evidence_${++transactionNumber}`;
  db.exec(`SAVEPOINT ${name}`);
  try { const result = fn(); db.exec(`RELEASE ${name}`); return result; }
  catch (error) { db.exec(`ROLLBACK TO ${name}`); db.exec(`RELEASE ${name}`); throw error; }
}
function queryOptions({ asin, site = 'US', days = 30, query = '', limit = 500 } = {}, maxLimit = 500) {
  site = normalizeSite(site); asin = normalizeAsin(asin);
  if (days !== 'all') integer(days, 'days', 1, 3650);
  integer(limit, 'limit', 1, maxLimit);
  if (typeof query !== 'string' || Array.from(query).length > 300) fail('INVALID_QUERY', 'query must be text of at most 300 characters.');
  const normalizedQuery = query.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
  const like = `%${normalizedQuery.replace(/[!%_]/g, '!$&')}%`;
  return { site, asin, days, limit, like, cutoff: days === 'all' ? '' : new Date(Date.now() - days * 86400000).toISOString() };
}
function decode(value) { return value == null ? null : JSON.parse(value); }
function eventRow(row) {
  return {
    site: row.site, asin: row.asin, keyword: row.keyword, observedAt: row.observed_at,
    organicRank: row.organic_rank, sponsoredRank: row.sponsored_rank, presence: row.presence,
    source: decode(row.source), searchVolume: row.search_volume, cpc: row.cpc, cpcCurrency: row.cpc_currency,
    searchVolumePeriod: row.search_volume_period, cpcPeriod: row.cpc_period, metricSource: decode(row.metric_source),
    timeBasis: row.time_basis, page: row.snapshot_id === null ? null : 1,
    scannedCount: row.scanned_count, snapshotId: row.snapshot_id,
    placements: decode(row.placements), scope: row.snapshot_id === null ? 'user_supplied_import' : SAMPLE_SCOPE,
    scopeNote: row.snapshot_id === null ? IMPORT_NOTE : SAMPLE_NOTE
  };
}

/** Additive evidence tables on an existing node:sqlite DatabaseSync. The 0.2
 * observations and HTTP cache are deliberately neither read nor rewritten. */
export class RankEvidenceStore {
  constructor(db) {
    if (!db || typeof db.exec !== 'function' || typeof db.prepare !== 'function') throw new TypeError('RankEvidenceStore needs a DatabaseSync instance.');
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS rank_search_snapshots (
        id INTEGER PRIMARY KEY, site TEXT NOT NULL, keyword TEXT NOT NULL, keyword_key TEXT NOT NULL,
        observed_at TEXT NOT NULL, url TEXT, page INTEGER NOT NULL CHECK(page=1),
        scanned_count INTEGER NOT NULL CHECK(scanned_count BETWEEN 1 AND 500), digest TEXT NOT NULL UNIQUE,
        source TEXT NOT NULL, stored_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
      CREATE INDEX IF NOT EXISTS rank_search_lookup ON rank_search_snapshots(site,keyword_key,observed_at);
      CREATE TABLE IF NOT EXISTS rank_search_placements (
        id INTEGER PRIMARY KEY, snapshot_id INTEGER NOT NULL REFERENCES rank_search_snapshots(id),
        asin TEXT NOT NULL, channel TEXT NOT NULL CHECK(channel IN ('organic','sponsored','unknown')),
        position INTEGER NOT NULL CHECK(position>0), organic_rank INTEGER, sponsored_rank INTEGER,
        UNIQUE(snapshot_id,position)
      );
      CREATE INDEX IF NOT EXISTS rank_placement_asin ON rank_search_placements(asin,snapshot_id);
      CREATE TABLE IF NOT EXISTS rank_evidence (
        id INTEGER PRIMARY KEY, digest TEXT NOT NULL UNIQUE, snapshot_id INTEGER REFERENCES rank_search_snapshots(id),
        site TEXT NOT NULL, asin TEXT NOT NULL, keyword TEXT NOT NULL, keyword_key TEXT NOT NULL,
        observed_at TEXT NOT NULL, presence TEXT NOT NULL CHECK(presence IN ('observed','not_found_in_sample','imported')),
        organic_rank INTEGER, sponsored_rank INTEGER, source TEXT NOT NULL,
        time_basis TEXT NOT NULL, placements TEXT, scanned_count INTEGER,
        search_volume INTEGER, cpc REAL, cpc_currency TEXT, search_volume_period TEXT, cpc_period TEXT, metric_source TEXT,
        stored_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        CHECK(organic_rank IS NULL OR organic_rank>0), CHECK(sponsored_rank IS NULL OR sponsored_rank>0)
      );
      CREATE INDEX IF NOT EXISTS rank_evidence_lookup ON rank_evidence(site,asin,keyword_key,observed_at,id);
      CREATE INDEX IF NOT EXISTS rank_evidence_window ON rank_evidence(site,asin,observed_at,keyword_key);
    `);
  }

  recordSearch({ site = 'US', keyword, observedAt, url, placements, scannedCount, checkedAsins = [], page = 1 } = {}) {
    assertFirstPage(page);
    site = normalizeSite(site); keyword = keywordValue(keyword); observedAt = time(observedAt);
    url = safeUrl(url, { site, search: true });
    placements = normalizePlacements(placements, scannedCount);
    if (!Array.isArray(checkedAsins) || checkedAsins.length > MAX_PLACEMENTS) fail('INVALID_EVIDENCE', `checkedAsins must be an array of at most ${MAX_PLACEMENTS} ASINs.`);
    checkedAsins = [...new Set(checkedAsins.map(normalizeAsin))].sort();
    const key = keywordKey(keyword); const source = searchSource(url, observedAt);
    const snapshotDigest = digest({ site, keywordKey: key, observedAt, url, placements, scannedCount, page: 1 });
    const byAsin = new Map();
    for (const placement of placements) {
      if (!byAsin.has(placement.asin)) byAsin.set(placement.asin, []);
      byAsin.get(placement.asin).push(placement);
    }
    for (const asin of checkedAsins) if (!byAsin.has(asin)) byAsin.set(asin, []);
    return withTransaction(this.db, () => {
      const inserted = this.db.prepare('INSERT OR IGNORE INTO rank_search_snapshots(site,keyword,keyword_key,observed_at,url,page,scanned_count,digest,source) VALUES(?,?,?,?,?,1,?,?,?)')
        .run(site, keyword, key, observedAt, url, scannedCount, snapshotDigest, JSON.stringify(source));
      const snapshot = this.db.prepare('SELECT id FROM rank_search_snapshots WHERE digest=?').get(snapshotDigest);
      const counts = { snapshots: Number(inserted.changes), placements: 0, observations: 0, notFound: 0, duplicates: inserted.changes ? 0 : 1 };
      if (inserted.changes) {
        const addPlacement = this.db.prepare('INSERT INTO rank_search_placements(snapshot_id,asin,channel,position,organic_rank,sponsored_rank) VALUES(?,?,?,?,?,?)');
        for (const p of placements) { addPlacement.run(snapshot.id, p.asin, p.channel, p.position, p.organicRank, p.sponsoredRank); counts.placements++; }
      }
      const addEvidence = this.db.prepare('INSERT OR IGNORE INTO rank_evidence(digest,snapshot_id,site,asin,keyword,keyword_key,observed_at,presence,organic_rank,sponsored_rank,source,time_basis,placements,scanned_count) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
      for (const [asin, matches] of byAsin) {
        const minimum = field => matches.reduce((best, placement) => placement[field] === null ? best : best === null ? placement[field] : Math.min(best, placement[field]), null);
        const presence = matches.length ? 'observed' : 'not_found_in_sample';
        const result = addEvidence.run(digest({ snapshotDigest, asin }), snapshot.id, site, asin, keyword, key, observedAt, presence, minimum('organicRank'), minimum('sponsoredRank'), JSON.stringify(source), 'public_observation', JSON.stringify(matches), scannedCount);
        counts.observations += Number(result.changes);
        if (!matches.length) counts.notFound += Number(result.changes);
      }
      return counts;
    });
  }

  recordImport(keywordRows) {
    if (!Array.isArray(keywordRows) || keywordRows.length > MAX_IMPORT_ROWS) fail('EVIDENCE_TOO_LARGE', `recordImport accepts at most ${MAX_IMPORT_ROWS} normalized keyword rows.`);
    const normalized = []; let bytes = 0; let skipped = 0;
    for (const input of keywordRows) {
      if (object(input) && input.kind !== undefined && input.kind !== 'keyword') { skipped++; continue; }
      const row = normalizeImported(object(input) && input.kind === 'keyword' ? input.record : input);
      if (!row) { skipped++; continue; }
      bytes += Buffer.byteLength(JSON.stringify(row));
      if (bytes > MAX_IMPORT_BYTES) fail('EVIDENCE_TOO_LARGE', 'Normalized keyword evidence exceeds 10 MiB per import.');
      normalized.push(row);
    }
    return withTransaction(this.db, () => {
      const counts = { imported: 0, duplicates: 0, skipped };
      const insert = this.db.prepare('INSERT OR IGNORE INTO rank_evidence(digest,site,asin,keyword,keyword_key,observed_at,presence,organic_rank,sponsored_rank,source,time_basis,search_volume,cpc,cpc_currency,search_volume_period,cpc_period,metric_source) VALUES(?,?,?,?,?,?,\'imported\',?,?,?,?,?,?,?,?,?,?)');
      for (const row of normalized) {
        const result = insert.run(row.digest, row.site, row.asin, row.keyword, row.keywordKey, row.observedAt, row.organicRank, row.sponsoredRank, JSON.stringify(row.source), row.source.timeBasis, row.searchVolume, row.cpc, row.cpcCurrency, row.searchVolumePeriod, row.cpcPeriod, row.metricSource ? JSON.stringify(row.metricSource) : null);
        counts.imported += Number(result.changes); counts.duplicates += 1 - Number(result.changes);
      }
      return counts;
    });
  }

  keywordRows(options = {}) {
    const { site, asin, days, limit, cutoff, like } = queryOptions(options);
    const params = [site, asin, cutoff, like];
    const windowSql = "site=? AND asin=? AND observed_at>=? AND keyword_key LIKE ? ESCAPE '!'";
    const total = Number(this.db.prepare(`SELECT COUNT(DISTINCT keyword_key) AS n FROM rank_evidence WHERE ${windowSql}`).get(...params).n);
    const rows = this.db.prepare(`
      WITH matched AS (SELECT DISTINCT keyword_key FROM rank_evidence WHERE ${windowSql}),
      evidence AS (SELECT e.* FROM rank_evidence e JOIN matched m ON m.keyword_key=e.keyword_key WHERE e.site=? AND e.asin=?),
      ranked AS (SELECT e.*,ROW_NUMBER() OVER(PARTITION BY keyword_key ORDER BY
        CASE WHEN snapshot_id IS NOT NULL OR (time_basis<>'import_time' AND (organic_rank IS NOT NULL OR sponsored_rank IS NOT NULL)) THEN 1 ELSE 0 END DESC,
        observed_at DESC,CASE WHEN snapshot_id IS NOT NULL THEN 1 ELSE 0 END DESC,id DESC) AS rn FROM evidence e),
      metrics AS (SELECT e.*,ROW_NUMBER() OVER(PARTITION BY keyword_key ORDER BY
        COALESCE(json_extract(metric_source,'$.observedAt'),observed_at) DESC,observed_at DESC,id DESC) AS mrn
        FROM evidence e WHERE metric_source IS NOT NULL),
      stats AS (SELECT keyword_key,
        MIN(CASE WHEN presence<>'not_found_in_sample' THEN observed_at END) AS first_seen_at,
        MAX(CASE WHEN presence<>'not_found_in_sample' THEN observed_at END) AS last_seen_at,
        MAX(CASE WHEN snapshot_id IS NOT NULL THEN observed_at END) AS last_checked_at,
        MAX(observed_at) AS last_evidence_at,SUM(CASE WHEN observed_at>=? THEN 1 ELSE 0 END) AS observations
        FROM evidence GROUP BY keyword_key)
      SELECT r.*,s.first_seen_at,s.last_seen_at,s.last_checked_at,s.last_evidence_at,s.observations,
        m.search_volume AS metric_volume,m.cpc AS metric_cpc,m.cpc_currency AS metric_currency,
        m.search_volume_period AS metric_volume_period,m.cpc_period AS metric_cpc_period,m.metric_source AS selected_metric_source
      FROM ranked r JOIN stats s ON s.keyword_key=r.keyword_key LEFT JOIN metrics m ON m.keyword_key=r.keyword_key AND m.mrn=1
      WHERE r.rn=1 ORDER BY s.last_evidence_at DESC,r.keyword_key ASC LIMIT ?
    `).all(...params, site, asin, cutoff, limit).map(row => ({
      ...eventRow(row), firstSeenAt: row.first_seen_at, lastSeenAt: row.last_seen_at, lastCheckedAt: row.last_checked_at,
      lastEvidenceAt: row.last_evidence_at, observations: Number(row.observations), searchVolume: row.metric_volume,
      cpc: row.metric_cpc, cpcCurrency: row.metric_currency, searchVolumePeriod: row.metric_volume_period,
      cpcPeriod: row.metric_cpc_period, metricSource: decode(row.selected_metric_source)
    }));
    // Summaries cover all matching keywords, even when the returned rows hit the
    // presentation limit. No counts imply total keyword or traffic coverage.
    const summaryStats = this.db.prepare(`SELECT COUNT(*) AS observations,
      MIN(observed_at) AS first_evidence_at,MAX(observed_at) AS last_evidence_at,
      MIN(CASE WHEN presence<>'not_found_in_sample' THEN observed_at END) AS first_seen_at,
      MAX(CASE WHEN presence<>'not_found_in_sample' THEN observed_at END) AS last_seen_at,
      MAX(CASE WHEN snapshot_id IS NOT NULL THEN observed_at END) AS last_checked_at
      FROM rank_evidence WHERE ${windowSql}`).get(...params);
    const presence = this.db.prepare(`WITH matched AS (SELECT DISTINCT keyword_key FROM rank_evidence WHERE ${windowSql}),
      ranked AS (SELECT e.*,ROW_NUMBER() OVER(PARTITION BY e.keyword_key ORDER BY
        CASE WHEN snapshot_id IS NOT NULL OR (time_basis<>'import_time' AND (organic_rank IS NOT NULL OR sponsored_rank IS NOT NULL)) THEN 1 ELSE 0 END DESC,
        observed_at DESC,CASE WHEN snapshot_id IS NOT NULL THEN 1 ELSE 0 END DESC,id DESC) AS rn
        FROM rank_evidence e JOIN matched m ON m.keyword_key=e.keyword_key WHERE e.site=? AND e.asin=?)
      SELECT presence,COUNT(*) AS n,
        SUM(CASE WHEN organic_rank IS NOT NULL THEN 1 ELSE 0 END) AS organic_keywords,
        SUM(CASE WHEN sponsored_rank IS NOT NULL THEN 1 ELSE 0 END) AS sponsored_keywords
      FROM ranked WHERE rn=1 GROUP BY presence`).all(...params, site, asin);
    const presenceCounts = Object.fromEntries(presence.map(row => [row.presence, Number(row.n)]));
    const organicKeywords = presence.reduce((sum, row) => sum + Number(row.organic_keywords), 0);
    const sponsoredKeywords = presence.reduce((sum, row) => sum + Number(row.sponsored_keywords), 0);
    const withImportedMetrics = Number(this.db.prepare(`SELECT COUNT(DISTINCT keyword_key) AS n FROM rank_evidence
      WHERE site=? AND asin=? AND metric_source IS NOT NULL AND keyword_key IN (SELECT DISTINCT keyword_key FROM rank_evidence WHERE ${windowSql})`)
      .get(site, asin, ...params).n);
    return { rows, total, summary: {
      keywords: total, organicKeywords, sponsoredKeywords,
      observed: presenceCounts.observed || 0, notFoundInSample: presenceCounts.not_found_in_sample || 0,
      imported: presenceCounts.imported || 0, observations: Number(summaryStats.observations), withImportedMetrics, days,
      firstSeenAt: summaryStats.first_seen_at, lastSeenAt: summaryStats.last_seen_at, lastCheckedAt: summaryStats.last_checked_at,
      firstEvidenceAt: summaryStats.first_evidence_at, lastEvidenceAt: summaryStats.last_evidence_at,
      scope: 'local_evidence', scopeNote: LOCAL_NOTE
    } };
  }

  rankHistory({ keyword, ...options } = {}) {
    keyword = keywordValue(keyword);
    const { site, asin, limit, cutoff } = queryOptions({ ...options, limit: options.limit ?? 5000 }, 5000);
    return this.db.prepare('SELECT * FROM rank_evidence WHERE site=? AND asin=? AND keyword_key=? AND observed_at>=? ORDER BY observed_at DESC,id DESC LIMIT ?')
      .all(site, asin, keywordKey(keyword), cutoff, limit).reverse().map(eventRow);
  }

  coverage({ asin, site = 'US' } = {}) {
    site = normalizeSite(site); asin = normalizeAsin(asin);
    const row = this.db.prepare(`SELECT COUNT(DISTINCT keyword_key) AS keywords,COUNT(*) AS observations,
      COUNT(DISTINCT snapshot_id) AS search_snapshots,SUM(CASE WHEN snapshot_id IS NOT NULL THEN 1 ELSE 0 END) AS checks,
      SUM(CASE WHEN presence='observed' THEN 1 ELSE 0 END) AS observed,
      SUM(CASE WHEN presence='not_found_in_sample' THEN 1 ELSE 0 END) AS not_found,
      SUM(CASE WHEN presence='imported' THEN 1 ELSE 0 END) AS imported,
      MIN(observed_at) AS first_evidence_at,MAX(observed_at) AS last_evidence_at,
      MIN(CASE WHEN presence<>'not_found_in_sample' THEN observed_at END) AS first_seen_at,
      MAX(CASE WHEN presence<>'not_found_in_sample' THEN observed_at END) AS last_seen_at,
      MAX(CASE WHEN snapshot_id IS NOT NULL THEN observed_at END) AS last_checked_at
      FROM rank_evidence WHERE site=? AND asin=?`).get(site, asin);
    const placements = Number(this.db.prepare('SELECT COUNT(*) AS n FROM rank_search_placements p JOIN rank_search_snapshots s ON s.id=p.snapshot_id WHERE s.site=? AND p.asin=?').get(site, asin).n);
    return {
      site, asin, counts: { keywords: Number(row.keywords), observations: Number(row.observations), searchSnapshots: Number(row.search_snapshots),
        checks: Number(row.checks || 0), observed: Number(row.observed || 0), notFoundInSample: Number(row.not_found || 0), imported: Number(row.imported || 0), placements },
      first: row.first_evidence_at, last: row.last_evidence_at, firstEvidenceAt: row.first_evidence_at, lastEvidenceAt: row.last_evidence_at,
      firstSeenAt: row.first_seen_at, lastSeenAt: row.last_seen_at, lastCheckedAt: row.last_checked_at,
      notes: [LOCAL_NOTE, SAMPLE_NOTE, IMPORT_NOTE]
    };
  }
}
