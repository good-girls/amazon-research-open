import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeHistory,
  analyzeMarket,
  analyzeReviews,
  auditListing,
  calculateProfit,
  classifyKeywords
} from '../src/analysis.js';

function product(overrides = {}) {
  return {
    asin: 'B000000001',
    site: 'US',
    title: 'Wireless mouse sample',
    brand: 'Brand A',
    price: 10,
    currency: 'USD',
    rating: 4,
    reviewCount: 12,
    bsr: 100,
    bullets: ['Wireless mouse'],
    url: 'https://example.invalid/dp/B000000001',
    observedAt: '2026-01-01T00:00:00.000Z',
    source: { kind: 'capture', url: 'https://example.invalid' },
    ...overrides
  };
}

test('analyzeMarket deduplicates by site and ASIN and keeps currencies separate', () => {
  const products = [
    product({ brand: 'A', price: 0, rating: 0, reviewCount: 0 }),
    product({ brand: 'A', price: 99, title: 'Duplicate record' }),
    product({ asin: 'B000000002', brand: 'B', price: 20, currency: 'USD', rating: null, reviewCount: null, bsr: null }),
    product({ asin: 'B000000003', brand: 'C', price: 30, currency: 'EUR' }),
    product({ asin: 'B000000004', site: 'GB', brand: '', price: 40, currency: 'GBP' })
  ];
  const result = analyzeMarket(products);
  assert.deepEqual(result.sample, { inputCount: 5, uniqueCount: 4, duplicateCount: 1 });
  assert.equal(result.priceByMarket.length, 3);
  assert.deepEqual(result.priceByMarket.find((entry) => entry.site === 'US' && entry.currency === 'USD').values, [0, 20]);
  assert.equal(result.metrics.rating.count, 3);
  assert.equal(result.metrics.rating.min, 0);
  assert.equal(result.metrics.reviewCount.min, 0);
  assert.equal(result.missingCoverage.price.missing, 0);
  assert.equal(result.missingCoverage.brand.missing, 1);
  assert.equal(result.brandConcentration.basis, 'sample_product_count');
  assert.match(result.brandConcentration.interpretation, /not sales/i);
});

test('analyzeMarket calculates CR3 and HHI from known-brand sample product counts', () => {
  const result = analyzeMarket([
    product({ asin: 'B000000001', brand: 'A' }),
    product({ asin: 'B000000002', brand: 'A' }),
    product({ asin: 'B000000003', brand: 'B' }),
    product({ asin: 'B000000004', brand: 'C' })
  ]);
  assert.equal(result.brandConcentration.denominator, 4);
  assert.equal(result.brandConcentration.cr3, 1);
  assert.equal(result.brandConcentration.hhi, 0.375);
  assert.equal(result.brandConcentration.hhiScale10000, 3750);
});

test('analyzeReviews deduplicates, excludes unrated reviews from low-star scoring, and cites six heuristic themes', () => {
  const reviews = [
    { id: 'r1', asin: 'B000000001', site: 'US', rating: 2, text: 'The product is broken after a week.' },
    { id: 'r1', asin: 'B000000001', site: 'US', rating: 2, text: 'The product is broken after a week.' },
    { id: 'r2', asin: 'B000000001', site: 'US', rating: null, text: 'Packaging delivery was late.' },
    { id: 'r3', asin: 'B000000001', site: 'US', rating: 3, text: '包装损坏，产品不耐用。' },
    { id: 'r4', asin: 'B000000001', site: 'US', rating: 4, text: 'Hard to use and overpriced.' },
    { id: 'r5', asin: 'B000000001', site: 'US', rating: 1, text: 'It does not fit, is hard to use, and is too expensive; delivery was late.' }
  ];
  const result = analyzeReviews(reviews);
  assert.equal(result.method, 'heuristic_lexicon');
  assert.equal(result.sample.duplicateCount, 1);
  assert.equal(result.ratedReviewCount, 4);
  assert.equal(result.unratedReviewCount, 1);
  assert.equal(result.lowRatedReviewCount, 3);
  assert.equal(result.themes.find((theme) => theme.id === 'durability').count, 2);
  assert.equal(result.themes.find((theme) => theme.id === 'fit_compatibility').count, 1);
  assert.ok(result.themes.find((theme) => theme.id === 'durability').citations.some((item) => item.id === 'r3' && item.text.includes('包装')));
  assert.match(result.scope, /sample only/i);
});

