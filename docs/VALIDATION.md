# 验证记录

## 0.3.0 本地验收（2026-11-29 UTC）

环境：Node.js v24.22.3、Debian 12 / ARM64 / Linux。版本文件、包元数据和锁文件统一为 0.3.0。本节记录当前工作树的验收；下方 0.2.0 在线观察保留为历史记录，不代表本轮重新访问 Amazon。

已执行：

```bash
npm test
npm run check
node --check src/importer.js
node --check src/monitors.js
node --check src/rank-evidence.js
node --check web/asin.js
node --check scripts/build-windows.mjs
git diff --check
```

结果：**182 项测试全部通过，0 失败、0 跳过**；上述语法和差异空白检查通过。新增回归覆盖：ASIN 时间窗口与超过 500 行的完整关键词汇总、Unicode 字符长度、独立指标来源上传去重、无日期重复导入、监测保存与列表刷新竞态，以及非法日历日期（例如 2 月 30 日）被拒绝而非自动改日。

真实 Chromium 验收：Playwright 1.58.2 / Chromium 145.0.7632.0，独立 localhost 随机端口、独立数据库、离线模式、明确标注的合成数据；**16/16 检查通过**。包括登录、ASIN 导航、商品与关键词导入、独立指标来源、30/90/all 周期、关键词筛选与趋势、CSV 实际下载、默认关闭的监测创建/编辑/删除及离线采集拒绝。30/90/all 返回商品快照 2/3/4、排名观察 3/4/5，与合成时间点相符；390px 导入页、ASIN 页和关键词图页面的 clientWidth/scrollWidth 均为 390/390。最终运行页面 JavaScript 错误为 0，外部请求为 0；浏览器和测试服务已关闭。

浏览器机器记录与截图索引位于本地 `.artifacts/asin03-browser/summary.json` 和 `.artifacts/asin03-browser/report.md`。截图已生成；当前执行模型不支持图片输入，因此未声明人工像素目视验收。早期测试器的 `serviceWorkers:block` 注入与沙箱 iframe 冲突，移除该测试选项后完整重跑通过，原始记录保留在测试产物目录。

发行校验使用 `npm run build:release` 和 `node scripts/build-windows.mjs --host-smoke`；实际安装/打包运行结果另存于本地 `.artifacts/releases/linux-install-validation.json`、`.artifacts/windows-build/release.json` 与 `.artifacts/windows-build/smoke-results.json`。构建成功不等于 Windows 主机运行通过：本机无 Windows/Wine 和 Docker，不能据此宣称 Windows 或多发行版容器已实机验收。本轮未访问真实 Amazon，也未据合成数据宣称实时排名、市场覆盖、搜索量或销量预测能力。

实际发行冒烟结果：Linux `.run` 的 **9 项检查通过**，包括载荷校验、普通用户离线安装、认证/CSRF、合成报告、ASIN 导入与指标、默认关闭的监测，以及真实卸载后保留配置和报告。Windows 候选产物通过 AMD64 控制台 PE、SEA 资源和哈希校验；其同包 Linux ARM64 SEA 的 **17 项检查通过**，包括并发首次解包、嵌入文件校验、认证、ASIN 数据流及持久目录保留。最终 EXE 为未签名程序，元数据中的 `windowsRuntimeTested` 仍为 `false`。

## 0.2.0 历史验证

版本：0.2.0。验证环境：Node.js v24.22.3，npm 11.19.1，Debian 12 / ARM64 / Linux。核心在线观察发生在 2026-11-28 UTC，WebUI 与部署验证发生在 2026-11-29 UTC（均为北京时间 2026-11-29）。不使用 Sorftime 或其他数据商 API Key。

## 自动化验证

最终执行：

```bash
npm test -- --test-reporter=dot
npm run check
node browser/build.mjs --check
npm audit --omit=dev --audit-level=moderate
```

结果：**110 项测试全部通过**（原核心 58 项、Web 认证/API/队列/安装入口 9 项、Linux 安装器 21 项、Windows 打包安全 10 项、前端辅助与契约 12 项）；语法检查通过；浏览器脚本/书签页与源文件一致；该次依赖审计报告 0 个已知漏洞。依赖审计仅代表执行当时的注册表信息，不是永久安全保证。

覆盖内容：

- 商品详情、搜索卡片、评论的独立解析；美式/欧洲等数字格式；缺失字段、评分与评分数区分。
- 浏览器可见 DOM 主动采集的合成页面执行测试；账户/登录/挑战页面阻断。
- CSV/JSON/HTML 导入、白名单、数字与时间校验、文件真实路径和符号链接边界。
- SQLite 事务、去重、重复无日期导入、历史排序与缓存来源。
- 用户导入的搜索量/CPC、币种与统计期间不会被公开候选记录覆盖。
- 一次观察不产生价格变化；未知币种不比较金额；两次观察不生成销量预测。
- robots 禁止、429、外部/跨站重定向、响应体上限、超时与取消、服务关闭后的缓存写入限制。
- 样本品牌统计、价格按币种分组、六类评论主题、八类关键词规则、Listing 检查和单件利润模型。
- HTML/JSON 嵌入转义、CSV 防公式注入、五种报告文件输出。
- 报告实际展示 Listing 的六项检查、已知历史价格差；不是仅验证文件存在。
- 先按目标与竞品 ASIN 筛选评论再限制数量，避免无关评论挤占样本。
- 官方 MCP SDK 客户端初始化、枚举 11 个工具、导入、报告、利润计算和关闭；stdin EOF 正常退出。

