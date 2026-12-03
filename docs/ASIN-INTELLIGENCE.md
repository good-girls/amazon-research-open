# ASIN 工作台与 API 参考（0.3）

本页说明 0.3.0 的 ASIN 分析页、关键词/Listing 证据、导入格式和 Web API。已发布版本与安装包见 [v0.3.0 正式发行页](https://github.com/good-girls/amazon-research-open/releases/tag/v0.3.0)；平台检查范围见 [验证记录](VALIDATION.md)。简明操作入口见 [README](../README.md)；部署及监测运行边界见 [部署说明](DEPLOYMENT.md)。

## 1. 工作台操作

1. 在侧栏打开「ASIN 分析」，输入 10 位字母或数字 ASIN，选择 Amazon 站点和观察周期，再点「查看分析」。可从网址中的 `#asin?...` 链接恢复同一组条件。
2. 周期为最近 30 天、最近 90 天或全部历史。词表筛选是对本地关键词记录作不区分大小写、规范化空白后的子串匹配；只缩小显示词表，不触发网络请求。点词语可看该词的自然/广告历史。
3. 此页面只读本机 SQLite 中已保存或导入的证据。需要更新时，另行点「采集 ASIN 证据」提交任务；任务在任务中心查看。浏览/刷新分析页不会自动采集。
4. 可将当前返回的关键词表导出 CSV；导出包含搜索量、CPC、币种、周期、来源等可用字段，缺失值留空。
5. 定期监测是独立设置：新建默认不启用。提供 1–10 个关键词、间隔 1–720 小时，并显式勾选「启用定期监测」后保存才会自动调度。也可以对已保存但未启用的监测点「立即检查」，这只是一次手动任务。

支持站点为 US、GB（接受 UK 并规范为 GB）、DE、FR、IT、ES、CA、JP、AU、IN、MX、BR、AE、SA。ASIN 会规范为大写。站点/周期/筛选可共享；分享链接不包含登录凭据。

## 2. 证据含义与范围

- 自然/广告排名是解析到的 Amazon 搜索第一页位置与渠道内序号，不是固定的全站排名。样本受查询、站点、时间、位置和页面布局影响；广告标识无法判定时保持未知。
- `not_found_in_sample` 只表示：该次完整、可解析的第一页样本中未发现该 ASIN。**它不等于 Amazon 未收录、没有排名或该关键词不存在。** 空白/拦截/解析失败/不完整的页面不记录“未发现”证据。对每个词最多解析 500 个可见位置。
- 本地 ASIN 词表只统计已采集或导入的词，不是完整反查词库、全市场覆盖、流量份额或销量预测。周期和子串筛选先选出匹配的关键词记录；其代表排名及独立指标可能取自所选周期之外的最近历史观察，不保证都发生在当前窗口。显示行有限制，返回的摘要统计则覆盖全部匹配词（见 API）。没有证据的值保持未知，而不是填 0。
- 商品图表只从保存的快照开始，不补造采集前历史；缺失值是断点，价格只在相同币种内比较。当前商品卡片使用最近商品观察；商品历史受查询周期与快照读取上限约束。评论分析只读取本地最新最多 1,000 条评论样本，不代表全部评论，也不随所选观察周期筛选。
- 导入记录会标记为用户提供的证据，保留来源标签、文件/行信息和时间口径；自报来源、排名与指标未经独立核验。导入的 `source.observedAt`/`observedAt` 不能仅因带时间戳就视为已验证的 Amazon 公开观测。
- 搜索量与 CPC 不是本工具推算或公开页面自动取得的指标。若导入，请分别填写 `searchVolumePeriod`、`cpc`、`cpcCurrency`、`cpcPeriod`、指标来源 `metricSource` 和指标观察时间；不要假设搜索量按月，不要跨币种比较，也不要将指标采集时间与排名观察时间混为一谈。来源或时间未知则留空/明确注明未知。
- 本地数据库是研究证据档案，不是集中式数据服务。离线模式可查看和导入证据；在线公开访问会受站点可用性、页面变动及 robots/访问限制影响。部分采集结果会返回警告，不代表缺失或市场不存在。

## 3. 关键词导入 JSON

`keywords` 可放在对象数组中；一行对应一个关键词/ASIN 证据。关键字段如下：

```json
{
  "schemaVersion": 1,
  "site": "US",
  "sourceLabel": "用户自有关键词报告",
  "keywords": [
    {
      "asin": "B000TEST01",
      "keyword": "synthetic desk lamp",
      "observedAt": "2026-01-10T09:00:00Z",
      "organicRank": 42,
      "sponsoredRank": null,
      "searchVolume": 1250,
      "searchVolumePeriod": "来源报告标注的周期",
      "cpc": 0.84,
      "cpcCurrency": "USD",
      "cpcPeriod": "来源报告标注的 CPC 口径",
      "source": {"url": "https://example.invalid/report", "label": "用户提供的排名报告"},
      "metricSource": {
        "observedAt": "2026-01-09T00:00:00Z",
        "url": "https://example.invalid/metrics",
        "label": "用户提供的指标报告"
      }
    }
  ]
}
```

示例为虚构记录，不构成 Amazon 数据。请将示例 URL 替换成真实可审查来源或删除。JSON 建议使用数字填写数值字段；未知值使用 `null` 或省略，导入也接受合法数值字符串。`cpcCurrency` 为可选三位大写 ISO 风格币种代码。两个 `*Period` 都是来源所声明的文字口径，不由程序补默认单位。`source` 描述该行排名/证据来源；`metricSource` 单独描述搜索量/CPC 指标来源，两者可以有不同的 `observedAt` 和 URL。

时间戳须是带时区的 ISO 8601；不得在未来超过 5 分钟。CSV 使用 `observedAt`、`organicRank`、`sponsoredRank`、`searchVolume`、`searchVolumePeriod`、`cpc`、`cpcCurrency`、`cpcPeriod` 等列。WEB 导入每次最多 10 MiB，CLI/导入处理最多 10,000 条记录；规范化排名证据每次导入最多 10,000 行、10 MiB。重复记录会去重。缺少 `observedAt` 时系统记录导入时间及 `timeBasis: import_time`，不将之误作原始观察发生时间。

## 4. Web API

这些 `/api` 路径要求已登录 WebUI 会话。先经 `POST /api/login` 登录，客户端应保留 HttpOnly 会话 Cookie；变更请求还要附带 `/api/session` 给出的 `X-CSRF-Token`，并使用 `Content-Type: application/json`。请求中的 ASIN 需为 10 位字母/数字，站点参数与页面相同。API 响应 JSON；创建/提交任务通常返回任务对象，由任务中心或 `GET /api/jobs/{id}` 查询结果。

### 读取 ASIN 看板

```http
GET /api/asin/{ASIN}?site=US&days=30&query=lamp&keyword=synthetic%20desk%20lamp
```

| 参数 | 默认 | 限制与含义 |
|---|---|---|
| 路径 `ASIN` | — | 恰好 10 位字母或数字；服务规范成大写 |
| `site` | `US` | 支持工作台所列站点；`UK` 可作为 `GB` 别名 |
| `days` | `30` | **HTTP API 仅接受 `30`、`90`、`all`** |
| `query` | 空 | 关键词子串筛选，最多 200 字符 |
| `keyword` | 空 | 选择词语并读取单词历史，最多 300 字符 |

重要响应字段：`product` 为最新商品观察，`history.snapshots` 最多读取最新 5,000 条商品快照后再按周期筛选；`keywords.rows` 最多 500 行，`keywords.total`/`keywords.summary` 对所有匹配记录汇总，并非只对返回行统计；无分页参数。`rankHistory` 在选择 `keyword` 时按周期最多返回 5,000 条。`coverage` 是该 ASIN 全部历史的覆盖统计（其中 `days` 固定为 `all`），不受当前 30/90 天窗口限制。`reviews` 最多 1,000 条本地评论样本，也不按该窗口过滤。

`summary` 是当前词表摘要与本窗口商品快照计数的便捷汇总，不应误读为全库或全市场规模。每次读取生成新的 `generatedAt`；此 GET 不会发起实时抓取。

### 提交一次 ASIN 采集

```http
POST /api/asin/B000TEST01/collect
Content-Type: application/json

{"site":"US","keywords":["synthetic desk lamp"],"refresh":true}
```

仅允许 `site`、`keywords`、`refresh` 三个 JSON 字段；请求体最多 16 KiB。`keywords` 默认为 `[]`，最多 10 个、每个去空白后 1–100 字符；`refresh` 默认为 `true` 且必须为布尔值。成功接受时返回 HTTP 202 和 `job`。执行将尝试商品页，并对关键词逐个串行读取第一页；公开访问失败/被拦截会产生 `warnings`，不构成负面证据，任务可为 `partial`。启用 `AMAZON_RESEARCH_OFFLINE=1` 时提交在线采集返回 409 `OFFLINE_MODE`。

### 监测配置与运行

| 方法与路径 | 行为 |
|---|---|
| `GET /api/monitors?asin=...&site=US` | 列出监测（可按 ASIN/站点过滤）及 scheduler 状态 |
| `POST /api/monitors` | 新建监测；JSON 仅接受 `asin`、`site`、`keywords`、`intervalHours`、`enabled` |
| `PATCH /api/monitors/{id}` | 更新上述字段中的部分字段；未知字段拒绝 |
| `DELETE /api/monitors/{id}` | 删除监测配置；未完成任务会请求取消，已有证据历史保留 |
| `POST /api/monitors/{id}/run` | 立即检查一次；即使配置 disabled 也可手动触发，离线时拒绝 |
| `GET /api/monitors/{id}/runs` | 读取运行历史，缺省最多最近 50 条，最多请求 1,000 条 |

创建必须提供 ASIN 和 1–10 个关键词，每项 1–100 字符且不能含控制字符；站点默认 `US`，间隔默认 24 小时（整数 1–720），`enabled` 默认 `false`。最多保存 20 条监测。配置与运行历史写入 SQLite；每条监测同一时刻最多一个活动运行。启用设置并不保证目标站点可访问；下次运行时间从上一轮完成后按间隔排定。

### 任务查询与取消

- `GET /api/jobs` 列出本进程内任务；`GET /api/jobs/{uuid}` 查看任务详情/结果。
- `POST /api/jobs/{uuid}/cancel` 请求取消。排队中的任务会直接取消；运行任务收到 abort 信号后尽力停止。**取消不会回滚已经写入 SQLite 的观察**。
- Web 队列串行执行，最多 16 个等待任务；完整结果保留上限 4 MiB，较大结果会截断为提示及摘要。队列和一般任务历史仅在内存，服务重启清空。

## 5. 暂停、离线与重启语义

调度器每约 60 秒检查一次到期监测，默认每轮最多提交一个监测；它和手动采集共用串行 Web 队列。`AMAZON_RESEARCH_MONITORS_PAUSED=1` 暂停自动调度，不禁用手动「立即检查」，也不会回滚或自动取消已入队/正在运行任务。`AMAZON_RESEARCH_OFFLINE=1` 禁止在线采集并暂停监测调度；本地看板、导入和历史读取仍可用。

服务重启时，普通 Web 队列/任务列表清空。SQLite 中仍为 queued/running 的监测运行会标为 `interrupted`，不会从上次中断处续跑，也不会补齐错过的周期；若监测仍 enabled，会从本次启动恢复起按设置间隔安排下一次。监测配置和历史观察保留。关闭/删除监测会取消其待执行任务，但已保存的证据不回滚。以上状态描述来自当前实现，建议运维者在目标环境确认服务管理器的实际启停和数据目录备份策略。
