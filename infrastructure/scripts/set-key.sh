#!/usr/bin/env bash
# Adds a provider key without it appearing on screen, in a command or in the shell history.
#   infrastructure/scripts/set-key.sh claude    Anthropic key: checks it, then switches the AI to live Claude models
#   infrastructure/scripts/set-key.sh google    Google sign-in keys for Gmail and Calendar
#   infrastructure/scripts/set-key.sh mailbox   Hostinger mailbox for client emails: checks the sign-in first, sends nothing
#   infrastructure/scripts/set-key.sh maps      Google Places key that finds businesses: checks it first
#   infrastructure/scripts/set-key.sh openai    OpenAI key: checks it; you then pick the models in the panel
#   infrastructure/scripts/set-key.sh whatsapp  WhatsApp directly from Meta (Cloud API): checks the token and number, connects the webhook
#     Set WA_GRAPH_VERSION, WA_PHONE_ID, WA_ACCOUNT_ID and WA_APP_ID to be asked only for the token and app secret.
#   infrastructure/scripts/set-key.sh wati      WhatsApp through WATI: checks the token
#   infrastructure/scripts/set-key.sh aisensy   WhatsApp through AiSensy (templates only, no AI chat)
# shellcheck source=infrastructure/scripts/lib.sh
source "$(dirname "$0")/lib.sh"
umask 077
[ "$(id -u)" = 0 ] || { echo "Run this as root." >&2; exit 1; }

secret() { # variable, question, pattern
  local value try
  for try in 1 2 3 4 5; do
    read -r -s -p "$2 (hidden): " value; echo
    # Pasting can add spaces or the terminal's own paste markers around the key.
    value=${value//$'\e[200~'/}; value=${value//$'\e[201~'/}; value=${value//[[:space:]]/}
    if [[ "$value" =~ $3 ]]; then
      printf -v "$1" '%s' "$value"
      echo "  Got ${#value} characters."
      return
    fi
    if [ -z "$value" ]; then echo "  Nothing was pasted. Try again."
    else echo "  That does not look like it (${#value} characters). Copy it again and paste it once."; fi
  done
  echo "Still not right. Nothing saved." >&2; exit 1
}

ask() { # variable, question, pattern, ready answer (optional)
  local value=${4:-}
  if [ -n "$value" ]; then echo "$2: $value"; else read -r -p "$2: " value; fi
  [[ "$value" =~ $3 ]] || { echo "That does not look right. Nothing saved." >&2; exit 1; }
  printf -v "$1" '%s' "$value"
}

# A GET with a bearer key, or a POST with -X POST. The key goes through a private file, so it never shows in the process list.
check_bearer() { # url, key, extra curl options -> HTTP status
  local headers code
  headers=$(mktemp)
  printf 'Authorization: Bearer %s\n' "$2" > "$headers"
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 -H "@$headers" "${@:3}" "$1" || true)
  rm -f "$headers"
  echo "$code"
}

# Which WhatsApp provider the app uses; the team's other choices stay.
use_whatsapp() {
  docker compose exec -T postgres psql -U appzeto -d appzeto -v ON_ERROR_STOP=1 -v value="{\"provider\":\"$1\"}" -q <<'SQL'
INSERT INTO "SystemSetting" ("key", "value", "updatedAt") VALUES ('channels.whatsapp', :'value'::jsonb, now())
ON CONFLICT ("key") DO UPDATE SET "value" = "SystemSetting"."value"::jsonb || EXCLUDED."value"::jsonb, "updatedAt" = now();
SQL
}

