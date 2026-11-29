#!/bin/sh
# Install from the extracted source bundle. No git checkout or hosted release is required.
set -eu
umask 022
APP=amazon-research-open
NODE_VERSION=24.22.3
SERVICE_USER=amazon-research
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
SOURCE_DIR=$(dirname -- "$SCRIPT_DIR")
ARCHIVE=
PREFIX=
SYSTEM=auto
NO_SERVICE=0
DRY_RUN=0
SKIP_INSTALL=0
OFFLINE=0
HOST_VALUE=${AMAZON_RESEARCH_WEB_HOST:-${HOST:-0.0.0.0}}
PORT_VALUE=${AMAZON_RESEARCH_WEB_PORT:-${PORT:-8787}}
HOST_SET=0
PORT_SET=0
STAGE=
log() { printf '%s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
usage() {
  cat <<'USAGE'
Usage: ./scripts/install.sh [options]
  --source-dir DIR   Install a local extracted source bundle (default: this bundle)
  --archive FILE     Install a local source .tar.gz; never downloads application code
  --system           Root install with a dedicated unprivileged service account
  --prefix DIR       Absolute installation directory; default user ~/.local/share/
                     amazon-research-open, or /opt/amazon-research-open for --system
  --host HOST        Listen address (default 0.0.0.0)
  --port PORT        Listen port, 1024..65535 (default 8787)
  --no-service       Initialize and install a launcher, without starting any service
  --skip-install     Use trusted bundled node_modules; do not run npm ci
  --offline          As --skip-install, and require an already suitable local Node
  --dry-run          Show plan only: no downloads, extraction, writes, users or services
  --help            Show this help
Set AMAZON_RESEARCH_WEB_PASSWORD in the environment to initialize/reset a password.
There is intentionally no --password argument. Never pass a secret on the command line.
Root defaults to --system unless an explicit --prefix is supplied.
USAGE
}
while [ "$#" -gt 0 ]; do
  case "$1" in
    --system) SYSTEM=yes ;;
    --prefix|--source-dir|--archive|--host|--port)
      [ "$#" -ge 2 ] || die "Missing value for $1"
      case "$1" in
        --prefix) PREFIX=$2 ;;
        --source-dir) [ -z "$ARCHIVE" ] || die 'Choose --archive or --source-dir'; SOURCE_DIR=$2 ;;
        --archive) ARCHIVE=$2; SOURCE_DIR= ;;
        --host) HOST_VALUE=$2; HOST_SET=1 ;;
        --port) PORT_VALUE=$2; PORT_SET=1 ;;
      esac
      shift ;;
    --no-service) NO_SERVICE=1 ;;
    --skip-install) SKIP_INSTALL=1 ;;
    --offline) SKIP_INSTALL=1; OFFLINE=1 ;;
    --dry-run) DRY_RUN=1 ;;
    --help|-h) usage; exit 0 ;;
    *) die "Unknown option: $1 (see --help)" ;;
  esac
  shift
done
# Fixture overrides are accepted ONLY in dry-run; they cannot affect a real install.
if [ "$DRY_RUN" = 1 ]; then
  OS_RELEASE=${ARO_TEST_OS_RELEASE:-/etc/os-release}
  MACHINE=${ARO_TEST_ARCH:-$(uname -m)}
  KERNEL=${ARO_TEST_KERNEL:-$(uname -r)}
  LIBC=${ARO_TEST_LIBC:-}
  GLIBC=${ARO_TEST_GLIBC:-}
  INIT_OVERRIDE=${ARO_TEST_INIT:-}
else
  OS_RELEASE=/etc/os-release; MACHINE=$(uname -m); KERNEL=$(uname -r)
  LIBC=; GLIBC=; INIT_OVERRIDE=
fi
[ "$(uname -s)" = Linux ] || die 'Linux only; use the Windows deployment instructions on Windows.'
[ -r "$OS_RELEASE" ] || die 'Cannot read /etc/os-release; use Docker or a supported Linux distribution.'
# os-release values are parsed as data, never sourced/executed.
os_value() { sed -n "s/^$1=//p" "$OS_RELEASE" | head -n 1 | tr -d '\"\047'; }
OS_ID=$(os_value ID)
OS_LIKE=$(os_value ID_LIKE)
OS_VERSION=$(os_value VERSION_ID)
case "$MACHINE" in x86_64|amd64|x64) ARCH=x64 ;; aarch64|arm64) ARCH=arm64 ;; *) die "Unsupported architecture $MACHINE; use a supported x64/arm64 host." ;; esac
if [ -z "$LIBC" ]; then
  if [ -f /etc/alpine-release ] || (ldd --version 2>&1 || :) | grep -qi musl; then LIBC=musl
  elif getconf GNU_LIBC_VERSION >/dev/null 2>&1; then LIBC=glibc
  else die 'Cannot identify libc; install a working Node.js 22.13+ yourself, or use Docker.'; fi
