# Shared helpers for the ops scripts. Source it; do not run it.
set -euo pipefail

# Run from the repository root, where docker-compose.yml and .env live.
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

[ -f .env ] || { echo "No .env in $(pwd). Create it first (see docs/deploy.md)." >&2; exit 1; }

# Read one value from .env without sourcing it (values may contain shell characters).
env_value() {
  local line
  line=$(grep -E "^$1=" .env | tail -n 1 || true)
  line=${line#*=}
  line=${line%\"}; line=${line#\"}
  line=${line%\'}; line=${line#\'}
  printf '%s' "$line"
}

log() { printf '[%s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }

# Set or replace one line of .env. The value is passed through the environment, never a command line.
set_env() {
  local tmp
  tmp=$(mktemp .env.XXXXXX)
  chmod 600 "$tmp"
  NAME=$1 VALUE=$2 awk 'index($0, ENVIRON["NAME"] "=") == 1 { if (!done) print ENVIRON["NAME"] "=" ENVIRON["VALUE"]; done = 1; next } { print } END { if (!done) print ENVIRON["NAME"] "=" ENVIRON["VALUE"] }' .env > "$tmp"
  mv "$tmp" .env
}

# Record a fixed-format result for the panel. Never fails the calling script.
set_status() {
  docker compose exec -T postgres psql -U appzeto -d appzeto -v ON_ERROR_STOP=1 -v key="$1" -v value="$2" -q >/dev/null 2>&1 <<'SQL' || log "Could not record $1"
INSERT INTO "SystemSetting" ("key", "value", "updatedAt") VALUES (:'key', :'value'::jsonb, now())
ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = now();
SQL
}

# Our own rclone settings, so other uses of rclone on the server are not affected.
RCLONE_CONF=${RCLONE_CONF:-/etc/appzeto-ai/rclone.conf}
rclone_cmd() { if [ -f "$RCLONE_CONF" ]; then rclone --config "$RCLONE_CONF" "$@"; else rclone "$@"; fi; }
