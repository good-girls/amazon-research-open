import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createAsinDashboard, createHistoryChart } from '../web/asin.js';
import {
  SITES, buildAsinQuery, buildAsinHash, parseAsinHash, normalizeAsin,
  asinKeywords, monitorPayload, numericValue, currentRanks, rankLabel,
  buildTrendModel, trendPath, priceSeries, rowsToCsv, presenceLabel,
  createApiClient
} from '../web/ui.js';

const iso = (second) => new Date(second * 1000).toISOString();

test('ASIN route arguments normalize, encode and enforce site, days and Unicode bounds', () => {
  assert.equal(normalizeAsin('b000000001'), 'B000000001');
  assert.throws(() => normalizeAsin('B00000001'), /10 位/);
  assert.equal(buildAsinQuery({ site: 'de', days: 'all', query: 'café + tea', keyword: 'Mug/XL' }), 'site=DE&days=all&query=caf%C3%A9+%2B+tea&keyword=Mug%2FXL');
  assert.throws(() => buildAsinQuery({ site: 'XX' }), /站点/);
  assert.throws(() => buildAsinQuery({ days: '365' }), /观察周期/);
  assert.throws(() => buildAsinQuery({ query: '词'.repeat(201) }), /筛选/);
  assert.ok(SITES.includes('US'));
});

test('copyable ASIN links round-trip and reject malformed input', () => {
  const hash = buildAsinHash({ asin: 'b000000001', site: 'US', days: '90', query: 'desk', keyword: 'small table' });
  assert.deepEqual(parseAsinHash(hash), { asin: 'B000000001', site: 'US', days: '90', query: 'desk', keyword: 'small table' });
  assert.equal(parseAsinHash('#overview'), null);
  assert.throws(() => parseAsinHash('#asin?asin=bad'), /10 位/);
  assert.throws(() => parseAsinHash('#asin?asin=B000000001&site=bad'), /站点/);
});

test('keyword and monitor payload boundaries are explicit and deduplicated', () => {
  assert.deepEqual(asinKeywords('Desk,desk\nChair；椅子'), ['Desk', 'Chair', '椅子']);
  assert.throws(() => asinKeywords('词'.repeat(101)), /100 字符/);
  assert.throws(() => asinKeywords(Array.from({ length: 11 }, (_, index) => `词${index}`)), /最多 10/);
  assert.throws(() => asinKeywords('', true), /1–10/);
  assert.deepEqual(monitorPayload({ asin: 'b000000001', site: 'US', keywords: 'desk', intervalHours: '24', enabled: 1 }), { asin: 'B000000001', site: 'US', keywords: ['desk'], intervalHours: 24, enabled: false });
  assert.throws(() => monitorPayload({ asin: 'B000000001', site: 'US', keywords: 'desk', intervalHours: '24.5' }), /整数/);
  assert.throws(() => monitorPayload({ asin: 'B000000001', site: 'US', keywords: 'desk', intervalHours: '721' }), /1–720/);
});

test('unknown current ranks stay blank, not-found rows cannot reuse prior rank', () => {
  assert.equal(numericValue(null), null);
  assert.equal(numericValue(''), null);
  assert.equal(numericValue(false), null);
  assert.deepEqual(currentRanks({ presence: 'not_found_in_sample', organicRank: 2, sponsoredRank: 4 }), { organicRank: null, sponsoredRank: null });
  assert.deepEqual(currentRanks({ presence: 'observed', organicRank: 2, sponsoredRank: null }), { organicRank: 2, sponsoredRank: null });
  assert.equal(rankLabel(null), '—');
  assert.equal(presenceLabel('not_found_in_sample'), '仅本次样本未发现');
});

