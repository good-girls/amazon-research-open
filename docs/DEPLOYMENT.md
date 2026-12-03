# Linux 安装与 Docker 部署

本页部署带密码登录的 Web UI。默认监听 `0.0.0.0:8787`，访问 `http://服务器IP:8787`；`0.0.0.0` 是监听地址，不是浏览器访问地址。首次启动生成随机初始密码；凭据只以哈希形式保存在数据目录的 `web-auth.json`。重复安装、重启和容器重建保留此文件，不会自动重新生成密码。

应用最低要求仍是 **Node.js 22.13+**（需要可用的 `node:sqlite`）。安装器优先复用可运行的现有 Node.js 和配套 npm；没有合适运行时时，在 glibc Linux 上下载固定版本 **Node.js 24.22.3**，校验官方 `SHASUMS256.txt` 和安装器内固定的 SHA256。不会执行远程 shell 脚本，不会 `git pull`，不修改项目的 `package.json` 或锁文件。

## 1. 从正式发行包安装

从 [v0.3.0 正式发行页](https://github.com/good-girls/amazon-research-open/releases/tag/v0.3.0) 下载 [Linux 自解压安装包](https://github.com/good-girls/amazon-research-open/releases/download/v0.3.0/amazon-research-open-0.3.0-linux.run)，与同一发行提供的 [SHA-256 清单](https://github.com/good-girls/amazon-research-open/releases/download/v0.3.0/ASIN03-SHA256SUMS.txt) 核对后执行：

```sh
# 普通用户安装，按终端提示保存首次口令
sh amazon-research-open-0.3.0-linux.run --no-service
"${XDG_DATA_HOME:-$HOME/.local/share}/amazon-research-open/bin/amazon-research-open"

# 或：在支持的系统上安装系统服务
sudo sh amazon-research-open-0.3.0-linux.run --system
```

自解压包包含锁定的生产 JS 依赖；Node.js 运行时要求及各发行版限制见下文。也可下载 [完整源码包](https://github.com/good-girls/amazon-research-open/releases/download/v0.3.0/amazon-research-open-0.3.0-source.tar.gz)，校验后解压，进入包含 `package-lock.json`、`src/`、`web/` 和 `scripts/` 的目录。以下命令从该源码目录执行；普通源码包通常需要联网安装依赖。

普通用户（不需要 sudo，不安装系统服务）：

```sh
./scripts/install.sh
```

默认安装至 `~/.local/share/amazon-research-open`（设置 `XDG_DATA_HOME` 时使用其下同名目录）。命令完成后按终端提示保存初始密码，再以前台方式启动：

```sh
~/.local/share/amazon-research-open/bin/amazon-research-open
```

Debian / Ubuntu、现代 CentOS Stream / RHEL 系发行版或 Alpine 的系统服务安装：

```sh
sudo ./scripts/install.sh --system
```

以 root 运行且未指定 `--prefix` 时默认采用系统安装。程序安装到 `/opt/amazon-research-open`，服务以专用低权限账号 `amazon-research` 运行；数据、报告、导入文件分别写入 `/var/lib/amazon-research-open/data`、`reports`、`incoming`。系统安装中 npm 依赖安装及凭据初始化也使用专用账号，且 npm 生命周期脚本被禁用。

**首次密码出现位置：** 原生安装器在执行 `--init` 时将随机初始密码输出到安装终端，请当场保存；没有现存凭据的手动启动将其输出到该进程日志。容器部署的首次密码见后面的 `docker compose logs`。服务已由安装器初始化后，普通服务重启不会再打印旧密码；这是预期行为。任何掌握这些日志的人都可能获得初始密码，请限制日志访问。

仅查看安装计划，不写文件、不联网、不执行 apk、不创建用户、不启动服务：

```sh
./scripts/install.sh --dry-run
sudo ./scripts/install.sh --system --dry-run
```

自定义目录、地址和端口：

```sh
./scripts/install.sh --prefix "$HOME/apps/amazon-research-open" --host 127.0.0.1 --port 8899 --no-service
sudo ./scripts/install.sh --system --prefix /srv/amazon-research-open --port 8899
```

`--prefix` 必须是专用绝对路径，只接受 ASCII 字母、数字、点、下划线、连字符及斜杠，不接受空格、符号链接祖先或 `.` / `..` 路径组件。拒绝覆盖没有本安装器标记的非空目录。systemd 服务目录应位于 `/opt`、`/srv` 等服务可访问处，不使用 `/home`、`/root`、`/tmp`。端口限制为 `1024..65535`，避免授予绑定特权端口的能力。

从别处安装已存在的本地目录或 `.tar.gz` 包：

```sh
sh /path/to/bundle/scripts/install.sh --source-dir /path/to/new-bundle --prefix "$HOME/apps/amazon-research-open"
sh /path/to/bundle/scripts/install.sh --archive /path/to/amazon-research-open.tar.gz --prefix "$HOME/apps/amazon-research-open"
```

归档应是完整源码，支持顶层直接放 `package.json` 或仅含一个源码根目录；拒绝绝对路径、`..`、符号/硬链接及设备节点。安装器本身和旁边的 `uninstall.sh` 需来自可信完整包。`--archive` 是本地文件参数，不是下载 URL。通常安装需要 npm 下载锁定依赖；新下载 Node 时还需 HTTPS 网络、CA 证书及 `curl` 或 `wget`。执行 npm 安装时要求 Node 同目录配套 npm。

若可信完整发行包已经带有匹配锁文件的**生产依赖 `node_modules/`**，使用 `--skip-install` 跳过 npm 安装；该选项仍允许缺少 Node 时取得运行时。`--offline` 同时禁止运行时下载及 apk 操作，要求本机已具备可用 Node.js 22.13+，并使用包内依赖，不需要 npm：

```sh
./scripts/install.sh --skip-install --prefix "$HOME/apps/amazon-research-open" --no-service
./scripts/install.sh --offline --prefix "$HOME/apps/amazon-research-open" --no-service
```

仅使用来源可信、与目标架构/libc 匹配的预装依赖；安装器不会为该模式修复或重新解析依赖。运行时不需要的 `.bin` 链接被排除，其他依赖符号链接会被拒绝。带依赖归档也必须符合前述纯文件限制；自解压包可先解压再通过 `--source-dir` 调用。普通源码包没有 `node_modules/` 时不要添加这些选项。

## 2. 支持边界与 Alpine

| 系统 | 原生安装路径 | 限制 |
|---|---|---|
| Debian / Ubuntu，x64 或 arm64 | 复用合格 Node，或下载官方固定版本；systemd | glibc ≥2.28、内核 ≥4.18，并能运行该 Node 二进制；建议使用仍受维护的发行版 |
| CentOS Stream 9+ / RHEL 及现代兼容发行版，x64 或 arm64 | 同上；systemd | 仍会实际运行校验 Node；所需 libstdc++ 至少提供 `GLIBCXX_3.4.25` |
| Alpine，x64 或 arm64 | 先复用合格 musl Node，否则 root 执行 `apk add --no-cache nodejs npm ca-certificates`；OpenRC | 仓库 Node 必须 ≥22.13 且带 `node:sqlite`；不混用 glibc 包 |
| CentOS Linux / Stream 7、8，旧 glibc/内核或其他架构 | 安装器明确拒绝 | 升级宿主 OS，或在受支持 Docker 宿主机部署；容器不能修复过旧宿主内核 |

Alpine 不会偷偷安装 glibc 兼容层或 glibc Node 二进制。若旧 Alpine 仓库只有较旧 Node，升级 Alpine/仓库，或改用本文官方 `node:24-alpine` 容器方案。普通用户没有合格 Node 时不会自动 sudo 或安装系统包；请管理员安装 `nodejs npm` 后重试，或使用 Docker。

支持安装路径不等于已经在每个系统上实机测试。安装器测试覆盖发行版、架构、libc 判断和安全拒绝逻辑；systemd/OpenRC 启停仍需在对应实际主机验证。Docker 镜像的架构供应情况以官方镜像为准，尤其是 Alpine arm64 的上游测试覆盖与 glibc 平台不同。

## 3. 配置、登录密码与服务管理

原生安装配置在安装前缀的 `config.env`，例如 `/opt/amazon-research-open/config.env`。其中包含 `HOST`、`PORT` 和三个持久化目录。systemd 使用 `EnvironmentFile`，OpenRC 由同一启动器加载；系统配置权限为 `root:amazon-research 0640`。修改地址/端口后重启服务。手动运行源码也可用 `AMAZON_RESEARCH_WEB_HOST` / `AMAZON_RESEARCH_WEB_PORT`；部署启动器使用自己的 `config.env`。

ASIN 自动监测创建后默认禁用；须显式启用才会参与调度。监测与手动采集共用串行任务队列；`AMAZON_RESEARCH_MONITORS_PAUSED=1` 仅暂停自动调度，`AMAZON_RESEARCH_OFFLINE=1` 禁止在线采集并暂停监测。重启不会续跑中断监测任务或补跑错过周期，已保存证据不回滚；详细取消、离线及恢复语义见 [ASIN 工作台与 API 参考](ASIN-INTELLIGENCE.md#5-暂停离线与重启语义)。

安装时自设密码，避免把明文放入命令参数或 shell 历史（以下交互读取使用 Bash）：

```bash
read -rsp '新登录密码: ' AMAZON_RESEARCH_WEB_PASSWORD; echo
export AMAZON_RESEARCH_WEB_PASSWORD
./scripts/install.sh --prefix "$HOME/apps/amazon-research-open"
unset AMAZON_RESEARCH_WEB_PASSWORD
```

系统安装时显式传递该变量，避免 sudo 默认丢弃环境：

```bash
read -rsp '新登录密码: ' AMAZON_RESEARCH_WEB_PASSWORD; echo
export AMAZON_RESEARCH_WEB_PASSWORD
sudo --preserve-env=AMAZON_RESEARCH_WEB_PASSWORD ./scripts/install.sh --system
unset AMAZON_RESEARCH_WEB_PASSWORD
```

显式非空 `AMAZON_RESEARCH_WEB_PASSWORD` 会在 `--init` 时覆盖/重置既有密码，安装器不把它写入 `config.env`。密码至少 12 个字符，建议用密码管理器生成长密码。不要把该变量长期保留在服务配置中，否则每次携带它启动都会再次应用覆盖。忘记密码时使用同一安装命令和现存前缀重置，无需删除数据库。

Debian / Ubuntu / RHEL 系：

```sh
sudo systemctl status amazon-research-open
sudo journalctl -u amazon-research-open -n 100 --no-pager
sudo systemctl restart amazon-research-open
sudo systemctl stop amazon-research-open
```

Alpine：

```sh
sudo rc-service amazon-research-open status
sudo tail -n 100 /var/log/amazon-research-open.log
sudo rc-service amazon-research-open restart
sudo rc-service amazon-research-open stop
```

无 init 的容器/开发环境使用 `--no-service`，再手动运行安装器打印的 `bin/amazon-research-open`。`--system --no-service` 仍创建专用账号，但不启动进程；手动运维时应通过该账号启动，例如 `sudo -u amazon-research /opt/amazon-research-open/bin/amazon-research-open`。

防火墙和云安全组**不会自动修改**。需要直接远程访问时由管理员手动允许所选 TCP 端口；只允许可信来源。公网部署先用 `--host 127.0.0.1` 配置本机 HTTPS 反向代理，再按实际架构开放 443。不要在不可信网络上传输明文 HTTP 登录密码。

## 4. Docker Compose

需要已安装且可用的 Docker Engine 与 Compose v2。安装它们请遵循 Docker 官方的对应发行版文档，本项目不会自动安装 Docker。以下命令在包含 `Dockerfile` 和 `compose.yaml` 的完整源码目录运行：

```sh
docker compose up -d --build
docker compose logs --tail=100 web
```

打开 `http://服务器IP:8787`。首次 `--init` 会将随机密码写入容器日志；之后使用 `research-data` 卷中的 `web-auth.json`，重建容器仍保留登录。镜像使用官方 `node:24-alpine`，构建执行 `npm ci --omit=dev --ignore-scripts`，应用以非 root `node` 用户运行。容器 PID 交接使用 `exec`，Compose 开启 init，停止等待 30 秒以供 SIGTERM 优雅关闭。

三个 Compose 命名卷分别挂载 `/app/data`、`/app/reports`、`/app/incoming`，首次创建时继承镜像内 `node` 用户的目录权限，无需预先对宿主路径 chmod/chown。不要改成空的 root 所有 bind mount 后期待非 root 进程自动修复权限。

可选配置：

```sh
cp .env.example .env
chmod 600 .env
# 编辑 .env，例如：AMAZON_RESEARCH_BIND_ADDRESS=127.0.0.1
# 或更换宿主端口：AMAZON_RESEARCH_WEB_PORT=8899
docker compose up -d --build
```

容器内部固定监听 8787，宿主映射端口由 `.env` 调整；健康检查始终请求容器内 `http://127.0.0.1:8787/api/health`。检查运行情况：

```sh
docker compose ps
docker compose logs --tail=100 web
docker compose exec web node --input-type=module -e 'const r=await fetch("http://127.0.0.1:8787/api/health");console.log(r.status,await r.text());if(!r.ok)process.exit(1)'
```

自设或重置容器密码（Bash，变量值不写进参数）：

```bash
read -rsp '新登录密码: ' AMAZON_RESEARCH_WEB_PASSWORD; echo
export AMAZON_RESEARCH_WEB_PASSWORD
docker compose up -d --force-recreate
unset AMAZON_RESEARCH_WEB_PASSWORD
# 首次初始化完成后，去掉 .env 内的非空密码，再重新创建容器：
docker compose up -d --force-recreate
```

如果 `.env` 中没有非空密码，第二次重建保留已存哈希且不再次覆盖。Docker 可以通过容器 inspect 查看配置环境，所以优先使用自动生成密码；避免把明文永久写入 `.env`，并限制 Docker 管理权限。`.env` 不进入构建上下文，数据库、凭据文件、报告和本地 node_modules 同样被 `.dockerignore` 排除。

导入优先使用 Web UI 的上传控件；API 不接受任意服务器文件路径。确需运维复制文件至容器受限导入目录时，例如：

```sh
docker compose cp ./my-capture.json web:/app/incoming/my-capture.json
```

停止及升级：

```sh
docker compose down
# 将新发行包解压到本源码目录，保留相同 compose 项目名及 .env 后：
docker compose build --pull
docker compose up -d
```

`docker compose down` 保留命名卷；**不要使用 `down -v`，除非确定要永久删除数据库、密码、报告及导入文件**。本地镜像标签是本机构建结果，不代表已发布的远程镜像。

无 Compose 也可在源码目录构建并运行（需要已有 Docker）：

```sh
docker build --pull -t amazon-research-open:local .
docker volume create amazon-research-data
docker volume create amazon-research-reports
docker volume create amazon-research-incoming
docker run -d --name amazon-research-open --init --restart unless-stopped \
  -p 8787:8787 \
  -v amazon-research-data:/app/data \
  -v amazon-research-reports:/app/reports \
  -v amazon-research-incoming:/app/incoming \
  amazon-research-open:local
docker logs amazon-research-open
```

## 5. 升级、备份、卸载

原生升级使用新发行包运行相同安装命令和相同 `--prefix`；不会从 Git 拉取代码。新代码和依赖位于独立 `releases/`，成功准备后才切换 `current` 链接；数据位于独立持久化目录，不从发行包覆盖。旧 release 保留用于人工回退，确认新版稳定并备份后才由管理员清理旧目录。第一次初始化失败时请按错误修复并重跑安装器，必要时先停服务；安装器不是事务式升级工具。

备份时先停止应用，再完整备份三个持久化目录和 `config.env`。SQLite 数据库若仍运行可能含 WAL 文件，不要只复制单一数据库文件；停止后备份整个 data 目录。备份含私有研究数据和密码哈希，按敏感资料保护。容器同样先 `docker compose stop web`，再用已批准的卷备份工具备份三个命名卷，完成后 `docker compose start web`。

查看卸载计划，再执行（默认保留数据、凭据和配置；不删专用账号）：

```sh
/opt/amazon-research-open/bin/uninstall-amazon-research-open --prefix /opt/amazon-research-open --dry-run
sudo /opt/amazon-research-open/bin/uninstall-amazon-research-open --prefix /opt/amazon-research-open
```

普通用户安装将前缀改为自己的目录；也可直接从源码运行 `sh scripts/uninstall.sh --prefix "$HOME/apps/amazon-research-open"`。只卸载安装器创建的服务、release、runtime 和启动器。要明确永久删除数据时，再加 `--purge-data`，先运行带该选项的 `--dry-run` 并检查路径。

Windows 安装、便携运行和桌面启动方式见主 README 及发行包内对应 Windows 说明；不要在 Windows 直接执行本页 Linux 安装器。

## 6. 版本依据与验证范围

2026-11-29 核对的主要上游来源：

- Node.js 24.22.3 官方 SHA256 清单：<https://nodejs.org/dist/v24.22.3/SHASUMS256.txt>。
- 对应版本构建与平台要求：<https://github.com/nodejs/node/blob/v24.22.3/BUILDING.md>，不是可能已属于后续主版本的 `main` 文档。
- Node 官方 Docker 镜像与 Alpine/musl 说明：<https://github.com/nodejs/docker-node>。
- Docker Engine 安装说明：<https://docs.docker.com/engine/install/>；Compose：<https://docs.docker.com/compose/>。

本仓库可以通过 `sh -n scripts/install.sh`、`sh -n scripts/uninstall.sh` 和 `node --test test/installers.test.js` 验证安装器语法与隔离测试。发行版 fixture 变量只在 `--dry-run` 内生效，不能重定向真实安装的 OS 检测或系统写入。缺少 Docker daemon 时不得把静态检查描述为镜像已构建/已运行。
