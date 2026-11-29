export const SITES = ['US', 'GB', 'DE', 'FR', 'IT', 'ES', 'CA', 'JP', 'AU', 'IN', 'MX', 'BR', 'AE', 'SA'];
export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
export const POLL_INTERVAL = 1500;
export const ACTIVE_STATUSES = new Set(['queued', 'running']);
export const STATUS_LABELS = { queued: '排队中', running: '运行中', succeeded: '已完成', failed: '执行失败', cancelled: '已取消', ok: '已取得数据', partial: '部分数据', unavailable: '暂不可用' };
export const CATEGORY_LABELS = { negative: '否定词候选', brand: '品牌', material: '材质', scene: '场景', attribute: '属性', function: '功能', core: '核心', other: '其他' };
const site = { name: 'site', label: 'Amazon 站点', type: 'site', default: 'US' };
const mode = { name: 'mode', label: '数据模式', type: 'mode', default: 'auto' };
const asin = (required = false) => ({ name: 'asin', label: 'ASIN', type: 'asin', required, placeholder: '10 位字母或数字', help: '只输入商品标识，不需要粘贴 URL。' });
const query = (required = false) => ({ name: 'query', label: '研究关键词', type: 'text', max: 200, required, full: true, placeholder: '例如：wireless mouse' });
const limit = (value = 20, max = 100) => ({ name: 'limit', label: '样本数量上限', type: 'number', min: 1, max, step: 1, default: value, required: true, help: '返回量受实际可用证据限制。' });
const terms = (name, label, help) => ({ name, label, type: 'terms', full: true, help, placeholder: '每行一个，或使用逗号分隔' });
const cost = (name, label) => ({ name, label, type: 'number', min: name === 'salePrice' ? 0.01 : 0, step: 'any', placeholder: '未提供', help: '留空表示未知；已知为 0 时请输入 0。' });

export const TOOLS = [
  { name: 'research_report', title: '综合研究报告', short: '综合研究', icon: 'report', description: '汇集商品样本、关键词候选、评论主题与 Listing 检查，生成 HTML、Markdown、JSON 和 CSV。关键词与 ASIN 至少提供一项。', fields: [query(), asin(), site, mode, limit(), { name: 'includeKeywords', label: '包含关键词研究', type: 'checkbox', default: true, help: '有研究关键词时，生成带来源的候选词与规则分类。' }] },
  { name: 'product_detail', title: '商品详情', short: '商品详情', icon: 'box', description: '查看单个 Listing 的可观察字段、来源与观察时间。公开访问失败时，返回已有观察或明确说明暂不可用。', card: '聚焦 Listing 与来源证据', fields: [asin(true), site, mode, { name: 'refresh', label: '重新采集，绕过 HTTP 缓存', type: 'checkbox', help: '在 auto / live 模式尝试；服务离线或 local 模式下仍只读本地。' }] },
  { name: 'product_search', title: '商品搜索样本', short: '商品搜索', icon: 'search', description: '采集一页公开搜索结果或筛选本地商品。结果是当前观察样本，不是全市场搜索或销量排名。', card: '探索公开与本地商品样本', fields: [query(true), site, mode, limit()] },
  { name: 'category_report', title: '品类样本分析', short: '品类分析', icon: 'chart', description: '分析搜索或榜单样本的价格、评分与品牌商品数分布。品牌占比仅按样本商品数量计算，不代表销量份额。', card: '价格分布与样本品牌结构', fields: [query(), { name: 'nodeId', label: 'Amazon 类目节点 ID', type: 'node', placeholder: '可选，1–20 位数字', help: '提供关键词时优先分析搜索样本；均留空时分析可用榜单 / 本地样本。' }, site, mode, limit(30)] },
  { name: 'keyword_research', title: '关键词候选研究', short: '关键词研究', icon: 'key', description: '从公开联想、Listing 文本与用户导入生成可解释的关键词候选。自动候选没有搜索量或 CPC；导入指标保留用户提供标识。', card: '候选扩词与可解释分类', fields: [{ name: 'seed', label: '种子关键词', type: 'text', max: 100, required: true, full: true, placeholder: '例如：wireless mouse' }, site, mode, terms('brands', '已知品牌（可选）', '用于品牌词规则分类，不自动推断品牌。'), terms('negativeTerms', '否定词规则（可选）', '分类仅是候选建议，投放前需人工确认。'), { name: 'expand', label: '扩展公开联想请求', type: 'checkbox', help: '最多尝试 4 次请求；受 robots 与公开访问限制。' }] },
  { name: 'review_analysis', title: '评论样本 / VOC', short: '评论分析', icon: 'quote', description: '对已有或公开可见评论进行中英文规则主题匹配，保留实际引用。低星为 1–3 星，主题计数只适用于当前样本。', card: '低星主题与真实评论引文', fields: [asin(), site, limit(1000, 5000), { name: 'fetchPublic', label: '尝试采集公开评论页', type: 'checkbox', help: '需要提供 ASIN；不获取完整评论库，不绕过登录或验证码。' }] },
  { name: 'product_history', title: '本地观察历史', short: '历史观察', icon: 'clock', description: '查看从首次采集或导入起积累的快照与可比变化。不会补造采集前历史，也不会从两次观察预测销量。', card: '快照变化与本地时间线', fields: [asin(true), site, limit(1000, 5000)] },
  { name: 'listing_audit', title: 'Listing 检查', short: 'Listing 检查', icon: 'check', description: '检查已存 Listing 的字段完整性与关键词字面覆盖。结果是启发式建议；商品功能、认证与主张仍需证据。', card: '字段完整性与关键词覆盖', fields: [asin(true), site, terms('keywords', '待检查关键词（可选）', '逐条检查标题与五点描述中的字面覆盖。')] },
  { name: 'profitability', title: '单件利润测算', short: '利润测算', icon: 'wallet', description: '仅用你明确提供的同币种费用计算单件贡献利润与盈亏平衡 ACoS。未知费用保持缺失，不按售价估算成本。', card: '用明确费用计算单件经济', fields: [{ name: 'currency', label: '统一币种', type: 'currency', default: 'USD', required: true, help: '所有金额必须已换算至同一币种。' }, cost('salePrice', '销售价格'), cost('unitCost', '商品成本'), cost('shippingCost', '单件运费'), cost('fulfillmentFee', '履约费'), { name: 'referralRate', label: '佣金率（%）', type: 'number', min: 0, max: 100, step: 'any', placeholder: '例如：15', help: '输入 15 表示 15%；留空表示未知。' }, cost('adCost', '单件广告费'), cost('returnReserve', '单件退货预留（可选）')] }
];

