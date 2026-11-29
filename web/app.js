import { SITES, TOOLS, ACTIVE_STATUSES, POLL_INTERVAL, CATEGORY_LABELS, getTool, buildToolArgs, validateImportFile, numberLabel, percentLabel, moneyLabel, timeLabel, sizeLabel, statusLabel, isSynthetic, safeReportUrl, safeExternalUrl, createApiClient } from './ui.js';
import { createAsinDashboard } from './asin.js';

const $ = (id) => document.getElementById(id);
const VIEWS = { overview: '总览', asin: 'ASIN 分析', research: '研究工作台', imports: '数据导入', jobs: '任务中心', reports: '报告资料库' };
const state = { authenticated: false, csrfToken: '', capabilities: null, jobs: [], reports: [], details: new Map(), detailRequests: new Map(), selectedJobId: null, renderedJob: null, view: 'overview', file: null, pollTimer: null, refreshing: false, polling: false, formValues: new Map(), sessionGeneration: 0 };
const request = createApiClient({ getCsrfToken: () => state.csrfToken, onUnauthorized: () => endSession('会话已过期，请重新登录。') });
const asinDashboard = createAsinDashboard({ request, getSession: () => ({ authenticated: state.authenticated, generation: state.sessionGeneration }), notify: toast, onJob: async (job) => { state.jobs = sortJobs([job, ...state.jobs.filter((item) => item.id !== job.id)]); if (Object.hasOwn(job, 'result')) state.details.set(job.id, job); renderJobs(); schedulePoll(); } });

