import { normalizeAsin, buildAsinQuery, buildAsinHash, parseAsinHash, asinKeywords, monitorPayload, currentRanks, rankLabel, buildTrendModel, priceSeries, rowsToCsv, presenceLabel, numberLabel, moneyLabel, timeLabel, ACTIVE_STATUSES } from './ui.js';

const $ = (id) => document.getElementById(id);
function node(tag, className = '', text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined && text !== null) element.textContent = String(text);
  return element;
}
function svgNode(tag, attributes = {}, text) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  if (text !== undefined) element.textContent = String(text);
  return element;
}
function sourceText(value) {
  if (typeof value === 'string') return value;
  return value && typeof value === 'object' ? [value.kind === 'import' ? '用户导入' : value.kind, value.label].filter(Boolean).join(' · ') || '来源未提供' : '来源未提供';
}
function keywordKey(value) { return typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim().normalize('NFKC').toLowerCase() : null; }
function keywordRows(data) { return Array.isArray(data?.keywords?.rows) ? data.keywords.rows : []; }
function snapshots(data) { return Array.isArray(data?.history?.snapshots) ? data.history.snapshots : []; }
function periodText(value) { return value ? String(value) : '周期未提供'; }
function metricText(value, period) { return `${numberLabel(value, 0)} · ${periodText(period)}（用户提供）`; }

/** Values and tooltips are text nodes; SVG attributes only contain finite model geometry. */
export function createHistoryChart(points, { label, unit = '', invert = false, digits = 2 } = {}) {
  const model = buildTrendModel(points, { invert, integer: digits === 0 });
  const wrap = node('div', 'asin-chart-content');
  if (!model.pointCount) {
    wrap.append(node('p', 'asin-chart-empty', '暂无有效观察值；未知不按 0 处理。'));
    return wrap;
  }
  const svg = svgNode('svg', { class: 'asin-svg', viewBox: `0 0 ${model.width} ${model.height}`, role: 'img', 'aria-label': `${label}${unit ? `，单位 ${unit}` : ''}，横轴为观察时间` });
  svg.append(svgNode('title', {}, `${label} · ${model.pointCount} 个有效观察点${unit ? ` · ${unit}` : ''}`));
  for (const tick of model.yTicks) {
    svg.append(svgNode('path', { class: 'asin-chart-gridline', d: `M ${model.left} ${tick.y} H ${model.width - model.right}` }));
    svg.append(svgNode('text', { class: 'asin-chart-label', x: model.left - 9, y: tick.y + 4, 'text-anchor': 'end' }, numberLabel(tick.value, digits)));
  }
  svg.append(svgNode('path', { class: 'asin-chart-axis', d: `M ${model.left} ${model.top} V ${model.height - model.bottom} H ${model.width - model.right}` }));
  for (const [index, tick] of model.xTicks.entries()) svg.append(svgNode('text', { class: 'asin-chart-label', x: tick.x, y: model.height - 18, 'text-anchor': model.xTicks.length === 1 ? 'middle' : index ? 'end' : 'start' }, timeLabel(new Date(tick.value).toISOString(), true)));
  for (const segment of model.segments) {
    svg.append(svgNode('path', { class: 'asin-chart-line', d: segment.map((point, index) => `${index ? 'L' : 'M'} ${point.x.toFixed(2)} ${point.y.toFixed(2)}`).join(' ') }));
    for (const point of segment) {
      const title = `${timeLabel(point.observedAt)} · ${numberLabel(point.value, digits)}${unit ? ` ${unit}` : ''}`;
      const circle = svgNode('circle', { class: 'asin-chart-point', cx: point.x.toFixed(2), cy: point.y.toFixed(2), r: 4, tabindex: 0, 'aria-label': title });
      circle.append(svgNode('title', {}, title)); svg.append(circle);
    }
  }
  wrap.append(svg, node('p', 'asin-chart-caption', `${unit ? `单位：${unit} · ` : ''}${model.pointCount === 1 ? '仅一个有效观察点，无法判断趋势。' : `${model.pointCount} 个有效观察点，按真实时间间距显示。`}${model.missingCount ? ` ${model.missingCount} 次缺失观察保留为断点。` : ''}${invert ? ' 数值越小越靠上。' : ''}`));
  return wrap;
}

