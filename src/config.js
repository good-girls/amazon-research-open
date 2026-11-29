import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const VERSION = '0.2.0';
export const SITES = Object.freeze({
  US: { domain: 'www.amazon.com', market: 'ATVPDKIKX0DER', currency: 'USD', language: 'en_US' },
  GB: { domain: 'www.amazon.co.uk', market: 'A1F83G8C2ARO7P', currency: 'GBP', language: 'en_GB' },
  DE: { domain: 'www.amazon.de', market: 'A1PA6795UKMFR9', currency: 'EUR', language: 'de_DE' },
  FR: { domain: 'www.amazon.fr', market: 'A13V1IB3VIYZZH', currency: 'EUR', language: 'fr_FR' },
  IT: { domain: 'www.amazon.it', market: 'APJ6JRA9NG5V4', currency: 'EUR', language: 'it_IT' },
  ES: { domain: 'www.amazon.es', market: 'A1RKKUPIHCS9HS', currency: 'EUR', language: 'es_ES' },
  CA: { domain: 'www.amazon.ca', market: 'A2EUQ1WTGCTBG2', currency: 'CAD', language: 'en_CA' },
  JP: { domain: 'www.amazon.co.jp', market: 'A1VC38T7YXB528', currency: 'JPY', language: 'ja_JP' },
  AU: { domain: 'www.amazon.com.au', market: 'A39IBJ37TRP1C6', currency: 'AUD', language: 'en_AU' },
  IN: { domain: 'www.amazon.in', market: 'A21TJRUUN4KGV', currency: 'INR', language: 'en_IN' },
  MX: { domain: 'www.amazon.com.mx', market: 'A1AM78C64UM0Y8', currency: 'MXN', language: 'es_MX' },
  BR: { domain: 'www.amazon.com.br', market: 'A2Q3Y263D00KWC', currency: 'BRL', language: 'pt_BR' },
  AE: { domain: 'www.amazon.ae', market: 'A2VIGQ35RCS4UG', currency: 'AED', language: 'en_AE' },
  SA: { domain: 'www.amazon.sa', market: 'A17E79C6D8DWNP', currency: 'SAR', language: 'en_SA' }
});
export class ResearchError extends Error {
  constructor(code, message, details = {}) { super(message); this.name = 'ResearchError'; this.code = code; this.details = details; }
}
export function normalizeSite(value = 'US') {
  const site = String(value).toUpperCase() === 'UK' ? 'GB' : String(value).toUpperCase();
  if (!SITES[site]) throw new ResearchError('INVALID_SITE', `Unsupported site: ${value}`, { supported: Object.keys(SITES) });
  return site;
}
export function normalizeAsin(value) {
  const asin = String(value ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(asin)) throw new ResearchError('INVALID_ASIN', 'ASIN must contain exactly 10 letters or digits.');
  return asin;
}
export function productUrl(asin, site = 'US') { return `https://${SITES[normalizeSite(site)].domain}/dp/${normalizeAsin(asin)}`; }
export function boundedInteger(value, fallback, max = 100) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 1 || value > max) throw new ResearchError('INVALID_LIMIT', `limit must be an integer from 1 to ${max}.`);
  return value;
}
export function settings(env = process.env) {
  return {
    dataDir: path.resolve(env.AMAZON_RESEARCH_DATA_DIR || path.join(ROOT, '.data')),
    reportDir: path.resolve(env.AMAZON_RESEARCH_REPORT_DIR || path.join(ROOT, 'reports')),
    importRoot: path.resolve(env.AMAZON_RESEARCH_IMPORT_DIR || ROOT),
    offline: env.AMAZON_RESEARCH_OFFLINE === '1',
    userAgent: `AmazonResearchOpen/${VERSION} (user-directed public product research)`,
    minIntervalMs: 1500,
    timeoutMs: 15000,
    cacheTtlMs: 30 * 60 * 1000,
    maxBytes: 5 * 1024 * 1024
  };
}
export function asError(error) {
  return { code: error.code || 'INTERNAL_ERROR', message: error.message, ...(error.details ? { details: error.details } : {}) };
}
export const DATA_LIMITS = [
  'Public page observations and imported samples are not a complete market database.',
  'Monthly sales, revenue, exact keyword search volume, CPC, competitor ad spend and past history before collection are unavailable unless explicitly imported with a source.',
  'Search suggestions, BSR, review counts and bought-in-past-month text are proxies; none is converted into exact sales.',
  'Prices depend on time, location, account and variant. Imported data is user-supplied evidence, not independently verified.',
  'No CAPTCHA solving, login bypass, proxy rotation or calls to Sorftime are performed.'
];