# Gives Meta our webhook address and verify token, so nobody has to copy them into the Meta app.
connect_meta_webhook() {
  local url verify_file fields code
  url="https://$(env_value DOMAIN)/api/v1/webhooks/whatsapp"
  verify_file=$(mktemp)
  printf '%s' "$verify" > "$verify_file"
  # Older apps may not offer user_preferences; messages alone is enough to chat.
  for fields in messages,user_preferences messages; do
    code=$(check_bearer "https://graph.facebook.com/$version/$app_id/subscriptions" "$app_id|$app_secret" \
      -d object=whatsapp_business_account --data-urlencode "callback_url=$url" -d "fields=$fields" --data-urlencode "verify_token@$verify_file")
    [ "$code" = 200 ] && break
  done
  rm -f "$verify_file"
  if [ "$code" = 200 ]; then echo "Webhook connected in Meta ($fields)."; return; fi
  echo "NOTE: Meta did not accept the webhook (answer: $code). Add it by hand in Meta > WhatsApp > Configuration > Webhook:
  Callback URL: $url
  Verify token: WHATSAPP_VERIFY_TOKEN in $PWD/.env
  Subscribe to: messages, user_preferences"
}

after=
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
  mailbox)
    echo "The mailbox must already exist in Hostinger > Emails. Clients see this address and reply to it."
    ask address "Mailbox address (for example hello@appzeto.com)" '^[A-Za-z0-9._+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$' "${MAILBOX:-}"
    if [[ "$address" =~ ^(no|do-?not)-?reply@ ]]; then echo "Note: answers to this address are still read, but \"no-reply\" tells clients not to write back. hello@ or sales@ gets more answers."; fi
    secret key "Mailbox password" '^[[:graph:]]{6,}$'
    key64=$(printf '%s' "$key" | base64 -w0)
    echo "Checking the sign-in with the mail server..."
    # Both values go in through stdin, so they never show in the process list.
    printf '%s\n%s\n' "$address" "$key64" | docker compose exec -T worker node --input-type=module -e '
      import { readFileSync } from "node:fs";
      import { MailboxChannel } from "/repo/packages/integrations/dist/index.js";
      const [address, key] = readFileSync(0, "utf8").split("\n");
      const e = process.env;
      const box = new MailboxChannel({ address, password: Buffer.from(key, "base64").toString("utf8"), smtpHost: e.MAILBOX_SMTP_HOST || "smtp.hostinger.com", imapHost: e.MAILBOX_IMAP_HOST || "imap.hostinger.com" });
      box.check().then(() => process.exit(0), (err) => { console.error(err.message); process.exit(1); });
    ' || { echo "The mail server did not accept this address and password. Nothing saved." >&2; exit 1; }
    echo "Sign-in accepted, for sending and for reading replies."
    cp -p .env .env.before-key
    set_env MAILBOX_ADDRESS "$address"
    set_env MAILBOX_PASSWORD_BASE64 "$key64"
    next="Email connected: $address. Emails still wait for approval in the panel, unless automatic sending is on."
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
  openai)
    echo "Create a key at platform.openai.com, and set a monthly limit there first."
    secret key "OpenAI API key" '^sk-[A-Za-z0-9_-]{20,}$'
    code=$(check_bearer https://api.openai.com/v1/models "$key")
    [ "$code" = 200 ] || { echo "OpenAI did not accept the key (answer: $code). Nothing saved." >&2; exit 1; }
    echo "Key accepted."
    cp -p .env .env.before-key
    set_env OPENAI_API_KEY "$key"
    set_env AI_MODE live
    next="Saved. The AI keeps its current models until you pick OpenAI ones in Setup > General: ai.modelRouting, with their prices in ai.modelPricing."
    ;;
  whatsapp)
    echo "From your Meta app > WhatsApp > API setup. Use a permanent System User token, not the 24-hour one."
    ask version "Graph API version, e.g. v23.0" '^v[0-9]+\.[0-9]+$' "${WA_GRAPH_VERSION:-}"
    ask phone_id "Phone number ID" '^[0-9]{6,}$' "${WA_PHONE_ID:-}"
    ask account_id "WhatsApp Business Account ID" '^[0-9]{6,}$' "${WA_ACCOUNT_ID:-}"
    ask app_id "Meta app ID" '^[0-9]{6,}$' "${WA_APP_ID:-}"
    secret key "Access token" '^[A-Za-z0-9_-]{40,}$'
    secret app_secret "App secret (App settings > Basic)" '^[a-f0-9]{32}$'
    code=$(check_bearer "https://graph.facebook.com/$version/$phone_id?fields=id" "$key")
    [ "$code" = 200 ] || { echo "Meta did not accept the token for this number (answer: $code). Nothing saved." >&2; exit 1; }
    code=$(check_bearer "https://graph.facebook.com/$version/$account_id/message_templates?limit=1" "$key")
    [ "$code" = 200 ] || { echo "Meta did not show the templates of this account (answer: $code). The token needs whatsapp_business_management. Nothing saved." >&2; exit 1; }
    echo "Token accepted."
    code=$(check_bearer "https://graph.facebook.com/$version/$app_id/subscriptions" "$app_id|$app_secret")
    [ "$code" = 200 ] || { echo "Meta did not accept the app secret for app $app_id (answer: $code). Nothing saved." >&2; exit 1; }
    echo "App secret accepted."
    verify=$(env_value WHATSAPP_VERIFY_TOKEN)
    [ -n "$verify" ] || verify=$(openssl rand -hex 24)
    cp -p .env .env.before-key
    set_env WHATSAPP_GRAPH_API_VERSION "$version"
    set_env WHATSAPP_PHONE_NUMBER_ID "$phone_id"
    set_env WHATSAPP_BUSINESS_ACCOUNT_ID "$account_id"
    set_env WHATSAPP_ACCESS_TOKEN "$key"
    set_env WHATSAPP_APP_SECRET "$app_secret"
    set_env WHATSAPP_VERIFY_TOKEN "$verify"
    use_whatsapp meta
    # Without this, Meta accepts the webhook but never sends this account's messages to it.
    code=$(check_bearer "https://graph.facebook.com/$version/$account_id/subscribed_apps" "$key" -X POST)
    subscribed="The WhatsApp account now sends its messages to your Meta app."
    [ "$code" = 200 ] || subscribed="NOTE: Meta did not link the account to your app (answer: $code). Turn on 'Subscribe webhooks' for it in the Meta app > WhatsApp > Production setup, or answers will not arrive."
    # Meta calls the webhook to check it, so this waits until the app runs with the new settings.
    after=connect_meta_webhook
    next="Saved. $subscribed
