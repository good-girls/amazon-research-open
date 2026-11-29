import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import vm from 'node:vm';
import * as cheerio from 'cheerio';
import { parseProductHtml, parseSearchHtml, parseReviewsHtml, detectBlocked } from '../src/parsers.js';

// Every HTML sample here and in fixtures/synthetic-*.html is independently
// authored synthetic markup, not a saved or copied Amazon page.
const fixture = name => readFile(new URL(`fixtures/synthetic-${name}.html`, import.meta.url), 'utf8');
const observedAt = '2026-11-28T12:00:00.000Z';
const context = { site: 'US', url: 'https://www.amazon.com/dp/B0SYNTH001', observedAt };

test('detail fields use product regions, exact provenance and deduplicated bullets', async () => {
  const product = parseProductHtml(await fixture('product'), context);
  assert.equal(product.asin, 'B0SYNTH001');
  assert.equal(product.title, 'Synthetic Desk Lamp');
  assert.equal(product.brand, 'Sample Workshop');
  assert.equal(product.price, 1299.95);
  assert.equal(product.currency, 'USD');
  assert.equal(product.rating, 4.7);
  assert.equal(product.reviewCount, 1234);
  assert.equal(product.bsr, 1234);
  assert.equal(product.bsrCategory, 'Home & Kitchen');
  assert.deepEqual(product.bullets, ['USB powered', 'Adjustable shade']);
  assert.equal(product.monthlyBoughtText, '1K+ bought in past month');
  assert.equal(product.availability, 'In Stock');
  assert.deepEqual(product.source, { kind: 'public_page', url: context.url, observedAt });
  assert.equal('monthlySales' in product, false);
  assert.equal(detectBlocked(await fixture('product')), null, 'navigation sign-in link must not block a product');
});

test('missing fields stay null and unrelated page text is never used for price/count', async () => {
  const product = parseProductHtml(await fixture('missing'), { ...context, url: 'https://www.amazon.com/dp/B0SYNTH002' });
  for (const key of ['brand', 'price', 'currency', 'rating', 'reviewCount', 'bsr', 'bsrCategory', 'monthlyBoughtText', 'availability']) assert.equal(product[key], null, key);
  assert.deepEqual(product.bullets, []);
});

test('empty and non-product HTML produce no invented records even with a context ASIN', () => {
  for (const html of ['', '<html></html>', '<h1>Help Center</h1><p>Sale $12.99 / 4.9 stars</p>', '<div data-asin="B0SYNTH001">placeholder</div>']) {
    assert.equal(parseProductHtml(html, { ...context, asin: 'B0SYNTH001' }), null);
    assert.deepEqual(parseSearchHtml(html, context), []);
    assert.deepEqual(parseReviewsHtml(html, context), []);
  }
});

test('common locale amounts, ratings, count separators and symbols', () => {
  const cases = [
    ['DE', '€1.299,95', '4,6 von 5 Sternen', '1.234', 1299.95, 'EUR', 4.6, 1234],
    ['FR', '1\u202f299,95 €', '4,2 sur 5 étoiles', '1\u202f234', 1299.95, 'EUR', 4.2, 1234],
    ['UK', '£1,299.95', '4.8 out of 5 stars', '1,234', 1299.95, 'GBP', 4.8, 1234],
    ['IN', '₹1,29,999.00', '4.5 out of 5 stars', '12,345', 129999, 'INR', 4.5, 12345],
    ['JP', '￥12,345', '5つ星のうち4.3', '1,234', 12345, 'JPY', 4.3, 1234],
    ['CA', '$29.99', '4.1 out of 5 stars', '34', 29.99, 'CAD', 4.1, 34],
    ['US', '$0.00', '0.0 out of 5 stars', '0', 0, 'USD', 0, 0]
  ];
  for (const [site, price, stars, count, expectedPrice, expectedCurrency, expectedRating, expectedCount] of cases) {
    const html = `<!-- SYNTHETIC --><h1 id="productTitle">Synthetic locale item</h1><input id="ASIN" value="B0SYNTH001"><span id="priceblock_ourprice">${price}</span><span id="acrPopover" title="${stars}"></span><span id="acrCustomerReviewText">${count} ratings</span>`;
    const product = parseProductHtml(html, { ...context, site });
    assert.equal(product.price, expectedPrice, site);
    assert.equal(product.currency, expectedCurrency, site);
    assert.equal(product.rating, expectedRating, site);
    assert.equal(product.reviewCount, expectedCount, site);
  }
});

test('unknown dollar currency, absent ASIN and malformed ratings are not guessed', () => {
  const html = '<!-- SYNTHETIC --><h1 id="productTitle">Synthetic</h1><span id="priceblock_ourprice">$12.50</span><span id="acrPopover">19 out of 5 stars</span>';
  const product = parseProductHtml(html, { asin: 'B0SYNTH001', observedAt });
  assert.equal(product.price, 12.5); assert.equal(product.currency, null); assert.equal(product.rating, null);
  assert.equal(parseProductHtml(html, { observedAt }), null);
});

