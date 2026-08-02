#!/bin/sh

set -eu

PLUGIN_ROOT="${1:?plugin root is required}"
BOT_ROOT="${2:?qq-bot root is required}"
RELEASE_ID="${3:?release id is required}"
COMMIT="${4:?commit is required}"
KEEP_RELEASES="${5:-8}"
RELEASES_DIR="$PLUGIN_ROOT/releases"
STAGING_DIR="$RELEASES_DIR/.staging-$RELEASE_ID"
RELEASE_DIR="$RELEASES_DIR/$RELEASE_ID"
CURRENT_LINK="$PLUGIN_ROOT/current"
SHARED_DIR="$PLUGIN_ROOT/shared"
LOCK_DIR="$SHARED_DIR/deploy.lock"
MANIFEST="$BOT_ROOT/shared/plugins.json"
MANIFEST_BACKUP="$SHARED_DIR/plugins.json.before-$RELEASE_ID"
NODE_BIN="$BOT_ROOT/runtime/node/bin"
MANAGE="$BOT_ROOT/current/deploy/manage.sh"
PREVIOUS_RELEASE=""
HEALTH_ATTEMPTS=20
HEALTH_INTERVAL_SECONDS=3

case "$RELEASE_ID" in
  *[!0-9a-f-]* | "")
    echo "invalid release id: $RELEASE_ID" >&2
    exit 2
    ;;
esac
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
if [ ! -x "$NODE_BIN/node" ] || [ ! -x "$NODE_BIN/corepack" ]; then
  echo "qq-bot Node runtime is incomplete: $NODE_BIN" >&2
  exit 1
fi
if [ ! -x "$MANAGE" ]; then
  echo "qq-bot management script is missing: $MANAGE" >&2
  exit 1
fi
if [ ! -f "$MANIFEST" ]; then
  echo "qq-bot shared plugin manifest is missing: $MANIFEST" >&2
  exit 1
fi
if [ -e "$RELEASE_DIR" ]; then
  echo "plugin release already exists: $RELEASE_DIR" >&2
  exit 1
fi
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  echo "another qbot-agent deployment is already running" >&2
  exit 1
fi

cleanup() {
  rmdir "$LOCK_DIR" 2>/dev/null || true
  if [ -d "$STAGING_DIR" ]; then
    rm -rf -- "$STAGING_DIR"
  fi
}
trap cleanup EXIT INT TERM

wait_for_health() {
  attempt=1
  while [ "$attempt" -le "$HEALTH_ATTEMPTS" ]; do
    if "$MANAGE" health; then
      return 0
    fi
    if [ "$attempt" -lt "$HEALTH_ATTEMPTS" ]; then
      echo "health check attempt $attempt/$HEALTH_ATTEMPTS failed; retrying in ${HEALTH_INTERVAL_SECONDS}s"
      sleep "$HEALTH_INTERVAL_SECONDS"
    fi
    attempt=$((attempt + 1))
  done
  return 1
}

export PATH="$NODE_BIN:$PATH"
export COREPACK_HOME="$BOT_ROOT/shared/corepack"

cd "$STAGING_DIR"
echo "==> installing standalone plugin dependencies"
corepack pnpm install --frozen-lockfile
echo "==> building standalone plugin"
corepack pnpm build
node -e 'import(process.argv[1]).then((module) => {
  if (module.default?.name !== "ai-agent") process.exit(1);
})' "$STAGING_DIR/dist/index.js"

cat >deploy/release.env <<EOF
RELEASE_ID=$RELEASE_ID
GIT_COMMIT=$COMMIT
DEPLOYED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
EOF

chmod +x deploy/release.sh deploy/remote-release.sh
mv "$STAGING_DIR" "$RELEASE_DIR"
if [ -L "$CURRENT_LINK" ]; then
  PREVIOUS_RELEASE="$(readlink -f "$CURRENT_LINK")"
fi
cp "$MANIFEST" "$MANIFEST_BACKUP"

ln -s "$RELEASE_DIR" "$PLUGIN_ROOT/current.next"
mv -Tf "$PLUGIN_ROOT/current.next" "$CURRENT_LINK"
node "$RELEASE_DIR/deploy/update-plugin-manifest.mjs" \
  "$MANIFEST" "$CURRENT_LINK/dist/index.js"

if "$MANAGE" restart && wait_for_health; then
  echo "standalone plugin release activated: $RELEASE_ID"
  rm -f "$MANIFEST_BACKUP"
else
  echo "standalone plugin release failed health check" >&2
  cp "$MANIFEST_BACKUP" "$MANIFEST"
  rm -f "$MANIFEST_BACKUP"
  if [ -n "$PREVIOUS_RELEASE" ] && [ -d "$PREVIOUS_RELEASE" ]; then
    ln -s "$PREVIOUS_RELEASE" "$PLUGIN_ROOT/current.next"
    mv -Tf "$PLUGIN_ROOT/current.next" "$CURRENT_LINK"
  else
    rm -f "$CURRENT_LINK"
  fi
  "$MANAGE" restart
  exit 1
fi

current_release="$(readlink -f "$CURRENT_LINK")"
kept=0
find "$RELEASES_DIR" -mindepth 1 -maxdepth 1 -type d -name '20*' |
  sort -r |
  while IFS= read -r candidate; do
    kept=$((kept + 1))
    if [ "$kept" -le "$KEEP_RELEASES" ] || [ "$candidate" = "$current_release" ]; then
      continue
    fi
    rm -rf -- "$candidate"
  done
