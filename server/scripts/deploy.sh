#!/usr/bin/env bash
# Deploy damon-server to the VPS (code only: src/, scripts/, package files; never node_modules, never the DB).
#
# Usage (Git Bash, from anywhere):   bash server/scripts/deploy.sh
#   HOST=root@1.2.3.4 bash server/scripts/deploy.sh      override the target
#   SKIP_TESTS=1 bash server/scripts/deploy.sh           skip the local test run
#
# What it does: local tests -> tar -> scp -> remote: DB backup, swap src (old one kept as src.prev),
# restart the systemd unit, check it is active; on failure it restores src.prev automatically.
# DB migrations run by themselves when the service starts (db.js migrate()).
# Secrets (/etc/damon-server/env) are NOT touched; set them once on the server (see gen-license-keys.js).
set -euo pipefail

HOST="${HOST:-root@your-server}"
APP=/opt/damon-server
DATA=/var/lib/damon-server
UNIT=damon-server
SERVER_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STAMP="$(date +%Y%m%d%H%M%S)"
PKG="/tmp/damon-server-deploy-$STAMP.tgz"

cd "$SERVER_DIR"

if [ "${SKIP_TESTS:-0}" != "1" ]; then
  echo "==> running tests"
  node --test test/
fi

echo "==> packing"
tar czf "$PKG" src scripts package.json package-lock.json

echo "==> uploading to $HOST"
scp -q "$PKG" "$HOST:/tmp/damon-deploy.tgz"
rm -f "$PKG"

echo "==> deploying"
REMOTE_SH="$(mktemp)"
cat > "$REMOTE_SH" <<'REMOTE'
set -euo pipefail
cd "$APP"
cp "$DATA/damon-server.db" "$DATA/damon-server.db.bak-predeploy-$STAMP"
rm -rf src.new && mkdir src.new.x && tar xzf /tmp/damon-deploy.tgz -C src.new.x
rm -rf src.prev && mv src src.prev && mv src.new.x/src src
rm -rf scripts && mv src.new.x/scripts scripts
if ! cmp -s package-lock.json src.new.x/package-lock.json; then
  echo "WARNING: package-lock.json changed - run npm ci with the runtime node by hand"
fi
cp src.new.x/package.json package.json
rm -rf src.new.x /tmp/damon-deploy.tgz
chown -R root:root src scripts package.json
systemctl restart "$UNIT"
sleep 4
if systemctl is-active --quiet "$UNIT"; then
  echo "OK: $UNIT is active"
  journalctl -u "$UNIT" -n 5 --no-pager
else
  echo "FAILED: rolling back to src.prev"
  journalctl -u "$UNIT" -n 20 --no-pager || true
  rm -rf src && mv src.prev src
  systemctl restart "$UNIT"
  exit 1
fi
REMOTE
scp -q "$REMOTE_SH" "$HOST:/tmp/damon-remote-deploy.sh"
rm -f "$REMOTE_SH"
ssh -o ServerAliveInterval=10 "$HOST" "APP=$APP DATA=$DATA UNIT=$UNIT STAMP=$STAMP bash /tmp/damon-remote-deploy.sh; rc=\$?; rm -f /tmp/damon-remote-deploy.sh; exit \$rc"
echo "==> done"