test('JSON-LD Product graph fallback only trusts product offers and aggregate ratings', () => {
  const productData = { '@type': 'Product', name: 'Synthetic LD item', sku: 'B0SYNTH004', url: '/dp/B0SYNTH004', brand: { '@type': 'Brand', name: 'Synthetic Brand' }, offers: { '@type': 'Offer', price: '19.95', priceCurrency: 'USD', availability: 'https://schema.org/InStock' }, aggregateRating: { ratingValue: '4.2', reviewCount: '1,234' } };
  const html = `<!-- SYNTHETIC --><h1>Unrelated $1 offer</h1><script type="application/ld+json">invalid json</script><script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': [{ '@type': 'WebSite', name: 'Other', offers: { price: 0.01 } }, productData] })}</script>`;
  const product = parseProductHtml(html, { ...context, url: 'https://www.amazon.com/dp/B0SYNTH004' });
  assert.equal(product.asin, 'B0SYNTH004');
  assert.equal(parseProductHtml(html, context), null, 'a different ASIN must not inherit unrelated JSON-LD facts');
  assert.equal(product.title, 'Synthetic LD item');
  assert.equal(product.price, 19.95); assert.equal(product.brand, 'Synthetic Brand'); assert.equal(product.reviewCount, 1234);
  const search = parseSearchHtml(html, context);
  assert.equal(search[0].asin, 'B0SYNTH004'); assert.equal(search[0].price, 19.95);
  assert.equal(parseProductHtml('<script type="application/ld+json">{"@type":"Organization","name":"Not a product"}</script>', context), null);
});

test('CAPTCHA, sign-in and access denied are detected and stop all parsers', async () => {
  const captcha = await fixture('blocked');
  assert.equal(detectBlocked(captcha).code, 'CAPTCHA');
  assert.equal(parseProductHtml(captcha, context), null);
  assert.deepEqual(parseSearchHtml(captcha, context), []);
  assert.deepEqual(parseReviewsHtml(captcha, context), []);
  assert.equal(detectBlocked('<title>Amazon Sign-In</title><form name="signIn"><input id="ap_email"></form>').code, 'SIGN_IN');
  assert.equal(detectBlocked('<title>Access Denied</title><h1>Access Denied</h1>').code, 'ACCESS_DENIED');
  assert.equal(detectBlocked(''), null);
});

test('search cards are deduplicated, ranked and scoped; sponsored is tri-state', async () => {
  const products = parseSearchHtml(await fixture('search'), { ...context, site: 'DE', url: 'https://www.amazon.de/s?k=synthetic' });
  assert.equal(products.length, 3);
  assert.deepEqual(products.map(p => p.asin), ['B0SYNTH001', 'B0SYNTH002', 'B0SYNTH003']);
  assert.deepEqual(products.map(p => p.searchRank), [1, 2, 3]);
  assert.deepEqual(products.map(p => p.sponsored), [true, false, null]);
  assert.equal(products[0].price, 1299.95); assert.equal(products[0].rating, 4.6); assert.equal(products[0].reviewCount, 1234);
  assert.equal(products[1].price, null); assert.equal(products[1].reviewCount, null);
  assert.equal(products[2].title, 'Synthetic image-only card');
  assert.equal(products[0].source.url, 'https://www.amazon.de/s?k=synthetic');
});

test('search rating rows and descriptive subtitles never masquerade as exact counts or brands', () => {
  const html = '<!-- SYNTHETIC --><div data-component-type="s-search-result" data-asin="B0SYNTH001"><h2><a href="/dp/B0SYNTH001">Synthetic card</a></h2><div data-cy="reviews-block"><div class="a-size-small"><span class="a-size-small">4.5</span><i class="a-icon-star-small"><span class="a-icon-alt">4.5 out of 5 stars</span></i><span>(8.5K)</span></div></div><div class="a-row a-size-base a-color-secondary"><span class="a-size-base">Descriptive specifications, not a brand</span></div></div>';
  const [product] = parseSearchHtml(html, context);
  assert.equal(product.rating, 4.5); assert.equal(product.reviewCount, null); assert.equal(product.brand, null);
});

test('best seller cards support linked ASIN, displayed rank, category and duplicate wrappers', () => {
  const html = '<!-- SYNTHETIC --><div id="zg_browseRoot"><span class="zg_selected">Synthetic Tools</span></div><div id="p13n-asin-index-0"><div class="zg-grid-general-faceout"><span class="zg-bdg-text">#12</span><a href="/dp/B0SYNTH005"><div class="p13n-sc-truncate-desktop-type2">Synthetic ranked tool</div></a><span class="p13n-sc-price">$39.00</span></div></div>';
  const [product, ...rest] = parseSearchHtml(html, { ...context, url: 'https://www.amazon.com/gp/bestsellers/tools' });
  assert.equal(rest.length, 0); assert.equal(product.asin, 'B0SYNTH005'); assert.equal(product.bsr, 12); assert.equal(product.searchRank, 12); assert.equal(product.bsrCategory, 'Synthetic Tools'); assert.equal(product.price, 39);
});