fi
case "$LIBC" in glibc|musl) ;; *) die "Unsupported libc: $LIBC" ;; esac
case " $OS_ID $OS_LIKE " in
  *alpine*) FAMILY=alpine; INIT=openrc ;;
  *debian*|*ubuntu*) FAMILY=debian; INIT=systemd ;;
  *rhel*|*centos*|*fedora*|*rocky*|*almalinux*) FAMILY=rhel; INIT=systemd ;;
  *) die "Unsupported distribution $OS_ID; use the Docker deployment or install Node manually." ;;
esac
[ -z "$INIT_OVERRIDE" ] || INIT=$INIT_OVERRIDE
case "$INIT" in systemd|openrc|none) ;; *) die 'Invalid init system' ;; esac
if [ "$OS_ID" = centos ]; then
  case "$OS_VERSION" in 7|7.*|8|8.*) die 'CentOS Linux/Stream 7 and 8 are not supported native targets. Upgrade the OS or use Docker on a supported host.' ;; esac
fi
version_at_least() {
  awk -v a="$1" -v b="$2" 'BEGIN { split(a,x,"."); split(b,y,"."); for(i=1;i<=3;i++){if((x[i]+0)>(y[i]+0))exit 0;if((x[i]+0)<(y[i]+0))exit 1}exit 0 }'
}
if [ "$LIBC" = glibc ]; then
  [ -n "$GLIBC" ] || GLIBC=$(getconf GNU_LIBC_VERSION | awk '{print $2}')
  version_at_least "$GLIBC" 2.28 || die "glibc $GLIBC is too old for the pinned Node.js build (requires >=2.28). Upgrade OS or use Docker on a supported host."
  version_at_least "$KERNEL" 4.18 || die "Kernel $KERNEL is below the supported Node.js baseline 4.18. Upgrade the host OS."
fi
if [ "$SYSTEM" = auto ]; then
  if [ "$(id -u)" = 0 ] && [ -z "$PREFIX" ]; then SYSTEM=yes; else SYSTEM=no; fi
fi
if [ "$SYSTEM" = yes ]; then
  [ "$(id -u)" = 0 ] || [ "$DRY_RUN" = 1 ] || die '--system requires root (run sudo ./scripts/install.sh --system).'
  PREFIX=${PREFIX:-/opt/$APP}
  STATE=/var/lib/$APP
else
  PREFIX=${PREFIX:-${XDG_DATA_HOME:-${HOME:?HOME is required}/.local/share}/$APP}
  STATE=$PREFIX/var
  NO_SERVICE=1