export function getTool(name) { return TOOLS.find((tool) => tool.name === name); }

export function buildToolArgs(name, values) {
  const tool = getTool(name);
  if (!tool) throw new Error('未知研究工具。');
  const args = {};
  for (const field of tool.fields) {
    const raw = values[field.name];
    const value = typeof raw === 'string' ? raw.trim() : raw;
    if (field.type === 'checkbox') { args[field.name] = value === true || value === 'on'; continue; }
    if (value === '' || value === undefined || value === null) {
      if (field.required) throw new Error(`请填写${field.label}。`);
      continue;
    }
    if (field.type === 'number') {
      const number = Number(value);
      if (!Number.isFinite(number) || number < field.min || (field.max !== undefined && number > field.max) || (field.step === 1 && !Number.isInteger(number))) throw new Error(`${field.label}超出有效范围。`);
      args[field.name] = field.name === 'referralRate' ? number / 100 : number;
    } else if (field.type === 'terms') {
      const entries = String(value).split(/[\n,，;；]+/u).map((term) => term.trim()).filter(Boolean);
      if (entries.length > 300 || entries.some((term) => term.length > 300)) throw new Error('关键词最多 300 项，每项最多 300 字符。');
      args[field.name] = entries;
    } else if (field.type === 'asin') {
      if (!/^[A-Za-z0-9]{10}$/.test(String(value))) throw new Error('ASIN 必须是 10 位字母或数字。');
      args[field.name] = String(value).toUpperCase();
    } else if (field.type === 'node') {
      if (!/^\d{1,20}$/.test(String(value))) throw new Error('类目节点 ID 必须是 1–20 位数字。');
      args[field.name] = String(value);
    } else if (field.type === 'currency') {
      if (!/^[A-Za-z]{3}$/.test(String(value))) throw new Error('币种请输入 3 位字母代码，例如 USD。');
      args[field.name] = String(value).toUpperCase();
    } else {
      if (field.max && String(value).length > field.max) throw new Error(`${field.label}最多 ${field.max} 字符。`);
      if (field.type === 'site' && !SITES.includes(String(value))) throw new Error('请选择受支持的 Amazon 站点。');
      if (field.type === 'mode' && !['auto', 'local', 'live'].includes(value)) throw new Error('请选择有效的数据模式。');
      args[field.name] = String(value);
    }
  }
  if (name === 'research_report' && !args.asin && !args.query) throw new Error('请提供研究关键词或 ASIN，至少填写一项。');
  if (name === 'review_analysis' && args.fetchPublic && !args.asin) throw new Error('采集公开评论需要填写 ASIN。');
  return args;
}

