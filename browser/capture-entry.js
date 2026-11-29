// Source for build.mjs; capture.js is the generated, self-contained console IIFE.
function runCapture(createPageParsers) {
  'use strict';
  const sites = { 'amazon.com': 'US', 'amazon.ca': 'CA', 'amazon.co.uk': 'GB', 'amazon.de': 'DE', 'amazon.fr': 'FR', 'amazon.it': 'IT', 'amazon.es': 'ES', 'amazon.com.au': 'AU', 'amazon.co.jp': 'JP', 'amazon.in': 'IN', 'amazon.com.mx': 'MX', 'amazon.com.br': 'BR', 'amazon.sg': 'SG', 'amazon.ae': 'AE', 'amazon.sa': 'SA', 'amazon.nl': 'NL', 'amazon.se': 'SE', 'amazon.pl': 'PL', 'amazon.com.be': 'BE', 'amazon.com.tr': 'TR', 'amazon.ie': 'IE', 'amazon.co.za': 'ZA', 'amazon.eg': 'EG' };
  const stop = message => { console.warn(`[Amazon Research Open] ${message}`); window.alert(`Amazon Research Open\n\n${message}`); return null; };
  const hostname = location.hostname.toLowerCase().replace(/^(?:www|m|smile)\./, '');
  const site = sites[hostname];
  if (!site || location.protocol !== 'https:') return stop('仅支持 Amazon 官方 HTTPS 公共商品、搜索、榜单和评论页面。');
  if (/^\/(?:ap|hz\/your-account|gp\/(?:your-account|your-orders|css|cart)|cart|checkout)(?:\/|$)/i.test(location.pathname)) return stop('已停止：登录、账号、购物车、结账和个人订单页面不在采集范围内。');
  const path = location.pathname;
  const reviewPage = /^\/(?:product-reviews\/[A-Z0-9]{10}|gp\/customer-reviews\/[A-Z0-9]+)/i.test(path);
  const detailPage = /^\/(?:[^/]+\/)?(?:dp|gp\/product|gp\/aw\/d)\/[A-Z0-9]{10}(?:\/|$)/i.test(path);
  const listingPage = /^\/(?:s(?:\/|$)|gp\/search(?:\/|$)|gp\/(?:bestsellers|new-releases|movers-and-shakers|most-wished-for|most-gifted)(?:\/|$)|zgbs(?:\/|$)|Best-Sellers(?:[/-]|$))/i.test(path);
  if (!reviewPage && !detailPage && !listingPage) return stop('当前路径不是受支持的公共商品、搜索、榜单或评论页；未读取或导出个人页面。');
  const visible = node => {
    if (!node || node.nodeType !== 1) return false;
    for (let current = node; current && current.nodeType === 1; current = current.parentElement) {
      if (current.hidden || current.getAttribute('aria-hidden') === 'true' || /^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE|META|LINK|INPUT)$/.test(current.tagName) || current.matches('.a-offscreen, .a-icon-alt, .aok-offscreen, .aok-hidden')) return false;
      const style = getComputedStyle(current);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.opacity === '0') return false;
    }
    return true;
  };
  const parsers = createPageParsers(() => ({
    root: document.body,
    all: (selector, scope) => [...(scope || document).querySelectorAll(selector)].filter(visible),
    text: node => node && visible(node) ? (node.innerText || '') : '',
    attr: (node, name) => node && visible(node) ? node.getAttribute(name) : null
  }), { sourceKind: 'browser_capture' });
  const blocked = parsers.detectBlocked();
  if (blocked) return stop(`${blocked.code}: ${blocked.message}`);
  // Keep only public research parameters. Session IDs, fragments, tracking and tokens are excluded.
  const publicUrl = new URL(location.origin + location.pathname);
  const allowed = listingPage ? ['k', 'i', 's', 'page', 'rh', 'node'] : reviewPage ? ['pageNumber', 'filterByStar', 'sortBy', 'reviewerType', 'formatType'] : [];
  for (const key of allowed) { const value = new URL(location.href).searchParams.get(key); if (value !== null) publicUrl.searchParams.set(key, value); }
  const observedAt = new Date().toISOString();
  const context = { site, url: publicUrl.href, observedAt };
  let products = detailPage ? [parsers.parseProductHtml(undefined, context)].filter(Boolean) : listingPage ? parsers.parseSearchHtml(undefined, context) : [];
  // Product links retain only their public path, never query parameters copied from the page.
  products = products.map(product => {
    if (product.url) { try { const url = new URL(product.url); product.url = url.origin + url.pathname; } catch { product.url = null; } }
    return product;
  });
  const reviews = reviewPage ? parsers.parseReviewsHtml(undefined, context) : [];
  const keywords = []; const seenKeywords = new Set();
  if (listingPage) {
    const selector = '[data-component-type="s-related-searches"] a[href], .s-related-searches a[href], #relatedSearches a[href], #search-suggestions a[href], .s-suggestion, #sac-autocomplete-results-container [role="option"], #nav-flyout-searchAjax [role="option"]';
    for (const node of [...document.querySelectorAll(selector)].filter(visible)) {
      const keyword = (node.innerText || '').replace(/\s+/gu, ' ').trim();
      const key = keyword.normalize('NFKC').toLocaleLowerCase();
      if (!keyword || keyword.length > 200 || seenKeywords.has(key)) continue;
      seenKeywords.add(key);
      keywords.push({ keyword, site, origin: 'browser_visible', searchVolume: null, cpc: null, source: { kind: 'browser_capture', url: publicUrl.href, observedAt } });
    }
  }
  const payload = { schemaVersion: 1, kind: 'capture', site, observedAt, url: publicUrl.href, products, reviews, keywords };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
  const downloadUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = downloadUrl;
  link.download = `amazon-${site.toLowerCase()}-${observedAt.replace(/[:.]/g, '-')}.json`;
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(downloadUrl), 30000);
  console.info(`[Amazon Research Open] 已导出 ${products.length} 个商品、${reviews.length} 条公开评论。仅当前已显示 DOM；未加载新页面或发送请求。`);
  return payload;
}