test('trend model preserves irregular elapsed-time spacing and null discontinuities', () => {
  const model = buildTrendModel([
    { observedAt: iso(0), value: 2 },
    { observedAt: iso(10), value: null },
    { observedAt: iso(100), value: 8 }
  ]);
  assert.equal(model.observationCount, 3);
  assert.equal(model.pointCount, 2);
  assert.equal(model.missingCount, 1);
  assert.equal(model.segments.length, 2);
  assert.equal(model.segments[0].length, 1);
  assert.equal(model.segments[1].length, 1);
  assert.equal(model.segments[1][0].x - model.segments[0][0].x, (model.width - model.left - model.right));
  assert.match(trendPath([{ observedAt: iso(0), value: 4 }, { observedAt: iso(10), value: null }, { observedAt: iso(20), value: 6 }]), /^M .* M /);
  const reversed = buildTrendModel([{ observedAt: iso(0), value: 8 }, { observedAt: iso(10), value: 2 }], { invert: true });
  assert.ok(reversed.segments[0][1].y < reversed.segments[0][0].y, 'smaller rank has the higher visual position');
  const onePoint = buildTrendModel([{ observedAt: iso(5), value: 10 }]);
  assert.equal(onePoint.pointCount, 1);
  assert.equal(onePoint.minTime, onePoint.maxTime);
  assert.equal(buildTrendModel([{ observedAt: iso(0), value: null }]).pointCount, 0);
});

test('price histories split currencies without connecting unlike amounts', () => {
  const rows = [
    { observedAt: iso(0), price: 12, currency: 'USD' },
    { observedAt: iso(10), price: 15, currency: 'EUR' },
    { observedAt: iso(20), price: 13, currency: 'usd' }
  ];
  const series = priceSeries(rows);
  assert.deepEqual(series.map((item) => item.currency), ['USD', 'EUR']);
  assert.deepEqual(series[0].points.map((point) => point.value), [12, null, 13]);
  assert.deepEqual(series[1].points.map((point) => point.value), [null, 15, null]);
});

test('CSV cells quote content and neutralize spreadsheet formulas', () => {
  const csv = rowsToCsv([{ keyword: '=1+1', rank: null }, { keyword: 'safe, "quoted"', rank: 3 }], [{ label: '词', key: 'keyword' }, { label: '排名', key: 'rank' }]);
  assert.equal(csv, '"词","排名"\r\n"\'=1+1",""\r\n"safe, ""quoted""","3"');
  assert.match(rowsToCsv([{ keyword: ' \t=cmd' }], [{ label: 'k', key: 'keyword' }]), /"' \t=cmd"/);
});

test('ASIN write API client sends same-origin credentials and CSRF token', async () => {
  const seen = [];
  const request = createApiClient({ getCsrfToken: () => 'csrf-test', fetchImpl: async (endpoint, options) => {
    seen.push({ endpoint, options });
    return { ok: true, status: 202, json: async () => ({ job: { id: 'job-1' } }) };
  } });
  const result = await request('/api/asin/B000000001/collect', { method: 'POST', body: { site: 'US', keywords: ['desk'], refresh: true } });
  assert.equal(result.job.id, 'job-1');
  assert.equal(seen[0].options.headers['X-CSRF-Token'], 'csrf-test');
  assert.equal(seen[0].options.credentials, 'same-origin');
  assert.deepEqual(JSON.parse(seen[0].options.body), { site: 'US', keywords: ['desk'], refresh: true });
});

