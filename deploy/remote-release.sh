#!/bin/sh

set -eu

PLUGIN_ROOT="${1:?plugin root is required}"
BOT_ROOT="${2:?UMX-Bot root is required}"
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
# The plugin must share the host's SDK module: the host recognises plugin
# values such as CommandArgumentError and service tokens by identity, which a
# second copy in the plugin's own node_modules would break. Linking through
# `current` keeps following the host across its releases.
HOST_SDK="$BOT_ROOT/current/apps/bot/node_modules/@umx-bot/plugin-sdk"
HOST_SNAPSHOT_TOOL="$BOT_ROOT/current/scripts/db-snapshot.mjs"
HOST_ENV="$BOT_ROOT/shared/.env"
BACKUP_DIR="$SHARED_DIR/backups"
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
  echo "UMX-Bot Node runtime is incomplete: $NODE_BIN" >&2
  exit 1
fi
if [ ! -x "$MANAGE" ]; then
  echo "UMX-Bot management script is missing: $MANAGE" >&2
  exit 1
fi
if [ ! -f "$MANIFEST" ]; then
  echo "UMX-Bot shared plugin manifest is missing: $MANIFEST" >&2
  exit 1
fi
if [ ! -f "$HOST_SDK/package.json" ]; then
  echo "UMX-Bot plugin SDK is missing: $HOST_SDK" >&2
  echo "the host must run UMX-Bot (@umx-bot/*), not the old qq-bot" >&2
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
echo "==> checking the host's plugin SDK"
# shellcheck disable=SC2016 # JavaScript template literals, not shell
node -e '
const { readFileSync } = require("node:fs");
const [host, plugin] = process.argv
  .slice(1)
  .map((path) => JSON.parse(readFileSync(path, "utf8")));
const range = plugin.peerDependencies?.["@umx-bot/plugin-sdk"] ?? "";
const wanted = /^\^(\d+)\.(\d+)\.(\d+)$/u.exec(range);
if (!wanted) {
  console.error(`unsupported SDK range "${range}"; use ^x.y.z`);
  process.exit(1);
}
const [major, minor, patch] = wanted.slice(1).map(Number);
const [hostMajor, hostMinor, hostPatch] = String(host.version)
  .split(/[.+-]/u)
  .map(Number);
const atLeast =
  hostMinor > minor || (hostMinor === minor && hostPatch >= patch);
const compatible =
  major > 0
    ? hostMajor === major && atLeast
    : hostMajor === 0 && hostMinor === minor && hostPatch >= patch;
if (!compatible) {
  console.error(`host SDK ${host.version} does not satisfy ${range}`);
  process.exit(1);
}
console.log(`host SDK ${host.version} satisfies ${range}`);
' "$HOST_SDK/package.json" "$STAGING_DIR/package.json"

echo "==> installing standalone plugin dependencies"
corepack pnpm install --frozen-lockfile
echo "==> building standalone plugin"
corepack pnpm build
echo "==> linking the host's plugin SDK"
rm -rf node_modules/@umx-bot/plugin-sdk
ln -s "$HOST_SDK" node_modules/@umx-bot/plugin-sdk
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

# The plugin does not migrate the schema, so a failed release is rolled back
# without restoring this: restoring would only drop the writes made since.
# It is kept for manual recovery and pruned with the releases.
DB_PATH="$(
  if [ -f "$HOST_ENV" ]; then
    set -a
    # shellcheck disable=SC1090
    . "$HOST_ENV"
    set +a
  fi
  printf '%s' "${BOT_DATABASE_PATH:-}"
)"
if [ -n "$DB_PATH" ] && [ -f "$HOST_SNAPSHOT_TOOL" ]; then
  echo "==> backing up the bot database"
  mkdir -p "$BACKUP_DIR"
  backup_status=0
  node "$HOST_SNAPSHOT_TOOL" backup "$DB_PATH" \
    "$BACKUP_DIR/pre-$RELEASE_ID.sqlite" || backup_status=$?
  case "$backup_status" in
    0) echo "database snapshot: $BACKUP_DIR/pre-$RELEASE_ID.sqlite" ;;
    3) echo "no database yet at $DB_PATH; nothing to back up" ;;
    *)
      echo "database backup failed; not activating the release" >&2
      rm -f "$MANIFEST_BACKUP"
      rm -rf -- "$RELEASE_DIR"
      exit 1
      ;;
  esac
else
  echo "BOT_DATABASE_PATH or the host snapshot tool is unavailable; skipping database backup"
fi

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

if [ -d "$BACKUP_DIR" ]; then
  find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type f -name 'pre-*.sqlite' |
    sort -r |
    tail -n "+$((KEEP_RELEASES + 1))" |
    while IFS= read -r snapshot; do
      rm -f -- "$snapshot"
    done
fi