test('reviews preserve visible date, review content and verified tri-state; exclude reviewer details', async () => {
  const reviews = parseReviewsHtml(await fixture('reviews'), { ...context, site: 'FR', url: 'https://www.amazon.fr/product-reviews/B0SYNTH001' });
  assert.equal(reviews.length, 3);
  assert.equal(reviews[0].id, 'SYNTH_R1'); assert.equal(reviews[0].asin, 'B0SYNTH001');
  assert.equal(reviews[0].title, 'Useful synthetic item'); assert.equal(reviews[0].text, 'Works well. Easy to use.');
  assert.equal(reviews[0].rating, 4); assert.equal(reviews[0].date, 'Reviewed in France on 7 May 2025'); assert.equal(reviews[0].verifiedPurchase, true);
  assert.equal(reviews[1].rating, null); assert.equal(reviews[1].title, null); assert.equal(reviews[1].verifiedPurchase, false);
  assert.equal(reviews[2].verifiedPurchase, null);
  assert.equal(JSON.stringify(reviews).includes('reviewer name'), false);
});

// Minimal synthetic DOM harness exercises the standalone IIFE, output and guard
// behavior without adding a browser runtime dependency. It is not a live-site test.
function browserHarness(html, href) {
  const $ = cheerio.load(html); const cache = new WeakMap(); const downloads = []; const alerts = []; const blobs = [];
  const wrap = node => {
    if (!node) return null;
    if (cache.has(node)) return cache.get(node);
    const element = {
      nodeType: 1, tagName: (node.name || '').toUpperCase(),
      get hidden() { return $(node).attr('hidden') !== undefined; },
      get parentElement() { return node.parent?.type === 'tag' ? wrap(node.parent) : null; },
      getAttribute: name => $(node).attr(name) ?? null,
      matches: selector => $(node).is(selector),
      querySelectorAll: selector => $(node).find(selector).toArray().map(wrap),
      get innerText() {
        const copy = $(node).clone();
        copy.find('script,style,title,noscript,template,[hidden],[aria-hidden="true"],.a-offscreen,.a-icon-alt,.aok-hidden').remove();
        copy.find('br').replaceWith(' ');
        return copy.text();
      },
      appendChild: child => child,
      remove() {}, click() { downloads.push(this); }
    };
    cache.set(node, element); return element;
  };
  const document = {
    body: wrap($('body')[0]),
    querySelectorAll: selector => $(selector).toArray().map(wrap),
    createElement: name => ({ tagName: name.toUpperCase(), click() { downloads.push(this); }, remove() {} })
  };
  Object.defineProperty(document, 'cookie', { get() { throw new Error('must not read cookies'); } });
  class CaptureURL extends URL {
    static createObjectURL(blob) { blobs.push(blob); return 'blob:synthetic'; }
    static revokeObjectURL() {}
  }
  const globals = { document, location: new URL(href), URL: CaptureURL, Blob, window: { alert: value => alerts.push(value) }, console: { info() {}, warn() {} }, setTimeout: fn => { fn(); return 0; }, getComputedStyle: node => {
    const style = node.getAttribute('style') || '';
    return { display: /display\s*:\s*none/.test(style) || /^(?:TITLE|META|LINK|SCRIPT|STYLE)$/.test(node.tagName) ? 'none' : 'block', visibility: /visibility\s*:\s*hidden/.test(style) ? 'hidden' : 'visible', opacity: /opacity\s*:\s*0(?:;|$)/.test(style) ? '0' : '1' };
  } };
  for (const name of ['fetch', 'XMLHttpRequest', 'localStorage', 'sessionStorage', 'navigator']) Object.defineProperty(globals, name, { get() { throw new Error(`must not access ${name}`); } });
  return { globals, downloads, alerts, blobs };
}
const captureSource = () => readFile(new URL('../browser/capture.js', import.meta.url), 'utf8');