function evidenceTable(rows, columns, title, empty = '暂无证据记录') {
  const wrap = node('div', 'table-wrap asin-table-wrap'); wrap.tabIndex = 0;
  wrap.setAttribute('role', 'region'); wrap.setAttribute('aria-label', `${title}，可横向滚动`);
  const table = node('table', 'data-table asin-table'); const head = node('thead'); const header = node('tr');
  for (const column of columns) { const cell = node('th', '', column.label); cell.scope = 'col'; header.append(cell); }
  head.append(header); const body = node('tbody');
  if (!rows.length) { const line = node('tr'); const cell = node('td', 'muted', empty); cell.colSpan = columns.length; line.append(cell); body.append(line); }
  for (const row of rows) {
    const line = node('tr');
    for (const column of columns) {
      const cell = node('td'); const value = column.value(row);
      if (value instanceof Node) cell.append(value);
      else cell.textContent = value === null || value === undefined || value === '' ? '暂不可用' : String(value);
      line.append(cell);
    }
    body.append(line);
  }
  table.append(node('caption', 'sr-only', title), head, body); wrap.append(table); return wrap;
}

export function createAsinDashboard({ request, getSession, onJob = () => {}, notify = () => {} }) {
  let state = initialState();
  let targetRevision = 0;
  const pendingJobs = new Map();
  function initialState() { return { asin: '', site: 'US', days: '30', query: '', keyword: '', data: null, token: 0, monitorToken: 0, monitors: [], monitorId: '', scheduler: null, monitorBusy: false, collecting: false, monitorLoaded: false }; }
  function context() { return { asin: state.asin, site: state.site, generation: getSession().generation, revision: targetRevision }; }
  function isCurrent(target) { const session = getSession(); return session.authenticated && target.generation === session.generation && target.revision === targetRevision && target.asin === state.asin && target.site === state.site; }
  function status(message, error = false) { $('asin-monitor-status').textContent = message; $('asin-monitor-status').classList.toggle('form-error', error); }
  function currentMonitor() { return state.monitors.find((monitor) => String(monitor.id) === state.monitorId) || null; }
  function fillForm() { $('asin-input').value = state.asin; $('asin-site').value = state.site; $('asin-days').value = state.days; $('asin-filter').value = state.query; }
  function valuesFromForm() {
    const values = { asin: normalizeAsin($('asin-input').value), site: $('asin-site').value, days: $('asin-days').value, query: $('asin-filter').value.trim(), keyword: '' };
    buildAsinQuery(values); return values;
  }
  function updateLink() { if (state.asin && /^#asin(?:\?|$)/.test(location.hash)) history.replaceState(null, '', buildAsinHash(state)); }
  function setLoading(loading) { $('asin-dashboard').setAttribute('aria-busy', String(loading)); $('asin-loading').hidden = !loading; }
  function renderMonitorControls() {
    const monitor = currentMonitor();
    $('asin-monitor-enabled').checked = monitor?.enabled === true;
    $('asin-monitor-interval').value = monitor?.intervalHours ?? 24;
    $('asin-monitor-terms').value = Array.isArray(monitor?.keywords) ? monitor.keywords.join('\n') : '';
    $('asin-monitor-delete').hidden = !monitor;
    $('asin-monitor-run').disabled = !monitor || state.monitorBusy;
  }
  function renderMonitorSummary() {
    const monitor = currentMonitor(); const list = $('asin-monitor-details'); list.replaceChildren();
    for (const [label, value] of [
      ['自动检查', state.scheduler?.paused ? '调度已暂停；仅服务运行时自动检查' : state.scheduler?.running ? '调度服务运行中；仅服务运行时自动检查' : '只有服务运行且调度开启时才会自动检查'],
      ['当前设置', monitor ? (monitor.enabled ? '已启用' : '未启用') : '尚未保存（默认不启用）'],
      ['下次检查', timeLabel(monitor?.nextRunAt)], ['最近检查', timeLabel(monitor?.lastRunAt)],
      ['最近状态', monitor?.lastStatus || '尚未运行'], ['最近错误', monitor?.lastError ? (typeof monitor.lastError === 'string' ? monitor.lastError : monitor.lastError.message || '请查看任务中心') : '—']
    ]) { const item = node('div'); item.append(node('dt', '', label), node('dd', '', value)); list.append(item); }
  }
  function renderMonitors({ fill = true } = {}) {
    const select = $('asin-monitor-select'); const options = [node('option', '', '新建监测（默认不启用）')]; options[0].value = '';
    for (const monitor of state.monitors) { const option = node('option', '', `${monitor.enabled ? '已启用' : '未启用'} · ${(monitor.keywords || []).join(' / ')}`); option.value = String(monitor.id); options.push(option); }
    select.replaceChildren(...options); select.value = state.monitorId;
    if (fill) renderMonitorControls(); renderMonitorSummary();
  }
  function clearTarget() {
    state.data = null; state.monitors = []; state.monitorId = ''; state.monitorLoaded = false; state.monitorToken += 1; state.scheduler = null; state.collecting = false; monitorBusy(false); $('asin-collect').disabled = false;
    $('asin-results').hidden = true; $('asin-empty').hidden = false; $('asin-keyword-history').hidden = true;
    renderMonitors(); status('');
  }
  async function load(override = {}, { updateUrl = true } = {}) {
    if (!getSession().authenticated) return;
    let values;
    try {
      values = { asin: normalizeAsin(override.asin ?? state.asin), site: String(override.site ?? state.site).toUpperCase(), days: String(override.days ?? state.days), query: String(override.query ?? state.query), keyword: String(override.keyword ?? state.keyword) };
      buildAsinQuery(values);
    } catch (error) { $('asin-error').textContent = error.message; return; }
    const changedTarget = values.asin !== state.asin || values.site !== state.site;
    if (changedTarget) { targetRevision += 1; state.keyword = ''; clearTarget(); }
    state = { ...state, ...values }; fillForm();
    const target = context(); const token = ++state.token;
    $('asin-error').textContent = ''; setLoading(true);
    if (updateUrl) updateLink();
    try {
      const data = await request(`/api/asin/${encodeURIComponent(state.asin)}?${buildAsinQuery(state)}`);
      if (!isCurrent(target) || token !== state.token) return;
      state.data = data;
      state.keyword = typeof data.selectedKeyword === 'string' ? data.selectedKeyword : values.keyword;
      render(data); updateLink();
      if (changedTarget || !state.monitorLoaded) await loadMonitors();
    } catch (error) {
      if (!isCurrent(target) || token !== state.token) return;
      state.data = null; $('asin-error').textContent = `${error.message} 可再次点击“查看分析”重试。`; $('asin-results').hidden = true; $('asin-empty').hidden = false;
    } finally { if (isCurrent(target) && token === state.token) setLoading(false); }
  }
  function renderProduct(data) {
    const root = $('asin-product-card'); const product = data.product;
    root.replaceChildren(node('span', 'badge badge-neutral', `${state.site} · ${state.asin}`));
    const title = node('h2', '', product?.title || '商品标题暂不可用'); title.id = 'asin-product-title'; root.append(title);
    root.append(node('p', 'asin-product-identity', `品牌：${product?.brand || '暂不可用'} · 最近观察：${timeLabel(product?.observedAt)}`));
    const metrics = node('div', 'asin-product-metrics');
    for (const [label, value] of [['价格', moneyLabel(product?.price, product?.currency)], ['评分（5 分制）', numberLabel(product?.rating, 1)], ['评论数', numberLabel(product?.reviewCount, 0)], ['BSR', numberLabel(product?.bsr, 0)]]) {
      const item = node('div', 'asin-product-metric'); item.append(node('span', '', label), node('strong', '', value)); metrics.append(item);
    }
    root.append(metrics);
    if (!product) root.append(node('p', 'field-help', '尚未取得商品字段。可导入已有数据，或提交采集任务；字段缺失不等于商品不存在。'));
  }
  function renderCoverage(data) {
    const summary = data.summary || {};
    for (const [id, value] of [['asin-k-count', summary.keywordCount], ['asin-k-organic', summary.organicKeywords], ['asin-k-sponsored', summary.sponsoredKeywords], ['asin-rank-count', summary.rankSnapshots], ['asin-product-count', summary.productSnapshots]]) $(id).textContent = numberLabel(value, 0);
    $('asin-observation-range').textContent = `关键词证据区间：${timeLabel(summary.firstObservedAt)} — ${timeLabel(summary.lastObservedAt)} · 当前筛选与观察周期内的采集或导入记录`;
    $('asin-generated-at').textContent = `本页生成：${timeLabel(data.generatedAt)}`;
  }
  function renderHistory(data) {
    const rows = snapshots(data); const currencies = priceSeries(rows);
    $('asin-price-chart').replaceChildren();
    if (!currencies.length) $('asin-price-chart').append(createHistoryChart([], { label: '价格历史' }));
    for (const series of currencies) {
      const section = node('section', 'asin-price-series'); section.append(node('h4', '', `价格 · ${series.currency}`), createHistoryChart(series.points, { label: `价格历史（${series.currency}）`, unit: series.currency })); $('asin-price-chart').append(section);
    }
    $('asin-rating-chart').replaceChildren(createHistoryChart(rows.map((row) => ({ observedAt: row.observedAt, value: row.rating })), { label: '评分历史', unit: '分 / 5', digits: 1 }));
    $('asin-review-chart').replaceChildren(createHistoryChart(rows.map((row) => ({ observedAt: row.observedAt, value: row.reviewCount })), { label: '评论数历史', unit: '条', digits: 0 }));
    $('asin-bsr-chart').replaceChildren(createHistoryChart(rows.map((row) => ({ observedAt: row.observedAt, value: row.bsr })), { label: 'BSR 历史', unit: '名', invert: true, digits: 0 }));
    $('asin-history-note').textContent = rows.length ? `${rows.length} 次商品快照 · 缺失值保留为断点` : '暂无商品历史快照';
  }
  function keywordColumns() {
    return [
      { label: '关键词', value: (row) => { const button = node('button', 'text-link asin-keyword-button', row.keyword); button.type = 'button'; button.setAttribute('aria-label', `查看关键词 ${row.keyword} 的历史`); button.addEventListener('click', () => void selectKeyword(row.keyword)); return button; } },
      { label: '自然本页排名', value: (row) => rankLabel(currentRanks(row).organicRank) },
      { label: '广告本页排名', value: (row) => rankLabel(currentRanks(row).sponsoredRank) },
      { label: '最新检查状态', value: (row) => presenceLabel(row.presence) },
      { label: '首次–最近出现', value: (row) => `${timeLabel(row.firstSeenAt)} — ${timeLabel(row.lastSeenAt)}` },
      { label: '最近检查 / 次数', value: (row) => `${timeLabel(row.lastCheckedAt)} · ${numberLabel(row.observations, 0)} 次` },
      { label: '来源', value: (row) => sourceText(row.source) },
      { label: '搜索量（用户提供）', value: (row) => row.searchVolume == null ? '暂不可用' : metricText(row.searchVolume, row.searchVolumePeriod) },
      { label: 'CPC（用户提供）', value: (row) => row.cpc == null ? '暂不可用' : `${moneyLabel(row.cpc, row.cpcCurrency)} · ${periodText(row.cpcPeriod)}（用户提供）` },
      { label: '指标来源', value: (row) => row.metricSource ? sourceText(row.metricSource) : '未提供' }
    ];
  }
  function renderKeywords(data) {
    const rows = keywordRows(data);
    $('asin-keyword-note').textContent = `当前筛选 ${rows.length} 条 / 共 ${numberLabel(data.keywords?.total, 0)} 条。排名仅为观察页面中的位置；“仅本次样本未发现”时排名留空，不能解释为全站没有该词。`;
    $('asin-keyword-table').replaceChildren(evidenceTable(rows, keywordColumns(), '关键词证据表', '当前条件下暂无关键词证据，可调整筛选或导入关键词。'));
    $('asin-export-csv').disabled = !rows.length;
  }
  async function selectKeyword(keyword) {
    if (typeof keyword !== 'string' || !keyword.trim()) return;
    $('asin-keyword-history').hidden = false;
    $('asin-selected-keyword').textContent = `关键词历史 · ${keyword}`;
    $('asin-rank-chart').replaceChildren(node('p', 'muted', '正在读取关键词历史…'));
    $('asin-rank-table').replaceChildren();
    await load({ keyword });
    if (state.keyword === keyword && state.data) $('asin-keyword-history').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  function renderRankHistory(data) {
    const keyword = state.keyword; $('asin-keyword-history').hidden = !keyword;
    if (!keyword) return;
    const selectedKey = keywordKey(keyword);
    const rows = Array.isArray(data.rankHistory) ? data.rankHistory.filter((row) => keywordKey(row.keyword) === selectedKey).sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt)) : [];
    $('asin-selected-keyword').textContent = `关键词历史 · ${keyword}`;
    $('asin-rank-chart').replaceChildren();
    for (const [key, label] of [['organicRank', '自然本页排名'], ['sponsoredRank', '广告本页排名']]) {
      const section = node('section'); section.append(node('h3', '', label), createHistoryChart(rows.map((row) => ({ observedAt: row.observedAt, value: currentRanks(row)[key] })), { label: `${keyword} · ${label}`, unit: '名', invert: true, digits: 0 })); $('asin-rank-chart').append(section);
    }
    $('asin-rank-table').replaceChildren(evidenceTable(rows, [{ label: '观察时间', value: (row) => timeLabel(row.observedAt) }, { label: '自然本页排名', value: (row) => rankLabel(currentRanks(row).organicRank) }, { label: '广告本页排名', value: (row) => rankLabel(currentRanks(row).sponsoredRank) }, { label: '检查状态', value: (row) => presenceLabel(row.presence) }, { label: '来源', value: (row) => sourceText(row.source) }], '关键词排名历史'));
  }
  function renderAdditional(data) {
    const audit = data.listingAudit; const listing = $('asin-listing-audit'); listing.replaceChildren();
    if (Array.isArray(audit?.completeness?.checks) && audit.completeness.checks.length) listing.append(evidenceTable(audit.completeness.checks, [{ label: 'Listing 字段', value: (row) => row.field }, { label: '观察状态', value: (row) => row.complete ? '已提供' : '缺失' }, { label: '提示', value: (row) => row.recommendation || '—' }], 'Listing 字段检查'));
    else listing.append(node('p', 'muted', '暂无 Listing 字段检查证据。'));
    $('asin-review-note').textContent = `本地评论样本：${numberLabel(data.reviews?.sampleCount, 0)} 条。样本不代表全部评论。`;
    const themes = data.reviews?.analysis?.themes; const reviewRoot = $('asin-review-themes'); reviewRoot.replaceChildren();
    if (Array.isArray(themes) && themes.length) reviewRoot.append(evidenceTable(themes, [{ label: '样本主题', value: (row) => row.label || row.id }, { label: '匹配次数', value: (row) => numberLabel(row.count, 0) }], '评论样本主题'));
    else reviewRoot.append(node('p', 'muted', '暂无可展示的评论主题。'));
    const list = $('asin-limitations-list'); list.replaceChildren();
    const limitations = [...(Array.isArray(data.limitations) ? data.limitations : []), ...(Array.isArray(data.notes) ? data.notes : [])];
    for (const value of limitations.length ? limitations : ['仅呈现已观察或用户导入的证据；未知销量、搜索量与流量占比暂不可用。']) list.append(node('li', '', value));
  }
  function render(data) {
    $('asin-empty').hidden = true; $('asin-results').hidden = false;
    renderProduct(data); renderCoverage(data); renderHistory(data); renderKeywords(data); renderRankHistory(data); renderAdditional(data);
  }
  async function loadMonitors({ chooseFirst = !state.monitorLoaded, fill = true } = {}) {
    if (!state.asin || !getSession().authenticated || state.monitorBusy) return;
    const target = context(); const token = ++state.monitorToken;
    try {
      const data = await request(`/api/monitors?${new URLSearchParams({ asin: state.asin, site: state.site })}`);
      if (!isCurrent(target) || token !== state.monitorToken) return;
      state.monitors = Array.isArray(data.monitors) ? data.monitors : []; state.scheduler = data.scheduler || null;
      if (chooseFirst) state.monitorId = state.monitors[0] ? String(state.monitors[0].id) : '';
      else if (!currentMonitor()) state.monitorId = '';
      state.monitorLoaded = true; renderMonitors({ fill });
    } catch (error) { if (isCurrent(target) && token === state.monitorToken) status(`监测设置暂未读取成功：${error.message} 可点击“刷新监测”重试。`, true); }
  }
  function monitorBusy(busy) {
    state.monitorBusy = busy;
    for (const id of ['asin-monitor-select', 'asin-monitor-save', 'asin-monitor-delete', 'asin-monitor-refresh']) $(id).disabled = busy;
    $('asin-monitor-run').disabled = busy || !currentMonitor();
  }
  async function saveMonitor() {
    if (state.monitorBusy || !state.asin) return;
    let payload;
    try { payload = monitorPayload({ asin: state.asin, site: state.site, keywords: $('asin-monitor-terms').value, intervalHours: $('asin-monitor-interval').value, enabled: $('asin-monitor-enabled').checked }); }
    catch (error) { status(error.message, true); return; }
    const target = context(); const monitor = currentMonitor(); state.monitorToken += 1; monitorBusy(true); status('正在保存监测设置…');
    try {
      const data = monitor ? await request(`/api/monitors/${encodeURIComponent(monitor.id)}`, { method: 'PATCH', body: { enabled: payload.enabled, keywords: payload.keywords, intervalHours: payload.intervalHours } }) : await request('/api/monitors', { method: 'POST', body: payload });
      if (!isCurrent(target)) return;
      if (!data.monitor?.id) throw new Error('服务未返回监测编号。');
      state.monitorId = String(data.monitor.id); state.monitors = [data.monitor, ...state.monitors.filter((row) => row.id !== data.monitor.id)]; renderMonitors();
      status(payload.enabled ? '监测已启用；仅在服务运行时自动检查。' : '监测已保存，当前未启用。');
    } catch (error) { if (isCurrent(target)) status(`${error.message} 可再次保存重试。`, true); }
    finally { if (isCurrent(target)) monitorBusy(false); }
  }
  async function deleteMonitor() {
    const monitor = currentMonitor(); if (!monitor || state.monitorBusy) return;
    const target = context(); state.monitorToken += 1; monitorBusy(true); status('正在删除监测设置…');
    try {
      await request(`/api/monitors/${encodeURIComponent(monitor.id)}`, { method: 'DELETE' });
      if (!isCurrent(target)) return;
      state.monitors = state.monitors.filter((row) => row.id !== monitor.id); state.monitorId = ''; renderMonitors(); status('监测已删除。已有观察历史仍可查看。');
    } catch (error) { if (isCurrent(target)) status(`${error.message} 可再次删除重试。`, true); }
    finally { if (isCurrent(target)) monitorBusy(false); }
  }
  async function submitCollection(runMonitor = false) {
    if (!state.asin || state.collecting || (runMonitor && state.monitorBusy)) return;
    const monitor = currentMonitor(); const target = context(); const button = $(runMonitor ? 'asin-monitor-run' : 'asin-collect');
    let endpoint; let body;
    try {
      if (runMonitor) { if (!monitor) throw new Error('请先保存监测设置。'); endpoint = `/api/monitors/${encodeURIComponent(monitor.id)}/run`; body = {}; }
      else { endpoint = `/api/asin/${encodeURIComponent(state.asin)}/collect`; body = { site: state.site, keywords: asinKeywords($('asin-monitor-terms').value), refresh: true }; }
    } catch (error) { status(error.message, true); return; }
    state.collecting = true; button.disabled = true; status('正在提交任务…');
    try {
      const data = await request(endpoint, { method: 'POST', body });
      if (!isCurrent(target)) return;
      if (!data.job?.id) throw new Error('服务未返回任务编号，请在任务中心确认。');
      pendingJobs.set(data.job.id, target); await onJob(data.job);
      status(`任务 ${data.job.id} 已提交。可在任务中心查看状态，完成后此 ASIN 会自动刷新。`);
    } catch (error) { if (isCurrent(target)) status(`${error.message} 可再次点击重试。`, true); }
    finally { if (isCurrent(target)) { state.collecting = false; button.disabled = runMonitor ? !currentMonitor() : false; } }
  }
  function csvColumns() {
    return [{ label: '关键词', key: 'keyword' }, { label: '自然本页排名', value: (row) => currentRanks(row).organicRank }, { label: '广告本页排名', value: (row) => currentRanks(row).sponsoredRank }, { label: '最新检查状态', value: (row) => presenceLabel(row.presence) }, { label: '首次出现', key: 'firstSeenAt' }, { label: '最近出现', key: 'lastSeenAt' }, { label: '最近检查', key: 'lastCheckedAt' }, { label: '观察次数', key: 'observations' }, { label: '来源', value: (row) => sourceText(row.source) }, { label: '搜索量（用户提供）', key: 'searchVolume' }, { label: '搜索量周期', key: 'searchVolumePeriod' }, { label: 'CPC（用户提供）', key: 'cpc' }, { label: 'CPC币种', key: 'cpcCurrency' }, { label: 'CPC周期', key: 'cpcPeriod' }, { label: '指标来源', value: (row) => sourceText(row.metricSource) }];
  }
  function exportCsv() {
    const rows = keywordRows(state.data); if (!rows.length) return;
    const blob = new Blob([`\ufeff${rowsToCsv(rows, csvColumns())}`], { type: 'text/csv;charset=utf-8' });
    const link = node('a'); const url = URL.createObjectURL(blob); link.href = url; link.download = `${state.site}-${state.asin}-keywords.csv`; document.body.append(link); link.click(); link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function bind() {
    $('asin-query-form').addEventListener('submit', (event) => { event.preventDefault(); try { void load(valuesFromForm()); } catch (error) { $('asin-error').textContent = error.message; } });
    $('asin-copy-link').addEventListener('click', async () => {
      try { if (!state.asin) { $('asin-error').textContent = '请先输入 ASIN 并查看分析。'; return; } updateLink(); await navigator.clipboard.writeText(location.href); notify('ASIN 页面链接已复制。'); }
      catch { notify('无法访问剪贴板，请复制浏览器地址栏链接。', true); }
    });
    $('asin-export-csv').addEventListener('click', exportCsv);
    $('asin-monitor-select').addEventListener('change', () => { state.monitorId = $('asin-monitor-select').value; renderMonitorControls(); renderMonitorSummary(); status(''); });
    $('asin-monitor-save').addEventListener('click', () => void saveMonitor());
    $('asin-monitor-delete').addEventListener('click', () => void deleteMonitor());
    $('asin-monitor-refresh').addEventListener('click', () => void loadMonitors({ chooseFirst: false }));
    $('asin-monitor-run').addEventListener('click', () => void submitCollection(true));
    $('asin-collect').addEventListener('click', () => void submitCollection());
  }
  async function open(hash = location.hash) {
    if (!getSession().authenticated) return;
    try { const values = parseAsinHash(hash); if (values) await load(values, { updateUrl: false }); else if (state.asin && !state.data) await load(); }
    catch (error) { $('asin-error').textContent = error.message; }
  }
  function reset() {
    targetRevision += 1;
    state = initialState(); pendingJobs.clear(); fillForm(); clearTarget(); setLoading(false); $('asin-error').textContent = '';
    for (const id of ['asin-product-card', 'asin-keyword-table', 'asin-rank-table', 'asin-rank-chart', 'asin-price-chart', 'asin-rating-chart', 'asin-review-chart', 'asin-bsr-chart', 'asin-listing-audit', 'asin-review-themes', 'asin-limitations-list']) $(id).replaceChildren();
    for (const id of ['asin-k-count', 'asin-k-organic', 'asin-k-sponsored', 'asin-rank-count', 'asin-product-count']) $(id).textContent = '暂不可用';
    for (const id of ['asin-observation-range', 'asin-generated-at', 'asin-history-note', 'asin-keyword-note', 'asin-selected-keyword', 'asin-review-note']) $(id).textContent = '';
    monitorBusy(false); $('asin-collect').disabled = false; $('asin-export-csv').disabled = true;
  }
  async function jobsUpdated(jobs) {
    let refresh = false;
    for (const job of jobs) {
      const target = pendingJobs.get(job.id);
      if (target && !ACTIVE_STATUSES.has(job.status)) { pendingJobs.delete(job.id); if (isCurrent(target)) { refresh = true; status(job.status === 'succeeded' ? '任务完成，正在刷新 ASIN 证据。' : `任务已结束（${job.status}），可在任务中心查看详情后重试。`, job.status !== 'succeeded'); } }
    }
    if (refresh) await Promise.all([load(), loadMonitors({ chooseFirst: false, fill: false })]);
  }
  return { bind, open, reset, jobsUpdated, refresh: async () => { if (state.asin) await Promise.all([load(), loadMonitors({ chooseFirst: false, fill: false })]); } };
}