export function validateImportFile(file) {
  if (!file) throw new Error('请先选择一个 CSV、JSON 或 HTML 文件。');
  if (!/\.(csv|json|html?)$/i.test(file.name)) throw new Error('仅支持 .csv、.json、.html 或 .htm 文件。');
  if (file.size === 0) throw new Error('文件为空，请选择包含研究数据的文件。');
  if (file.size > MAX_IMPORT_BYTES) throw new Error('文件超过 10 MiB，请拆分后导入。');
  return file;
}

export function numberLabel(value, digits = 2) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean' || !Number.isFinite(Number(value))) return '暂不可用';
  return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: digits }).format(Number(value));
}
export function percentLabel(value) { return numberLabel(value) === '暂不可用' ? '暂不可用' : `${numberLabel(Number(value) * 100, 1)}%`; }
export function moneyLabel(value, currency) { const label = numberLabel(value); return label === '暂不可用' ? label : `${label} ${currency || '币种未知'}`; }
export function timeLabel(value, compact = false) {
  if (!value) return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return String(value);
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', ...(compact ? {} : { year: 'numeric', second: '2-digit' }), hour12: false }).format(date);
}
export function sizeLabel(bytes) { return bytes < 1024 * 1024 ? `${numberLabel(bytes / 1024, 1)} KiB` : `${numberLabel(bytes / (1024 * 1024), 2)} MiB`; }
export function statusLabel(status) { return STATUS_LABELS[status] || String(status || '未知状态'); }
export function isSynthetic(value) { return /synthetic|合成|\bdemo\b|演示/i.test([value?.title, value?.query, value?.label, value?.tool, value?.sourceLabel].filter(Boolean).join(' ')) || value?.synthetic === true || value?.demo === true; }

export function safeReportUrl(value, origin = 'http://localhost', download = false) {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value, origin);
    if (url.origin !== new URL(origin).origin || !/^\/api\/reports\/[^/]+\/[^/]+$/.test(url.pathname)) return null;
    const segments = url.pathname.split('/').slice(3).map(decodeURIComponent);
    if (segments.some((segment) => !segment || segment === '.' || segment === '..' || /[\\/\u0000-\u001f]/u.test(segment))) return null;
    return `${url.pathname}${download ? '?download=1' : ''}`;
  } catch { return null; }
}
export function safeExternalUrl(value) { try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) ? url.href : null; } catch { return null; } }

export class ApiError extends Error {
  constructor(message, status = 0, code = 'NETWORK_ERROR') { super(message); this.name = 'ApiError'; this.status = status; this.code = code; }
}

export function createApiClient({ fetchImpl = globalThis.fetch.bind(globalThis), getCsrfToken = () => '', onUnauthorized = () => {} } = {}) {
  return async function request(endpoint, { method = 'GET', body, signal } = {}) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET' && endpoint !== '/api/login') {
      const token = getCsrfToken();
      if (!token) throw new ApiError('会话已过期，请重新登录。', 401, 'SESSION_EXPIRED');
      headers['X-CSRF-Token'] = token;
    }
    let response;
    try { response = await fetchImpl(endpoint, { method, headers, credentials: 'same-origin', cache: 'no-store', ...(body !== undefined ? { body: JSON.stringify(body) } : {}), ...(signal ? { signal } : {}) }); }
    catch (error) { if (error.name === 'AbortError') throw error; throw new ApiError('无法连接服务，请检查网络或服务是否仍在运行。'); }
    let data;
    try { data = await response.json(); } catch { throw new ApiError('服务返回了无法识别的响应，请稍后刷新。', response.status, 'INVALID_RESPONSE'); }
    if (!response.ok) {
      if (response.status === 401 && endpoint !== '/api/login') onUnauthorized();
      const message = endpoint === '/api/login' ? (response.status === 429 ? '尝试次数过多，请稍后再试。' : '登录失败，请检查访问密码后重试。') : data?.error?.message || `请求未完成（HTTP ${response.status}）。`;
      throw new ApiError(message, response.status, data?.error?.code || 'REQUEST_FAILED');
    }
    return data;
  };
}

