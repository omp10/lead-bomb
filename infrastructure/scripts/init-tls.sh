#!/usr/bin/env bash
# First TLS certificate from Let's Encrypt. Run once, before the first `docker compose up`.
# Needs: DNS for DOMAIN pointing at this server, ports 80/443 open, DOMAIN and ACME_EMAIL in .env.
# By running it you accept the Let's Encrypt Subscriber Agreement for your domain.
# shellcheck source=infrastructure/scripts/lib.sh
source "$(dirname "$0")/lib.sh"

DOMAIN=$(env_value DOMAIN)
EMAIL=$(env_value ACME_EMAIL)
[ -n "$DOMAIN" ] || { echo "Set DOMAIN in .env" >&2; exit 1; }
[ -n "$EMAIL" ] || { echo "Set ACME_EMAIL in .env (expiry notices go there)" >&2; exit 1; }

if docker compose run --rm --no-deps --entrypoint sh certbot -c "test -f /etc/letsencrypt/live/$DOMAIN/fullchain.pem"; then
  log "A certificate for $DOMAIN already exists. Renewals: infrastructure/scripts/renew-tls.sh"
  exit 0
fi

log "Stopping nginx (if running) so certbot can answer on port 80"
docker compose stop nginx >/dev/null 2>&1 || true

log "Requesting a certificate for $DOMAIN"
docker compose run --rm --no-deps -p 80:80 certbot certonly \
  --standalone --non-interactive --agree-tos --no-eff-email \
  -m "$EMAIL" -d "$DOMAIN"

log "Done. Start the stack with: docker compose up -d"