function el(tag, className = '', text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon'); svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`); svg.append(use); return svg;
}
function badge(status, label) {
  const safeStatus = Object.hasOwn({ queued: 1, running: 1, succeeded: 1, failed: 1, cancelled: 1, ok: 1, partial: 1, unavailable: 1 }, status) ? status : 'cancelled';
  return el('span', `badge status-${safeStatus}`, label || statusLabel(status));
}
function emptyState(title, copy, iconName = 'search', action) {
  const box = el('div', 'empty-state'); box.append(icon(iconName), el('h3', '', title), el('p', '', copy));
  if (action) { const button = el('button', 'button button-secondary', action.label); button.type = 'button'; button.addEventListener('click', action.run); box.append(button); }
  return box;
}
function toast(message, error = false) {
  const node = el('div', `toast${error ? ' toast-error' : ''}`);
  const close = el('button', 'icon-button'); close.type = 'button'; close.setAttribute('aria-label', '关闭提示'); close.append(icon('close'));
  const remove = () => node.remove(); close.addEventListener('click', remove);
  node.append(el('p', '', message), close); $('toast-region').append(node);
  window.setTimeout(remove, error ? 10000 : 6500);
}
function setBusy(button, busy, label) {
  if (busy) { button.dataset.originalLabel = button.textContent; button.disabled = true; button.setAttribute('aria-busy', 'true'); button.textContent = label; }
  else { button.disabled = false; button.removeAttribute('aria-busy'); button.textContent = button.dataset.originalLabel || label; }
}
function connection(ok, message = '') {
  $('service-status').classList.toggle('disconnected', !ok);
  $('service-status-text').textContent = ok ? (state.capabilities?.offline ? '服务在线 · 仅本地' : '服务在线') : '连接待恢复';
  $('connection-banner').hidden = ok || !message;
  $('connection-banner').textContent = message;
  $('job-poll-status').textContent = ok ? '约每 1.5 秒同步' : '连接待恢复 · 自动重试';
}
function closeNavigation() { $('app-shell').classList.remove('nav-open'); $('nav-scrim').hidden = true; $('mobile-nav-toggle').setAttribute('aria-expanded', 'false'); }
function routeFromHash(hash = location.hash) { const value = String(hash || '').slice(1); return value.startsWith('asin?') ? 'asin' : value.split('?')[0] || 'overview'; }
function showView(name, focus = false) {
  if (!Object.hasOwn(VIEWS, name)) name = 'overview';
  state.view = name;
  for (const key of Object.keys(VIEWS)) $(`view-${key}`).hidden = key !== name;
  document.querySelectorAll('[data-view]').forEach((link) => { const active = link.dataset.view === name; link.classList.toggle('active', active); if (active) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current'); });
  $('breadcrumb-current').textContent = VIEWS[name];
  document.title = `${VIEWS[name]} · Amazon Research Open`;
  closeNavigation();
  if (name === 'jobs') { if (!state.selectedJobId && state.jobs.length) state.selectedJobId = state.jobs[0].id; renderJobs(); renderJobDetail(); if (state.selectedJobId) void loadJobDetail(state.selectedJobId); }
  if (focus) { $('main-content').focus({ preventScroll: true }); window.scrollTo({ top: 0, behavior: 'instant' }); }
}
function navigate(name) { if (window.location.hash === `#${name}`) showView(name, true); else window.location.hash = name; }

function fillSiteSelect(select, value = 'US') {
  const sites = Array.isArray(state.capabilities?.sites) && state.capabilities.sites.length ? state.capabilities.sites.filter((entry) => SITES.includes(entry)) : SITES;
  select.replaceChildren(...sites.map((entry) => { const option = el('option', '', entry); option.value = entry; return option; }));
  select.value = sites.includes(value) ? value : sites[0];
}
function readToolValues() {
  const values = {};
  $('tool-fields').querySelectorAll('input,select,textarea').forEach((input) => { values[input.name] = input.type === 'checkbox' ? input.checked : input.value; });
  return values;
}
function renderToolForm(name, overrides = {}) {
  const previous = $('tool-select').dataset.renderedTool;
  if (previous) state.formValues.set(previous, readToolValues());
  const tool = getTool(name) || TOOLS[0];
  $('tool-select').value = tool.name; $('tool-select').dataset.renderedTool = tool.name;
  $('tool-form-title').textContent = tool.title; $('tool-description').textContent = tool.description; $('research-error').textContent = '';
  const saved = { ...(state.formValues.get(tool.name) || {}), ...overrides };
  const fields = tool.fields.map((field) => {
    const wrapper = el('div', `field${field.full ? ' full-width' : ''}${field.type === 'checkbox' ? ' checkbox-field' : ''}`);
    const label = el('label', '', field.label); label.htmlFor = `tool-${field.name}`;
    if (!field.required && !['checkbox', 'site', 'mode', 'terms'].includes(field.type)) label.append(el('span', '', '可选'));
    let input;
    if (field.type === 'site' || field.type === 'mode') {
      input = el('select');
      if (field.type === 'site') fillSiteSelect(input, saved[field.name] ?? field.default);
      else { for (const [value, title] of [['auto', '自动 auto'], ['live', '公开采集 live'], ['local', '仅本地 local']]) { const option = el('option', '', title); option.value = value; input.append(option); } input.value = saved[field.name] ?? field.default; }
    } else if (field.type === 'terms') { input = el('textarea'); input.rows = 3; input.value = saved[field.name] ?? ''; }
    else {
      input = el('input'); input.type = field.type === 'checkbox' ? 'checkbox' : field.type === 'number' ? 'number' : 'text';
      if (field.type === 'checkbox') input.checked = saved[field.name] ?? field.default ?? false;
      else input.value = saved[field.name] ?? field.default ?? '';
      if (field.type === 'number') { input.min = field.min; if (field.max !== undefined) input.max = field.max; input.step = field.step; input.inputMode = 'decimal'; }
      if (field.type === 'asin') { input.maxLength = 10; input.pattern = '[A-Za-z0-9]{10}'; input.autocapitalize = 'characters'; input.spellcheck = false; }
      if (field.type === 'node') { input.maxLength = 20; input.pattern = '[0-9]{1,20}'; input.inputMode = 'numeric'; }
      if (field.type === 'currency') { input.maxLength = 3; input.pattern = '[A-Za-z]{3}'; input.autocapitalize = 'characters'; }
      if (field.max && field.type === 'text') input.maxLength = field.max;
    }
    input.name = field.name; input.id = `tool-${field.name}`; input.required = Boolean(field.required);
    if (field.placeholder) input.placeholder = field.placeholder;
    if (field.type === 'checkbox') { if (field.help) label.append(el('span', 'field-help', field.help)); wrapper.append(input, label); }
    else { wrapper.append(label, input); if (field.help) { const help = el('p', 'field-help', field.help); help.id = `${input.id}-help`; input.setAttribute('aria-describedby', help.id); wrapper.append(help); } }
    return wrapper;
  });
  $('tool-fields').replaceChildren(...fields);
}
function openTool(name, overrides = {}) { renderToolForm(name, overrides); navigate('research'); }

function renderCapabilities() {
  const cap = state.capabilities;
  if (!cap) return;
  const counts = cap.storage?.observations || {};
  $('stat-products').textContent = numberLabel(counts.product, 0); $('stat-reviews').textContent = numberLabel(counts.review, 0); $('stat-keywords').textContent = numberLabel(counts.keyword, 0);
  $('source-mode').textContent = cap.offline ? '仅本地模式' : '公开 + 本地'; $('source-mode').className = `badge ${cap.offline ? 'badge-neutral' : 'badge-teal'}`;
  if (cap.version) $('sidebar-version').textContent = `v${cap.version}`;
  const labels = { amazon_public_pages: ['公开页面', '商品 / 搜索 / 榜单 / 可见评论', 'box'], amazon_autocomplete: ['关键词候选', '联想词 · 文本候选 · 无默认指标', 'key'], user_import: ['用户文件导入', 'CSV / JSON / HTML', 'upload'], local_history: ['本地观察历史', '自首次采集或导入起累积', 'clock'] };
  $('provider-list').replaceChildren(...(Array.isArray(cap.providers) ? cap.providers : []).map((provider) => {
    const [title, description, iconName] = labels[provider.name] || [provider.name, '查看工具结果中的来源', 'info'];
    const row = el('div', 'provider'); const image = el('span', 'provider-icon'); image.append(icon(iconName));
    const copy = el('div', 'provider-copy'); copy.append(el('strong', '', title), el('p', '', description));
    const networkSource = provider.name.startsWith('amazon_');
    row.append(image, copy, el('span', `provider-state${networkSource && cap.offline ? ' offline' : ''}`, networkSource ? (cap.offline ? '离线禁用' : '尽力采集') : '本地可用')); return row;
  }));
  document.querySelectorAll('[data-site-select]').forEach((select) => fillSiteSelect(select, select.value || 'US'));
}

function renderOverviewJobs() {
  const node = $('recent-jobs');
  if (!state.jobs.length) { node.replaceChildren(emptyState('还没有研究任务', '从关键词开始研究，或先导入已有文件。每一步执行状态都会留在这里。', 'jobs', { label: '创建第一项研究', run: () => openTool('research_report') })); return; }
  node.replaceChildren(...state.jobs.slice(0, 4).map((job) => {
    const button = el('button', 'recent-job'); button.type = 'button';
    const time = el('time', '', timeLabel(job.createdAt, true)); if (job.createdAt) time.dateTime = job.createdAt;
    button.append(icon(getTool(job.tool)?.icon || (isSynthetic(job) ? 'report' : 'upload')), el('strong', '', jobTitle(job)), badge(job.status), time);
    button.addEventListener('click', () => selectJob(job.id)); return button;
  }));
}
function jobTitle(job) { return (job.label && job.label !== job.tool ? job.label : '') || getTool(job.tool)?.title || ({ import_data: '导入研究数据', demo: '合成数据演示', synthetic_demo: '合成数据演示' }[job.tool]) || job.tool || '研究任务'; }
function sortJobs(jobs) { return [...jobs].sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0)); }