/** ASIN dashboard helpers. Kept pure so the browser view and tests share the same rules. */
export function normalizeAsin(value) {
  const asin = String(value ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(asin)) throw new Error('ASIN 必须是 10 位字母或数字。');
  return asin;
}

export function buildAsinQuery({ site = 'US', days = '30', query = '', keyword = '' } = {}) {
  site = String(site).trim().toUpperCase(); days = String(days);
  if (!SITES.includes(site)) throw new Error('请选择受支持的 Amazon 站点。');
  if (!['30', '90', 'all'].includes(days)) throw new Error('观察周期只能是 30 天、90 天或全部。');
  query = String(query).trim(); keyword = String(keyword).trim();
  if ([...query].length > 200 || [...keyword].length > 300) throw new Error('筛选最多 200 字符，关键词最多 300 字符。');
  const params = new URLSearchParams({ site, days });
  if (query) params.set('query', query);
  if (keyword) params.set('keyword', keyword);
  return params.toString();
}

export function buildAsinHash(values) {
  return `#asin?asin=${normalizeAsin(values.asin)}&${buildAsinQuery(values)}`;
}
export function parseAsinHash(hash) {
  if (!String(hash).startsWith('#asin?')) return null;
  const params = new URLSearchParams(String(hash).slice(6));
  const values = { asin: normalizeAsin(params.get('asin')), site: params.get('site') || 'US', days: params.get('days') || '30', query: params.get('query') || '', keyword: params.get('keyword') || '' };
  buildAsinQuery(values); return values;
}
export function asinKeywords(value, required = false) {
  const entries = (Array.isArray(value) ? value : String(value ?? '').split(/[\n,，;；]+/u)).map((word) => String(word).trim()).filter(Boolean);
  if (entries.some((word) => [...word].length > 100)) throw new Error('每个监测关键词最多 100 字符。');
  const seen = new Set(); const unique = entries.filter((word) => { const key = word.toLocaleLowerCase(); if (seen.has(key)) return false; seen.add(key); return true; });
  if (unique.length > 10 || (required && !unique.length)) throw new Error(required ? '请提供 1–10 个关键词。' : '采集关键词最多 10 个。');
  return unique;
}
export function monitorPayload(values) {
  const asin = normalizeAsin(values.asin); const site = String(values.site).toUpperCase();
  buildAsinQuery({ site });
  const intervalHours = Number(values.intervalHours);
  if (!Number.isInteger(intervalHours) || intervalHours < 1 || intervalHours > 720) throw new Error('监测间隔必须为 1–720 小时的整数。');
  return { asin, site, keywords: asinKeywords(values.keywords, true), intervalHours, enabled: values.enabled === true };
}
export function numericValue(value) {
  return value === null || value === undefined || typeof value === 'boolean' || typeof value === 'object' || (typeof value === 'string' && !value.trim()) || !Number.isFinite(Number(value)) ? null : Number(value);
}
export function currentRanks(row = {}) {
  const missing = row.presence === 'not_found_in_sample';
  const valid = (value) => { const number = numericValue(value); return number !== null && Number.isInteger(number) && number > 0 ? number : null; };
  return { organicRank: missing ? null : valid(row.organicRank), sponsoredRank: missing ? null : valid(row.sponsoredRank) };
}

export function rankLabel(value) {
  const rank = currentRanks({ organicRank: value }).organicRank;
  return rank === null ? '—' : numberLabel(rank, 0);
}

export function rankSortValue(value) { return currentRanks({ organicRank: value }).organicRank ?? Number.POSITIVE_INFINITY; }
export function formatCurrency(value, currency) { return moneyLabel(value, currency); }

