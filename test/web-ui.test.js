import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { load } from 'cheerio';
import { toolCatalog } from '../src/tools.js';
import { TOOLS, MAX_IMPORT_BYTES, buildToolArgs, validateImportFile, numberLabel, percentLabel, moneyLabel, isSynthetic, safeReportUrl, safeExternalUrl, createApiClient } from '../web/ui.js';

const fixtures = {
  research_report: { query: 'wireless mouse', asin: '', site: 'US', mode: 'local', limit: '20', includeKeywords: true },
  product_detail: { asin: 'b0abc12345', site: 'US', mode: 'auto', refresh: false },
  product_search: { query: 'wireless mouse', site: 'DE', mode: 'local', limit: '10' },
  category_report: { query: '', nodeId: '123456', site: 'GB', mode: 'local', limit: '30' },
  keyword_research: { seed: 'wireless mouse', site: 'JP', mode: 'local', brands: 'Acme，Other Brand', negativeTerms: 'free\nused', expand: true },
  review_analysis: { asin: '', site: 'US', limit: '1000', fetchPublic: false },
  product_history: { asin: 'B0ABC12345', site: 'US', limit: '1000' },
  listing_audit: { asin: 'B0ABC12345', site: 'US', keywords: 'wireless mouse\nportable' },
  profitability: { salePrice: '25', unitCost: '5', shippingCost: '0', fulfillmentFee: '3', referralRate: '15', adCost: '2', returnReserve: '', currency: 'usd' }
};

test('every WebUI tool submits arguments accepted by the existing tool schema', () => {
  const schemas = new Map(toolCatalog({}).map((tool) => [tool.name, tool.schema]));
  assert.equal(TOOLS.length, 9);
  for (const tool of TOOLS) {
    assert.ok(schemas.has(tool.name), tool.name);
    const args = buildToolArgs(tool.name, fixtures[tool.name]);
    assert.equal(schemas.get(tool.name).safeParse(args).success, true, tool.name);
    assert.equal(Object.hasOwn(args, 'filePath'), false);
    assert.ok(tool.fields.every((field) => field.name && field.label));
  }
  assert.equal(buildToolArgs('product_detail', fixtures.product_detail).asin, 'B0ABC12345');
});

test('profit inputs preserve unknown costs, explicit zero and percentage conversion', () => {
  const args = buildToolArgs('profitability', fixtures.profitability);
  assert.equal(args.referralRate, 0.15);
  assert.equal(args.shippingCost, 0);
  assert.equal(args.currency, 'USD');
  assert.equal(Object.hasOwn(args, 'returnReserve'), false);
  const incomplete = buildToolArgs('profitability', { salePrice: '25', currency: 'USD' });
  assert.deepEqual(incomplete, { salePrice: 25, currency: 'USD' });
});

test('forms reject invalid ranges, identifiers and missing research context', () => {
  assert.throws(() => buildToolArgs('research_report', { ...fixtures.research_report, query: '' }), /关键词或 ASIN/u);
  assert.throws(() => buildToolArgs('product_detail', { ...fixtures.product_detail, asin: '../../x' }), /ASIN/u);
  assert.throws(() => buildToolArgs('product_search', { ...fixtures.product_search, limit: '2.5' }), /范围/u);
  assert.throws(() => buildToolArgs('product_search', { ...fixtures.product_search, limit: '101' }), /范围/u);
  assert.throws(() => buildToolArgs('product_search', { ...fixtures.product_search, site: 'invalid' }), /站点/u);
  assert.throws(() => buildToolArgs('product_search', { ...fixtures.product_search, mode: 'unsafe' }), /模式/u);
  assert.throws(() => buildToolArgs('review_analysis', { ...fixtures.review_analysis, fetchPublic: true }), /ASIN/u);
  assert.throws(() => buildToolArgs('profitability', { currency: 'USD', salePrice: '-1' }), /范围/u);
  assert.throws(() => buildToolArgs('profitability', { currency: 'USD', referralRate: '101' }), /范围/u);
  assert.throws(() => buildToolArgs('listing_audit', { ...fixtures.listing_audit, keywords: Array(301).fill('x').join('\n') }), /300/u);
});

