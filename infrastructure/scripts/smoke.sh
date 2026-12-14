#!/usr/bin/env bash
# Post-deploy checks from the outside: TLS, headers, and that internal endpoints stay private.
#   infrastructure/scripts/smoke.sh            (uses DOMAIN from .env)
# shellcheck source=infrastructure/scripts/lib.sh
source "$(dirname "$0")/lib.sh"

DOMAIN=${1:-$(env_value DOMAIN)}
BASE="https://$DOMAIN"
fail=0
check() { # name, expected, actual
  if [ "$2" = "$3" ]; then printf '  ok    %s\n' "$1"; else printf '  FAIL  %s (expected %s, got %s)\n' "$1" "$2" "$3"; fail=1; fi
}
status() { curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$@"; }
has_header() { curl -sI --max-time 15 "$BASE/login" | grep -qi "^$1:" && echo yes || echo no; }

echo "Checking $BASE"
check "HTTP redirects to HTTPS" 301 "$(status "http://$DOMAIN/login")"
check "Sign-in page loads" 200 "$(status "$BASE/login")"
check "HSTS header" yes "$(has_header strict-transport-security)"
check "Content-Security-Policy header" yes "$(has_header content-security-policy)"
check "Server version hidden" no "$(curl -sI --max-time 15 "$BASE/login" | grep -qi '^server:.*[0-9]' && echo yes || echo no)"
check "API not public (auth/me)" 404 "$(status "$BASE/api/v1/auth/me")"
check "API not public (login)" 404 "$(status -X POST "$BASE/api/v1/auth/login")"
check "Health endpoint not public" 404 "$(status "$BASE/health/ready")"
check "Dashboard proxy needs a session" 401 "$(status "$BASE/bff/auth/me")"
check "Mutations need the CSRF header" 403 "$(status -X POST -H 'Content-Type: application/json' -d '{}' "$BASE/bff/leads/manual")"
check "Unsubscribe route reachable" 400 "$(status "$BASE/api/v1/u/not-a-token")"
check "API healthy inside the stack" 0 "$(docker compose exec -T api node -e "fetch('http://127.0.0.1:4000/health/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" >/dev/null 2>&1; echo $?)"

published=$(docker compose ps --format '{{.Service}} {{.Publishers}}' | grep -v '^nginx' | grep -c '0\.0\.0\.0\|:::' || true)
check "Only nginx publishes ports" 0 "$published"

[ "$fail" = 0 ] && echo "All checks passed." || { echo "Some checks failed."; exit 1; }