fi
# Deliberately reject whitespace, shell metacharacters, dot components, and symlink
# ancestors: the same path must be safe in shell, systemd, OpenRC and removal code.
safe_prefix() {
  case "$1" in /*) ;; *) die '--prefix must be absolute' ;; esac
  case "$1" in *[!a-zA-Z0-9_./-]*|*/../*|*/./*|*/..|*/.|*//*|*/) die 'Unsafe prefix: use absolute ASCII letters, digits, dot, underscore, dash and slash without dot components.' ;; esac
  case "$1" in /|/opt|/usr|/usr/local|/etc|/var|/var/lib|/home|/root|/tmp|/srv|/bin|/sbin|/lib|/data|/data/dsh|/data/dsh/home) die 'Refusing a shared/system directory as --prefix; choose a dedicated application subdirectory.' ;; esac
  CHECK=$1
  while [ "$CHECK" != / ]; do [ ! -L "$CHECK" ] || die "Symlink prefix component refused: $CHECK"; CHECK=$(dirname -- "$CHECK"); done
}
safe_prefix "$PREFIX"
safe_prefix "$STATE"
for NAME in data reports incoming .npm-cache; do [ ! -L "$STATE/$NAME" ] || die "Unexpected symlink in persistent state: $STATE/$NAME"; done
if [ "$SYSTEM" = yes ] && [ "$NO_SERVICE" = 0 ]; then
  case "$PREFIX" in /home/*|/root/*|/tmp/*) die 'System service prefix must be outside /home, /root and /tmp; use /opt or /srv, or --no-service.' ;; esac
fi
case "$PORT_VALUE" in ''|*[!0-9]*) die 'Port must be numeric' ;; esac
[ "${#PORT_VALUE}" -le 5 ] && [ "$PORT_VALUE" -ge 1024 ] && [ "$PORT_VALUE" -le 65535 ] || die 'Port must be 1024..65535 (unprivileged service).'
case "$HOST_VALUE" in ''|*[!a-zA-Z0-9:._-]*) die 'Invalid host: use an IPv4, IPv6 or DNS listen address.' ;; esac
[ ! -L "$PREFIX/.amazon-research-install" ] || die 'Installation marker must not be a symlink'
if [ -e "$PREFIX" ]; then
  [ -d "$PREFIX" ] || die 'Prefix exists but is not a directory'
  if [ -n "$(ls -A "$PREFIX")" ]; then
    [ -f "$PREFIX/.amazon-research-install" ] && [ "$(head -n 1 "$PREFIX/.amazon-research-install")" = 'amazon-research-open-install-v1' ] || die 'Prefix is not an installation created by this installer; refusing to overwrite it.'
    SAVED_SYSTEM=$(sed -n 's/^system=//p' "$PREFIX/.amazon-research-install")
    [ "$SAVED_SYSTEM" = "$SYSTEM" ] || die "Existing prefix has system=$SAVED_SYSTEM; use the same --system mode as the original install (or a different prefix)."
  fi
fi
for NAME in releases runtimes bin var config.env; do [ ! -L "$PREFIX/$NAME" ] || die "Unexpected symlink at $PREFIX/$NAME"; done
if [ -n "$SOURCE_DIR" ]; then
  [ -d "$SOURCE_DIR" ] || die "Missing source directory: $SOURCE_DIR"
  SOURCE_DIR=$(CDPATH= cd -- "$SOURCE_DIR" && pwd -P)
  [ -f "$SOURCE_DIR/package-lock.json" ] && [ -f "$SOURCE_DIR/src/web-server.js" ] || die 'Source bundle must contain package-lock.json and src/web-server.js.'
else
  [ -f "$ARCHIVE" ] || die "Missing local archive: $ARCHIVE"
fi
NODE=
if [ "$DRY_RUN" = 1 ] && [ "${ARO_TEST_NODE_VERSION+x}" = x ]; then
  if version_at_least "${ARO_TEST_NODE_VERSION:-0}" 22.13; then NODE=dry-run-local-node; fi
else
  CANDIDATE=$(command -v node || :)
  if [ -n "$CANDIDATE" ]; then
    case "$CANDIDATE" in /*) ;; *) CANDIDATE= ;; esac
    if [ "$SYSTEM" = yes ]; then
      case "$CANDIDATE" in /usr/bin/node|/usr/local/bin/node|/bin/node) ;; *) CANDIDATE= ;; esac
    fi
    if [ -n "$CANDIDATE" ] && { [ "$SKIP_INSTALL" = 1 ] || [ -x "$(dirname -- "$CANDIDATE")/npm" ]; } && "$CANDIDATE" --input-type=module -e 'const [a,b]=process.versions.node.split(".").map(Number);if(a<22||(a===22&&b<13))process.exit(1);await import("node:sqlite")' >/dev/null 2>&1; then NODE=$CANDIDATE; fi
  fi
fi
if [ -n "$NODE" ]; then RUNTIME_PLAN="reuse suitable local Node.js >=22.13 ($NODE)"
elif [ "$OFFLINE" = 1 ]; then die '--offline requires a working local Node.js >=22.13 with node:sqlite; no download or package operation was attempted.'
elif [ "$LIBC" = musl ]; then
  [ "$FAMILY" = alpine ] || die 'No working Node.js on this musl distribution. Use official node:24-alpine Docker deployment.'
  RUNTIME_PLAN='apk add --no-cache nodejs npm ca-certificates; verify Node.js >=22.13 and node:sqlite; otherwise stop and use Docker'
  [ "$SYSTEM" = yes ] || [ "$(id -u)" = 0 ] || [ "$DRY_RUN" = 1 ] || die 'Alpine needs Node.js >=22.13 from apk. Ask an administrator to run apk add nodejs npm, or use official node:24-alpine Docker deployment.'
else RUNTIME_PLAN="download official node-v$NODE_VERSION-linux-$ARCH.tar.gz into prefix; verify official SHASUMS256.txt and pinned SHA256"; fi
if [ "$NO_SERVICE" = 0 ]; then
  [ "$INIT" != none ] || die 'No supported init system; use --no-service.'
  if [ "$DRY_RUN" = 0 ]; then
    if [ "$INIT" = systemd ]; then command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ] || die 'systemd is not running; use --no-service (e.g. in containers).'
    else command -v rc-service >/dev/null 2>&1 || die 'OpenRC not available; use --no-service.'; fi
  fi
fi
log "Platform: $OS_ID $OS_VERSION / $ARCH / $LIBC${GLIBC:+ $GLIBC}; init=$INIT"
log "Install: prefix=$PREFIX; system=$SYSTEM; state=$STATE; listen=$HOST_VALUE:$PORT_VALUE"
log "Runtime: $RUNTIME_PLAN"
if [ "$SKIP_INSTALL" = 1 ]; then log 'Dependencies: trusted bundled node_modules; npm ci skipped'; else log 'Dependencies: npm ci --omit=dev --ignore-scripts'; fi
if [ "$NO_SERVICE" = 0 ]; then log "Service: install and start $INIT service $APP as $SERVICE_USER"; else log 'Service: none (manual foreground launcher)'; fi
if [ "$DRY_RUN" = 1 ]; then log 'DRY RUN: no downloads, writes, package operations, credentials or service changes performed.'; exit 0; fi
command -v tar >/dev/null 2>&1 || die 'tar is required to install this bundle.'
mkdir -p "$PREFIX"
# Mark ownership before preparation, so an interrupted first install can safely
# be retried instead of leaving an unrecognized nonempty prefix behind.
printf 'amazon-research-open-install-v1\nsystem=%s\ninit=%s\n' "$SYSTEM" "$INIT" > "$PREFIX/.amazon-research-install"
STAGE=$(mktemp -d "$PREFIX/.install.XXXXXX")
cleanup() { if [ -n "$STAGE" ] && [ -d "$STAGE" ]; then case "$STAGE" in "$PREFIX"/.install.*) rm -rf -- "$STAGE" ;; esac; fi; }
trap cleanup EXIT HUP INT TERM
if [ -n "$ARCHIVE" ]; then
  # Validate before extraction; reject traversal, links, device nodes and newlines.
  tar -tzf "$ARCHIVE" > "$STAGE/archive.list" || die 'Cannot read source archive'
  awk 'BEGIN {bad=0} /^\// || /(^|\/)\.\.(\/|$)/ || /[\\\r]/ {bad=1} END {exit bad}' "$STAGE/archive.list" || die 'Unsafe path in source archive'
  tar -tvzf "$ARCHIVE" > "$STAGE/archive.types"
  awk 'substr($0,1,1)!="-" && substr($0,1,1)!="d" {bad=1} END {exit bad}' "$STAGE/archive.types" || die 'Source archive may contain only regular files and directories (no symlinks/hardlinks).'
  mkdir "$STAGE/source"
  tar -xzf "$ARCHIVE" -C "$STAGE/source" --no-same-owner
  SOURCE_DIR=$STAGE/source
  if [ ! -f "$SOURCE_DIR/package.json" ]; then
    COUNT=0
    for ENTRY in "$SOURCE_DIR"/*; do
      [ -e "$ENTRY" ] || continue
      COUNT=$((COUNT + 1)); ROOT_ENTRY=$ENTRY
    done
    [ "$COUNT" = 1 ] && [ -d "$ROOT_ENTRY" ] || die 'Archive must have one source root or package.json at its top level.'
    SOURCE_DIR=$ROOT_ENTRY
  fi
fi
[ -f "$SOURCE_DIR/package-lock.json" ] && [ -f "$SOURCE_DIR/src/web-server.js" ] || die 'Source bundle lacks package-lock.json or src/web-server.js.'
mkdir "$STAGE/app"
# Copy application code only. Existing databases, uploads and .env never enter
# the replacement release. Bundled dependencies are opt-in and trusted code.
set -- package.json package-lock.json src
for ITEM in web browser skills examples docs LICENSE README.md mcp.example.json; do [ ! -e "$SOURCE_DIR/$ITEM" ] || set -- "$@" "$ITEM"; done
for ITEM do
  [ -z "$(find "$SOURCE_DIR/$ITEM" -type l -print -quit)" ] || die "Source contains a symlink in $ITEM; distribute plain files instead."
done
(cd "$SOURCE_DIR" && tar -cf "$STAGE/app.tar" "$@")
tar -xf "$STAGE/app.tar" -C "$STAGE/app" --no-same-owner
if [ "$SKIP_INSTALL" = 1 ]; then
  [ -d "$SOURCE_DIR/node_modules" ] && [ ! -L "$SOURCE_DIR/node_modules" ] || die '--skip-install/--offline requires a trusted bundled node_modules directory.'
  # npm .bin links are not needed by the runtime. Other links could copy files
  # outside the distribution and are refused instead of being dereferenced.
  [ -z "$(find "$SOURCE_DIR/node_modules" -type l ! -path '*/.bin/*' -print -quit)" ] || die 'Bundled node_modules contains a non-.bin symlink; use a plain-file production bundle.'
  (cd "$SOURCE_DIR" && tar --exclude='*/.bin' -cf "$STAGE/deps.tar" node_modules)
  tar -xf "$STAGE/deps.tar" -C "$STAGE/app" --no-same-owner