test('imports accept supported UTF-8 file types within the ten MiB limit', () => {
  for (const name of ['products.csv', 'data.JSON', 'listing.html', 'listing.HTM']) {
    const file = { name, size: MAX_IMPORT_BYTES };
    assert.equal(validateImportFile(file), file);
  }
  assert.throws(() => validateImportFile(null), /选择/u);
  assert.throws(() => validateImportFile({ name: 'script.js', size: 20 }), /仅支持/u);
  assert.throws(() => validateImportFile({ name: 'empty.csv', size: 0 }), /为空/u);
  assert.throws(() => validateImportFile({ name: 'large.csv', size: MAX_IMPORT_BYTES + 1 }), /10 MiB/u);
});

test('missing metrics never render as zero, while observed zero remains zero', () => {
  for (const value of [null, undefined, '', false, true, NaN, Infinity, 'not a number']) {
    assert.equal(numberLabel(value), '暂不可用');
    assert.equal(percentLabel(value), '暂不可用');
    assert.equal(moneyLabel(value, 'USD'), '暂不可用');
  }
  assert.equal(numberLabel(0), '0');
  assert.equal(percentLabel(0), '0%');
  assert.equal(percentLabel(0.25), '25%');
  assert.equal(moneyLabel(0, 'USD'), '0 USD');
  assert.equal(moneyLabel(10), '10 币种未知');
});

test('report links stay inside authenticated report routes and discard supplied query strings', () => {
  const origin = 'http://192.168.1.10:8787';
  assert.equal(safeReportUrl('/api/reports/research-1/dashboard.html', origin), '/api/reports/research-1/dashboard.html');
  assert.equal(safeReportUrl('/api/reports/research-1/data.json?evil=1#fragment', origin, true), '/api/reports/research-1/data.json?download=1');
  for (const url of ['javascript:alert(1)', '//evil.test/api/reports/id/report.html', '/etc/passwd', '/api/reports/id/../secret', '/api/reports/id/%2fsecret', '/api/reports/id/%5csecret', '/api/reports/id/%00.html', '/api/reports/id/a/b']) assert.equal(safeReportUrl(url, origin), null, url);
  assert.equal(safeExternalUrl('javascript:alert(1)'), null);
  assert.equal(safeExternalUrl('data:text/html,bad'), null);
  assert.equal(safeExternalUrl('https://www.amazon.com/dp/B0ABC12345'), 'https://www.amazon.com/dp/B0ABC12345');
});

test('synthetic labels honor the backend demo flag even without a marked title', () => {
  assert.equal(isSynthetic({ demo: true, title: 'Research' }), true);
  assert.equal(isSynthetic({ tool: 'demo' }), true);
  assert.equal(isSynthetic({ title: '【合成演示】研究' }), true);
  assert.equal(isSynthetic({ title: 'Research', query: 'mouse', demo: false }), false);
});

test('all authenticated writes attach CSRF and same-origin credentials; login is exempt', async () => {
  const calls = [];
  const request = createApiClient({ getCsrfToken: () => 'test-csrf', fetchImpl: async (url, options) => { calls.push({ url, options }); return Response.json({ ok: true }); } });
  await request('/api/session');
  await request('/api/login', { method: 'POST', body: { password: 'example' } });
  for (const url of ['/api/jobs', '/api/import', '/api/demo', '/api/jobs/task-1/cancel', '/api/logout']) await request(url, { method: 'POST', body: {} });
  assert.equal(calls[0].options.headers['X-CSRF-Token'], undefined);
  assert.equal(calls[1].options.headers['X-CSRF-Token'], undefined);
  for (const call of calls.slice(2)) {
    assert.equal(call.options.headers['X-CSRF-Token'], 'test-csrf');
    assert.equal(call.options.headers['Content-Type'], 'application/json');
    assert.equal(call.options.credentials, 'same-origin');
    assert.equal(call.options.cache, 'no-store');
  }
  let touchedNetwork = false;
  const missing = createApiClient({ fetchImpl: async () => { touchedNetwork = true; return Response.json({}); } });
  await assert.rejects(missing('/api/jobs', { method: 'POST', body: {} }), { code: 'SESSION_EXPIRED' });
  assert.equal(touchedNetwork, false);
});

