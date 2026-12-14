#!/bin/sh

set -eu

PROJECT_ROOT="$(CDPATH='' cd -- "$(dirname "$0")/.." && pwd)"
CONFIG_FILE="${QBOT_AGENT_DEPLOY_CONFIG:-$PROJECT_ROOT/.deploy.env}"

if [ -f "$CONFIG_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  . "$CONFIG_FILE"
  set +a
fi

DEPLOY_HOST="${QBOT_AGENT_DEPLOY_HOST:-}"
IDENTITY="${QBOT_AGENT_DEPLOY_IDENTITY:-}"
PLUGIN_ROOT="${QBOT_AGENT_ROOT:-/home/kningc/apps/qbot-agent}"
BOT_ROOT="${QQ_BOT_ROOT:-/home/kningc/apps/qq-bot}"
KEEP_RELEASES="${QBOT_AGENT_KEEP_RELEASES:-8}"

if [ -z "$DEPLOY_HOST" ]; then
  echo "QBOT_AGENT_DEPLOY_HOST is required; copy deploy/deploy.env.example to .deploy.env" >&2
  exit 2
fi
for path in "$PLUGIN_ROOT" "$BOT_ROOT"; do
  case "$path" in
    /*) ;;
    *)
      echo "deployment roots must be absolute paths" >&2
      exit 2
      ;;
  esac
  case "$path" in
    *[!A-Za-z0-9_./-]*)
      echo "deployment roots contain unsupported characters" >&2
      exit 2
      ;;
  esac
done
case "$KEEP_RELEASES" in
  *[!0-9]* | 0 | 1)
    echo "QBOT_AGENT_KEEP_RELEASES must be an integer greater than 1" >&2
    exit 2
    ;;
esac

cd "$PROJECT_ROOT"
if [ -n "$(git status --porcelain)" ]; then
  echo "deployment requires a clean Git worktree" >&2
  exit 2
fi

COMMIT="$(git rev-parse HEAD)"
SHORT_COMMIT="$(git rev-parse --short=7 HEAD)"
RELEASE_ID="$(date -u +%Y%m%d%H%M%S)-$SHORT_COMMIT"
REMOTE_ARCHIVE="$PLUGIN_ROOT/releases/.$RELEASE_ID.tar.gz"
TEMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/qbot-agent-release.XXXXXX")"
ARCHIVE="$TEMP_DIR/$RELEASE_ID.tar.gz"

cleanup() {
  rm -rf "$TEMP_DIR"
}
trap cleanup EXIT INT TERM

ssh_run() {
  if [ -n "$IDENTITY" ]; then
    ssh -i "$IDENTITY" -o BatchMode=yes "$DEPLOY_HOST" "$@"
  else
    ssh -o BatchMode=yes "$DEPLOY_HOST" "$@"
  fi
}

scp_upload() {
  if [ -n "$IDENTITY" ]; then
    scp -i "$IDENTITY" -o BatchMode=yes "$1" "$DEPLOY_HOST:$2"
  else
    scp -o BatchMode=yes "$1" "$DEPLOY_HOST:$2"
  fi
}

# Node.js 25+ no longer bundles Corepack; fall back to the exact pnpm version
# pinned in package.json's packageManager field.
run_pnpm() {
  if command -v corepack >/dev/null 2>&1; then
    corepack pnpm "$@"
  else
    PNPM_SPEC="$(node -p 'require("./package.json").packageManager')"
    case "$PNPM_SPEC" in
      pnpm@[0-9]*) ;;
      *)
        echo "package.json packageManager must pin pnpm@<version>" >&2
        exit 2
        ;;
    esac
    npx --yes "$PNPM_SPEC" "$@"
  fi
}

echo "==> verifying standalone plugin commit $SHORT_COMMIT"
CI=true run_pnpm check

echo "==> packaging standalone plugin release $RELEASE_ID"
git archive --format=tar HEAD | gzip -9 >"$ARCHIVE"

echo "==> uploading to $DEPLOY_HOST"
ssh_run "mkdir -p '$PLUGIN_ROOT/releases' '$PLUGIN_ROOT/shared'"
scp_upload "$ARCHIVE" "$REMOTE_ARCHIVE"

echo "==> installing and activating standalone plugin release"
ssh_run \
  "mkdir -p '$PLUGIN_ROOT/releases/.staging-$RELEASE_ID' &&
   tar -xzf '$REMOTE_ARCHIVE' -C '$PLUGIN_ROOT/releases/.staging-$RELEASE_ID' &&
   rm -f '$REMOTE_ARCHIVE' &&
   sh '$PLUGIN_ROOT/releases/.staging-$RELEASE_ID/deploy/remote-release.sh' '$PLUGIN_ROOT' '$BOT_ROOT' '$RELEASE_ID' '$COMMIT' '$KEEP_RELEASES'"

echo "==> deployed standalone plugin $RELEASE_ID"