fi
mkdir -p "$PREFIX/bin" "$PREFIX/releases" "$PREFIX/runtimes" "$STATE/data" "$STATE/reports" "$STATE/incoming"
if [ "$SYSTEM" = yes ]; then
  if ! id "$SERVICE_USER" >/dev/null 2>&1; then
    if [ "$FAMILY" = alpine ]; then addgroup -S "$SERVICE_USER"; adduser -S -D -H -h "$STATE" -s /sbin/nologin -G "$SERVICE_USER" "$SERVICE_USER"
    else useradd --system --user-group --home-dir "$STATE" --no-create-home --shell /usr/sbin/nologin "$SERVICE_USER"; fi
  fi
  [ "$(id -u "$SERVICE_USER")" != 0 ] || die 'Service account must not be root'
  chown "$SERVICE_USER:$SERVICE_USER" "$STATE" "$STATE/data" "$STATE/reports" "$STATE/incoming"
  chmod 750 "$STATE" "$STATE/data" "$STATE/reports" "$STATE/incoming"
fi
if [ -z "$NODE" ] && [ "$LIBC" = musl ]; then
  apk add --no-cache nodejs npm ca-certificates || die 'apk could not provide Node.js. Upgrade Alpine/repositories or use official node:24-alpine Docker deployment.'
  NODE=$(command -v node || :)
  [ -n "$NODE" ] && "$NODE" --input-type=module -e 'const [a,b]=process.versions.node.split(".").map(Number);if(a<22||(a===22&&b<13))process.exit(1);await import("node:sqlite")' >/dev/null 2>&1 || die 'Alpine repository Node.js is missing/older than 22.13 or lacks node:sqlite. Upgrade Alpine or use official node:24-alpine Docker deployment. No glibc binary was installed.'
