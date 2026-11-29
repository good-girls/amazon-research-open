#!/bin/sh
# Data-preserving removal for layouts created by scripts/install.sh.
set -eu
APP=amazon-research-open
PREFIX=
PURGE=0
DRY_RUN=0
SYSTEM_FLAG=0
SELF_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
while [ "$#" -gt 0 ]; do
  case "$1" in
    --prefix) [ "$#" -ge 2 ] || die 'Missing --prefix value'; PREFIX=$2; shift ;;
    --system) SYSTEM_FLAG=1 ;;
    --purge-data) PURGE=1 ;;
    --dry-run) DRY_RUN=1 ;;
    --help|-h)
      printf '%s\n' 'Usage: scripts/uninstall.sh [--prefix DIR | --system] [--dry-run] [--purge-data]' 'Default: remove managed application/runtime/service, retain data and configuration.' '--purge-data explicitly deletes the database, hashed credentials, reports and imports.'
      exit 0 ;;
    *) die "Unknown option: $1" ;;
  esac
  shift
done
if [ -z "$PREFIX" ]; then
  if [ -f "$(dirname -- "$SELF_DIR")/.amazon-research-install" ]; then PREFIX=$(dirname -- "$SELF_DIR")
  elif [ "$SYSTEM_FLAG" = 1 ]; then PREFIX=/opt/$APP
  else PREFIX=${XDG_DATA_HOME:-${HOME:?HOME is required}/.local/share}/$APP; fi
fi
case "$PREFIX" in /*) ;; *) die 'Prefix must be absolute' ;; esac
case "$PREFIX" in *[!a-zA-Z0-9_./-]*|*/../*|*/./*|*/..|*/.|*//*|*/) die 'Unsafe prefix' ;; esac
case "$PREFIX" in /|/opt|/usr|/usr/local|/etc|/var|/var/lib|/home|/root|/tmp|/srv|/bin|/sbin|/lib|/data|/data/dsh|/data/dsh/home) die 'Refusing to uninstall a shared/system directory' ;; esac
CHECK=$PREFIX
while [ "$CHECK" != / ]; do [ ! -L "$CHECK" ] || die "Symlink prefix component refused: $CHECK"; CHECK=$(dirname -- "$CHECK"); done
MARKER=$PREFIX/.amazon-research-install
[ -f "$MARKER" ] && [ ! -L "$MARKER" ] && [ "$(head -n 1 "$MARKER")" = amazon-research-open-install-v1 ] || die 'No valid installer ownership marker; nothing removed.'
SYSTEM=$(sed -n 's/^system=//p' "$MARKER")
INIT=$(sed -n 's/^init=//p' "$MARKER")
case "$SYSTEM" in yes|no) ;; *) die 'Invalid installation marker' ;; esac
case "$INIT" in systemd|openrc|none) ;; *) die 'Invalid init marker' ;; esac
if [ "$SYSTEM" = yes ]; then
  [ "$(id -u)" = 0 ] || [ "$DRY_RUN" = 1 ] || die 'System uninstall requires root'
  STATE=/var/lib/$APP
else STATE=$PREFIX/var; fi
for NAME in releases runtimes bin var config.env; do [ ! -L "$PREFIX/$NAME" ] || die "Unexpected symlink: $PREFIX/$NAME"; done
if [ -e "$PREFIX/current" ] && [ ! -L "$PREFIX/current" ]; then die 'Unexpected current directory; nothing removed'; fi
printf 'Remove managed application/runtime at %s; system=%s\n' "$PREFIX" "$SYSTEM"
if [ "$PURGE" = 1 ]; then printf 'PURGE requested: delete %s including credentials, reports and imports\n' "$STATE"
else printf 'Preserve %s and %s/config.env\n' "$STATE" "$PREFIX"; fi
[ "$DRY_RUN" = 0 ] || { printf '%s\n' 'DRY RUN: no files, users or services changed.'; exit 0; }
if [ "$SYSTEM" = yes ]; then
  SERVICE_FILE=/etc/systemd/system/$APP.service
  [ "$INIT" != openrc ] || SERVICE_FILE=/etc/init.d/$APP
  if [ -e "$SERVICE_FILE" ]; then
    [ ! -L "$SERVICE_FILE" ] && grep -q '^# Managed by amazon-research-open installer$' "$SERVICE_FILE" || die 'Service is not installer-owned; nothing removed.'
    if [ "$INIT" = systemd ]; then systemctl disable --now "$APP.service"
    elif [ "$INIT" = openrc ]; then rc-service "$APP" stop || :; rc-update del "$APP" default; fi
    rm -f -- "$SERVICE_FILE"
    [ "$INIT" != systemd ] || systemctl daemon-reload
  fi
fi
# Every removal target is fixed underneath the validated dedicated prefix.
rm -f -- "$PREFIX/current" "$PREFIX/bin/$APP"
rm -rf -- "$PREFIX/releases" "$PREFIX/runtimes"
if [ "$PURGE" = 1 ]; then
  [ ! -L "$STATE" ] || die 'Refusing to purge a symlinked data directory'
  case "$STATE" in "$PREFIX/var"|/var/lib/amazon-research-open) rm -rf -- "$STATE" ;; *) die 'Unexpected data path';; esac
  rm -f -- "$PREFIX/config.env"
fi
# Keep the marker so the same prefix can be upgraded/reinstalled without data loss.
# Keep the dedicated account: deleting accounts can orphan retained files/backups.
printf '%s\n' 'Uninstalled managed application and service. The dedicated service account is retained.'
