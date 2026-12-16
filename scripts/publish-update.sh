#!/usr/bin/env bash
# Build Damonix and PUBLISH the installer to the self-hosted update server so existing installs auto-update.
# (scripts/update-app.ps1 only installs locally; this one releases.)
#
# Usage (Git Bash, from anywhere):   bash scripts/publish-update.sh
#   SKIP_BUILD=1   reuse dist/win/<version>/ + dist/latest.yml as they are
#   DRY_RUN=1      connectivity check + build + verify only, upload nothing
#   FORCE=1        allow replacing an already-published installer of the same version (normally refused: installers are immutable)
#   HOST=user@ip   SSH target            (default root@your-server, same as server/scripts/deploy.sh)
#   UPDATES_DIR=   server updates dir    (default /opt/damon-server/data/updates = server/src/config.js default; set it to
#                                         DAMON_SERVER_UPDATES_DIR's value if the server env overrides it)
#   DAMON_UPDATE_URL=https://ip:4180     feed URL baked into the build and used for the post-upload check
#   REMOTION_PLAN_CONFIRMED=<plan>       REQUIRED to publish: the Remotion plan for auto-rendered videos was verified (scripts/check-remotion-plan.js)
#
# How the server serves it (server/src/update-routes.js): <updatesDir>/latest.yml, <updatesDir>/win/<ver>/<file>,
# <updatesDir>/archive/<ver>/. Files are read from disk on every request, so NO service restart is needed.
# Nothing is half-published: installer+blockmap are uploaded under temp names, checksummed, renamed into place, and
# latest.yml is switched LAST (atomic rename). Any failure before that leaves the live feed untouched.
set -euo pipefail

HOST="${HOST:-root@your-server}"
UPDATES_DIR="${UPDATES_DIR:-/opt/damon-server/data/updates}"
export DAMON_UPDATE_URL="${DAMON_UPDATE_URL:-https://your-server.example.com:4180}"
REMOTE_NODE="${REMOTE_NODE:-/opt/damon-server/runtime/bin/node}"
REMOTE_SCRIPTS="${REMOTE_SCRIPTS:-/opt/damon-server/scripts}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=10)
STAMP="$(date +%Y%m%d%H%M%S)"

ok()   { printf '\033[32m[ OK ]\033[0m %s\n' "$*"; }
warn() { printf '\033[33m[WARN]\033[0m %s\n' "$*"; }
step() { printf '\n\033[36m==> %s\033[0m\n' "$*"; }
fail() { printf '\033[31m[FAIL]\033[0m %s\n' "$*" >&2; exit 1; }
rssh() { ssh "${SSH_OPTS[@]}" "$HOST" "$@"; }

cd "$ROOT"
command -v node >/dev/null || fail "node not found"
command -v ssh  >/dev/null || fail "ssh not found (use Git Bash)"
command -v scp  >/dev/null || fail "scp not found (use Git Bash)"
[[ "$UPDATES_DIR" =~ ^/[A-Za-z0-9_./-]+$ ]] || fail "UPDATES_DIR must be a plain absolute path: $UPDATES_DIR"

# --- 0. Remotion licence gate (before building or touching the server) ----------
step "Checking the Remotion plan confirmation"
node scripts/check-remotion-plan.js || fail "Remotion plan not confirmed. Nothing was built or uploaded."

# --- 1. Server reachable? (before spending minutes on a build) -----------------
step "Checking connection to $HOST"
rssh "true" >/dev/null 2>&1 \
  || fail "cannot reach $HOST over ssh (key auth, BatchMode). Nothing was built or uploaded."
ok "ssh to $HOST works"

# --- 2. Build -----------------------------------------------------------------
if [ "${SKIP_BUILD:-0}" != "1" ]; then
  step "Building (npm run build; also rewrites latest.yml paths)"
  export ELECTRON_MIRROR="${ELECTRON_MIRROR:-https://npmmirror.com/mirrors/electron/}"
  export ELECTRON_BUILDER_BINARIES_MIRROR="${ELECTRON_BUILDER_BINARIES_MIRROR:-https://npmmirror.com/mirrors/electron-builder-binaries/}"
  [ -d node_modules ] || npm install || fail "npm install failed"
  npm run build || fail "build failed. Nothing was uploaded."
  ok "build finished"
else
  step "SKIP_BUILD=1: reusing existing dist/"
fi

# --- 3. Verify artifacts vs package.json / server layout -----------------------
step "Verifying build output"
[ -f dist/latest.yml ] || fail "dist/latest.yml missing"
node scripts/fix-latest-yml.js dist/latest.yml >/dev/null   # idempotent safety net if the build ran without the npm script
META="$(node scripts/verify-release.js dist)" \
  || fail "artifact verification failed (reason above). Nothing was uploaded."
IFS='|' read -r VER FILE SIZE SHA <<<"$META"
ok "version $VER matches package.json and latest.yml; url = win/$VER/$FILE"
ok "sha512 and size ($SIZE bytes) of the installer match latest.yml"
LOCAL_DIR="dist/win/$VER"

if [ "${DRY_RUN:-0}" = "1" ]; then
  ok "DRY_RUN=1: stopping before upload"
  exit 0
fi