fi
if [ -z "$NODE" ]; then
  FILE=node-v$NODE_VERSION-linux-$ARCH.tar.gz
  case "$ARCH" in
    x64) EXPECTED=061ec3e3062115705b56b51fa9cc330ab50d34b6969387d4e4b1a50c6809acc2 ;;
    arm64) EXPECTED=261af2af250dfd7e9f25cf151d1b2713a0adf8f10a9ad116c4947f68627affe8 ;;
  esac
  fetch() {
    if command -v curl >/dev/null 2>&1; then curl --fail --location --proto '=https' --tlsv1.2 --retry 2 --output "$2" "$1"
    elif command -v wget >/dev/null 2>&1; then wget -O "$2" "$1"
    else die 'Install curl or wget and CA certificates first, then rerun.'; fi
  }
  fetch "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt" "$STAGE/SHASUMS256.txt"
  LISTED=$(awk -v f="$FILE" '$2==f {print $1}' "$STAGE/SHASUMS256.txt")
  [ "$LISTED" = "$EXPECTED" ] || die 'Official checksum manifest does not match the pinned Node.js checksum.'
  fetch "https://nodejs.org/dist/v$NODE_VERSION/$FILE" "$STAGE/$FILE"
  if command -v sha256sum >/dev/null 2>&1; then ACTUAL=$(sha256sum "$STAGE/$FILE" | awk '{print $1}')
  elif command -v shasum >/dev/null 2>&1; then ACTUAL=$(shasum -a 256 "$STAGE/$FILE" | awk '{print $1}')
  else die 'sha256sum or shasum is required; refusing an unverified Node.js download.'; fi
  [ "$ACTUAL" = "$EXPECTED" ] || die 'Node.js SHA256 mismatch; nothing was installed.'
  tar -xzf "$STAGE/$FILE" -C "$STAGE" --no-same-owner
  "$STAGE/node-v$NODE_VERSION-linux-$ARCH/bin/node" --input-type=module -e 'await import("node:sqlite")' >/dev/null 2>&1 || die 'Verified Node.js binary cannot run on this host (check libstdc++ >= GLIBCXX_3.4.25). Upgrade OS or use Docker on a supported host.'
  RUNTIME_DIR=$PREFIX/runtimes/node-v$NODE_VERSION-linux-$ARCH
  if [ ! -d "$RUNTIME_DIR" ]; then mv "$STAGE/node-v$NODE_VERSION-linux-$ARCH" "$RUNTIME_DIR"; fi
  NODE=$RUNTIME_DIR/bin/node