Publish the Meta app, or messages from real customers will not arrive. Then open WhatsApp > Templates in the panel and press Refresh."
    ;;
  wati)
    echo "In WATI, open the API section (Developers / API Docs): it shows your address and access token."
    ask url "API address, e.g. https://live-mt-server.wati.io" '^https://([a-z0-9-]+\.)+wati\.io$'
    secret key "Access token" '^[A-Za-z0-9._-]{20,}$'
    code=$(check_bearer "$url/api/ext/v3/messageTemplates?page_size=1&page_number=1" "$key")
    [ "$code" = 200 ] || { echo "WATI did not accept the token (answer: $code). Nothing saved." >&2; exit 1; }
    echo "Token accepted."
    hook=$(env_value WATI_WEBHOOK_SECRET)
    [ -n "$hook" ] || hook=$(openssl rand -hex 24)
    cp -p .env .env.before-key
    set_env WATI_API_URL "$url"
    set_env WATI_API_TOKEN "$key"
    set_env WATI_WEBHOOK_SECRET "$hook"
    use_whatsapp wati
    next="Saved. Last step, in WATI > Webhooks, add the address shown in the panel under Setup > Integrations > WhatsApp.
Keep that address private, it holds a secret. Choose: message received, and template message sent, delivered, read and failed.
Switch off WATI's own bot and auto-replies. Then open WhatsApp > Templates in the panel and press Refresh."
    ;;
  aisensy)
    echo "AiSensy can send approved templates only. Answers do not reach this app, so the AI cannot chat."
    secret key "AiSensy API key" '^[A-Za-z0-9._-]{20,}$'
    echo "AiSensy has no way to check a key without sending a message, so it was not checked."
    cp -p .env .env.before-key
    set_env AISENSY_API_KEY "$key"
    use_whatsapp aisensy
    next="Saved. Add each Live API campaign in the panel under WhatsApp > Templates."
    ;;
  *) echo "Use: set-key.sh claude | openai | google | maps | whatsapp | wati | aisensy" >&2; exit 1 ;;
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
if [ -n "$after" ]; then "$after"; fi
echo "$next"
