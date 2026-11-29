import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { analyzeHistory, analyzeMarket, analyzeReviews } from '../src/analysis.js';
import { renderHtml, renderMarkdown, writeReport } from '../src/report.js';

function dataFixture(overrides = {}) {
  const products = [{
    asin: 'B000000001',
    site: 'US',
    title: '</script><img src=x onerror=alert(1)> wireless mouse',
    brand: '=HYPERLINK("https://bad.invalid","click")',
    price: 0,
    currency: 'USD',
    rating: 0,
    reviewCount: 0,
    bsr: null,
    bullets: ['Wireless mouse sample'],
    url: 'https://example.invalid/dp/B000000001',
    observedAt: '2026-01-01T00:00:00.000Z',
    source: { kind: 'synthetic', url: 'https://example.invalid/source', label: 'Synthetic fixture', observedAt: '2026-01-01T00:00:00.000Z' }
  }];
  const reviews = [{ id: 'review-1', asin: products[0].asin, site: 'US', title: 'Broken', text: '</script><script>alert(2)</script> broken', rating: 2, date: '2026-01-02', verifiedPurchase: false, source: products[0].source }];
  const keywords = [{ keyword: '=cmd|calc', origin: 'synthetic', category: 'other', reason: 'test', searchVolume: null, cpc: null, source: products[0].source }];
  return {
    title: 'Synthetic research report',
    generatedAt: '2026-01-03T00:00:00.000Z',
    site: 'US',
    query: 'wireless mouse',
    products,
    reviews,
    keywords,
    market: analyzeMarket(products),
    reviewAnalysis: analyzeReviews(reviews),
    listingAudits: [],
    history: [],
    warnings: ['Synthetic fixture only'],
    sources: [products[0].source],
    ...overrides
  };
}

test('renderMarkdown shows sample range, data limits, zero values, and escaped table text', () => {
  const markdown = renderMarkdown(dataFixture());
  assert.match(markdown, /2026-01-01T00:00:00\.000Z/);
  assert.match(markdown, /not sales market share/i);
  assert.match(markdown, /Search volume\s*\| CPC/);
  assert.match(markdown, /Sales volume and revenue are not inferred/);
  assert.match(markdown, /\| 0 USD \| 0 \| 0 \|/);
  assert.match(markdown, /&lt;\/script&gt;/);
});

test('renderHtml escapes user data, safely embeds JSON, and includes inline SVG charts', () => {
  const html = renderHtml(dataFixture());
  assert.match(html, /<svg[^>]+viewBox=/);
  assert.match(html, /<script type="application\/json" id="report-data">/);
  const embedded = html.match(/<script type="application\/json" id="report-data">([\s\S]*?)<\/script>/)?.[1];
  assert.ok(embedded);
  assert.match(embedded, /\\u003c\/script\\u003e/);
  assert.doesNotMatch(embedded, /<\/script/i);
  assert.equal(JSON.parse(embedded).products[0].title, dataFixture().products[0].title);
  assert.doesNotMatch(html, /<img src=x onerror=alert\(1\)>/);
  assert.doesNotMatch(html, /<script>alert\(2\)<\/script>/);
  assert.match(html, /wireless mouse/);
  assert.match(html, /not sales/i);
});

test('reports retain keyword metric units and distinguish import timestamps from capture times', () => {
  const base = dataFixture();
  const source = { ...base.products[0].source, timeBasis: 'import_time' };
  const reportData = {
    ...base,
    products: [{ ...base.products[0], source }],
    keywords: [{ keyword: 'wireless mouse', origin: 'provided', category: 'core', reason: 'seed', searchVolume: 0, searchVolumePeriod: 'weekly', cpc: 0, cpcCurrency: 'USD', cpcPeriod: 'daily', source }],
    sources: [source],
    history: analyzeHistory([
      { asin: 'B000000001', site: 'US', observedAt: '2026-01-01T00:00:00.000Z', price: 10, currency: 'USD', source },
      { asin: 'B000000001', site: 'US', observedAt: '2026-01-02T00:00:00.000Z', price: 12, currency: 'USD', source }
    ])
  };
  const markdown = renderMarkdown(reportData);
  const html = renderHtml(reportData);
  assert.match(markdown, /0 \(period: weekly\)/);
  assert.match(markdown, /0 USD \(period: daily\)/);
  assert.match(markdown, /Source time basis/);
  assert.match(markdown, /includes import-time timestamps/);
  assert.match(markdown, /Timestamp is import time, not the original capture time/);
  assert.match(html, /0 \(period: weekly\)/);
  assert.match(html, /0 USD \(period: daily\)/);
  assert.match(html, /import_time \(import timestamp, not original capture time\)/);
  assert.match(html, /Timestamp is import time, not the original capture time/);
});

test('writeReport creates five fixed deliverables and formula-protects CSV text', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'amazon-research-report-'));
  const base = path.resolve(os.tmpdir());
  assert.ok(path.resolve(temp).startsWith(`${base}${path.sep}`));
  try {
    const outDir = path.join(temp, 'nested-report');
    const reportData = dataFixture();
    reportData.products[0].source.timeBasis = 'import_time';
    reportData.keywords.push({ keyword: 'wireless mouse', origin: 'provided', category: 'core', reason: 'seed', searchVolume: 0, searchVolumePeriod: 'weekly', cpc: 0, cpcCurrency: 'USD', cpcPeriod: 'daily', source: reportData.products[0].source });
    const result = await writeReport(reportData, outDir);
    assert.equal(result.directory, path.resolve(outDir));
    assert.deepEqual(result.files.map((file) => path.basename(file)), ['report.md', 'dashboard.html', 'data.json', 'products.csv', 'keywords.csv']);
    for (const file of result.files) {
      assert.equal(path.isAbsolute(file), true);
      assert.equal((await stat(file)).isFile(), true);
    }
    const productsCsv = await readFile(path.join(outDir, 'products.csv'), 'utf8');
    const keywordsCsv = await readFile(path.join(outDir, 'keywords.csv'), 'utf8');
    assert.match(productsCsv, /'=HYPERLINK\(""https:\/\/bad\.invalid"",""click""\)/);
    assert.match(productsCsv, /,import_time,/);
    assert.match(productsCsv, /,0,USD,0,0,/);
    assert.match(keywordsCsv, /'=cmd\|calc/);
    assert.match(keywordsCsv, /wireless mouse,provided,core,seed,0,weekly,0,USD,daily,/);
    assert.match(await readFile(path.join(outDir, 'data.json'), 'utf8'), /"site": "US"/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('writeReport atomically overwrites fixed filenames without title-derived path names', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'amazon-research-report-'));
  const base = path.resolve(os.tmpdir());
  assert.ok(path.resolve(temp).startsWith(`${base}${path.sep}`));
  try {
    const outDir = path.join(temp, 'safe');
    await writeReport(dataFixture({ title: '../../unexpected/filename' }), outDir);
    const result = await writeReport(dataFixture({ title: 'Updated' }), outDir);
    assert.equal(result.files.length, 5);
    assert.deepEqual(await readdir(outDir), ['dashboard.html', 'data.json', 'keywords.csv', 'products.csv', 'report.md']);
    assert.match(await readFile(path.join(outDir, 'report.md'), 'utf8'), /^# Updated/m);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