fi
NODE_DIR=$(dirname -- "$NODE")
if [ "$SKIP_INSTALL" = 0 ]; then
[ -x "$NODE_DIR/npm" ] || die "npm is required beside $NODE"
# npm's lifecycle scripts are disabled. On system installs dependency preparation
# and credential initialization run as the dedicated user, never as root.
cat > "$STAGE/build.sh" <<BUILD
#!/bin/sh
set -eu
export PATH='$NODE_DIR':\$PATH
export HOME='$STATE'
export npm_config_cache='$STATE/.npm-cache'
cd '$STAGE/app'
exec '$NODE_DIR/npm' ci --omit=dev --ignore-scripts --no-audit --no-fund
BUILD
chmod 755 "$STAGE" "$STAGE/build.sh"
if [ "$SYSTEM" = yes ]; then
  chown -R "$SERVICE_USER:$SERVICE_USER" "$STAGE/app"
  su -s /bin/sh -c "$STAGE/build.sh" "$SERVICE_USER"
else "$STAGE/build.sh"; fi
fi
RELEASE=$PREFIX/releases/$(date -u +%Y%m%dT%H%M%SZ)-$$
mv "$STAGE/app" "$RELEASE"
if [ "$SYSTEM" = yes ]; then chown -R root:root "$RELEASE"; fi
chmod -R a+rX "$RELEASE"
# Retain configured listen settings on upgrade unless explicitly overridden.
if [ -f "$PREFIX/config.env" ]; then
  if [ "$HOST_SET" = 0 ] && [ -z "${AMAZON_RESEARCH_WEB_HOST+x}${HOST+x}" ]; then OLD=$(sed -n 's/^HOST=//p' "$PREFIX/config.env"); [ -z "$OLD" ] || HOST_VALUE=$OLD; fi
  if [ "$PORT_SET" = 0 ] && [ -z "${AMAZON_RESEARCH_WEB_PORT+x}${PORT+x}" ]; then OLD=$(sed -n 's/^PORT=//p' "$PREFIX/config.env"); [ -z "$OLD" ] || PORT_VALUE=$OLD; fi