// All server-supplied text is assigned through textContent. No HTML is interpolated.
function tableSection(title, rows, columns, note = '') {
  const section = el('section', 'result-section'); section.append(el('h3', '', title));
  if (!rows.length) { section.append(el('p', 'muted', '此样本中没有可展示的记录。')); return section; }
  const wrap = el('div', 'table-wrap'); wrap.tabIndex = 0; wrap.setAttribute('role', 'region'); wrap.setAttribute('aria-label', `${title}，可横向滚动`);
  const table = el('table', 'data-table'); const caption = el('caption', 'sr-only', title); const head = el('thead'); const tr = el('tr');
  columns.forEach((column) => { const th = el('th', '', column.label); th.scope = 'col'; tr.append(th); }); head.append(tr);
  const body = el('tbody');
  rows.slice(0, 150).forEach((row) => { const line = el('tr'); columns.forEach((column) => { const cell = el('td'); const value = column.value(row); if (value instanceof Node) cell.append(value); else cell.textContent = value === null || value === undefined || value === '' ? '暂不可用' : String(value); line.append(cell); }); body.append(line); });
  table.append(caption, head, body); wrap.append(table); section.append(wrap);
  if (note || rows.length > 150) section.append(el('p', 'table-caption', [note, rows.length > 150 ? `表格展示前 150 条，共 ${numberLabel(rows.length, 0)} 条；完整内容见 JSON。` : ''].filter(Boolean).join(' ')));
  return section;
}
function sourceLabel(row) { const source = row.source; return source ? [source.kind === 'import' ? '用户提供' : source.kind === 'derived' ? '文本衍生候选' : '公开观察', source.label].filter(Boolean).join(' · ') : '来源未提供'; }
function linkedText(text, url) {
  const safe = safeExternalUrl(url);
  if (!safe) return text || '暂不可用';
  const link = el('a', '', text || '查看来源'); link.href = safe; link.target = '_blank'; link.rel = 'noopener noreferrer'; return link;
}
function countsNode(summary) {
  const group = el('div', 'result-counts');
  for (const [key, label] of [['products', '商品样本'], ['reviews', '评论样本'], ['keywords', '关键词记录']]) { const box = el('div', 'result-count'); box.append(el('strong', '', numberLabel(summary?.[key], 0)), el('span', '', label)); group.append(box); }
  return group;
}
function productTable(products, title = '商品观察样本') {
  return tableSection(title, products, [
    { label: 'ASIN / 站点', value: (row) => `${row.asin || '—'} · ${row.site || '—'}` },
    { label: '商品 / 品牌', value: (row) => linkedText([row.title, row.brand].filter(Boolean).join(' · '), row.url) },
    { label: '观察价格', value: (row) => moneyLabel(row.price, row.currency) },
    { label: '评分', value: (row) => numberLabel(row.rating, 1) },
    { label: '评论数', value: (row) => numberLabel(row.reviewCount, 0) },
    { label: 'BSR', value: (row) => numberLabel(row.bsr, 0) },
    { label: '观察时间', value: (row) => timeLabel(row.observedAt) },
    { label: '来源', value: sourceLabel }
  ], '字段缺失表示暂不可用，不按 0 处理。价格不跨币种合并。');
}
function renderMarket(market, root) {
  root.append(tableSection('价格样本 · 按站点与币种', market.priceByMarket || [], [
    { label: '站点 / 币种', value: (row) => `${row.site} · ${row.currency}` }, { label: '有效价格样本', value: (row) => numberLabel(row.count, 0) },
    { label: '最低', value: (row) => numberLabel(row.min) }, { label: '中位数', value: (row) => numberLabel(row.median) }, { label: '均价', value: (row) => numberLabel(row.mean) }, { label: '最高', value: (row) => numberLabel(row.max) }
  ]));
  root.append(tableSection('品牌结构 · 仅样本商品数', market.brandConcentration?.brands || [], [
    { label: '品牌', value: (row) => row.brand }, { label: '样本商品数', value: (row) => numberLabel(row.productCount, 0) }, { label: '有品牌样本中的占比', value: (row) => percentLabel(row.share) }
  ], '品牌占比不是销量份额或全市场份额。'));
}
function renderReviews(result, root) {
  const analysis = result.analysis || result.reviewAnalysis;
  if (analysis) {
    root.append(el('p', 'result-note', `评论样本 ${numberLabel(analysis.sample?.uniqueCount, 0)} 条；有评分 ${numberLabel(analysis.ratedReviewCount, 0)} 条，1–3 星 ${numberLabel(analysis.lowRatedReviewCount, 0)} 条。主题为中英文词典规则匹配，可重叠，只代表本次样本。`));
    root.append(tableSection('低星评论主题', analysis.themes || [], [{ label: '主题', value: (row) => ({ durability: '耐用性与质量', performance: '性能与效果', fit_compatibility: '尺寸与兼容性', usability: '易用性与说明', value: '价格与价值', shipping_packaging: '物流与包装' }[row.id]) || row.label }, { label: '样本匹配数', value: (row) => numberLabel(row.count, 0) }]));
    for (const theme of analysis.themes || []) for (const citation of theme.citations || []) { const quote = el('blockquote', 'review-citation', citation.text); quote.append(el('cite', '', `${theme.label || theme.id} · 评论 ${citation.id}`)); root.append(quote); }
  }
  root.append(tableSection('评论原文样本', result.reviews || [], [{ label: 'ASIN', value: (row) => row.asin }, { label: '评分', value: (row) => numberLabel(row.rating, 1) }, { label: '标题 / 正文', value: (row) => [row.title, row.text].filter(Boolean).join(' · ') }, { label: '日期', value: (row) => row.date || timeLabel(row.observedAt) }, { label: '来源', value: sourceLabel }]));
}
function renderProfit(result, root) {
  const labels = { salePrice: '销售价格', unitCost: '商品成本', shippingCost: '单件运费', fulfillmentFee: '履约费', referralRate: '佣金率', adCost: '广告费', returnReserve: '退货预留' };
  if (!result.complete) root.append(el('div', 'notice notice-warning', `费用不完整，利润暂不可用。缺失项：${(result.missing || []).map((key) => labels[key] || key).join('、') || '请查看输入校验结果'}。`));
  const rows = [ ['广告前贡献利润', moneyLabel(result.profitBeforeAds, result.currency)], ['广告后贡献利润', moneyLabel(result.profitAfterAds, result.currency)], ['广告后贡献率', percentLabel(result.contributionMarginAfterAds)], ['盈亏平衡 ACoS', percentLabel(result.breakEvenACoS)], ['佣金金额', moneyLabel(result.referralFee, result.currency)] ];
  root.append(tableSection('单件经济模型', rows, [{ label: '指标', value: (row) => row[0] }, { label: '结果', value: (row) => row[1] }], '基于输入费用的单件贡献模型；盈亏平衡 ACoS 不是实测广告表现。'));
  if (result.returnsReserveAssumed) root.append(el('p', 'result-note', '未提供可选的退货预留，计算按 0 处理。'));
}
function appendWarnings(result, root) {
  const warnings = [...(Array.isArray(result.warnings) ? result.warnings : []), ...(Array.isArray(result.invalid) ? result.invalid : [])];
  if (result.error) warnings.unshift(result.error);
  if (!warnings.length) return;
  const section = el('section', 'result-section'); section.append(el('h3', '', '来源限制与提示'));
  const list = el('ul', 'warning-list'); for (const warning of warnings) list.append(el('li', '', typeof warning === 'string' ? warning : [warning.code, warning.message].filter(Boolean).join(' · ') || JSON.stringify(warning))); section.append(list); root.append(section);
}
function renderResult(result, job) {
  const root = el('div', 'job-result'); const header = el('div', 'result-header'); header.append(el('h3', '', '执行结果'));
  if (result && typeof result === 'object' && result.status) header.append(badge(result.status)); root.append(header);
  if (result === null || result === undefined) { root.append(el('p', 'result-note', '任务未返回可展示的结果。')); return root; }
  if (isSynthetic(job) || isSynthetic(result)) root.append(el('div', 'notice notice-warning', '合成演示数据 · 仅用于体验完整流程，不代表任何真实商品、销量或市场。演示数据库与正式证据库隔离。'));
  if (result.status === 'unavailable') root.append(el('div', 'notice notice-warning', '本次未取得足够证据。可以导入已有 CSV / JSON / HTML 后使用本地模式；这不表示商品或市场不存在。'));
  if (result.from) root.append(el('p', 'result-note', `本次来源：${({ local: '本地观察', live: '公开采集', http_cache: '公开页面缓存', local_fallback: '公开访问失败，回退本地', none: '未取得观察' }[result.from]) || result.from}`));
  if (result.summary) { root.append(countsNode(result.summary)); const links = el('div', 'result-links'); const button = el('button', 'button button-primary', '在报告资料库查看'); button.type = 'button'; button.addEventListener('click', () => navigate('reports')); links.append(button); root.append(links); }
  if (result.counts) root.append(tableSection('导入结果', Object.entries(result.counts), [{ label: '记录类型', value: (row) => ({ product: '新增商品观察', review: '新增评论样本', keyword: '新增关键词记录', duplicates: '重复记录（已跳过）' }[row[0]]) || row[0] }, { label: '记录数', value: (row) => numberLabel(row[1], 0) }]));
  if (result.product) {
    const product = result.product; const card = el('section', 'product-summary'); card.append(el('span', 'badge badge-neutral', `${product.asin || 'ASIN 未提供'} · ${product.site || '站点未提供'}`), el('h3', '', product.title || '标题暂不可用'), el('p', '', `${sourceLabel(product)} · ${timeLabel(product.observedAt)}`));
    const metrics = el('div', 'product-metrics'); metrics.append(el('span', '', `价格 ${moneyLabel(product.price, product.currency)}`), el('span', '', `评分 ${numberLabel(product.rating, 1)}`), el('span', '', `评论数 ${numberLabel(product.reviewCount, 0)}`)); card.append(metrics);
    if (product.bullets?.length) { const list = el('ul'); product.bullets.forEach((text) => list.append(el('li', '', text))); card.append(list); } root.append(card);
  }
  if (Array.isArray(result.products)) root.append(productTable(result.products));
  if (result.market) renderMarket(result.market, root);
  if (Array.isArray(result.keywords)) root.append(tableSection('关键词候选 / 用户提供数据', result.keywords, [{ label: '关键词', value: (row) => row.keyword }, { label: '规则分类', value: (row) => CATEGORY_LABELS[row.category] || row.category }, { label: '来源', value: sourceLabel }, { label: '搜索量', value: (row) => row.searchVolume == null ? '暂不可用' : `${numberLabel(row.searchVolume, 0)} · ${row.searchVolumePeriod || '周期未提供'}（用户提供）` }, { label: 'CPC', value: (row) => row.cpc == null ? '暂不可用' : `${moneyLabel(row.cpc, row.cpcCurrency)} · ${row.cpcPeriod || '周期未提供'}（用户提供）` }, { label: '分类依据', value: (row) => row.reason }], '联想与文本衍生词为候选，不默认具备搜索量、流量或 CPC 证据。'));
  if (Array.isArray(result.reviews)) renderReviews(result, root);
  if (Array.isArray(result.snapshots)) { root.append(productTable(result.snapshots, '本地快照历史')); root.append(el('p', 'result-note', '历史始于首次观察或导入。变化仅为描述，不构成长期趋势或预测。')); }
  if (result.audit) { const audit = result.audit; root.append(tableSection('Listing 字段检查', audit.completeness?.checks || [], [{ label: '字段', value: (row) => row.field }, { label: '状态', value: (row) => row.complete ? '已提供' : '缺失' }, { label: '建议', value: (row) => row.complete ? '—' : row.recommendation }])); root.append(tableSection('关键词字面覆盖', audit.keywordCoverage || [], [{ label: '关键词', value: (row) => row.keyword }, { label: '覆盖', value: (row) => row.covered ? '已覆盖' : '未覆盖' }, { label: '建议', value: (row) => row.suggestion || '—' }], '只检查可观察字段与字面短语，不能替代主张验证或平台审核。')); }
  if (job.tool === 'profitability') renderProfit(result, root);
  for (const key of ['sampleNote', 'metricNote', 'note']) if (result[key]) root.append(el('p', 'result-note', result[key]));
  appendWarnings(result, root);
  const raw = el('details', 'raw-json'); const summary = el('summary', '', '查看完整结果 JSON'); const pre = el('pre'); const code = el('code'); code.textContent = JSON.stringify(result, null, 2); pre.append(code); raw.append(summary, pre); root.append(raw);
  return root;
}