test('ASIN rendering uses text nodes and does not add unsafe HTML sinks or remote assets', async () => {
  const [source, html, css] = await Promise.all(['../web/asin.js', '../web/index.html', '../web/styles.css'].map((path) => readFile(new URL(path, import.meta.url), 'utf8')));
  assert.doesNotMatch(source, /\b(?:innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\s*\(|new\s+Function)\b/);
  assert.match(source, /textContent\s*=\s*String\((?:text|value)\)/);
  assert.match(source, /createElementNS\('http:\/\/www\.w3\.org\/2000\/svg'/);
  assert.match(html, /id="asin-keyword-table"/);
  assert.match(html, /id="asin-monitor-enabled" type="checkbox"/);
  assert.doesNotMatch(css, /@import|url\(\s*['"]?https?:/i);
});


// A small DOM double exercises safe node creation and async view boundaries without browser dependencies.
class TestNode {
  constructor(tag = 'div') { this.tagName = tag; this.children = []; this.attributes = {}; this.events = {}; this.value = ''; this.checked = false; this.disabled = false; this._text = ''; this.classes = new Set(); this.classList = { toggle: (name, enabled) => enabled ? this.classes.add(name) : this.classes.delete(name) }; }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map((child) => child.textContent).join(''); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this._text = ''; this.children = children; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  addEventListener(name, callback) { (this.events[name] ||= []).push(callback); }
  dispatch(name) { for (const callback of this.events[name] || []) callback({ preventDefault() {} }); }
  scrollIntoView() {}
}
async function testDom(run) {
  const globals = ['document', 'Node', 'location', 'history'];
  const previous = globals.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
  const nodes = new Map(); const replacements = [];
  const get = (id) => { if (!nodes.has(id)) nodes.set(id, new TestNode()); return nodes.get(id); };
  const location = { hash: '#asin', href: 'http://localhost/#asin' };
  Object.assign(globalThis, { Node: TestNode, location, document: { getElementById: get, createElement: (tag) => new TestNode(tag), createElementNS: (namespace, tag) => new TestNode(tag) }, history: { replaceState: (data, title, hash) => { replacements.push(hash); location.hash = hash; } } });
  try { await run({ get, location, replacements }); }
  finally { globals.forEach((key, index) => { if (previous[index]) Object.defineProperty(globalThis, key, previous[index]); else delete globalThis[key]; }); }
}
const flush = () => new Promise((resolve) => setImmediate(resolve));
function sampleData(title) {
  return { product: { title, price: 0, currency: 'USD', rating: null, reviewCount: null, bsr: null }, summary: { keywordCount: 0 }, keywords: { rows: [], total: 0 }, history: { snapshots: [] }, rankHistory: [], reviews: { sampleCount: 0 }, selectedKeyword: '', limitations: [] };
}

test('SVG labels and tooltips preserve hostile strings as text and use finite geometry', async () => testDom(async () => {
  const hostile = '<img src=x onerror=alert(1)>';
  const chart = createHistoryChart([{ observedAt: iso(0), value: 5 }, { observedAt: iso(10), value: null }, { observedAt: iso(20), value: 3 }], { label: hostile, unit: '名', invert: true, digits: 0 });
  assert.ok(chart.textContent.includes(hostile));
  const all = (root) => [root, ...root.children.flatMap(all)];
  const elements = all(chart);
  assert.equal(elements.filter((element) => element.tagName === 'img').length, 0);
  assert.equal(elements.filter((element) => element.tagName === 'circle').length, 2);
  assert.equal(elements.filter((element) => element.attributes.class === 'asin-chart-line').length, 2);
  for (const element of elements) for (const [key, value] of Object.entries(element.attributes)) {
    assert.doesNotMatch(key, /^on/i);
    if (['d', 'cx', 'cy'].includes(key)) assert.doesNotMatch(value, /NaN|Infinity|<|>/);
  }
  const single = createHistoryChart([{ observedAt: iso(0), value: 1 }], { label: '自然排名', digits: 0 });
  assert.match(single.textContent, /无法判断趋势/);
  const ticks = buildTrendModel([{ observedAt: iso(0), value: 1 }], { invert: true, integer: true }).yTicks;
  assert.notEqual(ticks[0].value, ticks[1].value);
}));

test('ASIN responses cannot replace another product and reset clears local evidence', async () => testDom(async ({ get }) => {
  let resolveOld; const old = new Promise((resolve) => { resolveOld = resolve; });
  const session = { authenticated: true, generation: 1 }; const seen = [];
  const view = createAsinDashboard({ getSession: () => session, request: async (url) => {
    seen.push(url);
    if (url.startsWith('/api/monitors')) return { monitors: [], scheduler: { running: false } };
    return url.includes('B000000001') ? old : sampleData('第二个商品');
  } });
  const first = view.open('#asin?asin=B000000001&site=US&days=30');
  await view.open('#asin?asin=B000000002&site=DE&days=90&query=desk');
  resolveOld(sampleData('过期商品')); await first;
  assert.match(get('asin-product-card').textContent, /第二个商品/);
  assert.doesNotMatch(get('asin-product-card').textContent, /过期商品/);
  assert.ok(seen.includes('/api/asin/B000000002?site=DE&days=90&query=desk'));
  assert.match(get('asin-product-card').textContent, /0 USD/);
  assert.match(get('asin-product-card').textContent, /暂不可用/);
  session.authenticated = false; session.generation += 1; view.reset();
  assert.equal(get('asin-input').value, '');
  assert.equal(get('asin-product-card').textContent, '');
  assert.equal(get('asin-monitor-enabled').checked, false);
  assert.equal(get('asin-monitor-terms').value, '');
}));

test('keyword history keeps normalized spelling variants and missing-rank discontinuities', async () => testDom(async ({ get }) => {
  const data = sampleData('History product');
  data.selectedKeyword = 'synthetic coffee';
  data.rankHistory = [
    { keyword: 'Ｓｙｎｔｈｅｔｉｃ　Ｃｏｆｆｅｅ', observedAt: iso(20), organicRank: 2, sponsoredRank: 1, presence: 'observed', source: { kind: 'public_page', label: 'full-width event' } },
    { keyword: 'synthetic coffee', observedAt: iso(10), organicRank: 4, sponsoredRank: 2, presence: 'not_found_in_sample', source: { kind: 'public_page', label: 'missing event' } },
    { keyword: 'SYNTHETIC  COFFEE', observedAt: iso(0), organicRank: 4, sponsoredRank: 2, presence: 'observed', source: { kind: 'public_page', label: 'uppercase event' } },
    { keyword: 'unrelated keyword', observedAt: iso(15), organicRank: 99, sponsoredRank: 99, presence: 'observed', source: { kind: 'public_page', label: 'unrelated event' } }
  ];
  const view = createAsinDashboard({ getSession: () => ({ authenticated: true, generation: 1 }), request: async url => url.startsWith('/api/monitors') ? { monitors: [] } : data });
  await view.open('#asin?asin=B000000001&site=US&days=all&keyword=synthetic+coffee');
  const all = root => [root, ...root.children.flatMap(all)];
  const body = all(get('asin-rank-table')).find(element => element.tagName === 'tbody');
  assert.equal(body.children.length, 3);
  for (const [index, label] of ['uppercase event', 'missing event', 'full-width event'].entries()) assert.ok(body.children[index].textContent.includes(label));
  assert.doesNotMatch(get('asin-rank-table').textContent, /unrelated event/);
  const chart = get('asin-rank-chart'); const elements = all(chart);
  assert.equal(elements.filter(element => element.tagName === 'circle').length, 4);
  assert.equal(elements.filter(element => element.attributes.class === 'asin-chart-line').length, 4);
  assert.match(chart.textContent, /1 次缺失观察保留为断点/);
}));

test('monitor creation stays opt-in and failed submissions can be retried', async () => testDom(async ({ get, location, replacements }) => {
  const writes = []; const jobs = []; let failSave = true; let failCollect = true;
  const view = createAsinDashboard({ getSession: () => ({ authenticated: true, generation: 1 }), onJob: (job) => jobs.push(job), request: async (url, options = {}) => {
    if (options.method) {
      writes.push({ url, ...options });
      if (url === '/api/monitors') { if (failSave) { failSave = false; throw new Error('保存失败'); } return { monitor: { id: 'm1', ...options.body } }; }
      if (url.endsWith('/collect')) { if (failCollect) { failCollect = false; throw new Error('采集失败'); } return { job: { id: 'j1', status: 'queued' } }; }
    }
    return url.startsWith('/api/monitors') ? { monitors: [] } : sampleData('当前商品');
  } });
  view.bind(); await view.open('#asin?asin=B000000001&site=US&days=all');
  get('asin-monitor-terms').value = 'desk';
  get('asin-monitor-save').dispatch('click'); await flush();
  assert.equal(get('asin-monitor-save').disabled, false);
  assert.match(get('asin-monitor-status').textContent, /重试/);
  get('asin-monitor-save').dispatch('click'); await flush();
  assert.equal(writes[1].body.enabled, false);
  assert.equal(writes[1].body.intervalHours, 24);
  get('asin-collect').dispatch('click'); await flush();
  assert.equal(get('asin-collect').disabled, false);
  get('asin-collect').dispatch('click'); await flush();
  assert.deepEqual(jobs, [{ id: 'j1', status: 'queued' }]);
  location.hash = '#reports'; replacements.length = 0;
  await view.jobsUpdated([{ id: 'j1', status: 'succeeded' }]);
  assert.equal(location.hash, '#reports');
  assert.equal(replacements.length, 0, 'background refresh must not navigate away from another view');
}));

test('refresh during monitor creation cannot replace the saved selection or create a duplicate', async () => testDom(async ({ get }) => {
  let resolveSave; const saving = new Promise((resolve) => { resolveSave = resolve; });
  let monitorReads = 0; const writes = [];
  const monitor = { id: 1, asin: 'B000000001', site: 'US', keywords: ['desk'], intervalHours: 24, enabled: true };
  const view = createAsinDashboard({ getSession: () => ({ authenticated: true, generation: 1 }), request: async (url, options = {}) => {
    if (options.method) {
      writes.push({ url, ...options });
      return options.method === 'POST' ? saving : { monitor: { ...monitor, ...options.body } };
    }
    if (url.startsWith('/api/monitors')) { monitorReads += 1; return { monitors: [] }; }
    return sampleData('当前商品');
  } });
  view.bind(); await view.open('#asin?asin=B000000001&site=US&days=30');
  get('asin-monitor-terms').value = 'desk'; get('asin-monitor-enabled').checked = true;
  get('asin-monitor-save').dispatch('click');
  assert.equal(get('asin-monitor-save').disabled, true);
  await view.refresh();
  assert.equal(monitorReads, 1, 'a background refresh must not read monitor state while the mutation is pending');
  resolveSave({ monitor }); await flush();
  assert.equal(get('asin-monitor-select').value, '1');
  assert.equal(get('asin-monitor-enabled').checked, true);
  get('asin-monitor-save').dispatch('click'); await flush();
  assert.deepEqual(writes.map(({ method, url }) => [method, url]), [['POST', '/api/monitors'], ['PATCH', '/api/monitors/1']]);
}));

test('a monitor list requested before a save cannot overwrite the saved monitor when it resolves late', async () => testDom(async ({ get }) => {
  let resolveList; const staleList = new Promise((resolve) => { resolveList = resolve; });
  let monitorReads = 0; const writes = [];
  const monitor = { id: 1, asin: 'B000000001', site: 'US', keywords: ['desk'], intervalHours: 24, enabled: true };
  const view = createAsinDashboard({ getSession: () => ({ authenticated: true, generation: 1 }), request: async (url, options = {}) => {
    if (options.method) { writes.push({ url, ...options }); return { monitor: { ...monitor, ...options.body } }; }
    if (url.startsWith('/api/monitors')) { monitorReads += 1; return monitorReads === 1 ? { monitors: [] } : staleList; }
    return sampleData('当前商品');
  } });
  view.bind(); await view.open('#asin?asin=B000000001&site=US&days=30');
  const refreshing = view.refresh(); await flush();
  assert.equal(monitorReads, 2);
  get('asin-monitor-terms').value = 'desk'; get('asin-monitor-enabled').checked = true;
  get('asin-monitor-save').dispatch('click'); await flush();
  assert.equal(get('asin-monitor-select').value, '1');
  resolveList({ monitors: [] }); await refreshing;
  assert.equal(get('asin-monitor-select').value, '1');
  assert.equal(get('asin-monitor-terms').value, 'desk');
  assert.equal(get('asin-monitor-enabled').checked, true);
  get('asin-monitor-save').dispatch('click'); await flush();
  assert.deepEqual(writes.map(({ method, url }) => [method, url]), [['POST', '/api/monitors'], ['PATCH', '/api/monitors/1']]);
}));
