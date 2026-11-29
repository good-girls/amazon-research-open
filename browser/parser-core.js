/* Original implementation. Shared by the Cheerio adapter and generated browser capture.
 * Adapters provide all(selector, scope?), text(node), attr(node, name), and root.
 * No networking, browser state, or persistence belongs in this module.
 */
export function createPageParsers(load, { sourceKind = 'public_page' } = {}) {
  const clean = value => String(value ?? '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/gu, ' ').trim();
  const digits = value => clean(value).replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, c => String(c.charCodeAt(0) - 0x6f0)).replace(/[０-９]/g, c => String(c.charCodeAt(0) - 0xff10));
  const asinValue = value => /^[A-Z0-9]{10}$/.test(clean(value).toUpperCase()) ? clean(value).toUpperCase() : null;
  const asinFromUrl = value => asinValue(String(value ?? '').match(/\/(?:dp|gp\/product|gp\/aw\/d|product-reviews)\/([A-Z0-9]{10})(?:[/?#]|$)/i)?.[1]);
  const first = (p, selector, scope) => p.all(selector, scope)[0] ?? null;
  const text = (p, selector, scope) => clean(p.text(first(p, selector, scope)));
  const attribute = (p, selector, name, scope) => clean(p.attr(first(p, selector, scope), name)) || null;
  const fieldText = (p, selector, scope) => {
    for (const n of p.all(selector, scope)) {
      const value = clean(p.text(n)) || clean(p.attr(n, 'aria-label')) || clean(p.attr(n, 'title')) || clean(p.attr(n, 'content'));
      if (value) return value;
    }
    return null;
  };
  const selectText = (p, selectors, scope) => {
    for (const selector of selectors) { const value = fieldText(p, selector, scope); if (value) return value; }
    return null;
  };
  function number(value, integer = false) {
    if (typeof value === 'number') return Number.isFinite(value) && value >= 0 && (!integer || Number.isSafeInteger(value)) ? value : null;
    const normalized = digits(value);
    const match = normalized.match(/[-+]?\d[\d\s.,'’]*/);
    const raw = match?.[0];
    if (!raw) return null;
    if (integer && /^(?:[kmb](?:\b|\+)|万|千)/i.test(normalized.slice(match.index + raw.length))) return null;
    let s = raw.replace(/[\s'’]/g, '');
    if (integer) s = s.replace(/[.,]/g, '');
    else {
      const comma = s.lastIndexOf(','); const dot = s.lastIndexOf('.');
      let decimal = -1;
      if (comma >= 0 && dot >= 0) decimal = Math.max(comma, dot);
      else {
        const index = Math.max(comma, dot);
        if (index >= 0 && /^\d{1,2}$/.test(s.slice(index + 1))) decimal = index;
      }
      s = decimal >= 0 ? `${s.slice(0, decimal).replace(/[.,]/g, '')}.${s.slice(decimal + 1).replace(/[.,]/g, '')}` : s.replace(/[.,]/g, '');
    }
    const result = Number(s);
    return Number.isFinite(result) && result >= 0 ? result : null;
  }
  function rating(value) {
    const s = digits(value);
    const jp = s.match(/5\s*つ星のうち\s*([\d.,]+)/);
    const normal = s.match(/([\d]+(?:[.,]\d+)?)\s*(?:(?:out\s+of|von|sur|de|di|of)\s*5|\/\s*5|つ星)/i);
    const result = number(jp?.[1] ?? normal?.[1] ?? s);
    return result !== null && result <= 5 ? result : null;
  }
  function currency(value, site, explicit) {
    if (/^[A-Z]{3}$/.test(explicit ?? '')) return explicit;
    const s = clean(value);
    const code = s.match(/\b(USD|CAD|AUD|EUR|GBP|JPY|INR|MXN|BRL|SGD|AED|SAR|PLN|SEK|TRY|CNY)\b/i)?.[1];
    if (code) return code.toUpperCase();
    if (/US\s*\$/.test(s)) return 'USD';
    if (/(?:CA|CDN|C)\s*\$/.test(s)) return 'CAD';
    if (/(?:AU|A)\s*\$/.test(s)) return 'AUD';
    if (/MX\s*\$/.test(s)) return 'MXN';
    if (/S\s*\$/.test(s)) return 'SGD';
    if (/R\s*\$/.test(s)) return 'BRL';
    if (s.includes('€')) return 'EUR';
    if (s.includes('£')) return 'GBP';
    if (s.includes('₹')) return 'INR';
    if (/[¥￥]/.test(s)) return site === 'CN' ? 'CNY' : site === 'JP' ? 'JPY' : null;
    if (s.includes('$')) return ({ US: 'USD', CA: 'CAD', AU: 'AUD', MX: 'MXN', BR: 'BRL', SG: 'SGD' })[site] ?? null;
    return null;
  }
  function absolute(value, base) {
    if (!value) return null;
    try { const url = new URL(value, base || undefined); return /^https?:$/.test(url.protocol) ? url.href : null; } catch { return null; }
  }
  function contextFor(p, context = {}) {
    return {
      site: clean(context.site).toUpperCase() || null,
      asin: asinValue(context.asin),
      url: absolute(context.url) || absolute(attribute(p, 'link[rel="canonical"]', 'href')),
      observedAt: clean(context.observedAt) || new Date().toISOString()
    };
  }
  const provenance = c => ({ kind: sourceKind, url: c.url, observedAt: c.observedAt });
  function blocked(p) {
    const heading = selectText(p, ['title', 'h1', 'h2']) || '';
    const body = clean(p.text(p.root));
    if (first(p, '#captchacharacters, form[action*="validateCaptcha"], input[name="cvf_captcha_input"], #captcha, img[src*="captcha"]') || /robot\s+check|captcha|verify\s+(?:that\s+)?you\s+are\s+(?:a\s+)?human/i.test(heading) || (body.length < 10000 && /(?:enter|type)\s+the\s+characters\s+(?:you\s+see|shown)|sorry,?\s+we\s+just\s+need\s+to\s+make\s+sure\s+you(?:'|’)?re\s+not\s+a\s+robot/i.test(body))) return { code: 'CAPTCHA', message: 'Amazon is asking for human verification. Stop and complete it manually; no bypass is attempted.' };
    if (first(p, 'form[name="signIn"], #ap_signin_form, form[action*="/ap/signin"] input[type="password"], #ap_email') || /^(?:amazon\s*[.:-]?\s*)?(?:sign[ -]?in|anmelden|connexion|iniciar sesi[oó]n|accedi|ログイン)(?:\s*[|:–-].*)?$/i.test(heading)) return { code: 'SIGN_IN', message: 'A sign-in page is shown. No account data is collected.' };
    if (/access\s+denied|request\s+(?:was\s+)?blocked|service\s+unavailable|too\s+many\s+requests|forbidden/i.test(heading) || (body.length < 4000 && /(?:you don.t have permission to access|your request has been blocked|access to this page has been denied)/i.test(body))) return { code: 'ACCESS_DENIED', message: 'Amazon denied access to this public page. Stop rather than retrying around the restriction.' };
    return null;
  }
  function jsonProducts(p) {
    const found = [];
    const walk = node => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node || typeof node !== 'object') return;
      const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
      if (types.some(t => String(t).toLowerCase() === 'product')) found.push(node);
      if (node['@graph']) walk(node['@graph']);
      if (node.itemListElement) walk(node.itemListElement);
      if (node.item) walk(node.item);
      if (node.mainEntity) walk(node.mainEntity);
    };
    for (const node of p.all('script[type="application/ld+json"]')) {
      try { walk(JSON.parse(p.text(node))); } catch { /* Invalid JSON-LD is not evidence. */ }
    }
    return found;
  }
  function priceFor(p, scope, detail, c, ld = null) {
    const selectors = detail ? ['#corePriceDisplay_desktop_feature_div .a-price:not(.a-text-price) .a-offscreen', '#corePrice_feature_div .a-price:not(.a-text-price) .a-offscreen', '#apex_desktop .a-price:not(.a-text-price) .a-offscreen', '#priceblock_ourprice', '#priceblock_dealprice', '#priceblock_saleprice', '#price_inside_buybox', '[itemprop="offers"] [itemprop="price"]', 'meta[itemprop="price"]'] : ['.a-price:not(.a-text-price) .a-offscreen', '.p13n-sc-price', '.a-color-price', '[itemprop="offers"] [itemprop="price"]'];
    let raw = selectText(p, selectors, scope);
    if (!raw) {
      const priceNode = first(p, detail ? '#corePriceDisplay_desktop_feature_div .a-price:not(.a-text-price), #corePrice_feature_div .a-price:not(.a-text-price), #apex_desktop .a-price:not(.a-text-price)' : '.a-price:not(.a-text-price)', scope);
      if (priceNode) {
        const whole = text(p, '.a-price-whole', priceNode);
        const fraction = text(p, '.a-price-fraction', priceNode);
        if (whole) raw = `${text(p, '.a-price-symbol', priceNode)}${whole}${fraction ? `${/[.,]$/.test(whole) ? '' : '.'}${fraction}` : ''}`;
      }
    }
    const offer = Array.isArray(ld?.offers) ? ld.offers[0] : ld?.offers;
    if (!raw && (typeof offer?.price === 'number' || typeof offer?.price === 'string')) raw = offer.price;
    const explicit = attribute(p, '[itemprop="priceCurrency"]', 'content', scope) || clean(offer?.priceCurrency).toUpperCase() || null;
    return { price: number(raw), currency: currency(raw, c.site, explicit) };
  }
  function bsrFor(p) {
    const label = /best\s*sellers?\s*rank|best-?seller-?rang|bestseller-?rang|classement\s+des\s+meilleures\s+ventes|clasificaci[oó]n\s+en\s+los\s+m[aá]s\s+vendidos|classifica\s+dei\s+pi[uù]\s+venduti|ranking\s+dos\s+mais\s+vendidos|売れ筋ランキング/i;
    const nodes = p.all('#SalesRank, #detailBullets_feature_div li, #productDetails_detailBullets_sections1 tr, #productDetails_db_sections tr, [data-feature-name="salesRank"]');
    for (const node of nodes) {
      let s = clean(p.text(node));
      if (!label.test(s) && clean(p.attr(node, 'id')) !== 'SalesRank') continue;
      s = s.replace(label, '').replace(/^\s*[:：]\s*/, '');
      const ordinary = s.match(/(?:#|Nr\.?|n[º°o]\.?|No\.?)?\s*([\d][\d.,\s]*)\s+(?:in|en|dans|em)\s+(.+)/i);
      const japanese = s.match(/(.+?)\s*[-：:]\s*([\d][\d.,]*)\s*位/);
      if (ordinary) {
        const category = clean(ordinary[2].replace(/\s*\(.*$/, '').replace(/\s+#\s*\d.*$/, '')) || null;
        return { bsr: number(ordinary[1], true), bsrCategory: category };
      }
      if (japanese) return { bsr: number(japanese[2], true), bsrCategory: clean(japanese[1]) || null };
    }
    return { bsr: null, bsrCategory: null };
  }
  const monthlyPattern = /(?:bought|purchased).*(?:past\s+month|last\s+month)|(?:past\s+month|last\s+month).*bought|(?:gekauft|achats|achet[eé]s?|comprad[oa]s?|acquisti|compras).*(?:mois|monat|mes|mese|m[eê]s)|過去\s*1?か?月.*購入|最近.*購入/i;
  function monthly(p, scope, detail) {
    const explicit = selectText(p, ['#social-proofing-faceout-title-tk_bought', '#socialProofingAsinFaceout_feature_div', '[data-cy="social-proofing-recipe"]', '[data-hook="social-proofing"]'], scope);
    if (explicit && monthlyPattern.test(explicit)) return explicit;
    if (!detail) for (const n of p.all('span.a-size-base, span.a-size-small', scope)) { const s = clean(p.text(n)); if (s.length < 250 && monthlyPattern.test(s)) return s; }
    return null;
  }
  function brandName(value) {
    const s = clean(value).replace(/^(?:visit\s+the|visitez\s+la\s+boutique|besuche\s+den)\s+/i, '').replace(/\s+(?:store|shop)$/i, '').replace(/^(?:brand|marke|marca|marque|ブランド)\s*[:：]\s*/i, '');
    return s || null;
  }
  function detail(p, context = {}) {
    if (blocked(p)) return null;
    const c = contextFor(p, context);
    const ldItems = jsonProducts(p);
    const ldAsin = item => asinValue(item?.asin) || asinValue(item?.sku) || asinValue(item?.productID) || asinFromUrl(item?.url);
    const expectedAsin = asinValue(attribute(p, '#ASIN, input[name="ASIN"]', 'value')) || c.asin || asinFromUrl(c.url);
    // Never combine a known ASIN with a different product's JSON-LD facts.
    const chosen = (expectedAsin ? ldItems.find(item => ldAsin(item) === expectedAsin) || ldItems.find(item => !ldAsin(item)) : ldItems[0]) || null;
    const title = selectText(p, ['#productTitle', '#title #title_feature_div', '#title_feature_div h1', 'h1[itemprop="name"]']) || clean(chosen?.name) || null;
    const asin = expectedAsin || ldAsin(chosen);
    if (!title || !asin || (!first(p, '#productTitle, #title_feature_div, h1[itemprop="name"]') && !chosen)) return null;
    const aggregate = chosen?.aggregateRating;
    const countText = selectText(p, ['#acrCustomerReviewText', '#averageCustomerReviews [data-hook="total-review-count"]', '[itemprop="reviewCount"]']);
    const reviewCount = number(countText ?? aggregate?.reviewCount ?? aggregate?.ratingCount, true);
    const ldBrand = typeof chosen?.brand === 'object' ? chosen.brand?.name : chosen?.brand;
    const bullets = [...new Set(p.all('#feature-bullets li .a-list-item, #featurebullets_feature_div li .a-list-item').map(n => clean(p.text(n))).filter(Boolean))];
    const url = absolute(attribute(p, 'link[rel="canonical"]', 'href'), c.url) || absolute(chosen?.url, c.url) || c.url;
    return {
      asin, site: c.site, title,
      brand: brandName(selectText(p, ['#bylineInfo', '[itemprop="brand"]']) || ldBrand),
      ...priceFor(p, null, true, c, chosen),
      rating: rating(selectText(p, ['#acrPopover', '#averageCustomerReviews [data-hook="rating-out-of-text"]', '#averageCustomerReviews .a-icon-alt', '[itemprop="ratingValue"]']) ?? aggregate?.ratingValue),
      reviewCount, ...bsrFor(p), bullets, monthlyBoughtText: monthly(p, null, true),
      availability: selectText(p, ['#availability', '#outOfStock', '#availabilityInsideBuyBox_feature_div', '[itemprop="availability"]']) || clean((Array.isArray(chosen?.offers) ? chosen.offers[0] : chosen?.offers)?.availability) || null,
      url, observedAt: c.observedAt, source: provenance(c)
    };
  }
  function listing(p, context = {}) {
    if (blocked(p)) return [];
    const c = contextFor(p, context);
    const nodes = p.all('[data-component-type="s-search-result"][data-asin], .s-result-item[data-asin], .zg-grid-general-faceout, .zg-item-immersion, [id^="p13n-asin-index-"]');
    const result = []; const seen = new Set();
    const isBestSeller = /\/(?:gp\/bestsellers|Best-Sellers)(?:[/?-]|$)/i.test(c.url || '');
    const category = isBestSeller ? selectText(p, ['#zg_browseRoot .zg_selected', '#zg_browseRoot .zg-selected', '#zg_banner_text_wrapper h1']) : null;
    for (const node of nodes) {
      const links = p.all('a[href]', node);
      const link = links.find(a => asinFromUrl(p.attr(a, 'href')));
      const href = p.attr(link, 'href');
      const asin = asinValue(p.attr(node, 'data-asin')) || asinFromUrl(href) || asinValue(attribute(p, '[data-asin]', 'data-asin', node));
      if (!asin || seen.has(asin)) continue;
      const title = selectText(p, ['h2 [class*="a-text-normal"]', 'h2 a span', 'h2 span', 'h2', '.p13n-sc-truncate-desktop-type2', '.p13n-sc-truncate', '[class*="line-clamp-3"]', '[class*="line-clamp-2"]'], node) || clean(p.attr(first(p, 'a[href*="/dp/"] img, a[href*="/gp/product/"] img', node), 'alt')) || null;
      if (!title) continue;
      seen.add(asin);
      const count = selectText(p, ['[data-cy="reviews-block"] .a-size-base.s-underline-text', 'a[href*="customerReviews"] .a-size-base.s-underline-text', 'a[href*="product-reviews"] .a-size-base.s-underline-text', '[data-hook="total-review-count"]'], node);
      const sponsoredFlag = clean(p.attr(node, 'data-sponsored')).toLowerCase();
      const sponsoredText = selectText(p, ['.puis-sponsored-label-text', '.s-sponsored-label-text', '[aria-label="Sponsored"]', '[data-component-type="sp-sponsored-result"]'], node);
      const sponsored = sponsoredFlag === 'true' || sponsoredText || /(?:^|\s)AdHolder(?:\s|$)/.test(p.attr(node, 'class') || '') ? true : sponsoredFlag === 'false' ? false : null;
      const badgeRank = number(text(p, '.zg-bdg-text, .zg-badge-text', node), true);
      result.push({
        asin, site: c.site, title, brand: brandName(selectText(p, ['[data-cy="brand-name"]', '[data-hook="product-brand"]'], node)),
        ...priceFor(p, node, false, c),
        rating: rating(selectText(p, ['.a-icon-star-small', '.a-icon-star', '[aria-label*="out of 5"]', '.a-icon-alt', '[data-cy="reviews-ratings-slot"]'], node)),
        reviewCount: number(count, true), bsr: isBestSeller ? badgeRank : null, bsrCategory: isBestSeller ? category : null,
        bullets: [], monthlyBoughtText: monthly(p, node, false), availability: null,
        url: absolute(href, c.url), observedAt: c.observedAt, source: provenance(c), sponsored, searchRank: badgeRank ?? result.length + 1
      });
    }
    if (!nodes.length) for (const ld of jsonProducts(p)) {
      const asin = asinValue(ld.asin) || asinValue(ld.sku) || asinValue(ld.productID) || asinFromUrl(ld.url);
      const title = clean(ld.name);
      if (!asin || !title || seen.has(asin)) continue;
      seen.add(asin);
      const offer = Array.isArray(ld.offers) ? ld.offers[0] : ld.offers;
      result.push({ asin, site: c.site, title, brand: brandName(typeof ld.brand === 'object' ? ld.brand?.name : ld.brand), price: number(offer?.price), currency: currency(offer?.price, c.site, clean(offer?.priceCurrency).toUpperCase()), rating: rating(ld.aggregateRating?.ratingValue), reviewCount: number(ld.aggregateRating?.reviewCount ?? ld.aggregateRating?.ratingCount, true), bsr: null, bsrCategory: null, bullets: [], monthlyBoughtText: null, availability: clean(offer?.availability) || null, url: absolute(ld.url, c.url), observedAt: c.observedAt, source: provenance(c), sponsored: null, searchRank: result.length + 1 });
    }
    return result;
  }
  function reviews(p, context = {}) {
    if (blocked(p)) return [];
    const c = contextFor(p, context); const result = []; const seen = new Set();
    for (const node of p.all('[data-hook="review"], .review[data-review-id], div[id^="customer_review-"]')) {
      const body = selectText(p, ['[data-hook="review-body"]', '.review-text'], node);
      const title = selectText(p, ['[data-hook="review-title"] > span:last-child', '[data-hook="review-title"]', '.review-title'], node);
      if (!body && !title) continue;
      const id = clean(p.attr(node, 'data-review-id')) || clean(p.attr(node, 'id')).replace(/^customer_review-/, '') || null;
      const asin = c.asin || asinValue(p.attr(node, 'data-asin')) || asinFromUrl(c.url);
      const date = selectText(p, ['[data-hook="review-date"]', '.review-date'], node);
      const rawVerified = clean(p.attr(node, 'data-verified-purchase')).toLowerCase();
      const badge = selectText(p, ['[data-hook="avp-badge"]', '[data-hook="verified-purchase"]'], node);
      const verifiedPurchase = rawVerified === 'false' || (badge && /not\s+(?:a\s+)?verified/i.test(badge)) ? false : rawVerified === 'true' || badge ? true : null;
      const review = { id, asin, site: c.site, title, text: body, rating: rating(selectText(p, ['[data-hook="review-star-rating"]', '[data-hook="cmps-review-star-rating"]', '.review-rating', '[data-hook="review-rating"]'], node)), date, verifiedPurchase, observedAt: c.observedAt, source: provenance(c) };
      const key = id ? `id:${id}` : JSON.stringify([asin, title, body, date, review.rating]);
      if (seen.has(key)) continue;
      seen.add(key); result.push(review);
    }
    return result;
  }
  return {
    detectBlocked: html => blocked(load(html)),
    parseProductHtml: (html, context) => detail(load(html), context),
    parseSearchHtml: (html, context) => listing(load(html), context),
    parseReviewsHtml: (html, context) => reviews(load(html), context)
  };
}