test('expired sessions notify the app and login failures use generic Chinese messages', async () => {
  let expired = 0;
  const unauthenticated = createApiClient({ onUnauthorized: () => { expired += 1; }, fetchImpl: async () => Response.json({ error: { code: 'UNAUTHORIZED', message: 'private detail' } }, { status: 401 }) });
  await assert.rejects(unauthenticated('/api/jobs'), { status: 401 });
  assert.equal(expired, 1);
  await assert.rejects(unauthenticated('/api/login', { method: 'POST', body: {} }), /登录失败/u);
  assert.equal(expired, 1);
  const rateLimited = createApiClient({ fetchImpl: async () => Response.json({ error: { code: 'RATE_LIMIT', message: 'private detail' } }, { status: 429 }) });
  await assert.rejects(rateLimited('/api/login', { method: 'POST', body: {} }), /尝试次数过多/u);
});

test('network and invalid JSON responses produce useful messages', async () => {
  const offline = createApiClient({ fetchImpl: async () => { throw new TypeError('Failed to fetch'); } });
  await assert.rejects(offline('/api/health'), { code: 'NETWORK_ERROR' });
  const invalid = createApiClient({ fetchImpl: async () => new Response('<html>error</html>', { status: 502 }) });
  await assert.rejects(invalid('/api/health'), { code: 'INVALID_RESPONSE', status: 502 });
});

test('page assets comply with self-only CSP and imported data never becomes HTML', async () => {
  const [html, app, helpers, css] = await Promise.all(['index.html', 'app.js', 'ui.js', 'styles.css'].map((name) => readFile(new URL(`../web/${name}`, import.meta.url), 'utf8')));
  const $ = load(html);
  assert.equal($('html').attr('lang'), 'zh-CN');
  assert.equal($('meta[name=viewport]').length, 1);
  assert.deepEqual($('script').map((_, node) => $(node).attr('src')).get(), ['/assets/app.js']);
  assert.equal($('script').attr('type'), 'module');
  assert.equal($('script').text().trim(), '');
  assert.equal($('link[rel=stylesheet]').attr('href'), '/assets/styles.css');
  assert.equal($('iframe').attr('sandbox'), 'allow-scripts');
  assert.ok($('iframe').attr('title'));
  $('*').each((_, node) => { for (const attr of Object.keys(node.attribs || {})) assert.equal(/^on|^style$/i.test(attr), false, attr); });
  assert.doesNotMatch(app + helpers, /\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b|document\.write\s*\(|\beval\s*\(|new\s+Function\b/);
  assert.doesNotMatch(css, /@import\b|https?:\/\/|url\s*\(/i);
  assert.match(app, /\.textContent\s*=/);
  assert.match(css, /prefers-reduced-motion/);
});

test('static controls have explicit accessible names and referenced app nodes exist', async () => {
  const html = await readFile(new URL('../web/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../web/app.js', import.meta.url), 'utf8');
  const $ = load(html); const ids = new Set();
  $('[id]').each((_, node) => { const id = $(node).attr('id'); assert.equal(ids.has(id), false, `duplicate ${id}`); ids.add(id); });
  $('input,select,textarea').each((_, node) => { const control = $(node); const id = control.attr('id'); assert.ok(control.attr('aria-label') || control.attr('aria-labelledby') || $(`label[for="${id}"]`).length || control.closest('label').length, id); });
  $('button').each((_, node) => { assert.ok($(node).text().trim() || $(node).attr('aria-label'), $(node).attr('id')); });
  for (const match of app.matchAll(/\$\('([^']+)'\)/g)) assert.equal(ids.has(match[1]), true, match[1]);
});
