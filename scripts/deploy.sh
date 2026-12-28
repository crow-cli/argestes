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
# Optional: purge Cloudflare's edge cache (cached copies of old app.js survive
# the origin headers until their TTL expires). Needs CF_ZONE_ID, CF_API_EMAIL,
# CF_API_KEY in the environment; skips quietly when unset.
if [[ -n "${CF_ZONE_ID:-}" && -n "${CF_API_EMAIL:-}" && -n "${CF_API_KEY:-}" ]]; then
  curl -fsS -X POST "https://api.cloudflare.com/client/v4/zones/${CF_ZONE_ID}/purge_cache" \
    -H "X-Auth-Email: ${CF_API_EMAIL}" -H "X-Auth-Key: ${CF_API_KEY}" \
    -H "Content-Type: application/json" --data '{"purge_everything":true}' >/dev/null
  echo "purged Cloudflare cache for zone ${CF_ZONE_ID}"
fi