function renderJobs() {
  const active = state.jobs.filter((job) => ACTIVE_STATUSES.has(job.status)).length;
  $('nav-job-count').textContent = active; $('nav-job-count').hidden = active === 0;
  $('job-total').textContent = `共 ${numberLabel(state.jobs.length, 0)} 项 · ${active} 项待完成`;
  renderOverviewJobs();
  const filter = $('job-filter').value;
  const jobs = state.jobs.filter((job) => filter === 'all' || (filter === 'active' ? ACTIVE_STATUSES.has(job.status) : job.status === filter));
  if (!jobs.length) { $('jobs-list').replaceChildren(emptyState(filter === 'all' ? '任务中心还是空的' : '没有符合条件的任务', filter === 'all' ? '提交研究、导入文件或运行合成演示后，任务会显示在这里。' : '切换任务状态筛选，查看其他任务。', 'jobs')); return; }
  $('jobs-list').replaceChildren(...jobs.map((job) => {
    const button = el('button', `job-list-item${state.selectedJobId === job.id ? ' selected' : ''}`); button.type = 'button'; button.setAttribute('aria-pressed', String(state.selectedJobId === job.id));
    const top = el('div', 'job-item-top'); top.append(el('strong', '', jobTitle(job)), badge(job.status));
    const time = el('time', '', timeLabel(job.createdAt)); if (job.createdAt) time.dateTime = job.createdAt;
    button.append(top, time, el('span', 'job-id', `# ${job.id}`)); button.addEventListener('click', () => selectJob(job.id, false)); return button;
  }));
}
function renderJobDetail() {
  const id = state.selectedJobId; const job = state.details.get(id) || state.jobs.find((item) => item.id === id);
  if (job && state.renderedJob === job) return;
  state.renderedJob = job || null;
  if (!job) { const empty = emptyState('选择一项任务', '查看实际执行状态、样本结果与完整 JSON。', 'jobs'); empty.querySelector('h3').id = 'job-detail-title'; $('job-detail').replaceChildren(empty); return; }
  const root = $('job-detail'); const heading = el('div', 'job-detail-heading'); const headingCopy = el('div');
  const title = el('h2', '', jobTitle(job)); title.id = 'job-detail-title'; headingCopy.append(title, el('p', 'job-meta', `${job.tool} · ${job.id}`)); heading.append(headingCopy, badge(job.status));
  const progress = el('div', 'job-progress'); const steps = el('div', 'job-steps');
  const stepNames = [['submitted', '已提交'], ['queued', '等待执行'], ['running', '正在执行'], ['finished', '执行结束']];
  const index = job.status === 'queued' ? 1 : job.status === 'running' ? 2 : 3;
  stepNames.forEach(([, label], stepIndex) => { if (stepIndex) steps.append(el('span', 'job-step-line')); steps.append(el('span', `job-step${stepIndex < index ? ' done' : stepIndex === index ? ' current' : ''}`, label)); });
  progress.append(steps, el('p', 'job-progress-note', ({ queued: '任务已进入队列，等待前一项任务结束。', running: '工具正在执行。公开采集受速率限制，完成时间取决于实际数据与网络响应。', succeeded: '任务执行完成。结果范围和数据缺口见下方说明。', failed: '任务执行失败。请查看错误信息，修正输入或导入数据后重试。', cancelled: '任务已取消，已完成的观察可能仍保留在证据库中。' }[job.status]) || '正在同步任务状态。'));
  const times = el('dl', 'job-time-grid'); for (const [key, label] of [['createdAt', '提交时间'], ['startedAt', '开始时间'], ['finishedAt', '结束时间']]) { const group = el('div'); group.append(el('dt', '', label), el('dd', '', timeLabel(job[key]))); times.append(group); }
  root.replaceChildren(heading, progress, times);
  if (ACTIVE_STATUSES.has(job.status)) { const cancel = el('button', 'button button-danger', job.status === 'queued' ? '取消排队任务' : '请求取消任务'); cancel.type = 'button'; cancel.addEventListener('click', () => void cancelJob(job.id, cancel)); root.append(cancel); }
  if (job.error) root.append(el('div', 'notice notice-warning', [job.error.code, job.error.message].filter(Boolean).join(' · ')));
  if (Object.hasOwn(job, 'result')) root.append(renderResult(job.result, job));
  else if (job.hasResult) root.append(el('p', 'result-note', '正在读取完整结果…'));
}
async function selectJob(id, changeView = true) {
  state.selectedJobId = id;
  if (changeView) navigate('jobs');
  renderJobs(); renderJobDetail(); await loadJobDetail(id);
}
async function loadJobDetail(id, force = false) {
  const listed = state.jobs.find((job) => job.id === id); const cached = state.details.get(id);
  if (!force && cached && listed && cached.status === listed.status && (!listed.hasResult || Object.hasOwn(cached, 'result'))) return;
  if (state.detailRequests.has(id)) return state.detailRequests.get(id);
  const generation = state.sessionGeneration;
  const task = (async () => {
    try { const data = await request(`/api/jobs/${encodeURIComponent(id)}`); if (!state.authenticated || generation !== state.sessionGeneration) return; state.details.set(id, data.job); if (state.selectedJobId === id) renderJobDetail(); }
    catch (error) { if (state.authenticated) { if (error.status === 404) { state.details.delete(id); if (state.selectedJobId === id) { state.selectedJobId = null; renderJobDetail(); } } toast(error.message, true); } }
    finally { state.detailRequests.delete(id); }
  })(); state.detailRequests.set(id, task); return task;
}
async function cancelJob(id, button) {
  setBusy(button, true, '正在请求取消…');
  try { await request(`/api/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: {} }); toast('已提交取消请求，正在同步最终状态。'); await refreshJobs(); await loadJobDetail(id, true); }
  catch (error) { toast(error.message, true); }
  finally { if (button.isConnected) setBusy(button, false, '请求取消任务'); }
}

function reportFileLinks(report, parent) {
  const links = el('div', 'report-downloads');
  for (const file of report.files || []) {
    const url = safeReportUrl(file.url, location.origin, true); if (!url) continue;
    const link = el('a'); link.href = url; link.setAttribute('download', file.name || 'report'); link.append(icon('download'), document.createTextNode(file.name || '下载报告文件')); links.append(link);
  }
  parent.append(links);
}
function renderReports() {
  $('stat-reports').textContent = numberLabel(state.reports.length, 0);
  const demoCount = state.reports.filter(isSynthetic).length;
  $('stat-reports-note').textContent = demoCount ? `包含 ${demoCount} 份合成演示报告` : '可追溯的研究资料';
  const query = $('report-search').value.trim().toLowerCase();
  const reports = state.reports.filter((report) => [report.title, report.query, report.site].filter(Boolean).join(' ').toLowerCase().includes(query));
  $('reports-total').textContent = `${numberLabel(reports.length, 0)} 份报告`;
  if (!reports.length) { $('reports-list').replaceChildren(emptyState(query ? '没有匹配的报告' : '让第一份研究报告从这里开始', query ? '试试其他标题、关键词或站点。' : '用已观察的数据生成报告，或运行合成演示体验预览与下载。', 'report', query ? null : { label: '新建综合研究', run: () => openTool('research_report') })); return; }
  $('reports-list').replaceChildren(...reports.map((report) => {
    const card = el('article', 'report-card'); const top = el('div', 'report-card-top'); top.append(icon('report'), el('span', `badge ${isSynthetic(report) ? 'badge-warning' : 'badge-neutral'}`, `${report.site || '站点未知'}${isSynthetic(report) ? ' · 合成演示' : ' · 观察样本'}`));
    const date = el('time', '', `生成于 ${timeLabel(report.generatedAt)}`); if (report.generatedAt) date.dateTime = report.generatedAt;
    card.append(top, el('h2', '', report.title || report.query || '研究报告'), date, countsNode(report.summary));
    const actions = el('div', 'report-card-actions'); const html = (report.files || []).find((file) => /\.html?$/i.test(file.name || '') && safeReportUrl(file.url, location.origin));
    if (html) { const button = el('button', 'button button-secondary'); button.type = 'button'; button.append(icon('report'), document.createTextNode('预览研究看板')); button.addEventListener('click', () => openPreview(report, html)); actions.append(button); }
    else actions.append(el('p', 'field-help', '此报告未提供 HTML 预览，可下载已有文件。'));
    reportFileLinks(report, actions); card.append(actions); return card;
  }));
}
function openPreview(report, file) {
  const url = safeReportUrl(file.url, location.origin); if (!url) { toast('报告链接无效，无法预览。', true); return; }
  $('preview-title').textContent = report.title || '研究报告'; $('preview-new-tab').href = url; $('report-frame').src = url;
  const dialog = $('report-preview'); if (typeof dialog.showModal === 'function') dialog.showModal(); else window.open(url, '_blank', 'noopener,noreferrer');
}
function closePreview() { $('report-preview').close(); $('report-frame').removeAttribute('src'); }

async function loadCapabilities() {
  const generation = state.sessionGeneration; const data = await request('/api/capabilities');
  if (!state.authenticated || generation !== state.sessionGeneration) return;
  state.capabilities = data; renderCapabilities();
}
async function loadReports() {
  const generation = state.sessionGeneration; const data = await request('/api/reports');
  if (!state.authenticated || generation !== state.sessionGeneration) return;
  state.reports = Array.isArray(data.reports) ? data.reports : []; renderReports();
}
async function refreshJobs(followUp = true) {
  if (state.polling || !state.authenticated) return;
  state.polling = true; const generation = state.sessionGeneration;
  try {
    const data = await request('/api/jobs');
    if (!state.authenticated || generation !== state.sessionGeneration) return;
    const previous = new Map(state.jobs.map((job) => [job.id, job.status]));
    state.jobs = sortJobs(Array.isArray(data.jobs) ? data.jobs : []);
    for (const job of state.jobs) { const cached = state.details.get(job.id); if (cached && cached.status !== job.status) state.details.delete(job.id); }
    if (state.selectedJobId && !state.jobs.some((job) => job.id === state.selectedJobId)) { state.details.delete(state.selectedJobId); state.selectedJobId = null; }
    renderJobs(); if (state.view === 'jobs') { renderJobDetail(); if (state.selectedJobId) await loadJobDetail(state.selectedJobId); }
    if (followUp && state.jobs.some((job) => !ACTIVE_STATUSES.has(job.status) && previous.get(job.id) !== job.status)) await Promise.all([loadCapabilities(), loadReports()]);
    await asinDashboard.jobsUpdated(state.jobs);
    connection(true);
  } finally { state.polling = false; }
}
async function refreshWorkspace() {
  if (state.refreshing || !state.authenticated) return;
  state.refreshing = true; $('refresh-button').classList.add('spinning'); $('refresh-button').disabled = true;
  try {
    const results = await Promise.allSettled([loadCapabilities(), refreshJobs(false), loadReports(), ...(state.view === 'asin' ? [asinDashboard.refresh()] : [])]);
    const failure = results.find((result) => result.status === 'rejected');
    if (failure) throw failure.reason;
    if (state.authenticated) connection(true);
  } catch (error) { if (state.authenticated) connection(false, error.message); }
  finally { state.refreshing = false; $('refresh-button').classList.remove('spinning'); $('refresh-button').disabled = false; }
}
function schedulePoll() {
  window.clearTimeout(state.pollTimer);
  if (!state.authenticated) return;
  state.pollTimer = window.setTimeout(async () => {
    try { await refreshJobs(); } catch (error) { if (state.authenticated) connection(false, `${error.message} 工作台会自动重试。`); }
    finally { schedulePoll(); }
  }, POLL_INTERVAL);
}
async function activateSession(session) {
  if (!session.authenticated || typeof session.csrfToken !== 'string' || !session.csrfToken) throw new Error('服务未提供有效会话，请重新登录。');
  state.authenticated = true; state.csrfToken = session.csrfToken; state.sessionGeneration += 1;
  $('login-screen').hidden = true; $('app-shell').hidden = false; $('login-password').value = ''; $('login-error').textContent = '';
  if (session.version) $('sidebar-version').textContent = `v${session.version}`;
  showView(routeFromHash()); await refreshWorkspace(); if (state.view === 'asin') await asinDashboard.open(); schedulePoll();
}
function endSession(message = '') {
  state.authenticated = false; state.csrfToken = ''; state.sessionGeneration += 1; window.clearTimeout(state.pollTimer);
  state.jobs = []; state.reports = []; state.details.clear(); state.detailRequests.clear(); state.selectedJobId = null; state.renderedJob = null; state.capabilities = null;
  asinDashboard.reset();
  $('app-shell').hidden = true; $('login-screen').hidden = false; $('login-error').textContent = message;
  if ($('report-preview').open) closePreview(); closeNavigation(); clearImportFile(); renderJobs(); renderReports(); renderJobDetail();
  for (const id of ['stat-products', 'stat-reviews', 'stat-keywords']) $(id).textContent = '—';
  $('login-password').value = ''; $('login-password').focus();
}
async function submitWork(endpoint, body, button, errorNode, busyLabel) {
  errorNode.textContent = ''; setBusy(button, true, busyLabel); const generation = state.sessionGeneration;
  try {
    const data = await request(endpoint, { method: 'POST', body });
    if (!state.authenticated || generation !== state.sessionGeneration) return false;
    if (!data.job?.id) throw new Error('服务未返回任务编号，请刷新任务中心确认。');
    state.jobs = sortJobs([data.job, ...state.jobs.filter((job) => job.id !== data.job.id)]);
    if (Object.hasOwn(data.job, 'result')) state.details.set(data.job.id, data.job);
    toast('任务已提交，可在任务中心查看状态与结果。'); await selectJob(data.job.id); schedulePoll(); return true;
  } catch (error) { errorNode.textContent = error.message; if (error.status === 401 && state.authenticated) endSession(error.message); return false; }
  finally { setBusy(button, false, '提交任务'); }
}
function setImportFile(file) {
  $('import-error').textContent = '';
  try { state.file = validateImportFile(file); $('selected-file').hidden = false; $('selected-file-name').textContent = file.name; $('selected-file-size').textContent = sizeLabel(file.size); $('import-submit').disabled = false; }
  catch (error) { state.file = null; $('selected-file').hidden = true; $('import-submit').disabled = true; $('import-file').value = ''; $('import-error').textContent = error.message; }
}
function clearImportFile() { state.file = null; $('import-file').value = ''; $('selected-file').hidden = true; $('import-submit').disabled = true; $('import-error').textContent = ''; }


function bindEvents() {
  window.addEventListener('hashchange', () => { const name = routeFromHash(); showView(name, true); if (name === 'asin') void asinDashboard.open(); });
  document.querySelectorAll('[data-open-tool]').forEach((button) => button.addEventListener('click', () => openTool(button.dataset.openTool)));
  $('mobile-nav-toggle').addEventListener('click', () => { const open = $('app-shell').classList.toggle('nav-open'); $('nav-scrim').hidden = !open; $('mobile-nav-toggle').setAttribute('aria-expanded', String(open)); });
  $('nav-scrim').addEventListener('click', closeNavigation);
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeNavigation(); });
  $('refresh-button').addEventListener('click', () => void refreshWorkspace());
  $('login-form').addEventListener('submit', async (event) => {
    event.preventDefault(); $('login-error').textContent = ''; setBusy($('login-submit'), true, '正在验证…');
    try { const session = await request('/api/login', { method: 'POST', body: { password: $('login-password').value } }); await activateSession(session); }
    catch (error) { $('login-error').textContent = error.message; }
    finally { setBusy($('login-submit'), false, '进入工作台'); }
  });
  $('logout-button').addEventListener('click', async () => {
    setBusy($('logout-button'), true, '正在退出…');
    try { await request('/api/logout', { method: 'POST', body: {} }); endSession(); }
    catch (error) { toast(error.message, true); }
    finally { setBusy($('logout-button'), false, '退出登录'); }
  });
  $('quick-research-form').addEventListener('submit', (event) => { event.preventDefault(); openTool('research_report', { query: $('quick-query').value.trim(), site: $('quick-site').value }); });
  $('tool-select').addEventListener('change', () => renderToolForm($('tool-select').value));
  $('research-form').addEventListener('submit', async (event) => {
    event.preventDefault(); $('research-error').textContent = '';
    try { const args = buildToolArgs($('tool-select').value, readToolValues()); await submitWork('/api/jobs', { tool: $('tool-select').value, args }, $('research-submit'), $('research-error'), '正在提交研究…'); }
    catch (error) { $('research-error').textContent = error.message; }
  });
  $('demo-button').addEventListener('click', async () => {
    const errorNode = el('p');
    const success = await submitWork('/api/demo', {}, $('demo-button'), errorNode, '正在提交演示…');
    if (!success && errorNode.textContent) toast(errorNode.textContent, true);
  });
  $('import-file').addEventListener('change', () => { if ($('import-file').files.length) setImportFile($('import-file').files[0]); });
  $('clear-file').addEventListener('click', clearImportFile);
  const drop = $('drop-zone');
  for (const eventName of ['dragenter', 'dragover']) drop.addEventListener(eventName, (event) => { event.preventDefault(); drop.classList.add('drag-over'); });
  for (const eventName of ['dragleave', 'drop']) drop.addEventListener(eventName, (event) => { event.preventDefault(); drop.classList.remove('drag-over'); });
  drop.addEventListener('drop', (event) => { if (event.dataTransfer.files.length !== 1) { $('import-error').textContent = '每次请选择一个文件。'; return; } setImportFile(event.dataTransfer.files[0]); });
  window.addEventListener('dragover', (event) => { if ([...event.dataTransfer.types].includes('Files')) event.preventDefault(); });
  window.addEventListener('drop', (event) => { if ([...event.dataTransfer.types].includes('Files')) event.preventDefault(); });
  $('import-form').addEventListener('submit', async (event) => {
    event.preventDefault(); $('import-error').textContent = ''; const file = state.file;
    try {
      validateImportFile(file); setBusy($('import-submit'), true, '正在读取文件…');
      const options = { filename: file.name, site: $('import-site').value };
      for (const [name, id] of [['kind', 'import-kind'], ['asin', 'import-asin'], ['sourceLabel', 'import-source']]) { const value = $(id).value.trim(); if (value) options[name] = name === 'asin' ? value.toUpperCase() : value; }
      let content;
      try { content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()); }
      catch { throw new Error('无法按 UTF-8 读取文件，请检查编码或重新保存后导入。'); }
      setBusy($('import-submit'), false, '导入证据库');
      const success = await submitWork('/api/import', { ...options, content }, $('import-submit'), $('import-error'), '正在提交导入…');
      if (success && state.file === file) clearImportFile();
    } catch (error) { $('import-error').textContent = error.message; setBusy($('import-submit'), false, '导入证据库'); $('import-submit').disabled = !state.file; }
  });
  $('job-filter').addEventListener('change', renderJobs); $('report-search').addEventListener('input', renderReports);
  $('preview-close').addEventListener('click', closePreview);
  $('report-preview').addEventListener('close', () => $('report-frame').removeAttribute('src'));
  $('report-preview').addEventListener('click', (event) => { if (event.target === $('report-preview')) { const bounds = $('report-preview').getBoundingClientRect(); if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) closePreview(); } });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && state.authenticated) { void refreshWorkspace(); schedulePoll(); } });
}
async function bootstrap() {
  for (const tool of TOOLS) { const option = el('option', '', tool.title); option.value = tool.name; $('tool-select').append(option); }
  document.querySelectorAll('[data-site-select]').forEach((select) => fillSiteSelect(select));
  $('quick-tools').replaceChildren(...TOOLS.filter((tool) => tool.card).map((tool) => { const button = el('button', 'tool-card'); button.type = 'button'; const image = el('span', 'tool-card-icon'); image.append(icon(tool.icon)); const copy = el('span', 'tool-card-copy'); copy.append(el('strong', '', tool.short), el('p', '', tool.card)); button.append(image, copy); button.addEventListener('click', () => openTool(tool.name)); return button; }));
  renderToolForm('research_report'); bindEvents(); asinDashboard.bind(); renderJobs(); renderReports();
  const health = request('/api/health').then((data) => { $('login-connection').textContent = data.status === 'ok' ? `服务已连接${data.version ? ` · v${data.version}` : ''}` : '服务状态待确认'; }).catch((error) => { $('login-connection').textContent = error.message; });
  try { const session = await request('/api/session'); if (session.authenticated) await activateSession(session); }
  catch (error) { $('login-error').textContent = error.message; }
  await health;
}
void bootstrap();



