import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parse as parseCsv } from 'csv-parse/sync';
import { normalizeSite, normalizeAsin, productUrl, ResearchError } from './config.js';
import { parseProductHtml, parseSearchHtml, parseReviewsHtml, detectBlocked } from './parsers.js';

const MAX_RECORDS = 10000;
const aliases = {
  asin: ['ASIN','Asin','商品ASIN'], title: ['Title','标题','产品标题','商品名称'], brand: ['Brand','品牌'],
  price: ['Price','价格','售价'], currency: ['Currency','币种'], rating: ['Rating','评分','星级'], reviewCount: ['Review Count','ReviewCount','review_count','评分数','评论数'],
  bsr: ['BSR','排名'], keyword: ['Keyword','关键词','Search Term','Customer Search Term','搜索词'], text: ['Text','review','Review','评论正文','评论内容'],
  id: ['reviewId','Review ID','评论ID'], date: ['Date','日期'], searchVolume: ['Search Volume','search_volume','搜索量'], cpc: ['CPC'], observedAt: ['Observed At','observed_at','采集时间'], organicRank: ['Organic Rank','organic_rank','自然排名'], sponsoredRank: ['Sponsored Rank','sponsored_rank','广告排名']
};
function field(row, name) {
  if (row[name] !== undefined) return row[name];
  for (const key of aliases[name] || []) if (row[key] !== undefined) return row[key];
  return undefined;
}
function text(value, max = 10000) { return value === undefined || value === null ? null : Array.from(String(value).trim()).slice(0, max).join(''); }
function number(value, { integer = false, max = Infinity, min = 0, label = 'number' } = {}) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  // CSV numeric fields use an unambiguous dot decimal; locale HTML is handled by parsers.
  const str = typeof value === 'number' ? String(value) : String(value).trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(str)) throw new ResearchError('INVALID_IMPORT', `${label} must be numeric, using a dot decimal and no thousands separators.`);
  const n = Number(str);
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) throw new ResearchError('INVALID_IMPORT', `Invalid ${label}.`);
  return n;
}
function dateTime(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const match = typeof value === 'string' && value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/);
  if (!match) throw new ResearchError('INVALID_IMPORT', 'observedAt must be an ISO 8601 timestamp with timezone.');
  const [, year, month, day, hour, minute, second] = match.map(Number);
  const monthDays = [31, year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const timestamp = Date.parse(value);
  if (month < 1 || month > 12 || day < 1 || day > monthDays[month - 1] || hour > 23 || minute > 59 || second > 59 || !Number.isFinite(timestamp))
    throw new ResearchError('INVALID_IMPORT', 'observedAt is not a valid calendar timestamp.');
  if (timestamp > Date.now() + 5 * 60 * 1000) throw new ResearchError('FUTURE_OBSERVATION', 'observedAt is in the future. Use the actual collection time; future records cannot become current evidence.');
  return new Date(timestamp).toISOString();
}
function currencyCode(value) {
  if (value === undefined || value === null || value === '') return null;
  const code=String(value).trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) throw new ResearchError('INVALID_IMPORT', 'currency must be a three-letter code.');
  return code;
}
function safeUrl(value) {
  if (!value) return null;
  try { const url = new URL(String(value)); return ['http:','https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null; } catch { return null; }
}
export function normalizeRecords(document, options = {}) {
  if (!document || typeof document !== 'object') throw new ResearchError('INVALID_IMPORT', 'Expected a JSON object or array.');
  const importedAt = options.importedAt || new Date().toISOString();
  const site = normalizeSite(options.site || document.site || 'US');
  const observedAt = dateTime(document.observedAt, importedAt);
  const label = text(options.sourceLabel || document.sourceLabel || 'User-supplied import', 300);
  const base = { site, observedAt, label };
  let groups;
  if (Array.isArray(document)) groups = { [options.kind || 'products']: document };
  else if (document && typeof document === 'object') {
    groups = { products: document.products || [], reviews: document.reviews || [], keywords: document.keywords || [] };
    if (!Object.keys(groups).some(k => groups[k].length) && document.asin) groups.products = [document];
  } else throw new ResearchError('INVALID_IMPORT', 'Expected an object with products/reviews/keywords arrays, or an array with kind.');
  const records = [];
  for (const [group, rows] of Object.entries(groups)) {
    if (!['products','reviews','keywords'].includes(group) || !Array.isArray(rows)) throw new ResearchError('INVALID_IMPORT', 'Use products, reviews or keywords arrays.');
    if (rows.length + records.length > MAX_RECORDS) throw new ResearchError('IMPORT_TOO_LARGE', `At most ${MAX_RECORDS} records per import.`);
    for (let i = 0; i < rows.length; i++) {
      const raw = typeof rows[i] === 'string' && group === 'keywords' ? { keyword: rows[i] } : rows[i];
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ResearchError('INVALID_IMPORT', `Invalid ${group} row ${i + 1}.`);
      const rowSite = normalizeSite(options.site || raw.site || base.site);
      const time = dateTime(field(raw, 'observedAt') || raw.source?.observedAt, base.observedAt);
      const url = safeUrl(raw.url || raw.source?.url || document.url);
      const source = {
        kind: 'import', label, url, observedAt: time,
        timeBasis: !options.importTimeOnly && (field(raw,'observedAt') || raw.source?.observedAt || document.observedAt) ? 'user_supplied_observation' : 'import_time',
        // Import evidence remains explicitly user-supplied, even if it claims a public source.
        suppliedKind: text(raw.source?.kind || document.kind || 'file', 60),
        inputFile: options.inputFile || null, row: i + 1
      };
      const common = { site: rowSite, observedAt: time, source };
      if (group === 'products') {
        const asin = normalizeAsin(field(raw,'asin'));
        const currency = currencyCode(field(raw,'currency') || document.currency);
        const bullets = Array.isArray(raw.bullets) ? raw.bullets : typeof raw.bullets === 'string' ? raw.bullets.split('|') : [];
        const record = { ...common, asin, title: text(field(raw,'title')), brand: text(field(raw,'brand'),300),
          price: number(field(raw,'price'),{label:'price'}), currency,
          rating: number(field(raw,'rating'),{min:0,max:5,label:'rating'}),
          reviewCount: number(field(raw,'reviewCount'),{integer:true,label:'reviewCount'}),
          bsr: number(field(raw,'bsr'),{integer:true,min:1,label:'bsr'}), bsrCategory:text(raw.bsrCategory,300),
          bullets: bullets.slice(0,20).map(b => text(b,5000)).filter(Boolean),
          monthlyBoughtText: text(raw.monthlyBoughtText,300), availability:text(raw.availability,500),
          url: url || productUrl(asin,rowSite), sponsored: typeof raw.sponsored === 'boolean' ? raw.sponsored : null,
          searchRank:number(raw.searchRank,{integer:true,min:1,label:'searchRank'}) };
        records.push({ kind:'product', record });
      } else if (group === 'reviews') {
        const asin = normalizeAsin(field(raw,'asin') || options.asin || document.asin);
        const body = text(field(raw,'text'),30000); if (!body) throw new ResearchError('INVALID_IMPORT', 'Each review needs nonempty text.');
        const id = text(field(raw,'id'),200) || createHash('sha256').update([rowSite,asin,body,raw.date || ''].join('|')).digest('hex').slice(0,24);
        records.push({ kind:'review', record:{ ...common, asin, id, title:text(field(raw,'title'),1000), text:body,
          rating:number(field(raw,'rating'),{min:1,max:5,label:'review rating'}), date:text(field(raw,'date'),200),
          verifiedPurchase:typeof raw.verifiedPurchase === 'boolean' ? raw.verifiedPurchase : null } });
      } else {
        const keyword = text(field(raw,'keyword'),300); if (!keyword) throw new ResearchError('INVALID_IMPORT', 'Each keyword needs nonempty keyword text.');
        const suppliedAsin = field(raw,'asin') || options.asin || document.asin;
        let metricSource = null;
        if (raw.metricSource != null) {
          if (typeof raw.metricSource !== 'object' || Array.isArray(raw.metricSource)) throw new ResearchError('INVALID_IMPORT', 'metricSource must be an evidence object.');
          const metricTime = dateTime(raw.metricSource.observedAt, time);
          metricSource = { kind:'import', label:text(raw.metricSource.label || label,300), url:safeUrl(raw.metricSource.url), observedAt:metricTime,
            timeBasis:raw.metricSource.observedAt ? 'user_supplied_observation' : source.timeBasis,
            suppliedKind:text(raw.metricSource.kind || 'file',60), inputFile:source.inputFile, row:i + 1 };
        }
        records.push({ kind:'keyword', record:{ ...common, keyword, origin:'import',
          ...(suppliedAsin ? { asin:normalizeAsin(suppliedAsin) } : {}),
          organicRank:number(field(raw,'organicRank'),{integer:true,min:1,max:1000000,label:'organicRank'}),
          sponsoredRank:number(field(raw,'sponsoredRank'),{integer:true,min:1,max:1000000,label:'sponsoredRank'}),
          ...(metricSource ? {metricSource} : {}),
          searchVolume:number(field(raw,'searchVolume'),{integer:true,label:'searchVolume'}), cpc:number(field(raw,'cpc'),{label:'cpc'}),
          cpcCurrency:currencyCode(raw.cpcCurrency || field(raw,'currency') || document.cpcCurrency || document.currency),
          searchVolumePeriod:text(raw.searchVolumePeriod || document.searchVolumePeriod,100),
          cpcPeriod:text(raw.cpcPeriod || document.cpcPeriod,100),
          seed:text(raw.seed || document.seed,300), metricNote:'User-supplied metrics; not independently verified. Currency and time window may be unknown; do not assume monthly volume or compare currencies.' } });
      }
    }
  }
  if (!records.length) throw new ResearchError('EMPTY_IMPORT', 'No supported product, review or keyword records found.');
  return records;
}
export async function readImport(options, config) {
  if (Boolean(options.filePath) === Boolean(options.jsonText)) throw new ResearchError('INVALID_IMPORT', 'Provide exactly one of filePath or jsonText.');
  let content = options.jsonText; let ext = '.json'; let inputFile;
  if (options.filePath) {
    const root = await realpath(config.importRoot);
    const requested = path.resolve(root, options.filePath);
    const resolved = await realpath(requested).catch(() => { throw new ResearchError('FILE_NOT_FOUND','Import file was not found.'); });
    const relative = path.relative(root,resolved);
    if (relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) throw new ResearchError('PATH_NOT_ALLOWED','Import files must stay inside AMAZON_RESEARCH_IMPORT_DIR, including symlink targets.');
    ext = path.extname(resolved).toLowerCase();
    if (!['.json','.csv','.html','.htm'].includes(ext)) throw new ResearchError('UNSUPPORTED_FORMAT','Import JSON, CSV or HTML only.');
    const info = await stat(resolved);
    if (!info.isFile() || info.size > 10 * 1024 * 1024) throw new ResearchError('IMPORT_TOO_LARGE','Import must be a regular file under 10 MiB.');
    content = await readFile(resolved,'utf8'); inputFile = relative;
  }
  if (typeof content !== 'string' || Buffer.byteLength(content) > 10 * 1024 * 1024) throw new ResearchError('IMPORT_TOO_LARGE','Import must be under 10 MiB.');
  let doc;
  try {
    if (ext === '.json') doc = JSON.parse(content.replace(/^\uFEFF/,''));
    else if (ext === '.csv') {
      const rows = parseCsv(content,{columns:true,skip_empty_lines:true,bom:true,trim:true,max_record_size:100000});
      const first = rows[0] || {};
      const kind = options.kind || (field(first,'keyword') !== undefined ? 'keywords' : field(first,'text') !== undefined ? 'reviews' : 'products');
      doc = { [kind]: rows };
    } else {
      const blocked = detectBlocked(content); if (blocked) throw new ResearchError(blocked.code,blocked.message);
      const context = { site:normalizeSite(options.site || 'US'), asin:options.asin, observedAt:new Date().toISOString() };
      const product = parseProductHtml(content,context);
      doc = { products: product ? [product] : parseSearchHtml(content,context), reviews:parseReviewsHtml(content,{...context,asin:options.asin || product?.asin}) };
    }
  } catch (error) {
    if (error instanceof ResearchError) throw error;
    throw new ResearchError('INVALID_IMPORT',`Could not parse import: ${error.message}`);
  }
  return { records:normalizeRecords(doc,{...options,inputFile,importTimeOnly:['.html','.htm'].includes(ext)}), inputFile, warnings:['Imported data is user-supplied; timestamps and metric claims are not independently verified.'] };
}