fi
case "$HOST_VALUE:$PORT_VALUE" in *[!a-zA-Z0-9:._-]*) die 'Invalid saved host/port configuration' ;; esac
cat > "$STAGE/config.env" <<CONFIG
NODE_ENV=production
HOST=$HOST_VALUE
PORT=$PORT_VALUE
AMAZON_RESEARCH_DATA_DIR=$STATE/data
AMAZON_RESEARCH_REPORT_DIR=$STATE/reports
AMAZON_RESEARCH_IMPORT_DIR=$STATE/incoming
CONFIG
# Never save AMAZON_RESEARCH_WEB_PASSWORD: an explicit value is used for --init
# once only; subsequent normal starts use the persisted hashed credential.
chmod 600 "$STAGE/config.env"
if [ "$SYSTEM" = yes ]; then chown root:"$SERVICE_USER" "$STAGE/config.env"; chmod 640 "$STAGE/config.env"; fi
mv "$STAGE/config.env" "$PREFIX/config.env"
cat > "$STAGE/launcher" <<LAUNCH
#!/bin/sh
set -eu
set -a
. '$PREFIX/config.env'
set +a
cd '$PREFIX/current'
exec '$NODE' '$PREFIX/current/src/web-server.js' "\$@"
LAUNCH
chmod 755 "$STAGE/launcher"
# Stop only a service bearing our ownership marker, immediately before switch.
SERVICE_FILE=/etc/systemd/system/$APP.service
[ "$INIT" != openrc ] || SERVICE_FILE=/etc/init.d/$APP
if [ "$NO_SERVICE" = 0 ] && [ -e "$SERVICE_FILE" ]; then
  grep -q '^# Managed by amazon-research-open installer$' "$SERVICE_FILE" || die "Refusing to replace an unmanaged service: $SERVICE_FILE"
  if [ "$INIT" = systemd ]; then systemctl stop "$APP.service"; else rc-service "$APP" stop || :; fi
fi
if [ -e "$PREFIX/current" ] && [ ! -L "$PREFIX/current" ]; then die 'current must be an installer-managed symlink'; fi
ln -s "$RELEASE" "$STAGE/current"
# -T prevents mv from following an existing current symlink into the old release.
# GNU coreutils and modern Alpine BusyBox both support this option.
mv -fT "$STAGE/current" "$PREFIX/current"
mv "$STAGE/launcher" "$PREFIX/bin/$APP"
printf 'amazon-research-open-install-v1\nsystem=%s\ninit=%s\n' "$SYSTEM" "$INIT" > "$PREFIX/.amazon-research-install"
cp "$SCRIPT_DIR/uninstall.sh" "$PREFIX/bin/uninstall-$APP"
chmod 755 "$PREFIX/bin/uninstall-$APP"
if [ "$SYSTEM" = yes ]; then su -s /bin/sh -c "$PREFIX/bin/$APP --init" "$SERVICE_USER"
else "$PREFIX/bin/$APP" --init; fi
unset AMAZON_RESEARCH_WEB_PASSWORD
if [ "$NO_SERVICE" = 0 ]; then
  if [ "$INIT" = systemd ]; then
    cat > "$SERVICE_FILE" <<UNIT
# Managed by amazon-research-open installer
[Unit]
Description=Amazon Research Open authenticated Web UI
After=network.target
[Service]
Type=simple
User=$SERVICE_USER
Group=$SERVICE_USER
WorkingDirectory=$PREFIX/current
EnvironmentFile=$PREFIX/config.env
ExecStart=$PREFIX/bin/$APP
Restart=on-failure
RestartSec=5
TimeoutStopSec=30
UMask=0027
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true
[Install]
WantedBy=multi-user.target
UNIT
    systemctl daemon-reload
    systemctl enable --now "$APP.service"
  else
    cat > "$SERVICE_FILE" <<OPENRC
#!/sbin/openrc-run
# Managed by amazon-research-open installer
name="Amazon Research Open"
description="Authenticated Amazon research Web UI"
command="$PREFIX/bin/$APP"
command_user="$SERVICE_USER:$SERVICE_USER"
directory="$PREFIX/current"
command_background="yes"
pidfile="/run/$APP.pid"
output_log="/var/log/$APP.log"
error_log="/var/log/$APP.log"
start_stop_daemon_args="--wait 1000"
depend() { need net; }
start_pre() { checkpath --file --owner $SERVICE_USER:$SERVICE_USER --mode 0640 /var/log/$APP.log; }
OPENRC
    chmod 755 "$SERVICE_FILE"
    rc-update add "$APP" default
    rc-service "$APP" start
  fi
fi
log "Installed. Open http://$HOST_VALUE:$PORT_VALUE (replace 0.0.0.0 with the server address)."
log 'The generated initial password was printed by --init above; save it securely. Existing credentials are retained.'
log "Manual start: $PREFIX/bin/$APP"
log "Configuration: $PREFIX/config.env; persistent data: $STATE"
log "Uninstall (keeps data): $PREFIX/bin/uninstall-$APP --prefix $PREFIX"
log 'Firewall rules are never changed automatically. Put HTTPS in front of any internet-facing deployment.'