test('classifyKeywords returns all rule labels and preserves unknown metrics as null', () => {
  const result = classifyKeywords([
    { keyword: 'wireless mouse without battery', searchVolume: null, cpc: null },
    { keyword: 'Logitech mouse', searchVolume: 0, cpc: 0 },
    { keyword: 'bamboo mouse stand' },
    { keyword: 'camping mouse' },
    { keyword: 'waterproof mouse' },
    { keyword: 'mouse charger' },
    { keyword: 'mouse' },
    { keyword: 'unclassified phrase' }
  ], { seed: 'mouse', brands: ['Logitech'], negativeTerms: ['without battery'] });
  assert.deepEqual(result.map((item) => item.category), ['negative', 'brand', 'material', 'scene', 'attribute', 'function', 'core', 'other']);
  assert.equal(result[0].searchVolume, null);
  assert.equal(result[0].cpc, null);
  assert.equal(result[1].searchVolume, 0);
  assert.ok(result.every((item) => item.reason.length > 0));
  const provenance = classifyKeywords([{ keyword: 'wireless mouse', searchVolumePeriod: 'monthly', cpc: 1.25, cpcCurrency: 'USD', cpcPeriod: 'click' }])[0];
  assert.deepEqual([provenance.searchVolumePeriod, provenance.cpcCurrency, provenance.cpcPeriod], ['monthly', 'USD', 'click']);
});

test('auditListing reports literal coverage without inventing product claims', () => {
  const result = auditListing(product({ title: 'Wireless mouse', bullets: ['USB receiver'] }), {
    keywords: ['wireless mouse', 'silent clicks']
  });
  assert.equal(result.keywordCoverage[0].covered, true);
  assert.equal(result.keywordCoverage[1].covered, false);
  assert.match(result.keywordCoverage[1].suggestion, /only if it accurately describes/);
  assert.equal(result.completeness.checkedFieldCount, 6);
  assert.equal(result.recommendations.some((item) => /supports Bluetooth|ergonomic/i.test(item)), false);
});

test('calculateProfit accepts service fields, keeps zero valid, and exposes incomplete costs', () => {
  const result = calculateProfit({
    salePrice: 100,
    unitCost: 40,
    shippingCost: 5,
    fulfillmentFee: 10,
    referralRate: 0.15,
    adCost: 5,
    returnReserve: 0,
    currency: 'USD'
  });
  assert.equal(result.complete, true);
  assert.equal(result.referralFee, 15);
  assert.equal(result.profitBeforeAds, 30);
  assert.equal(result.profitAfterAds, 25);
  assert.equal(result.grossMargin, 0.3);
  assert.equal(result.breakEvenACoS, 0.3);
  assert.equal(result.returnsReserveAssumed, false);

  const zero = calculateProfit({ salePrice: 0, unitCost: 0, shippingCost: 0, fulfillmentFee: 0, referralRate: 0, adCost: 0, currency: 'USD' });
  assert.equal(zero.complete, true);
  assert.equal(zero.profitAfterAds, 0);
  assert.equal(zero.grossMargin, null);
  assert.equal(zero.returnsReserveAssumed, true);

  const missing = calculateProfit({ salePrice: 10, shippingCost: 1, fulfillmentFee: 1, referralRate: 0.1, adCost: 0, currency: 'USD' });
  assert.ok(missing.missing.includes('unitCost'));
  assert.equal(missing.profitAfterAds, null);
});

test('analyzeHistory sorts observations and never labels a two-point change a trend', () => {
  const result = analyzeHistory([
    { asin: 'B000000001', site: 'US', observedAt: '2026-02-01T00:00:00Z', price: 8, currency: 'USD', rating: 4.2, bsr: 110 },
    { asin: 'B000000001', site: 'US', observedAt: '2026-01-01T00:00:00Z', price: 10, currency: 'USD', rating: 4.3, bsr: 100 }
  ]);
  const productResult = result.products[0];
  assert.equal(productResult.firstObservedAt, '2026-01-01T00:00:00Z');
  assert.equal(productResult.changes.price, -2);
  assert.ok(Math.abs(productResult.changes.rating + 0.1) < 1e-12);
  assert.equal(productResult.changes.bsr, 10);
  assert.equal(productResult.trend, null);
  assert.equal(productResult.forecast, null);
  assert.match(productResult.interpretation, /no trend or forecast/);

  const currencyChange = analyzeHistory([
    { asin: 'B000000002', site: 'US', observedAt: '2026-01-01', price: 10, currency: 'USD' },
    { asin: 'B000000002', site: 'US', observedAt: '2026-02-01', price: 20, currency: 'EUR' }
  ]).products[0];
  assert.equal(currencyChange.changes.price, null);
  assert.equal(currencyChange.changes.priceComparable, false);
});
