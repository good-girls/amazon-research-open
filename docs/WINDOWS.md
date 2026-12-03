# Windows x64 单文件版本

从 [v0.3.0 正式发行页](https://github.com/good-girls/amazon-research-open/releases/tag/v0.3.0) 下载 [Windows x64 单文件程序](https://github.com/good-girls/amazon-research-open/releases/download/v0.3.0/amazon-research-open-0.3.0-windows-x64.exe)。构建方式使用官方 Node.js Single Executable Application（SEA），内嵌 Node.js v24.22.3、应用源码、锁定的生产依赖及 WebUI 静态资源。Windows 端不需要另行安装 Node.js、npm、Python 或数据库。此发行已完成 PE、SEA 资源及哈希校验；Windows 主机动态运行仍待实机验收，详见 [验证记录](VALIDATION.md)。

这是保留控制台窗口的 x64 程序，面向官方 Node.js 24 支持的 64 位 Windows（例如 Windows 10 / 11）。程序不提权、不注册系统服务、不修改注册表，也不自动配置防火墙。

## 首次启动

1. 将 EXE 放到普通用户可访问的目录，双击运行。
2. 等待首次解包。在控制台中保存首次显示的随机登录口令。
3. 浏览器会自动打开 <http://127.0.0.1:8787/>。若没有自动打开，手动访问该地址。
4. 输入控制台中的口令登录。保持控制台窗口开启；按 Ctrl+C 或关闭窗口即可停止服务。

默认监听 `0.0.0.0:8787`，允许使用本机或局域网地址访问。局域网访问是否可用取决于 Windows 自身的防火墙设置；本程序不会自动放行端口。需要只允许本机访问时，使用下面的 `--host 127.0.0.1`。公网部署应使用带 HTTPS 的反向代理；默认本地 HTTP 地址不提供传输加密。

EXE 未签名。Windows SmartScreen 可能显示“Windows 已保护你的电脑”或未知发布者提示。这不代表程序已经通过 Windows 运行验证。只运行可信来源的文件，并与同一发布提供的 SHA-256 清单核对；组织策略不允许时，请遵循本机策略。

## 命令行与口令

在 EXE 所在目录打开 PowerShell。以下示例中的口令是占位符，请自行替换。

```powershell
# 先创建登录配置、显示首次随机口令，然后退出，不启动服务器或浏览器
.\amazon-research-open-0.3.0-windows-x64.exe --init

# 只允许本机访问，不自动打开浏览器
.\amazon-research-open-0.3.0-windows-x64.exe --host 127.0.0.1 --no-browser

# 改用其他端口
.\amazon-research-open-0.3.0-windows-x64.exe --port 8788

# 设置或重置登录口令；至少 12 个字符，最多 1024 字节
$env:AMAZON_RESEARCH_WEB_PASSWORD = 'replace-with-a-long-unique-password'
.\amazon-research-open-0.3.0-windows-x64.exe --init
Remove-Item Env:AMAZON_RESEARCH_WEB_PASSWORD

# 环境变量也可关闭自动打开浏览器
$env:AMAZON_RESEARCH_NO_BROWSER = '1'
.\amazon-research-open-0.3.0-windows-x64.exe
```

口令变量的完整名称是 `AMAZON_RESEARCH_WEB_PASSWORD`。未设置时，首次启动生成随机口令，明文仅显示一次；以后使用已保存的口令。显式设置该变量并启动程序会重新写入口令哈希，适用于忘记口令后的重置。不要把真实口令写进脚本、发行包或分享的终端日志。

`--init` 将加盐的 scrypt 哈希保存在数据目录的登录配置中，不保存明文口令。它只初始化登录，不创建数据库或启动监听端口。`--help` 显示服务参数。`--extract-only` 或 `--package-info` 只解包并输出版本、路径、文件数和归档哈希，不启动服务；这些参数适合诊断。

可用的服务参数包括 `--host`、`--port`、`--data-dir`、`--report-dir` 和 `--import-dir`。端口环境变量为 `AMAZON_RESEARCH_WEB_PORT`（兼容 `PORT`），监听地址环境变量为 `AMAZON_RESEARCH_WEB_HOST`（兼容 `HOST`）。命令行参数优先。

## 文件位置与升级

默认应用主目录是 `%LOCALAPPDATA%\AmazonResearchOpen`；不向 EXE 所在目录写入运行数据，也不要求 EXE 与其他文件并排放置。

| 主目录内的位置 | 用途 |
| --- | --- |
| `app-0.3.0\` | 从 EXE 提取的版本化源码、生产依赖及 WebUI，可重新生成 |
| `data\` | 持久数据库和 `web-auth.json` 登录哈希（任务队列在内存中，重启会清空） |
| `reports\` | 持久报告 |
| `incoming\` | 待导入文件 |

可以用 `AMAZON_RESEARCH_HOME` 指定整个主目录，或分别使用 `AMAZON_RESEARCH_DATA_DIR`、`AMAZON_RESEARCH_REPORT_DIR`、`AMAZON_RESEARCH_IMPORT_DIR` 指定持久目录。例如：

```powershell
$env:AMAZON_RESEARCH_HOME = 'D:\AmazonResearchOpen'
.\amazon-research-open-0.3.0-windows-x64.exe --no-browser
```

首次启动先在随机暂存目录提取并校验每个文件，然后原子改名为版本目录。解包器拒绝路径穿越、绝对路径、Windows 保留名称、符号链接、硬链接、特殊设备文件以及大小写冲突，并支持 USTAR、PAX 路径和 GNU 长文件名。成功标记包含版本与归档 SHA-256；后续启动还会核对应用文件大小和哈希。文件损坏时重新解包，旧版本目录保留为 `app-0.3.0.previous-…`。

解包不会覆盖独立的持久数据、报告或导入目录。替换 EXE 升级前应停止旧进程并备份这些持久目录。不同版本可保留各自的应用目录；它们共用持久数据。手工清理应用缓存前先关闭所有实例，不要删除持久目录，除非确实要清除自己的数据。

## 核对发布文件

从正式发行页下载的 EXE 使用同一发行中的 [ASIN03-SHA256SUMS.txt](https://github.com/good-girls/amazon-research-open/releases/download/v0.3.0/ASIN03-SHA256SUMS.txt) 核对，验证范围见 [release-validation.json](https://github.com/good-girls/amazon-research-open/releases/download/v0.3.0/release-validation.json)。自行从源码构建时，输出目录中的 `SHA256SUMS.txt` 和 `release.json` 对应那一次构建，不要与其他构建混用。在 PowerShell 中计算 EXE 的 SHA-256：

```powershell
Get-FileHash .\amazon-research-open-0.3.0-windows-x64.exe -Algorithm SHA256
```

清单中的哈希针对已注入应用的最终 EXE，不是上游原始 Node.js 文件。`release.json` 另记录官方运行时来源与哈希、源码锁文件哈希、引导脚本哈希、应用归档哈希、SEA blob 哈希、文件数量、工具版本和构建主机信息。上游 Node.js 的签名在注入后失效；构建器清除该签名目录，最终程序明确为未签名版本。

## 从源码构建

构建入口是 [build-windows.mjs](../scripts/build-windows.mjs)，独立引导器是 [windows-bootstrap.cjs](../scripts/windows-bootstrap.cjs)，归档安全测试是 [windows-package.test.js](../test/windows-package.test.js)。构建器不会修改根依赖或锁文件；所有下载、隔离依赖、工具、中间文件和输出均在 `.artifacts/windows-build/` 下。

需要恰好 **Node.js v24.22.3** 和 npm，以及访问 Node.js 官方发布站、npm registry 的网络。Linux ARM64 构建主机无需 Wine、Windows 虚拟机、MinGW、Docker 或系统压缩工具。构建前确认服务器、WebUI、根包及锁文件均已完成且版本统一为 0.3.0；不要在其他协作者仍写入应用文件时发布。

```sh
# 仅准备并校验官方 Windows x64 运行时和隔离工具，不打包应用
node scripts/build-windows.mjs --prepare

# 运行归档和解包安全测试
node --test test/windows-package.test.js

# 生成实际 Windows x64 EXE；可在 Linux ARM64 上执行
node scripts/build-windows.mjs

# Linux 构建主机可额外生成内嵌相同 blob 的本机 SEA，用于运行验证
node scripts/build-windows.mjs --host-smoke
```

构建器会执行以下步骤：

1. 从官方 [v24.22.3 发布目录](https://nodejs.org/dist/v24.22.3/) 下载 `win-x64/node.exe`，按同目录 [SHASUMS256.txt](https://nodejs.org/dist/v24.22.3/SHASUMS256.txt) 校验 SHA-256，并验证 AMD64 控制台 PE 格式。
2. 将固定版本 `postject@1.0.0-alpha.6` 与 `commander@9.5.0` 安装到隔离工具目录，禁止生命周期脚本；用复制的根锁文件隔离执行 `npm ci --omit=dev --ignore-scripts`。这不会修改仓库根依赖。
3. 仅收集应用目录 `src/`、`web/`、`browser/`、`skills/`、`examples/`，必要根元数据及隔离的生产 `node_modules/`。不收集运行数据、报告、认证配置、环境文件、秘密、开发工具或根参考资料。拒绝符号链接及平台原生二进制依赖。
4. 生成稳定排序的 tar.gz 和逐文件校验清单。归档默认时间戳为零，可通过 `SOURCE_DATE_EPOCH` 设置。归档经过运行时同一个解析器的往返校验；收集期间变更的源文件会导致构建失败。
5. 使用 `node --experimental-sea-config` 生成 CommonJS SEA blob，设置 `useCodeCache:false`、`useSnapshot:false`，并以 `app.tar.gz` 和 `app-manifest.json` 作为资产。跨平台生成时这两个选项必须关闭，且生成器和目标 Node.js 版本必须一致。
6. 使用固定 `NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2` 哨兵，通过 postject 注入 `NODE_SEA_BLOB`，清除失效签名。再读取 PE 资源表核对 blob 哈希、已启用的 SEA fuse、AMD64 机器类型及控制台子系统，生成最终校验清单。

主要输出位于 `.artifacts/windows-build/`：

| 输出 | 用途 |
| --- | --- |
| `amazon-research-open-0.3.0-windows-x64.exe` | 交付 Windows 用户的单文件程序 |
| `SHA256SUMS.txt` | 最终 EXE 校验值 |
| `release.json` | 构建来源与验证元数据 |
| `app.tar.gz` / `app-manifest.json` / `sea-prep.blob` | 可核查的中间产物，不是用户所需旁置文件 |
| `amazon-research-open-0.3.0-linux-arm64-smoke` | 在本次 Linux ARM64 构建主机运行的辅助 SEA；不作为 Windows 发布文件 |

在 Linux 上运行辅助 SEA 时，把 `AMAZON_RESEARCH_HOME` 指向专用测试目录，使用 `--init --no-browser`、`--extract-only` 以及实际服务 API 检查。`--host-smoke` 生成该文件，但不会自动启动服务器。

构建实现依据 [Node.js 当前 SEA 文档](https://nodejs.org/api/single-executable-applications.html) 和本次运行时的 [v24.22.3 SEA 文档](https://nodejs.org/download/release/v24.22.3/docs/api/single-executable-applications.html)。当前文档可能介绍较新版本才支持的接口；本构建使用 v24 对应的 `--experimental-sea-config` 与官方 postject 注入流程。

## 验证范围与限制

0.3.0 已在 Debian 12 / Linux ARM64、Node.js v24.22.3 环境完成构建；同包 Linux SEA 的 17 项运行检查通过，覆盖解包、认证、ASIN 数据流和持久目录；Windows PE 结构、SEA 资源内容和最终 EXE 哈希校验通过。详细结果见 [验证记录](VALIDATION.md) 及同一发行中的 [release-validation.json](https://github.com/good-girls/amazon-research-open/releases/download/v0.3.0/release-validation.json)。

Windows 首次启动、PowerShell 打开浏览器、SmartScreen、杀毒软件及防火墙交互应在目标机器验收；本页不据此声称当前分支已完成 Windows 动态测试。Linux SEA 的运行结果不能替代 Windows 动态测试。
