const EMPTY = Object.freeze([]);

function asArray(value) {
  return Array.isArray(value) ? value : EMPTY;
}

function finiteNumber(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

function isMissing(value) {
  return value === null || value === undefined || (typeof value === 'string' && value.trim() === '');
}

function normalized(value) {
  return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function summarize(values) {
  if (!values.length) return { count: 0, min: null, max: null, mean: null, median: null };
  return {
    count: values.length,
    min: Math.min(...values),
    max: Math.max(...values),
    mean: values.reduce((sum, value) => sum + value, 0) / values.length,
    median: median(values)
  };
}

function uniqueProducts(products) {
  const unique = [];
  const seen = new Set();
  let duplicateCount = 0;
  for (const product of asArray(products)) {
    const site = normalized(product?.site).toUpperCase();
    const asin = normalized(product?.asin).toUpperCase();
    const key = site && asin ? `${site}\u0000${asin}` : `incomplete\u0000${unique.length}\u0000${duplicateCount}`;
    if (seen.has(key)) {
      duplicateCount += 1;
      continue;
    }
    seen.add(key);
    unique.push(product ?? {});
  }
  return { unique, duplicateCount };
}

function metricValues(products, key) {
  return products.map((product) => finiteNumber(product?.[key])).filter((value) => value !== null);
}

function missingCoverage(products, fields) {
  const total = products.length;
  return Object.fromEntries(fields.map((field) => {
    const present = products.filter((product) => {
      const value = product?.[field];
      return field === 'bullets' ? Array.isArray(value) && value.length > 0 : !isMissing(value);
    }).length;
    return [field, { present, missing: total - present, missingRate: total ? (total - present) / total : null }];
  }));
}

function priceGroups(products) {
  const groups = new Map();
  for (const product of products) {
    const price = finiteNumber(product?.price);
    if (price === null) continue;
    const site = String(product?.site ?? 'unknown').trim() || 'unknown';
    const currency = String(product?.currency ?? 'unknown').trim() || 'unknown';
    const key = `${site}\u0000${currency}`;
    if (!groups.has(key)) groups.set(key, { site, currency, values: [] });
    groups.get(key).values.push(price);
  }
  return [...groups.values()].map(({ site, currency, values }) => ({
    site,
    currency,
    ...summarize(values),
    values: [...values]
  }));
}

/** Describe a deduplicated product sample. Monetary prices are never pooled across markets/currencies. */
export function analyzeMarket(products) {
  const { unique, duplicateCount } = uniqueProducts(products);
  const brandCounts = new Map();
  for (const product of unique) {
    const brand = String(product?.brand ?? '').trim();
    if (brand) brandCounts.set(brand, (brandCounts.get(brand) ?? 0) + 1);
  }
  const denominator = [...brandCounts.values()].reduce((sum, count) => sum + count, 0);
  const brands = [...brandCounts.entries()]
    .map(([brand, productCount]) => ({
      brand,
      productCount,
      share: denominator ? productCount / denominator : null
    }))
    .sort((a, b) => b.productCount - a.productCount || a.brand.localeCompare(b.brand));
  const cr3 = denominator ? brands.slice(0, 3).reduce((sum, item) => sum + item.share, 0) : null;
  const hhi = denominator ? brands.reduce((sum, item) => sum + item.share ** 2, 0) : null;

  const ratingCounts = new Map();
  for (const value of metricValues(unique, 'rating')) {
    const bucket = Math.max(0, Math.min(5, Math.floor(value)));
    const label = bucket === 5 ? '5' : `${bucket}-${bucket + 0.9}`;
    ratingCounts.set(label, (ratingCounts.get(label) ?? 0) + 1);
  }
  const reviewValues = metricValues(unique, 'reviewCount');
  const reviewBuckets = [
    { label: '0', min: 0, max: 0 },
    { label: '1-9', min: 1, max: 9 },
    { label: '10-49', min: 10, max: 49 },
    { label: '50-99', min: 50, max: 99 },
    { label: '100-499', min: 100, max: 499 },
    { label: '500-999', min: 500, max: 999 },
    { label: '1000+', min: 1000, max: Infinity }
  ].map(({ label, min, max }) => ({
    label,
    count: reviewValues.filter((value) => value >= min && value <= max).length
  }));

  const fields = ['title', 'brand', 'price', 'currency', 'rating', 'reviewCount', 'bsr', 'bullets', 'url', 'observedAt', 'source'];
  return {
    sample: {
      inputCount: asArray(products).length,
      uniqueCount: unique.length,
      duplicateCount
    },
    sampleCount: unique.length,
    priceByMarket: priceGroups(unique),
    metrics: {
      rating: summarize(metricValues(unique, 'rating')),
      reviewCount: summarize(reviewValues),
      bsr: summarize(metricValues(unique, 'bsr'))
    },
    ratingDistribution: [...ratingCounts.entries()].map(([bucket, count]) => ({ bucket, count })),
    reviewCountDistribution: reviewBuckets,
    brandConcentration: {
      basis: 'sample_product_count',
      denominator,
      brands,
      cr3,
      hhi,
      hhiScale10000: hhi === null ? null : hhi * 10000,
      interpretation: 'Sampled product-count concentration only; it is not sales or market-share concentration.'
    },
    missingCoverage: missingCoverage(unique, fields),
    caveats: [
      'Statistics describe only the supplied, deduplicated sample.',
      'Price summaries are grouped by site and currency; currencies are never combined.',
      'Missing values are excluded from metric summaries, not treated as zero.',
      'Brand concentration uses sampled product counts, not sales volume or market share.'
    ]
  };
}

const REVIEW_THEMES = [
  {
    id: 'durability',
    label: 'Durability and quality',
    patterns: [/\b(?:broken|breaks?|cracked|stopped working|fell apart|flimsy|defect(?:ive)?|damaged|rust(?:ed|ing)?)\b/i, /坏了|损坏|破裂|开裂|不耐用|质量差|生锈|故障/u]
  },
  {
    id: 'performance',
    label: 'Performance and effectiveness',
    patterns: [/\b(?:does not work|doesn't work|not working|ineffective|weak|underpowered|poor performance|fails? to)\b/i, /不起作用|不能用|没效果|效果差|无效|性能差|不好使/u]
  },
  {
    id: 'fit_compatibility',
    label: 'Fit and compatibility',
    patterns: [/\b(?:does not fit|doesn't fit|too (?:small|large|big)|incompatible|wrong size|poor fit|does not match)\b/i, /不合适|不匹配|不兼容|太小|太大|尺寸不对|装不上/u]
  },
  {
    id: 'usability',
    label: 'Usability and instructions',
    patterns: [/\b(?:hard to use|difficult to use|confusing|instructions?|setup|assembly|uncomfortable|awkward)\b/i, /难用|不好用|难操作|说明书|安装|组装|不舒服|操作复杂/u]
  },
  {
    id: 'value',
    label: 'Price and value',
    patterns: [/\b(?:overpriced|too expensive|not worth|poor value|waste of money|cheaply made)\b/i, /太贵|不值|不划算|性价比|浪费钱|价格高/u]
  },
  {
    id: 'shipping_packaging',
    label: 'Shipping and packaging',
    patterns: [/\b(?:shipping|delivery|package|packaging|arrived late|missing parts|in transit)\b/i, /配送|物流|包装|运输|送货|迟到|缺件/u]
  }
];

function uniqueReviews(reviews) {
  const seen = new Set();
  const unique = [];
  let duplicateCount = 0;
  for (const review of asArray(reviews)) {
    const id = String(review?.id ?? '').trim();
    const asin = String(review?.asin ?? '').trim().toUpperCase();
    const site = String(review?.site ?? '').trim().toUpperCase();
    const textKey = normalized(review?.text).replace(/\s+/g, ' ');
    const key = id ? `${site}\u0000${asin}\u0000${id}` : `${site}\u0000${asin}\u0000${textKey}`;
    if (seen.has(key)) {
      duplicateCount += 1;
      continue;
    }
    seen.add(key);
    unique.push(review ?? {});
  }
  return { unique, duplicateCount };
}

/** Apply bilingual keyword heuristics to rated low-star review text; findings are sample-only. */
export function analyzeReviews(reviews) {
  const { unique, duplicateCount } = uniqueReviews(reviews);
  const rated = unique.filter((review) => finiteNumber(review?.rating) !== null);
  const lowRated = rated.filter((review) => finiteNumber(review.rating) <= 3);
  const themes = REVIEW_THEMES.map((theme) => {
    const matches = lowRated.filter((review) => theme.patterns.some((pattern) => pattern.test(String(review?.text ?? ''))));
    const seenCitations = new Set();
    const citations = [];
    for (const [index, review] of matches.entries()) {
      const id = String(review?.id ?? '').trim() || `review-${index + 1}`;
      const text = String(review?.text ?? '').trim();
      const key = `${id}\u0000${normalized(text)}`;
      if (seenCitations.has(key)) continue;
      seenCitations.add(key);
      citations.push({ id, text: text.length > 300 ? `${text.slice(0, 297)}...` : text });
      if (citations.length >= 5) break;
    }
    return { id: theme.id, label: theme.label, count: matches.length, citations };
  });

  return {
    method: 'heuristic_lexicon',
    methodDescription: 'Rule-based English/Chinese keyword matching; not machine-learning sentiment analysis.',
    scope: 'Supplied review sample only; do not generalize these counts to the full market.',
    sample: { inputCount: asArray(reviews).length, uniqueCount: unique.length, duplicateCount },
    ratedReviewCount: rated.length,
    unratedReviewCount: unique.length - rated.length,
    lowRatingThreshold: 3,
    lowRatedReviewCount: lowRated.length,
    themes
  };
}

const CATEGORY_RULES = [
  {
    category: 'material',
    reason: '关键词包含材料或材质词。',
    patterns: [/\b(?:stainless steel|steel|aluminum|aluminium|cotton|silicone|bamboo|leather|wooden?|plastic|ceramic|glass|wool|nylon|polyester|linen)\b/i, /不锈钢|钢|铝|棉|硅胶|竹|皮革|木|塑料|陶瓷|玻璃|羊毛|尼龙|聚酯|亚麻/u]
  },
  {
    category: 'scene',
    reason: '关键词包含使用场景或人群词。',
    patterns: [/\b(?:camping|travel|outdoor|office|kitchen|car|home|school|gym|baby|kids?|pet|hiking|beach|garden)\b/i, /露营|旅行|户外|办公室|厨房|汽车|家用|学校|健身|婴儿|儿童|宠物|徒步|海滩|花园/u]
  },
  {
    category: 'attribute',
    reason: '关键词描述尺寸、颜色、外观或其他规格属性。',
    patterns: [/\b(?:small|large|mini|lightweight|compact|portable|waterproof|wireless|rechargeable|black|white|red|blue|size|color|colour|long|short|foldable)\b/i, /小号|大号|迷你|轻便|便携|防水|无线|可充电|黑色|白色|红色|蓝色|尺寸|颜色|长款|短款|折叠/u]
  },
  {
    category: 'function',
    reason: '关键词包含用途、功能或动作词。',
    patterns: [/\b(?:replacement|refill|charger|charging|storage|organizer|cleaning|filter|cutting|cooking|protective|holder|stand|adapter|mount|tool)\b/i, /替换|补充装|充电器|充电|收纳|整理|清洁|过滤|切割|烹饪|防护|支架|适配器|工具/u]
  }
];

function containsTerm(text, term) {
  const needle = normalized(term);
  if (!needle) return false;
  return normalized(text).includes(needle);
}

function classifyOne(keyword, options) {
  const term = typeof keyword === 'string' ? keyword : String(keyword?.keyword ?? '');
  const text = normalized(term);
  const negative = asArray(options.negativeTerms).find((candidate) => containsTerm(text, candidate));
  if (negative) return { category: 'negative', reason: `匹配否定词“${String(negative)}”。` };
  const brand = asArray(options.brands).find((candidate) => containsTerm(text, candidate));
  if (brand) return { category: 'brand', reason: `匹配已知品牌“${String(brand)}”。` };

  for (const rule of CATEGORY_RULES) {
    if (rule.patterns.some((pattern) => pattern.test(term))) return { category: rule.category, reason: rule.reason };
  }

  const seed = String(options.seed ?? '').trim();
  if (seed && containsTerm(text, seed)) return { category: 'core', reason: `包含种子关键词“${seed}”。` };
  return { category: 'other', reason: '未命中否定词、品牌、材质、场景、属性、功能或种子关键词规则。' };
}

/** Classify supplied terms with explainable rules; unavailable metrics remain null. */
export function classifyKeywords(keywords, { seed = '', brands = [], negativeTerms = [] } = {}) {
  return asArray(keywords).map((item) => {
    const keyword = typeof item === 'string' ? item : String(item?.keyword ?? '');
    const classification = classifyOne(item, { seed, brands, negativeTerms });
    const original = typeof item === 'string' ? { keyword: item } : { ...item };
    return {
      ...original,
      keyword,
      category: classification.category,
      reason: classification.reason,
      searchVolume: item && typeof item === 'object' && item.searchVolume !== undefined ? item.searchVolume : null,
      cpc: item && typeof item === 'object' && item.cpc !== undefined ? item.cpc : null
    };
  });
}

/** Audit only observable fields and phrase coverage; recommendations do not assert new product claims. */
export function auditListing(product, { keywords = [] } = {}) {
  const listing = product ?? {};
  const bullets = asArray(listing.bullets).map((value) => String(value ?? ''));
  const checks = [
    { field: 'title', complete: !isMissing(listing.title), recommendation: 'Add the supplied product title.' },
    { field: 'brand', complete: !isMissing(listing.brand), recommendation: 'Add the verified brand name if known.' },
    { field: 'price', complete: finiteNumber(listing.price) !== null, recommendation: 'Add the observed price and its currency.' },
    { field: 'currency', complete: !isMissing(listing.currency), recommendation: 'Record the price currency.' },
    { field: 'bullets', complete: bullets.length > 0, recommendation: 'Add evidence-backed bullet points from the listing.' },
    { field: 'url', complete: !isMissing(listing.url), recommendation: 'Record the source listing URL.' }
  ];
  const text = `${String(listing.title ?? '')}\n${bullets.join('\n')}`;
  const normalizedText = normalized(text);
  const keywordCoverage = asArray(keywords).map((entry) => {
    const keyword = typeof entry === 'string' ? entry : String(entry?.keyword ?? '');
    const covered = Boolean(keyword.trim()) && normalizedText.includes(normalized(keyword));
    return {
      keyword,
      covered,
      suggestion: covered ? null : `Consider placing “${keyword}” in a relevant title or bullet only if it accurately describes the product.`
    };
  });
  return {
    asin: listing.asin ?? null,
    site: listing.site ?? null,
    completeness: {
      completeFieldCount: checks.filter((check) => check.complete).length,
      checkedFieldCount: checks.length,
      checks
    },
    keywordCoverage,
    recommendations: [
      ...checks.filter((check) => !check.complete).map((check) => check.recommendation),
      ...keywordCoverage.filter((item) => !item.covered).map((item) => item.suggestion)
    ],
    method: 'observable-field and literal phrase checks; no product attributes are inferred.'
  };
}

function firstDefined(input, keys) {
  for (const key of keys) {
    if (input?.[key] !== undefined) return input[key];
  }
  return undefined;
}

/** Calculate per-unit contribution from explicit inputs; required absent costs are reported, never guessed. */
export function calculateProfit(input = {}) {
  const price = finiteNumber(firstDefined(input, ['salePrice', 'sellingPrice', 'price']));
  const unitCost = finiteNumber(firstDefined(input, ['unitCost', 'costOfGoods']));
  const shippingCost = finiteNumber(firstDefined(input, ['shippingCost', 'shipping']));
  const fulfillmentFee = finiteNumber(firstDefined(input, ['fulfillmentFee', 'fulfillmentCost']));
  const referralRate = finiteNumber(input.referralRate);
  const advertisingCost = finiteNumber(firstDefined(input, ['adCost', 'advertisingCost', 'adSpend']));
  const reserveInput = firstDefined(input, ['returnReserve', 'returnsReserve']);
  const returnReserve = reserveInput === undefined ? 0 : finiteNumber(reserveInput);
  const currency = isMissing(input.currency) ? null : String(input.currency).trim();
  const components = { salePrice: price, unitCost, shippingCost, fulfillmentFee, referralRate, adCost: advertisingCost, returnReserve };
  const missing = Object.entries({ salePrice: price, unitCost, shippingCost, fulfillmentFee, referralRate, adCost: advertisingCost })
    .filter(([, value]) => value === null)
    .map(([key]) => key);
  if (returnReserve === null) missing.push('returnReserve');
  const invalid = [];
  if (referralRate !== null && (referralRate < 0 || referralRate > 1)) invalid.push('referralRate must be between 0 and 1.');
  if (!currency) invalid.push('currency is required to identify the monetary unit.');
  const complete = missing.length === 0 && invalid.length === 0;
  const referralFee = price !== null && referralRate !== null && referralRate >= 0 && referralRate <= 1 ? price * referralRate : null;
  const profitBeforeAds = complete ? price - unitCost - shippingCost - fulfillmentFee - referralFee - returnReserve : null;
  const profitAfterAds = profitBeforeAds === null ? null : profitBeforeAds - advertisingCost;
  const marginBeforeAds = price > 0 && profitBeforeAds !== null ? profitBeforeAds / price : null;
  const marginAfterAds = price > 0 && profitAfterAds !== null ? profitAfterAds / price : null;
  return {
    currency,
    unit: currency ? `${currency} per unit` : 'per unit; currency missing',
    components,
    missing,
    invalid,
    complete,
    referralFee,
    returnsReserveAssumed: reserveInput === undefined,
    profitBeforeAds,
    profitAfterAds,
    grossMargin: marginBeforeAds,
    contributionMarginAfterAds: marginAfterAds,
    breakEvenACoS: marginBeforeAds,
    breakEvenACoSPercent: marginBeforeAds === null ? null : marginBeforeAds * 100,
    caveats: [
      'Profit is a per-unit contribution estimate using only the supplied inputs.',
      'Break-even ACoS is pre-ad contribution divided by selling price; it is not an observed advertising metric.',
      'An omitted return reserve is treated as zero because that input is explicitly optional.'
    ]
  };
}

function parseTimestamp(value) {
  if (isMissing(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

/** Compare observations chronologically without converting two observations into a forecast. */
export function analyzeHistory(snapshots) {
  const groups = new Map();
  asArray(snapshots).forEach((snapshot, index) => {
    const site = String(snapshot?.site ?? 'unknown');
    const asin = String(snapshot?.asin ?? 'unknown').toUpperCase();
    const key = `${site.toUpperCase()}\u0000${asin}`;
    if (!groups.has(key)) groups.set(key, { site, asin, entries: [] });
    groups.get(key).entries.push({ snapshot: snapshot ?? {}, index });
  });

  const products = [...groups.values()].map(({ site, asin, entries }) => {
    entries.sort((a, b) => {
      const timeA = parseTimestamp(a.snapshot.observedAt);
      const timeB = parseTimestamp(b.snapshot.observedAt);
      if (timeA !== null && timeB !== null) return timeA - timeB || a.index - b.index;
      if (timeA !== null) return -1;
      if (timeB !== null) return 1;
      return a.index - b.index;
    });
    const observations = entries.map(({ snapshot }) => snapshot);
    const first = observations[0] ?? {};
    const last = observations.at(-1) ?? {};
    const firstPrice = finiteNumber(first.price);
    const lastPrice = finiteNumber(last.price);
    const priceComparable = observations.length >= 2 && firstPrice !== null && lastPrice !== null && Boolean(first.currency) && first.currency === last.currency;
    const metricChange = (field) => {
      const before = finiteNumber(first[field]);
      const after = finiteNumber(last[field]);
      return observations.length < 2 || before === null || after === null ? null : after - before;
    };
    const importTimeOnly = observations.some((snapshot) => snapshot.source?.timeBasis === 'import_time' || snapshot.timeBasis === 'import_time');
    const baseInterpretation = observations.length === 2
      ? 'Descriptive change between two observations only; no trend or forecast is asserted.'
      : observations.length < 2
        ? 'Only one observation; change cannot be calculated.'
        : 'Descriptive first-to-last change only; no forecast is asserted.';
    return {
      site,
      asin,
      observationCount: observations.length,
      firstObservedAt: first.observedAt ?? null,
      lastObservedAt: last.observedAt ?? null,
      timeBasis: importTimeOnly ? 'import_time' : null,
      observations: observations.map((snapshot) => ({
        observedAt: snapshot.observedAt ?? null,
        timeBasis: snapshot.source?.timeBasis ?? snapshot.timeBasis ?? null,
        price: finiteNumber(snapshot.price),
        currency: snapshot.currency ?? null,
        rating: finiteNumber(snapshot.rating),
        bsr: finiteNumber(snapshot.bsr)
      })),
      changes: {
        price: priceComparable ? lastPrice - firstPrice : null,
        priceComparable,
        currency: first.currency ?? null,
        rating: metricChange('rating'),
        bsr: metricChange('bsr')
      },
      trend: null,
      forecast: null,
      interpretation: `${importTimeOnly ? 'Timestamp is import time, not the original capture time. ' : ''}${baseInterpretation}`
    };
  });

  return {
    sampleCount: asArray(snapshots).length,
    productCount: products.length,
    products,
    caveats: [
      'Observations are sorted by observedAt where parseable; missing or invalid dates retain stable input order after dated observations.',
      'Price change is omitted if either endpoint is missing or endpoint currencies differ.',
      'Changes are descriptive only; two observations do not establish a trend, and no forecast is produced.'
    ]
  };
}