export function observedTime(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

/** Unknown samples stay in the timeline so a missing observation breaks a line. */
export function trendSegments(points, valueKey = 'value') {
  const segments = []; let current = [];
  for (const point of Array.isArray(points) ? points : []) {
    if (observedTime(point?.observedAt) === null || numericValue(point?.[valueKey]) === null) {
      if (current.length) segments.push(current);
      current = [];
    } else current.push(point);
  }
  if (current.length) segments.push(current);
  return segments;
}

/** Only finite numeric geometry reaches SVG; labels are rendered as text nodes by the view. */
export function buildTrendModel(points, { width = 640, height = 230, left = 82, right = 20, top = 22, bottom = 48, valueKey = 'value', invert = false, integer = false } = {}) {
  const timeline = (Array.isArray(points) ? points : []).filter((point) => observedTime(point?.observedAt) !== null).map((point) => ({ ...point, value: numericValue(point[valueKey]), time: observedTime(point.observedAt) })).sort((a, b) => a.time - b.time);
  const valid = timeline.filter((point) => point.value !== null);
  const model = { width, height, left, right, top, bottom, pointCount: valid.length, observationCount: timeline.length, missingCount: timeline.length - valid.length, segments: [], yTicks: [], xTicks: [], minTime: null, maxTime: null };
  if (!valid.length) return model;
  const minTime = timeline[0].time; const maxTime = timeline.at(-1).time;
  let minValue = Math.min(...valid.map((point) => point.value)); let maxValue = Math.max(...valid.map((point) => point.value));
  if (minValue === maxValue) {
    const delta = integer ? 1 : Math.abs(minValue) * 0.05 || 1;
    minValue = Math.max(0, minValue - delta); maxValue += delta;
  }
  const x = (time) => maxTime === minTime ? (left + width - right) / 2 : left + ((time - minTime) / (maxTime - minTime)) * (width - left - right);
  const y = (value) => top + (invert ? (value - minValue) / (maxValue - minValue) : (maxValue - value) / (maxValue - minValue)) * (height - top - bottom);
  const mapped = timeline.map((point) => ({ ...point, x: x(point.time), y: point.value === null ? null : y(point.value) }));
  return { ...model, minTime, maxTime, segments: trendSegments(mapped), xTicks: [{ value: minTime, x: x(minTime) }, ...(maxTime === minTime ? [] : [{ value: maxTime, x: x(maxTime) }])], yTicks: [{ value: invert ? minValue : maxValue, y: top }, { value: invert ? maxValue : minValue, y: height - bottom }] };
}

export function trendPath(points, options = {}) {
  return buildTrendModel(points, options).segments.map((segment) => segment.map((point, index) => `${index ? 'L' : 'M'} ${point.x.toFixed(2)} ${point.y.toFixed(2)}`).join(' ')).join(' ');
}

export function priceSeries(snapshots) {
  const rows = Array.isArray(snapshots) ? snapshots : [];
  const currencyOf = (row) => /^[A-Za-z]{3}$/.test(String(row?.currency || '')) ? row.currency.toUpperCase() : '币种未知';
  const currencies = [...new Set(rows.filter((row) => numericValue(row?.price) !== null).map(currencyOf))];
  return currencies.map((currency) => ({ currency, points: rows.map((row) => ({ observedAt: row.observedAt, value: currencyOf(row) === currency ? numericValue(row.price) : null })) }));
}

/** Prefix formulas even when a spreadsheet would first strip whitespace or control characters. */
export function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[\s\u0000-\u001f]*[=+\-@]/u.test(text) || /^[\t\r\n]/u.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export function rowsToCsv(rows, columns) {
  const list = Array.isArray(rows) ? rows : [];
  const cols = Array.isArray(columns) ? columns : [];
  return [cols.map((column) => csvCell(column.label)).join(','), ...list.map((row) => cols.map((column) => csvCell(typeof column.value === 'function' ? column.value(row) : row?.[column.key])).join(','))].join('\r\n');
}

export function presenceLabel(presence) {
  return ({ observed: '已观察', not_found_in_sample: '仅本次样本未发现', imported: '用户导入' }[presence]) || '暂不可用';
}

export function metricText(value, suffix = '') { const label = numberLabel(value, 0); return label === '暂不可用' ? label : `${label}${suffix}`; }
