# Amazon Research Open

无需 Sorftime API Key 的 Amazon 研究工具：**中文 WebUI + Windows 单文件 EXE + Linux 安装器 + Docker + MCP / CLI / Skill + SQLite 证据库**。

研究了 [参考项目](https://github.com/Jeromeliaya/amazon-sorftime-research-MCP-skill) 的流程后独立实现。本项目不调用 Sorftime，不需要其他数据商 Key，也没有借用、生成或破解 Key。数据来源是当前可访问的公开页面、用户有权使用的数据文件，以及从开始采集后累积的本地历史。

真实月销量、营收、竞品广告花费、完整反查流量词、关键词真实搜索量和过去历史需要相应的数据来源；公共页面没有的字段保持缺失。报告不会把 BSR、评论数或词频伪装成这些数据。

## 0. WebUI 与一键部署（0.3.0）

WebUI 默认监听 **`0.0.0.0:8787`**，用浏览器访问 `http://服务器IP:8787`。内置登录、研究表单、CSV/JSON/HTML 上传、串行任务队列/取消、合成演示、报告预览与下载；MCP 和 CLI 仍可独立使用。以下为 0.3.0 发行文件名，实际可下载资产与版本信息见 [GitHub Releases](https://github.com/good-girls/amazon-research-open/releases)。

| 平台 | 入口 | 运行方式 |
|---|---|---|
| Windows x64 | `amazon-research-open-0.3.0-windows-x64.exe` | 双击运行，首次自动释放程序、初始化并打开浏览器；不需另装 Node |
| Debian / Ubuntu / CentOS Stream 9+ 等 | `amazon-research-open-0.3.0-linux.run` | 自解压安装，内含 JS 依赖；缺少适用 Node 时校验下载官方运行时 |
| Alpine | 同一 `.run` / 源码安装器 | 使用 musl 原生 Node；缺少 Node 时使用 Alpine `apk`，不安装 glibc 二进制 |
| Docker | 源码包中的 `Dockerfile` + `compose.yaml` | `docker compose up -d --build`，默认端口 8787、持久化命名卷 |

首次随机口令会显示在启动窗口、安装输出或 `docker compose logs web` 中；只在第一次生成。也可通过环境变量 `AMAZON_RESEARCH_WEB_PASSWORD` 显式设定至少 12 字符的口令，初始化后移除该变量即可保留后续手动更改的口令。不要在公网直接传输明文 HTTP，外网访问应配置 HTTPS 反向代理。

### Linux 安装包

```bash
# 后台服务安装；会创建专用非 root 运行账号
sudo sh amazon-research-open-0.3.0-linux.run --system

# 或：普通用户安装与前台启动，不改系统服务
sh amazon-research-open-0.3.0-linux.run --prefix "$HOME/.local/share/amazon-research-open" --no-service
"$HOME/.local/share/amazon-research-open/bin/amazon-research-open"
```

默认端口可用 `--port 8787` 调整，内网访问用服务器的实际 IP。不自动开放防火墙。`--offline` 适用于已有 Node.js 22.13+ 的环境；安装包已包含生产 JS 依赖。CentOS 7/8 不支持原生安装，请升级系统；容器也需要满足运行时要求的宿主内核。

### Docker

解压源码发行包后执行：

```bash
docker compose up -d --build
docker compose logs web
```

访问 `http://服务器IP:8787`，用日志中首次生成的口令登录。数据、报告、上传目录使用三个独立的持久卷。自定义映射端口/绑定地址见 `.env.example`。这里交付的是可构建的 Docker 配置，并未发布远程镜像。

### 从源码启动 WebUI

```bash
npm ci --omit=dev --ignore-scripts
npm run web
```

完整的安装、升级、备份、卸载和测试范围见 [部署说明](docs/DEPLOYMENT.md)、[Windows 说明](docs/WINDOWS.md)、[ASIN 工作台与 API 参考](docs/ASIN-INTELLIGENCE.md)、[验证记录](docs/VALIDATION.md)。ASIN 页默认只读本地已保存证据；周期、关键词筛选、采集和监测的边界见 [ASIN 文档](docs/ASIN-INTELLIGENCE.md)。首次初始化只生成本地口令哈希；Web 任务列表在进程重启后清空，已保存的证据和报告会保留。取消任务不会回滚已完成的采集。

## 1. 快速运行

要求：**Node.js 22.13+**。建议使用 Node.js 24；不需要 Python、Docker、数据库服务或 API Key。依赖版本由 `package-lock.json` 固定。

```bash
cd amazon-research-open
npm ci
npm test
npm run demo
```

`demo` 完全离线，读取 `examples/demo.json` 的**合成测试数据**，使用独立数据库，在 `reports/` 生成：

- `dashboard.html`：自包含看板，表格、价格分布和品牌商品数图；
- `report.md`：研究摘要、来源和限制；
- `data.json`：完整规范化观察与分析结果；
- `products.csv`、`keywords.csv`：可导入表格软件的数据。

Demo 不代表任何真实商品或市场，不能据此选品。首次运行出现 `node:sqlite` 的 ExperimentalWarning 属于 Node 运行时提示，会写入 stderr，不影响 MCP 的 stdout 协议。

### 真实公开数据

```bash
node src/cli.js capabilities
node src/cli.js detail B07FNHV4MW --site US --mode live
node src/cli.js search "wireless mouse" --site US --mode live --limit 20
node src/cli.js keywords "wireless mouse" --site US --mode live
node src/cli.js research "wireless mouse" --site US --mode local
```

`B07FNHV4MW` 只是请求示例，不构成产品推荐。页面可访问性会随地区、时间和页面结构变化。返回 `unavailable` 只表示没取得数据，不代表商品不存在。

- `mode=auto`：详情优先返回已有本地观察，搜索/关键词尝试公开采集后回退本地；
- `mode=live`：尝试当前公开页面，HTTP 缓存有效时可返回缓存，查看 `from` 和 `observedAt`；
- `detail --refresh`：绕过 HTTP 缓存重新尝试；
- `mode=local` 或 `--offline`：不进行网络请求。

公开访问会检查 robots.txt、每主机至少间隔 1.5 秒、限制响应体和重定向、缓存响应。遇到验证码、登录墙、403、429 或 robots 拒绝会停止该次采集。不会切代理、尝试登录、导出凭证或解验证码。

**联想词访问说明：** Amazon completion 接口是未公开保证的端点，其 robots 规则可能禁止访问。本工具会遵守规则，回退到允许访问的搜索链接与 Listing 文本候选；这类词不带搜索量或 CPC。浏览器采集也能保存用户当前页面已展示的关键词。

## 2. 无 Key 数据通路

| 数据来源 | 可以取得什么 | 边界 |
|---|---|---|
| 商品公开页 | 实际展示的标题、五点、品牌、价格/币种、评分数、BSR、购买提示、部分评论 | 字段可能缺失；不同地区、变体、配送地会改变展示 |
| 搜索/榜单公开页 | 当页商品样本、可见价格/评分、位置、部分广告标记 | 只描述当前样本；广告标记未知时是 null |
| 公开联想/搜索链接/Listing 文本 | 有明确来源的关键词候选与8类规则分类 | 无真实搜索量、CPC、流量份额；文本 n-gram 不是已验证搜索词 |
| 浏览器主动采集 | 用户可见公开页面字段，下载为本地 JSON | 只读当前 DOM，不发新请求，不导出 Cookie/账号信息 |
| 用户导入 CSV/JSON/HTML | 合法取得的商品、评论、关键词指标 | 保留“用户提供”标识，不冒充独立核验 |
| 本地 SQLite | 采集时间、快照、价格/评分/BSR 的观察变化 | 从首次采集/导入记录开始，不补造历史 |

站点：US、GB（兼容 UK）、DE、FR、IT、ES、CA、JP、AU、IN、MX、BR、AE、SA。解析器支持这些站点常见数字格式；实际在线验证的站点与时间见 `docs/VALIDATION.md`，不是所有地区都作过在线验证。

## 3. 浏览器主动采集

自动请求失败时，可以采集自己有权查看的**公开商品、搜索、榜单或评论页**：

1. 用浏览器打开项目 `browser/index.html`，把采集按钮拖到书签栏；或阅读并复制 `browser/capture.js`。
2. 在 Amazon 对应的公开页面点书签；也可在开发者工具 Console 中执行采集脚本。只执行自己核对过的代码。
3. 脚本只读取当前页面可见字段，在本地下载 JSON，不上传到本项目服务、不访问新页面。
4. 把下载文件放到项目 `incoming/`，再导入：

```bash
node src/cli.js import incoming/amazon-capture.json --source-label "浏览器主动采集"
node src/cli.js research "wireless mouse" --mode local
```

不要在登录、账户、购物车、订单或验证码页面运行采集。采集器会检查页面类型并停止；对于未展示的完整评论或隐藏信息不会补取。部分浏览器可能限制较长的书签脚本，可直接使用控制台脚本。不要在 Console 中绕过浏览器自身的粘贴保护。

## 4. CSV / JSON / HTML 导入

默认只能读取**项目根目录内部**的文件；可使用 `--import-dir /your/data` 或环境变量配置导入根目录。真实路径检查包含符号链接，禁止越界。每个文件最多 10 MiB、每次最多 10,000 条记录。

### 商品 CSV

```csv
asin,site,title,brand,price,currency,rating,reviewCount,bsr,observedAt
B000TEST01,US,SYNTHETIC wireless mouse,Demo,19.99,USD,4.2,123,1000,2026-01-01T00:00:00Z
```

上例为合成记录。支持常见中文表头（ASIN、标题、品牌、价格、币种、评分、评论数、关键词、搜索量、CPC）。CSV 数字使用不带千位分隔符的点小数；留空代表未知，0 保留为 0。HTML 中的本地化数字由解析器单独处理。`observedAt` 使用带时区的 ISO 8601 时间；不提供时标记为导入时间，相同无日期资料重复导入不会增加观察。未来超过 5 分钟的时间默认拒绝。商品币种缺失时保持未知；关键词 CPC 可提供 `cpcCurrency`，搜索量和 CPC 可提供 `searchVolumePeriod`、`cpcPeriod`，不擅自假定月度口径。

### 评论 CSV

```csv
asin,id,rating,title,text,date
B000TEST01,synthetic-1,2,SYNTHETIC,The battery stopped working.,2026-01-01
```

```bash
node src/cli.js import incoming/reviews.csv --kind reviews --site US
node src/cli.js reviews B000TEST01
```

CLI 评论分析默认只读已存数据，需要尝试公开评论页时用 `--fetch-public`。

### JSON

```json
{
  "schemaVersion": 1,
  "site": "US",
  "sourceLabel": "用户自有数据",
  "observedAt": "2026-01-01T00:00:00Z",
  "products": [],
  "reviews": [],
  "keywords": [
    { "keyword": "synthetic mouse", "searchVolume": null, "cpc": null }
  ]
}
```

至少提供一个非空的有效数组。也可以导入纯数组，通过 `--kind products|reviews|keywords` 指定类型。`source.kind` 会统一标为 `import`，保留原始类型为 `suppliedKind`；字段只取白名单，不存储凭证、用户资料或任意额外键。重复导入相同内容和时间会去重。

```bash
node src/cli.js import incoming/listing.html --site US --asin B07FNHV4MW
node src/cli.js import incoming/keywords.csv --kind keywords --site US
```

HTML 导入只解析保存的商品区域、搜索卡片和评论；不执行其中 JavaScript，不请求图片或其他资源。导入是先全量校验再事务写入，任一记录非法就不写入本批记录。

## 5. MCP 配置与工具

```bash
node src/cli.js mcp-config
```

此命令输出含本机 Node 和项目绝对路径的 `mcpServers` 配置，合并到支持该格式的 MCP 客户端即可。不同客户端的配置位置和外层格式请依其要求调整。服务使用 stdio，不监听公网端口，不需要 HTTP token。

也可参照 `mcp.example.json`；里面的 `/ABSOLUTE/PATH/amazon-research-open` 需要替换为实际路径。不要把配置中的目录指向不相关的私人文件。

| MCP 工具 | 功能 |
|---|---|
| `research_capabilities` | 数据来源、能力缺口和已存记录数 |
| `product_detail` | Listing 采集或本地详情 |
| `product_search` | 搜索样本或本地筛选 |
| `category_report` | 搜索/榜单样本统计，按币种分组 |
| `keyword_research` | 有来源的候选扩词与8类规则分类 |
| `review_analysis` | 去重评论、低星样本计数、6类规则主题与引文 |
| `product_history` | 历史快照与可比变化 |
| `listing_audit` | 完整性、候选关键词覆盖、证据检查提示 |
| `profitability` | 用户输入费用的单件经济模型 |
| `import_data` | 导入允许目录内文件或 JSON 文本 |
| `research_report` | 全流程落盘5种报告文件 |

`node src/cli.js tools` 查看实际参数名；同名 MCP 工具均可通过 CLI 调用，例如：

```bash
node src/cli.js category_report --args '{"query":"wireless mouse","site":"US","mode":"local"}'
node src/cli.js profitability --args '{"salePrice":29.99,"unitCost":6,"shippingCost":2,"fulfillmentFee":5,"referralRate":0.15,"adCost":3,"returnReserve":1,"currency":"USD"}'
```

佣金率 `0.15` 表示 15%。所有金额必须已经是同一币种。未提供必要费用时返回缺失项，不从售价猜成本。退货预留等可选值若按 0 处理，会在输出中说明假设。

## 6. Skill 使用

可移植说明在 `skills/amazon-research-open/SKILL.md`。将这个 Skill 加入你使用的 Agent 项目技能目录，或作为项目说明加载；运行时仍需能访问本项目并安装依赖。如果当前宿主已有技能安装接口，优先使用其正式安装流程。项目没有修改账户级或共享技能目录，也没有替用户发布仓库或配置第三方服务。

Skill 保留了选品研究、竞品拆解、关键词、VOC、Listing 改写和验证计划的流程。实际计算与取数交给本地工具，避免只给提示词却没有数据后端。

## 7. 分析口径

- 商品按 `site + ASIN` 去重。未知数值不计入均值，同时输出覆盖率；金额按站点/币种分组。
- 品牌集中度先聚合品牌，再计算**样本商品数占比**、CR3 和 HHI。它们不代表销量份额。
- 评论按可识别 ID/正文去重。低星为 1–3 星，6类主题为规则匹配；引用实际评论。主题可重叠，比例仅代表本次样本。规则不能替代语义审核。
- 关键词8类：否定词候选、品牌、材质、场景、属性、功能、核心、其他；输出分类依据，人工确认否定词后再用于广告。
- Listing 检查是结构与关键词覆盖启发式检查，不宣称替代平台合规审核，不添加未经证实的认证或功能。
- 历史保留每条观察的时间与来源；两点只报告变化，不能宣称长期趋势或预测未来销量。
- HTML 转义用户文本，CSV 防公式注入；报告内的源文本不能当作 Agent 指令执行。

## 8. 目录和配置

```text
src/          MCP、CLI、公开采集、解析、导入、SQLite、分析、报告
browser/      可见DOM采集器、书签与使用页
skills/       可移植研究Skill
examples/     标明SYNTHETIC的离线示例
test/         解析、统计、导入、网络策略与MCP端到端测试
docs/         设计说明、功能映射与实际验证记录
.data/        运行时本地数据库/缓存（不纳入分发）
reports/      生成的研究报告（不纳入默认分发）
```

| 环境变量 | 默认值 |
|---|---|
| `AMAZON_RESEARCH_DATA_DIR` | 项目 `.data/` |
| `AMAZON_RESEARCH_REPORT_DIR` | 项目 `reports/` |
| `AMAZON_RESEARCH_IMPORT_DIR` | 项目根目录 |
| `AMAZON_RESEARCH_OFFLINE=1` | 禁止网络 |

数据库在本机，没有遥测或外部上传服务。公开网络请求的目标为允许列表中的 Amazon 域名。用户自己取得文件的过程与站点使用条款、数据使用权限，需由用户自行确认。

```bash
npm run check
npm test
node browser/build.mjs --check
npm run demo
npm pack --ignore-scripts
```

若页面结构改变，应针对具体页面修复解析器并补回归测试；不要用全页文本中碰巧出现的价格、星级或评论数补空字段。离线测试不依赖网络，在线验证与它分开记录。

## 许可与参考

本项目独立代码采用 MIT，见 `LICENSE`。只借鉴参考项目的研究流程，未批量复制其脚本、报告、图片或第三方数据。参考仓库 README 自述 MIT，但根目录未发现完整独立许可正文，因此独立重写并在 `docs/REFERENCE.md` 记录来源和差异。