test('browser capture is standalone, visible-only, local download and sanitized provenance', async () => {
  const html = (await fixture('product')).replace('</body>', '<div style="display:none"><span id="personal-token">synthetic-secret</span></div></body>');
  const harness = browserHarness(html, 'https://www.amazon.com/dp/B0SYNTH001?session-id=secret&token=secret#secret');
  const payload = vm.runInNewContext(await captureSource(), harness.globals);
  assert.equal(payload.schemaVersion, 1); assert.equal(payload.kind, 'capture'); assert.equal(payload.products.length, 1);
  assert.equal(payload.products[0].price, 1299.95, 'price fallback reads rendered whole/fraction, not offscreen text');
  assert.equal(payload.products[0].source.kind, 'browser_capture'); assert.equal(payload.url, context.url);
  assert.equal(harness.downloads.length, 1); assert.equal(harness.alerts.length, 0);
  const saved = JSON.parse(await harness.blobs[0].text());
  assert.equal(saved.products[0].asin, 'B0SYNTH001'); assert.equal(JSON.stringify(saved).includes('secret'), false);
});

test('browser stops on CAPTCHA, sign-in, private routes and lookalike hosts without a download', async () => {
  const source = await captureSource();
  const cases = [
    [await fixture('blocked'), context.url],
    ['<form name="signIn"><input type="email"></form>', context.url],
    [await fixture('product'), 'https://www.amazon.com/gp/your-orders'],
    [await fixture('product'), 'https://www.amazon.com/ap/signin'],
    [await fixture('product'), 'https://www.amazon.com.evil.test/dp/B0SYNTH001'],
    [await fixture('product'), 'https://sellercentral.amazon.com/dp/B0SYNTH001']
  ];
  for (const [html, href] of cases) {
    const harness = browserHarness(html, href);
    assert.equal(vm.runInNewContext(source, harness.globals), null, href);
    assert.equal(harness.downloads.length, 0, href); assert.equal(harness.alerts.length, 1, href);
  }
});

test('browser only exports public review fields and does not read hidden JSON-LD', async () => {
  const review = browserHarness(await fixture('reviews'), 'https://www.amazon.fr/product-reviews/B0SYNTH001?session-id=secret&pageNumber=2');
  const payload = vm.runInNewContext(await captureSource(), review.globals);
  assert.equal(payload.reviews.length, 3); assert.equal(payload.reviews[0].source.kind, 'browser_capture');
  assert.equal(payload.reviews[0].rating, null, 'hidden numeric rating is not inferred from star appearance');
  assert.equal(payload.url, 'https://www.amazon.fr/product-reviews/B0SYNTH001?pageNumber=2');
  assert.equal(JSON.stringify(payload).includes('Private-looking'), false);
  const hidden = browserHarness('<script type="application/ld+json">{"@type":"Product","sku":"B0SYNTH001","name":"Hidden","offers":{"price":99}}</script>', context.url);
  assert.equal(vm.runInNewContext(await captureSource(), hidden.globals).products.length, 0);
});

test('browser search capture exports only visible related keywords, deduplicated with no volume claims', async () => {
  const html = (await fixture('search')).replace('</body>', '<div data-component-type="s-related-searches"><a href="/s?k=synthetic+lamp">synthetic  lamp</a><a href="/s?k=synthetic+lamp">SYNTHETIC lamp</a><a hidden href="/s?k=hidden">hidden suggestion</a></div><div class="s-suggestion">visible suggestion</div><a href="/s?k=unrelated">Unrelated navigation</a></body>');
  const harness = browserHarness(html, 'https://www.amazon.de/s?k=synthetic&token=secret');
  const payload = vm.runInNewContext(await captureSource(), harness.globals);
  assert.equal(payload.products.length, 3); assert.equal(payload.keywords.length, 2);
  assert.equal(payload.keywords[0].keyword, 'synthetic lamp'); assert.equal(payload.keywords[1].keyword, 'visible suggestion');
  for (const keyword of payload.keywords) {
    assert.equal(keyword.origin, 'browser_visible'); assert.equal(keyword.searchVolume, null); assert.equal(keyword.cpc, null);
    assert.equal(keyword.source.kind, 'browser_capture'); assert.equal(keyword.site, 'DE');
  }
  assert.equal(JSON.stringify(payload).includes('secret'), false);
});

test('rounded count abbreviations stay unknown instead of becoming false exact counts', () => {
  const html = '<!-- SYNTHETIC --><h1 id="productTitle">Synthetic item</h1><input id="ASIN" value="B0SYNTH001"><span id="acrCustomerReviewText">1.2K ratings</span>';
  assert.equal(parseProductHtml(html, context).reviewCount, null);
});

test('generated bookmarklet is exactly derived from standalone capture bytes and reproducible', async () => {
  const source = await captureSource();
  const html = await readFile(new URL('../browser/index.html', import.meta.url), 'utf8');
  const $ = cheerio.load(html);
  const href = $('#capture-bookmarklet').attr('href');
  assert.equal(decodeURIComponent(href.slice('javascript:void%20'.length)), source);
  assert.equal($('#capture-bookmarklet').attr('draggable'), 'true');
  execFileSync(process.execPath, [new URL('../browser/build.mjs', import.meta.url).pathname, '--check'], { stdio: 'pipe' });
});