依赖使用锁文件；此次升级后的直接依赖包括 `csv-parse@7.0.3` 和 `zod@4.6.7`。未执行 `npm audit fix --force`。

## WebUI 与部署验证

真实 Chromium headless（145.0.7632.0）已对本地启动的实际 Web 服务完成以下流程，不以模拟 fetch 替代浏览器：

- 登录成功与会话建立；无 API Key。
- 点击合成演示，等待串行队列完成并读取结果；演示使用独立证据库。
- 展开原始 JSON 后经历轮询仍保留展开状态。
- 从报告列表打开 HTML 看板；iframe 只有 `allow-scripts` 沙箱权限。
- 通过文件选择框上传 CSV，完成导入；主证据库只增加上传的单个合成商品，不混入演示数据。
- 在 390×844 手机视口打开导航与报告列表，检查页面不存在横向溢出。
- 浏览器运行期间未出现 `pageerror`；保存桌面、任务结果、报告预览和手机视图截图。当前代理模型不支持图像输入，因此截图未由模型目视审阅，也没有宣称像素级视觉检查。

Web 测试还覆盖口令盐化哈希与重启保留、错误口令限流、SameSite/HttpOnly Cookie、CSRF/Origin、上传限额、重复导入去重、服务器路径拒绝、报告符号链接边界、串行任务取消和退出。

部署验证边界：

| 交付项 | 已验证内容 | 不作出的声明 |
|---|---|---|
| Linux 安装器 | 21 项测试，含安装→升级→保留数据卸载；另以最终 `.run` 在 Debian 12 ARM64 普通用户前缀完成离线安装、HTTP 登录、CSRF 演示任务、5 个报告与保留数据卸载；含多发行版/x64/ARM64 检测夹具 | 未在每个发行版虚拟机执行安装，未操作本机 systemd/OpenRC 或 apk |
| Windows x64 EXE | 实际 Node SEA 打包，AMD64 console PE、fuse 与嵌入资源哈希校验；安全解包测试 | 没有 Windows VM/Wine，不宣称 Windows 桌面双击实测；未代码签名，可能出现 SmartScreen 提示 |
| Docker | Dockerfile、Compose、非 root 用户、持久卷与 healthcheck 配置，以及安装器契约测试 | 当前环境没有 Docker/Podman，不宣称已构建或运行容器，也没有发布远程镜像 |

发布目录中独立的校验清单与构建记录用于核对交付文件；生成时不会把本机数据库、口令文件、上传目录或报告夹打入发行包。

## 真实公开数据观察

实际观察详情见本目录 `live-validation.json`。最初在线采集时间为 **2026-11-28T17:35:32Z** 附近，使用工具自身的 robots、速率、重定向与体积限制。

- US 商品 `B0C4JTPPYY`：成功获得标题、24.42 SGD 展示价格、4.5 评分、8,568 评分/评论计数以及 5 条五点。数值仅是当时页面展示，不是推荐或后续价格承诺。
- `desk lamp` 搜索：报告包含 12 个真实公开商品样本、30 个有来源的关键词候选；没有取得评论正文时评论样本为 0，不补造 VOC。
- 该访问环境的 Amazon.com 页面展示 **SGD**，因此保留 SGD，没有因为站点是 US 就改成 USD。实际展示受地区、配送地和页面状态影响。
- completion 联想端点被 robots 禁止，程序未向被禁止的内容端点发送请求；回退至允许访问的搜索链接与 Listing 文本。报告保留 `ROBOTS_DISALLOWED` 并标记 `partial`，不是隐藏失败。
- 另有公开详情/搜索解析实测和 404 停止验证；这些是采集行为检查，不代表全站可用性。

查看实际报告可通过 `live-validation.json` 中的 `research.files` 路径；重新渲染或由已有缓存生成时继续保留原始观察时间。

## 尚未验证或不可保证的内容

- 14 个站点已配置，但此次真实在线验证集中在 US，未逐站验证全部 DOM、语言或可访问性。
- 浏览器采集器有 DOM 执行和生成一致性测试，未完成真实桌面浏览器书签点击的界面自动化。
- HTML 图表与表格有结构/数据/转义测试，WebUI 报告预览已使用真实浏览器打开并截图；未做截图目视审阅或像素比较。
- 未来页面结构、robots、网络、地区展示可能改变；公开采集可失败，失败时应使用有权使用的文件导入。
- 真实销量、营收、完整反查流量词、竞品广告花费、未提供的关键词指标和采集之前历史，不在本实现的独立获取能力中。
