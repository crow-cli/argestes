#!/usr/bin/env bash
# deploy.sh — ship app/ to the argestes droplet and reload Caddy.
# Usage: bash scripts/deploy.sh [host]   (default root@45.55.154.67)
set -euo pipefail
cd "$(dirname "$0")/.."
HOST="${1:-root@45.55.154.67}"
rsync -az --delete -e "ssh -o BatchMode=yes -o ConnectTimeout=10" app/ "$HOST":/var/www/argestes/
scp -q -o BatchMode=yes deploy/Caddyfile "$HOST":/etc/caddy/Caddyfile
ssh -o BatchMode=yes "$HOST" 'caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null && systemctl reload caddy && systemctl is-active caddy'
echo "deployed app/ → $HOST:/var/www/argestes"
