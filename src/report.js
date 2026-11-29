import { randomUUID } from 'node:crypto';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

const asArray = (value) => Array.isArray(value) ? value : [];
const text = (value, fallback = '') => value === null || value === undefined ? fallback : String(value);
const finite = (value) => {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : null;
};
const fmt = (value, digits = 2) => {
  const number = finite(value);
  return number === null ? 'Unavailable' : Number(number.toFixed(digits)).toString();
};
const escapeHtml = (value) => text(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const escapeMarkdown = (value) => text(value, '—').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('|', '\\|').replace(/[\r\n]+/g, ' ');
const safeUrl = (value) => {
  try {
    const url = new URL(String(value));
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
};
const formatPrice = (price, currency) => finite(price) === null ? 'Unavailable' : `${fmt(price)}${currency ? ` ${text(currency)}` : ''}`;
const searchVolumeDisplay = (item) => item.searchVolume === null || item.searchVolume === undefined
  ? 'Unavailable'
  : `${text(item.searchVolume)} (period: ${text(item.searchVolumePeriod, 'unspecified')})`;
const cpcDisplay = (item) => item.cpc === null || item.cpc === undefined
  ? 'Unavailable'
  : `${text(item.cpc)} ${text(item.cpcCurrency, 'currency unknown')} (period: ${text(item.cpcPeriod, 'unspecified')})`;

function hasImportTime(data) {
  const sources = [
    ...asArray(data.products).map((item) => item?.source),
    ...asArray(data.reviews).map((item) => item?.source),
    ...asArray(data.keywords).map((item) => item?.source),
    ...asArray(data.sources),
    ...asArray(data.history?.products).flatMap((item) => [item, ...asArray(item?.observations)])
  ];
  return sources.some((source) => source?.timeBasis === 'import_time' || source?.source?.timeBasis === 'import_time');
}

function sourceTimeLabel(source) {
  if (source?.timeBasis === 'import_time') return 'import_time (import timestamp, not original capture time)';
  return source?.timeBasis ?? (source?.kind === 'public_page' ? 'public page capture time' : 'time basis unavailable');
}

function dateRange(data) {
  const dates = [];
  for (const product of asArray(data.products)) if (product?.observedAt) dates.push(String(product.observedAt));
  for (const review of asArray(data.reviews)) if (review?.observedAt) dates.push(String(review.observedAt));
  for (const product of asArray(data.history?.products)) {
    for (const observation of asArray(product?.observations)) if (observation?.observedAt) dates.push(String(observation.observedAt));
  }
  if (!dates.length) return 'Unavailable (no observation dates supplied)';
  dates.sort((a, b) => {
    const ta = Date.parse(a);
    const tb = Date.parse(b);
    if (Number.isFinite(ta) && Number.isFinite(tb)) return ta - tb;
    return a.localeCompare(b);
  });
  const range = dates[0] === dates.at(-1) ? dates[0] : `${dates[0]} to ${dates.at(-1)}`;
  return hasImportTime(data) ? `${range} (includes import-time timestamps, not necessarily original observations)` : range;
}

function unavailableItems(data) {
  const supplied = data.capabilities?.unavailableData ?? data.capabilities?.unavailable;
  if (Array.isArray(supplied) && supplied.length) return supplied.map((item) => typeof item === 'string' ? item : item?.name ?? JSON.stringify(item));
  return [
    'Sales volume and revenue are not inferred from rank, reviews, or other proxies.',
    'Keyword search volume and CPC remain unavailable unless explicitly present in the supplied source data.',
    'Historical observations before the supplied collection window are unavailable.',
    'Competitor advertising spend and full-market share are not measured by this sample.'
  ];
}

function marketTableRows(market) {
  const brands = asArray(market?.brandConcentration?.brands);
  if (!brands.length) return 'Brand observations are unavailable in this sample.';
  return [
    '| Brand | Sample products | Sample share |',
    '|---|---:|---:|',
    ...brands.map((item) => `| ${escapeMarkdown(item.brand)} | ${escapeMarkdown(item.productCount)} | ${finite(item.share) === null ? '—' : `${fmt(item.share * 100, 1)}%`} |`)
  ].join('\n');
}

function productMarkdownRows(products) {
  const header = '| ASIN | Site | Title | Brand | Price | Rating | Reviews | BSR | Observed | Source time basis |';
  const divider = '|---|---|---|---|---:|---:|---:|---:|---|---|';
  const rows = asArray(products).map((product) => `| ${escapeMarkdown(product.asin)} | ${escapeMarkdown(product.site)} | ${escapeMarkdown(product.title)} | ${escapeMarkdown(product.brand)} | ${escapeMarkdown(formatPrice(product.price, product.currency))} | ${escapeMarkdown(product.rating ?? '—')} | ${escapeMarkdown(product.reviewCount ?? '—')} | ${escapeMarkdown(product.bsr ?? '—')} | ${escapeMarkdown(product.observedAt)} | ${escapeMarkdown(sourceTimeLabel(product.source))} |`);
  return [header, divider, ...(rows.length ? rows : ['| — | — | No products supplied | — | — | — | — | — | — | — |'])].join('\n');
}

function keywordMarkdownRows(keywords) {
  const header = '| Keyword | Origin | Category | Search volume | CPC |';
  const divider = '|---|---|---|---:|---:|';
  const rows = asArray(keywords).map((keyword) => `| ${escapeMarkdown(keyword.keyword)} | ${escapeMarkdown(keyword.origin)} | ${escapeMarkdown(keyword.category)} | ${escapeMarkdown(searchVolumeDisplay(keyword))} | ${escapeMarkdown(cpcDisplay(keyword))} |`);
  return [header, divider, ...(rows.length ? rows : ['| — | — | No keywords supplied | — | — |'])].join('\n');
}

function reviewMarkdownRows(reviewAnalysis) {
  const rows = [];
  for (const theme of asArray(reviewAnalysis?.themes)) {
    for (const citation of asArray(theme.citations)) rows.push(`- **${escapeMarkdown(theme.label)}** (${escapeMarkdown(theme.count)} matches); review ${escapeMarkdown(citation.id)}: “${escapeMarkdown(citation.text)}”`);
  }
  return rows.length ? rows.join('\n') : 'No matched low-rating review themes in the supplied sample.';
}

function historyMarkdownRows(history) {
  const products = Array.isArray(history) ? history : asArray(history?.products);
  if (!products.length) return 'No history observations supplied.';
  return products.map((item) => `- ${escapeMarkdown(item.asin)} (${escapeMarkdown(item.site)}): price change ${escapeMarkdown(item.changes?.price ?? 'Unavailable')} ${escapeMarkdown(item.changes?.currency ?? '')}; rating change ${escapeMarkdown(item.changes?.rating ?? 'Unavailable')}; BSR change ${escapeMarkdown(item.changes?.bsr ?? 'Unavailable')}. ${escapeMarkdown(item.interpretation ?? 'Descriptive change only; no forecast.')}`).join('\n');
}

/** Render a Markdown report using only supplied data and explicit sample limitations. */
export function renderMarkdown(data = {}) {
  const market = data.market ?? {};
  const sample = market.sample ?? {};
  const concentration = market.brandConcentration ?? {};
  const warnings = asArray(data.warnings);
  const sources = asArray(data.sources);
  const missingData = unavailableItems(data);
  const lines = [
    `# ${escapeMarkdown(data.title ?? 'Amazon Research Report')}`,
    '',
    `- Generated: ${escapeMarkdown(data.generatedAt ?? 'Unavailable')}`,
    `- Site: ${escapeMarkdown(data.site ?? 'Unavailable')}`,
    `- Query: ${escapeMarkdown(data.query ?? 'Unavailable')}`,
    `- Sample observation range: ${escapeMarkdown(dateRange(data))}`,
    `- Products supplied: ${escapeMarkdown(asArray(data.products).length)} (unique market sample: ${escapeMarkdown(sample.uniqueCount ?? asArray(data.products).length)})`,
    `- Reviews supplied: ${escapeMarkdown(asArray(data.reviews).length)}; keywords supplied: ${escapeMarkdown(asArray(data.keywords).length)}`,
    '',
    '## Sample Market',
    '',
    `Brand concentration is by sampled product count, not sales market share. CR3: ${concentration.cr3 === null || concentration.cr3 === undefined ? 'Unavailable' : `${fmt(concentration.cr3 * 100, 1)}%`}; HHI: ${fmt(concentration.hhi)}${concentration.hhiScale10000 === null || concentration.hhiScale10000 === undefined ? '' : ` (${fmt(concentration.hhiScale10000, 0)} on 0–10,000 scale)`}.`,
    '',
    marketTableRows(market),
    '',
    '### Price by Site and Currency',
    '',
    '| Site | Currency | Count | Min | Median | Mean | Max |',
    '|---|---|---:|---:|---:|---:|---:|',
    ...(asArray(market.priceByMarket).length ? asArray(market.priceByMarket).map((group) => `| ${escapeMarkdown(group.site)} | ${escapeMarkdown(group.currency)} | ${escapeMarkdown(group.count)} | ${fmt(group.min)} | ${fmt(group.median)} | ${fmt(group.mean)} | ${fmt(group.max)} |`) : ['| — | — | 0 | — | — | — | — |']),
    '',
    '### Rating and Review-Count Distribution',
    '',
    `Rating sample: ${fmt(market.metrics?.rating?.count, 0)} rated products; mean ${fmt(market.metrics?.rating?.mean)}, median ${fmt(market.metrics?.rating?.median)}.`,
    '',
    '| Rating bucket | Products |',
    '|---|---:|',
    ...(asArray(market.ratingDistribution).length ? asArray(market.ratingDistribution).map((item) => `| ${escapeMarkdown(item.bucket)} | ${escapeMarkdown(item.count)} |`) : ['| — | 0 |']),
    '',
    '| Review-count bucket | Products |',
    '|---|---:|',
    ...(asArray(market.reviewCountDistribution).length ? asArray(market.reviewCountDistribution).map((item) => `| ${escapeMarkdown(item.label)} | ${escapeMarkdown(item.count)} |`) : ['| — | 0 |']),
    '',
    '### Data Coverage',
    '',
    '| Field | Present | Missing | Missing rate |',
    '|---|---:|---:|---:|',
    ...Object.entries(market.missingCoverage ?? {}).map(([field, item]) => `| ${escapeMarkdown(field)} | ${escapeMarkdown(item.present)} | ${escapeMarkdown(item.missing)} | ${finite(item.missingRate) === null ? '—' : `${fmt(item.missingRate * 100, 1)}%`} |`),
    '',
    '## Product Sample',
    '',
    productMarkdownRows(data.products),
    '',
    '## Low-Rating Review Themes',
    '',
    `Rule-based heuristic; low rating means rating ≤ ${escapeMarkdown(data.reviewAnalysis?.lowRatingThreshold ?? 3)}. Rated in sample: ${escapeMarkdown(data.reviewAnalysis?.ratedReviewCount ?? 0)}; low-rated: ${escapeMarkdown(data.reviewAnalysis?.lowRatedReviewCount ?? 0)}. Counts and quotes below describe the supplied sample only.`,
    '',
    reviewMarkdownRows(data.reviewAnalysis),
    '',
    '## Keywords',
    '',
    keywordMarkdownRows(data.keywords),
    '',
    '## Listing Audits',
    '',
    ...(asArray(data.listingAudits).length ? asArray(data.listingAudits).map((audit) => `- ${escapeMarkdown(audit.asin)} (${escapeMarkdown(audit.site)}): ${escapeMarkdown(audit.completeness?.completeFieldCount ?? 0)}/${escapeMarkdown(audit.completeness?.checkedFieldCount ?? 0)} checked fields complete; ${escapeMarkdown(asArray(audit.keywordCoverage).filter((item) => item.covered).length)} keyword phrases covered.`) : ['No listing audits supplied.']),
    '',
    '## Historical Changes',
    '',
    historyMarkdownRows(data.history),
    '',
    '## Unavailable Data and Scope',
    '',
    ...missingData.map((item) => `- ${escapeMarkdown(item)}`),
    '- Missing fields are unavailable, not zero; observations are not extrapolated to the full Amazon market.',
    '',
    '## Warnings',
    '',
    ...(warnings.length ? warnings.map((warning) => `- ${escapeMarkdown(typeof warning === 'string' ? warning : warning.message ?? JSON.stringify(warning))}`) : ['- No additional warnings supplied.']),
    '',
    '## Sources',
    '',
    ...(sources.length ? sources.map((source) => `- ${escapeMarkdown(source.label ?? source.kind ?? 'Source')}: ${escapeMarkdown(source.url ?? 'URL unavailable')} (${escapeMarkdown(source.observedAt ?? 'date unavailable')}; ${escapeMarkdown(sourceTimeLabel(source))})`) : ['- No source list supplied.']),
    ''
  ];
  return lines.join('\n');
}

function svgBarChart(title, rows, { valueKey = 'count', labelKey = 'label', color = '#167c80' } = {}) {
  const width = 680;
  const rowHeight = 30;
  const height = Math.max(94, 56 + rows.length * rowHeight);
  const plotX = 238;
  const plotWidth = 360;
  const max = Math.max(1, ...rows.map((row) => Math.max(0, finite(row[valueKey]) ?? 0)));
  const body = rows.length ? rows.map((row, index) => {
    const y = 45 + index * rowHeight;
    const value = Math.max(0, finite(row[valueKey]) ?? 0);
    const barWidth = Math.max(value > 0 ? 2 : 0, (value / max) * plotWidth);
    const label = text(row[labelKey], '—');
    return `<text x="12" y="${y + 15}" class="chart-label">${escapeHtml(label.length > 32 ? `${label.slice(0, 29)}...` : label)}</text><rect x="${plotX}" y="${y}" width="${barWidth.toFixed(2)}" height="18" rx="2" fill="${color}"/><text x="${Math.min(width - 24, plotX + barWidth + 8)}" y="${y + 14}" class="chart-value">${fmt(value, 1)}</text>`;
  }).join('') : '<text x="12" y="62" class="chart-empty">No observations supplied</text>';
  return `<figure class="chart"><figcaption>${escapeHtml(title)}</figcaption><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(title)}"><title>${escapeHtml(title)}</title>${body}</svg></figure>`;
}

function productTableHtml(products) {
  const rows = asArray(products).map((product) => {
    const url = safeUrl(product.url);
    const title = escapeHtml(product.title ?? 'Untitled');
    const linkedTitle = url ? `<a href="${escapeHtml(url)}" rel="noreferrer">${title}</a>` : title;
    const source = product.source ?? {};
    const sourceUrl = safeUrl(source.url);
    const sourceLink = sourceUrl ? `<a href="${escapeHtml(sourceUrl)}" rel="noreferrer">${escapeHtml(source.label ?? source.kind ?? 'Source')}</a>` : escapeHtml(source.label ?? source.kind ?? '—');
    return `<tr><td>${escapeHtml(product.asin ?? '—')}</td><td>${escapeHtml(product.site ?? '—')}</td><td>${linkedTitle}</td><td>${escapeHtml(product.brand ?? '—')}</td><td>${escapeHtml(formatPrice(product.price, product.currency))}</td><td>${escapeHtml(product.rating ?? '—')}</td><td>${escapeHtml(product.reviewCount ?? '—')}</td><td>${escapeHtml(product.bsr ?? '—')}</td><td>${escapeHtml(product.observedAt ?? '—')}</td><td>${escapeHtml(sourceTimeLabel(source))}</td><td>${sourceLink}</td></tr>`;
  });
  return `<div class="table-wrap"><table><thead><tr><th>ASIN</th><th>Site</th><th>Title</th><th>Brand</th><th>Price</th><th>Rating</th><th>Reviews</th><th>BSR</th><th>Observed</th><th>Source time basis</th><th>Source</th></tr></thead><tbody>${rows.length ? rows.join('') : '<tr><td colspan="11">No products supplied</td></tr>'}</tbody></table></div>`;
}

function keywordTableHtml(keywords) {
  const rows = asArray(keywords).map((item) => `<tr><td>${escapeHtml(item.keyword ?? '')}</td><td>${escapeHtml(item.origin ?? '—')}</td><td><span class="category">${escapeHtml(item.category ?? '—')}</span></td><td>${escapeHtml(searchVolumeDisplay(item))}</td><td>${escapeHtml(cpcDisplay(item))}</td><td>${escapeHtml(item.reason ?? '—')}</td></tr>`);
  return `<div class="table-wrap"><table><thead><tr><th>Keyword</th><th>Origin</th><th>Category</th><th>Search volume</th><th>CPC</th><th>Classification reason</th></tr></thead><tbody>${rows.length ? rows.join('') : '<tr><td colspan="6">No keywords supplied</td></tr>'}</tbody></table></div>`;
}

function reviewThemesHtml(reviewAnalysis) {
  const themes = asArray(reviewAnalysis?.themes);
  return `<div class="review-themes">${themes.length ? themes.map((theme) => `<section class="theme"><h3>${escapeHtml(theme.label)} <span>${escapeHtml(theme.count ?? 0)}</span></h3>${asArray(theme.citations).length ? `<ul>${theme.citations.map((citation) => `<li><strong>${escapeHtml(citation.id)}</strong> “${escapeHtml(citation.text)}”</li>`).join('')}</ul>` : '<p class="muted">No matching citations</p>'}</section>`).join('') : '<p>No review analysis supplied.</p>'}</div>`;
}

function listingAuditHtml(audits) {
  if (!asArray(audits).length) return '<p>No listing audits supplied.</p>';
  return asArray(audits).map((audit) => `<section class="audit"><h3>${escapeHtml(audit.asin ?? 'Unknown ASIN')} · ${escapeHtml(audit.site ?? 'Unknown site')}</h3><p>${escapeHtml(audit.completeness?.completeFieldCount ?? 0)} of ${escapeHtml(audit.completeness?.checkedFieldCount ?? 0)} fields complete</p><ul>${asArray(audit.recommendations).map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul></section>`).join('');
}

function historyHtml(history) {
  const products = Array.isArray(history) ? history : asArray(history?.products);
  if (!products.length) return '<p>No history observations supplied.</p>';
  const rows = products.map((item) => `<tr><td>${escapeHtml(item.asin ?? '—')}</td><td>${escapeHtml(item.site ?? '—')}</td><td>${escapeHtml(item.observationCount ?? '—')}</td><td>${escapeHtml(item.changes?.price ?? 'Unavailable')} ${escapeHtml(item.changes?.currency ?? '')}</td><td>${escapeHtml(item.changes?.rating ?? 'Unavailable')}</td><td>${escapeHtml(item.changes?.bsr ?? 'Unavailable')}</td><td>${escapeHtml(item.interpretation ?? 'Descriptive only; no forecast asserted.')}</td></tr>`);
  return `<div class="table-wrap"><table><thead><tr><th>ASIN</th><th>Site</th><th>Observations</th><th>Price change</th><th>Rating change</th><th>BSR change</th><th>Interpretation</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

function jsonForHtml(data) {
  return JSON.stringify(data).replaceAll('&', '\\u0026').replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
}

/** Render a self-contained HTML dashboard with inline SVG and no external assets or scripts. */
export function renderHtml(data = {}) {
  const market = data.market ?? {};
  const brands = asArray(market.brandConcentration?.brands).slice(0, 10).map((brand) => ({ label: brand.brand, count: brand.productCount }));
  const themes = asArray(data.reviewAnalysis?.themes).map((theme) => ({ label: theme.label, count: theme.count }));
  const priceGroups = asArray(market.priceByMarket);
  const priceCharts = priceGroups.map((group) => svgBarChart(`Observed prices · ${text(group.site)} · ${text(group.currency)}`, asArray(group.values).map((value, index) => ({ label: `Sample ${index + 1}`, value })), { valueKey: 'value', color: '#c45d37' })).join('');
  const warnings = asArray(data.warnings);
  const warningsHtml = warnings.length ? `<ul>${warnings.map((warning) => `<li>${escapeHtml(typeof warning === 'string' ? warning : warning.message ?? JSON.stringify(warning))}</li>`).join('')}</ul>` : '<p>No additional warnings supplied.</p>';
  const sources = asArray(data.sources);
  const sourcesHtml = sources.length ? `<ul>${sources.map((source) => {
    const url = safeUrl(source.url);
    const label = escapeHtml(source.label ?? source.kind ?? 'Source');
    return `<li>${url ? `<a href="${escapeHtml(url)}" rel="noreferrer">${label}</a>` : label} · ${escapeHtml(source.observedAt ?? 'date unavailable')} · ${escapeHtml(sourceTimeLabel(source))}</li>`;
  }).join('')}</ul>` : '<p>No source list supplied.</p>';
  const missingCoverage = Object.entries(market.missingCoverage ?? {}).map(([field, item]) => `<tr><td>${escapeHtml(field)}</td><td>${escapeHtml(item.present)}</td><td>${escapeHtml(item.missing)}</td><td>${finite(item.missingRate) === null ? 'Unavailable' : `${fmt(item.missingRate * 100, 1)}%`}</td></tr>`).join('');
  const ratingRows = asArray(market.ratingDistribution).map((item) => ({ label: item.bucket, count: item.count }));
  const reviewRows = asArray(market.reviewCountDistribution).map((item) => ({ label: item.label, count: item.count }));
  const unavailableHtml = unavailableItems(data).map((item) => `<li>${escapeHtml(item)}</li>`).join('');
  const brandNote = market.brandConcentration?.cr3 === null || market.brandConcentration?.cr3 === undefined ? 'Unavailable' : `${fmt(market.brandConcentration.cr3 * 100, 1)}%`;
  const hhi = fmt(market.brandConcentration?.hhi);
  const title = data.title ?? 'Amazon Research Report';
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
:root{color-scheme:light;--ink:#202a33;--muted:#5a6872;--line:#d9e0e4;--surface:#f4f7f7;--teal:#167c80;--red:#b84c34;--link:#145c73}*{box-sizing:border-box}body{margin:0;background:#fff;color:var(--ink);font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}header{padding:24px max(20px,calc((100vw - 1280px)/2));border-bottom:1px solid var(--line);background:var(--surface)}h1{font-size:24px;line-height:1.25;margin:0 0 14px;overflow-wrap:anywhere}.meta{display:flex;flex-wrap:wrap;gap:8px 24px;color:var(--muted)}main{max-width:1280px;margin:auto;padding:0 20px 48px}section{padding:22px 0;border-bottom:1px solid var(--line)}h2{font-size:18px;margin:0 0 14px}h3{font-size:14px;margin:0 0 8px}.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:18px;margin:16px 0}.stat{border-left:3px solid var(--teal);padding-left:12px}.stat strong{display:block;font-size:21px;font-variant-numeric:tabular-nums}.stat span,.muted{color:var(--muted)}.charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:16px}.chart{margin:0;padding:12px 0;min-width:0}.chart figcaption{font-weight:650;margin-bottom:6px}.chart svg{display:block;width:100%;height:auto;max-height:420px}.chart-label{font:12px system-ui,sans-serif;fill:var(--ink)}.chart-value{font:11px system-ui,sans-serif;fill:var(--muted)}.chart-empty{font:13px system-ui,sans-serif;fill:var(--muted)}.table-wrap{overflow-x:auto}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{text-align:left;vertical-align:top;padding:8px 10px;border-bottom:1px solid var(--line)}th{background:var(--surface);font-weight:650;white-space:nowrap}td{overflow-wrap:anywhere}.review-themes{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:16px}.theme,.audit{padding:12px 0;border-top:1px solid var(--line)}.theme h3 span{font-variant-numeric:tabular-nums;color:var(--muted);margin-left:5px}.theme ul,.audit ul{padding-left:20px;margin:8px 0}.theme li,.audit li{margin:6px 0;overflow-wrap:anywhere}.category{display:inline-block;background:#e8f3f2;color:#165d60;padding:2px 6px;border-radius:3px}a{color:var(--link);text-decoration-thickness:1px;text-underline-offset:2px}.notice{border-left:3px solid var(--red);padding:8px 12px;background:#fcf5f2}.foot{color:var(--muted);font-size:12px;padding:16px 0} @media(max-width:600px){header{padding:18px 16px}main{padding:0 16px 32px}.meta{display:grid;gap:5px}th,td{padding:7px 8px}}
</style>
</head>
<body>
<header><h1>${escapeHtml(title)}</h1><div class="meta"><span>Generated: ${escapeHtml(data.generatedAt ?? 'Unavailable')}</span><span>Site: ${escapeHtml(data.site ?? 'Unavailable')}</span><span>Query: ${escapeHtml(data.query ?? 'Unavailable')}</span><span>Observation range: ${escapeHtml(dateRange(data))}</span></div></header>
<main>
<section><h2>Sample overview</h2><div class="stats"><div class="stat"><strong>${escapeHtml(asArray(data.products).length)}</strong><span>Products supplied</span></div><div class="stat"><strong>${escapeHtml(market.sample?.uniqueCount ?? asArray(data.products).length)}</strong><span>Unique products in market analysis</span></div><div class="stat"><strong>${escapeHtml(asArray(data.reviews).length)}</strong><span>Reviews supplied</span></div><div class="stat"><strong>${escapeHtml(asArray(data.keywords).length)}</strong><span>Keywords supplied</span></div><div class="stat"><strong>${escapeHtml(brandNote)}</strong><span>Brand CR3 by sample product count</span></div><div class="stat"><strong>${escapeHtml(hhi)}</strong><span>Brand HHI by sample product count</span></div></div><p class="notice">Sample product-count concentration is not sales market share. Missing values are unavailable, not zero.</p></section>
<section><h2>Observed market distributions</h2><div class="charts">${svgBarChart('Sample brand counts', brands.map((row) => ({ label: row.label, count: row.count })))}${svgBarChart('Rating buckets', ratingRows, { color: '#2e7d5b' })}${svgBarChart('Review-count buckets', reviewRows, { color: '#346c98' })}${priceCharts}</div><p class="muted">Price plots are separated by site and currency. They show only observed sample prices; no currency conversion is applied.</p></section>
<section><h2>Data coverage</h2><div class="table-wrap"><table><thead><tr><th>Field</th><th>Present</th><th>Missing</th><th>Missing rate</th></tr></thead><tbody>${missingCoverage || '<tr><td colspan="4">No coverage analysis supplied</td></tr>'}</tbody></table></div></section>
<section><h2>Product sample</h2>${productTableHtml(data.products)}</section>
<section><h2>Low-rating review themes</h2><p class="muted">Rule-based English/Chinese keyword heuristics. Low rating means rating ≤ ${escapeHtml(data.reviewAnalysis?.lowRatingThreshold ?? 3)}; these sample counts do not represent the full market.</p>${reviewThemesHtml(data.reviewAnalysis)}</section>
<section><h2>Keywords</h2>${keywordTableHtml(data.keywords)}</section>
<section><h2>Listing audits</h2>${listingAuditHtml(data.listingAudits)}</section>
<section><h2>Historical changes</h2><p class="muted">Descriptive observations only. Two points do not establish a trend; no prediction is made.</p>${historyHtml(data.history)}</section>
<section><h2>Unavailable data and scope</h2><ul>${unavailableHtml}<li>Sales, review, and keyword statistics describe supplied samples only, not the full Amazon market.</li></ul></section>
<section><h2>Warnings</h2>${warningsHtml}</section>
<section><h2>Sources</h2>${sourcesHtml}</section>
<p class="foot">All dates and claims are taken from the supplied report data. This dashboard contains no external scripts, fonts, or CDN assets.</p>
</main>
<script type="application/json" id="report-data">${jsonForHtml(data)}</script>
</body></html>`;
  return html;
}

function valueForCsv(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return value;
}

function csvCell(value) {
  const raw = valueForCsv(value);
  const stringValue = String(raw);
  const safe = typeof raw === 'string' && /^[\s\u0000-\u001f]*[=+\-@]/.test(stringValue) ? `'${stringValue}` : stringValue;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

function toCsv(headers, rows) {
  return [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function productsCsv(data) {
  const headers = ['asin', 'site', 'title', 'brand', 'price', 'currency', 'rating', 'reviewCount', 'bsr', 'url', 'observedAt', 'sourceKind', 'sourceUrl', 'sourceLabel', 'sourceTimeBasis', 'bullets'];
  const rows = asArray(data.products).map((product) => [product.asin, product.site, product.title, product.brand, product.price, product.currency, product.rating, product.reviewCount, product.bsr, product.url, product.observedAt, product.source?.kind, product.source?.url, product.source?.label, product.source?.timeBasis, product.bullets]);
  return toCsv(headers, rows);
}

function keywordsCsv(data) {
  const headers = ['keyword', 'origin', 'category', 'reason', 'searchVolume', 'searchVolumePeriod', 'cpc', 'cpcCurrency', 'cpcPeriod', 'sourceUrl', 'sourceTimeBasis'];
  const rows = asArray(data.keywords).map((item) => [item.keyword, item.origin, item.category, item.reason, item.searchVolume, item.searchVolumePeriod, item.cpc, item.cpc === null || item.cpc === undefined ? item.cpcCurrency : item.cpcCurrency ?? 'currency unknown', item.cpcPeriod, item.source?.url, item.source?.timeBasis]);
  return toCsv(headers, rows);
}

/** Write fixed-name deliverables through same-directory temporary files and atomic per-file rename. */
export async function writeReport(data, outDir) {
  if (typeof outDir !== 'string' || !outDir.trim()) throw new TypeError('outDir must be a non-empty path string.');
  const directory = path.resolve(outDir);
  await mkdir(directory, { recursive: true });
  const contentByName = new Map([
    ['report.md', renderMarkdown(data)],
    ['dashboard.html', renderHtml(data)],
    ['data.json', `${JSON.stringify(data, null, 2)}\n`],
    ['products.csv', productsCsv(data)],
    ['keywords.csv', keywordsCsv(data)]
  ]);
  const staged = [];
  try {
    for (const [name, content] of contentByName) {
      const destination = path.join(directory, name);
      const temporary = path.join(directory, `.${name}.${randomUUID()}.tmp`);
      await writeFile(temporary, content, { encoding: 'utf8', flag: 'wx' });
      staged.push({ temporary, destination });
    }
    for (const file of staged) await rename(file.temporary, file.destination);
  } catch (error) {
    await Promise.all(staged.map(({ temporary }) => unlink(temporary).catch(() => {})));
    throw error;
  }
  return { directory, files: [...contentByName.keys()].map((name) => path.join(directory, name)) };
}
