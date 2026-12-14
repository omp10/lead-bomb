#!/usr/bin/env bash
# Renew certificates close to expiry (certbot skips the rest) and reload Nginx.
# Cron, daily:  17 3 * * *  /opt/appzeto-ai/infrastructure/scripts/renew-tls.sh >> /var/log/appzeto-tls.log 2>&1
# shellcheck source=infrastructure/scripts/lib.sh
source "$(dirname "$0")/lib.sh"

docker compose run --rm --no-deps certbot renew --webroot -w /var/www/certbot --quiet
docker compose exec -T nginx nginx -s reload
log "Renewal check finished"
