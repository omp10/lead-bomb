#!/usr/bin/env bash
# Adds a provider key without it appearing on screen, in a command or in the shell history.
#   infrastructure/scripts/set-key.sh claude    Anthropic key: checks it, then switches the AI to live Claude models
#   infrastructure/scripts/set-key.sh google    Google sign-in keys for Gmail and Calendar
#   infrastructure/scripts/set-key.sh maps      Google Places key that finds businesses: checks it first
# shellcheck source=infrastructure/scripts/lib.sh
source "$(dirname "$0")/lib.sh"
umask 077
[ "$(id -u)" = 0 ] || { echo "Run this as root." >&2; exit 1; }

secret() { # variable, question, pattern
  local value
  read -r -s -p "$2 (hidden): " value; echo
  [[ "$value" =~ $3 ]] || { echo "That does not look right. Nothing saved." >&2; exit 1; }
  printf -v "$1" '%s' "$value"
}

case "${1:-}" in
  claude)
    echo "Create a key at platform.claude.com, and set a monthly spend limit there first."
    secret key "Anthropic API key" '^sk-ant-[A-Za-z0-9_-]{20,}$'
    # The key goes through a private file, so it never shows in the process list. Listing models is free.
    headers=$(mktemp); trap 'rm -f "$headers"' EXIT
    printf 'x-api-key: %s\nanthropic-version: 2023-06-01\n' "$key" > "$headers"
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 -H "@$headers" https://api.anthropic.com/v1/models || true)
    [ "$code" = 200 ] || { echo "Anthropic did not accept the key (answer: $code). Nothing saved." >&2; exit 1; }
    echo "Key accepted."
    cp -p .env .env.before-key
    set_env ANTHROPIC_API_KEY "$key"
    set_env AI_MODE live
    # Claude for every task; the built-in search index needs no other provider.
    docker compose exec -T postgres psql -U appzeto -d appzeto -v ON_ERROR_STOP=1 -q <<'SQL'
INSERT INTO "SystemSetting" ("key", "value", "updatedAt") VALUES ('ai.modelRouting', '{"background":"anthropic:claude-haiku-5-5","standard":"anthropic:claude-sonnet-5-5","complex":"anthropic:claude-opus-5-5","embedding":"local:hash-embedding","embeddingDimensions":1536}', now())
ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = now();
-- Saved price lists from before Claude was added lack its models, and an unpriced model is refused. Prices someone set stay.
UPDATE "SystemSetting" SET "value" = '{"anthropic:claude-haiku-5-5":{"input":0.1,"cachedInput":0.01,"output":0.5},"anthropic:claude-sonnet-5-5":{"input":2,"cachedInput":0.1,"output":10},"anthropic:claude-opus-5-5":{"input":4,"cachedInput":0.2,"output":20}}'::jsonb || "value"::jsonb, "updatedAt" = now() WHERE "key" = 'ai.modelPricing';
SQL
    next="The AI is live. Spending stops at the limits in Setup > General > budget.global.
Do this once: open Approved knowledge in the panel and re-index everything."
    ;;
  google)
    echo "In Google Cloud > APIs & Services > Credentials, create an OAuth client of type Web application with this redirect address:"
    echo "  https://$(env_value DOMAIN)/api/v1/integrations/google/callback"
    echo "Also enable the Gmail API and the Google Calendar API in the same project."
    read -r -p "Client ID: " id
    [[ "$id" =~ ^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$ ]] || { echo "That is not a client ID. Nothing saved." >&2; exit 1; }
    secret key "Client secret" '^[A-Za-z0-9_-]{10,}$'
    cp -p .env .env.before-key
    set_env GOOGLE_CLIENT_ID "$id"
    set_env GOOGLE_CLIENT_SECRET "$key"
    next="Saved. Next: Setup > Integrations > Connect Gmail."
    ;;
  maps)
    echo "In Google Cloud > Credentials, use an API key limited to the Places API (New)."
    secret key "Google Maps key" '^AIza[A-Za-z0-9_-]{30,}$'
    headers=$(mktemp); trap 'rm -f "$headers"' EXIT
    # Asking only for a place id is Google's free kind of search.
    printf 'X-Goog-Api-Key: %s\nX-Goog-FieldMask: places.id\nContent-Type: application/json\n' "$key" > "$headers"
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 -H "@$headers" -d '{"textQuery":"cafe in Indore","pageSize":1}' https://places.googleapis.com/v1/places:searchText || true)
    [ "$code" = 200 ] || { echo "Google did not accept the key (answer: $code). Check that Places API (New) and billing are on. Nothing saved." >&2; exit 1; }
    echo "Key accepted."
    cp -p .env .env.before-key
    set_env GOOGLE_PLACES_API_KEY "$key"
    next="Saved. Business searches now use the new key."
    ;;
  *) echo "Use: set-key.sh claude, set-key.sh google or set-key.sh maps" >&2; exit 1 ;;
esac

log "Restarting"
if ! docker compose up -d --wait api worker; then
  mv .env.before-key .env
  docker compose up -d --wait api worker || true
  echo "The services did not start with the new key, so the old settings were put back." >&2
  exit 1
fi
rm -f .env.before-key
echo
echo "$next"
