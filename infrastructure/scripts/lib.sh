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