# --- 4. Remote state: immutability + archive of the previous release ----------
step "Inspecting $HOST:$UPDATES_DIR"
REMOTE_DIR="$UPDATES_DIR/win/$VER"
OLD_YML="$(rssh "cat '$UPDATES_DIR/latest.yml' 2>/dev/null" || true)"
OLD_VER="$(printf '%s' "$OLD_YML" | node -e "const m=/^version:\s*['\"]?([^'\"\r\n\s]+)/m.exec(require('fs').readFileSync(0,'utf8'));console.log(m?m[1]:'')")"
REMOTE_SHA="$(rssh "if test -f '$REMOTE_DIR/$FILE'; then sha512sum '$REMOTE_DIR/$FILE' | cut -d' ' -f1; fi")"
LOCAL_HEX="$(node -e "console.log(Buffer.from(process.argv[1],'base64').toString('hex'))" "$SHA")"
SAME_EXE=0
if [ -n "$REMOTE_SHA" ]; then
  if [ "$REMOTE_SHA" = "$LOCAL_HEX" ]; then
    SAME_EXE=1; ok "installer $VER is already on the server (identical): only latest.yml/blockmap will be refreshed"
  elif [ "${FORCE:-0}" != "1" ]; then
    fail "win/$VER/$FILE already exists on the server with DIFFERENT content. Bump the version (installers are immutable) or use FORCE=1."
  else
    warn "FORCE=1: replacing the published installer for $VER"
  fi
fi
if [ -n "$OLD_VER" ] && [ "$OLD_VER" != "$VER" ]; then
  echo "live version: $OLD_VER -> archiving it before switching to $VER"
  rssh "'$REMOTE_NODE' '$REMOTE_SCRIPTS/archive-update.js' archive '$OLD_VER' --dir '$UPDATES_DIR'" \
    || fail "archiving $OLD_VER failed; aborting so rollback stays possible. Nothing was changed."
  ok "archived $OLD_VER -> archive/$OLD_VER"
elif [ -z "$OLD_VER" ]; then
  echo "no live latest.yml yet (first release)"
fi

# --- 5. Upload under temp names, then rename into place ------------------------
step "Uploading $VER"
TMP=".upload-$STAMP"
cleanup_remote() { rssh "rm -f '$REMOTE_DIR/$TMP.exe' '$REMOTE_DIR/$TMP.blockmap' '$UPDATES_DIR/latest.yml$TMP'" >/dev/null 2>&1 || true; }
rssh "mkdir -p '$REMOTE_DIR' && chmod 755 '$UPDATES_DIR' '$UPDATES_DIR/win' '$REMOTE_DIR'" || fail "cannot create $REMOTE_DIR"

if [ "$SAME_EXE" != "1" ]; then
  scp -q "${SSH_OPTS[@]}" "$LOCAL_DIR/$FILE" "$HOST:$REMOTE_DIR/$TMP.exe" \
    || { cleanup_remote; fail "installer upload failed. Live feed untouched."; }
  UP_SHA="$(rssh "sha512sum '$REMOTE_DIR/$TMP.exe' | cut -d' ' -f1")" || UP_SHA=""
  [ "$UP_SHA" = "$LOCAL_HEX" ] || { cleanup_remote; fail "uploaded installer checksum differs from local. Live feed untouched."; }
  ok "installer uploaded, checksum verified on the server"
fi
scp -q "${SSH_OPTS[@]}" "$LOCAL_DIR/$FILE.blockmap" "$HOST:$REMOTE_DIR/$TMP.blockmap" \
  || { cleanup_remote; fail "blockmap upload failed. Live feed untouched."; }
scp -q "${SSH_OPTS[@]}" dist/latest.yml "$HOST:$UPDATES_DIR/latest.yml$TMP" \
  || { cleanup_remote; fail "latest.yml upload failed. Live feed untouched."; }
ok "blockmap and latest.yml uploaded (temp names)"

step "Publishing (atomic renames, latest.yml last)"
SWAP="chmod 644 '$REMOTE_DIR/$TMP.blockmap' '$UPDATES_DIR/latest.yml$TMP'"
if [ "$SAME_EXE" != "1" ]; then
  SWAP="$SWAP '$REMOTE_DIR/$TMP.exe' && mv -f '$REMOTE_DIR/$TMP.exe' '$REMOTE_DIR/$FILE'"
fi
SWAP="$SWAP && mv -f '$REMOTE_DIR/$TMP.blockmap' '$REMOTE_DIR/$FILE.blockmap' && mv -f '$UPDATES_DIR/latest.yml$TMP' '$UPDATES_DIR/latest.yml'"
rssh "$SWAP" || { cleanup_remote; fail "publishing failed; check $UPDATES_DIR on the server (latest.yml is only switched by the final rename)."; }
ok "published $VER"

# --- 6. Check what clients will actually fetch ---------------------------------
step "Verifying the public feed ($DAMON_UPDATE_URL)"
command -v curl >/dev/null || { warn "curl missing, skipping public check"; exit 0; }
# -k: the server uses a self-signed certificate (see scripts/verify-server-tls.js); this is only a reachability check.
LIVE="$(curl -ksS --max-time 20 "$DAMON_UPDATE_URL/latest.yml")" \
  || fail "cannot fetch $DAMON_UPDATE_URL/latest.yml (files are on disk; check the service/firewall)"
LIVE_VER="$(printf '%s\n' "$LIVE" | sed -n 's/^version:[[:space:]]*//p' | head -1 | tr -d "'\" \r")"
[ "$LIVE_VER" = "$VER" ] \
  || fail "feed serves version '$LIVE_VER', expected $VER (UPDATES_DISABLED set, or UPDATES_DIR differs from the server's DAMON_SERVER_UPDATES_DIR?)"
ok "latest.yml served with version $VER"
GOT="$(curl -ksS --max-time 30 -o /dev/null -w '%{http_code}' -r 0-1023 "$DAMON_UPDATE_URL/win/$VER/$FILE")" || GOT="error"
case "$GOT" in 200|206) ok "installer reachable at $DAMON_UPDATE_URL/win/$VER/$FILE (HTTP $GOT)" ;; *) fail "installer not reachable (HTTP $GOT)" ;; esac
printf '\n\033[32mDone: Damonix %s is live. Older installs pick it up on their next update check.\033[0m\n' "$VER"
