#!/usr/bin/env bash
# One-command install on a fresh Ubuntu 22.04/24.04 or Debian 12 server:
#
#   sudo ./install.sh
#
# Asks for the domain, two email addresses and an admin password, then installs Docker,
# generates every secret, gets the TLS certificate, builds and starts everything, and sets up
# nightly backups and weekly restore tests. Safe to run again: an existing .env is kept.
#
# On a server whose own Nginx already serves other sites, it only adds one site file.
#
# Unattended: set DOMAIN, ACME_EMAIL, ADMIN_EMAIL, ADMIN_PASSWORD, COMPANY_NAME, COMPANY_ABOUT,
# COMPANY_WEBSITE, COMPANY_LEGAL_NAME and COMPANY_ADDRESS in the environment.
#   ./install.sh --env-only     only write .env (no root needed), then stop
set -euo pipefail
cd "$(dirname "$0")"
umask 022

say() { printf '\n== %s\n' "$*"; }
die() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }
trap 'die "Stopped at line $LINENO. Fix the problem above and run ./install.sh again."' ERR

ENV_ONLY=false
case "${1:-}" in '') ;; --env-only) ENV_ONLY=true ;; *) die "Unknown option: $1" ;; esac

ask() { # name, question, pattern, what is wrong
  local value=${!1:-}
  [ -n "$value" ] || read -r -p "$2: " value
  [[ "$value" =~ $3 ]] || die "$4"
  printf -v "$1" '%s' "$value"
}

# ── 1. Checks ──
MODE=bundled
if ! $ENV_ONLY; then
  say "Checking the server"
  [ "$(id -u)" = 0 ] || die "Run it as root: sudo ./install.sh"
  # shellcheck disable=SC1091
  . /etc/os-release
  case "${ID:-}" in ubuntu|debian) ;; *) die "Ubuntu or Debian is needed (this is ${PRETTY_NAME:-unknown})." ;; esac
  ram=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
  disk=$(df -Pm . | awk 'NR==2 {print $4}')
  [ "$ram" -ge 3500 ] || die "At least 4 GB RAM is needed (found ${ram} MB)."
  [ "$disk" -ge 20000 ] || die "At least 20 GB free disk is needed (found ${disk} MB)."
  listeners=$(ss -ltnpH '( sport = :80 or sport = :443 )' | grep -v docker-proxy || true)
  if [ -n "$listeners" ]; then
    grep -q '"nginx"' <<<"$listeners" || die "Ports 80/443 are used by another program, not Nginx: $listeners"
    MODE=host
    echo "This server's Nginx already serves other sites: adding one site file, with memory limits for our containers."
  fi
fi

# ── 2. Settings and secrets ──
if [ -f .env ]; then
  say "Keeping the existing .env"
else
  say "Settings"
  ask DOMAIN "Domain for the panel, e.g. agent.example.com (its DNS must point at this server)" '^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$' "That is not a domain name (lower case, no https://)."
  ask ACME_EMAIL "Email for certificate expiry notices" '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' "That is not an email address."
  ask ADMIN_EMAIL "Email of the first administrator" '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' "That is not an email address."
  # Letters of any language are fine; characters that .env files treat specially are not.
  plain='^[^]["\$`#'"'"'[:space:]][^]["\$`#]+$'
  wrong="Leave out quotes, square brackets, \$, # and backslashes."
  ask COMPANY_NAME "Company name, as customers know it" "$plain" "$wrong"
  [ "${#COMPANY_NAME}" -le 60 ] || die "The company name can have up to 60 characters."
  if [ "${COMPANY_NAME,,}" = appzeto ]; then
    COMPANY_ABOUT='' COMPANY_WEBSITE='' COMPANY_LEGAL_NAME='' COMPANY_ADDRESS='' BOT=''
  else
    ask COMPANY_ABOUT "Finish the sentence: $COMPANY_NAME is ... (e.g. an interior design studio for homes and offices)" "$plain" "$wrong"
    [ "${#COMPANY_ABOUT}" -ge 10 ] && [ "${#COMPANY_ABOUT}" -le 600 ] || die "Describe the company in 10 to 600 characters."
    ask COMPANY_WEBSITE "Company website (https://...)" '^https?://[A-Za-z0-9./_-]+$' "Start it with https://"
    ask COMPANY_LEGAL_NAME "Legal company name, for the foot of emails" "$plain" "$wrong"
    ask COMPANY_ADDRESS "Postal address, for the foot of emails" "$plain" "$wrong"
    BOT=$(printf '%s' "$COMPANY_NAME" | LC_ALL=C tr -cd 'A-Za-z0-9')Bot
  fi
  if [ -z "${ADMIN_PASSWORD:-}" ]; then
    read -r -s -p "Administrator password (12+ characters, hidden): " ADMIN_PASSWORD; echo
    read -r -s -p "Again: " again; echo
    [ "$ADMIN_PASSWORD" = "$again" ] || die "The passwords differ."
  fi
  [ "${#ADMIN_PASSWORD}" -ge 12 ] || die "The administrator password needs at least 12 characters."
  case "$ADMIN_PASSWORD" in *[\'\"\\\$\`\#\ ]*) die "Use a password without spaces, quotes, backslashes, \$, \` or #." ;; esac
  # Built under another name so a half-written file is never mistaken for a finished one.
  umask 077
  version=$(git rev-parse --short HEAD 2>/dev/null || date +%Y%m%d)
  files=docker-compose.yml
  [ "$MODE" = host ] && files=docker-compose.yml:docker-compose.host-nginx.yml
  V_DOMAIN=$DOMAIN V_ACME=$ACME_EMAIL V_ADMIN=$ADMIN_EMAIL V_PASS=$ADMIN_PASSWORD V_VERSION=$version V_FILES=$files \
  V_CNAME=$COMPANY_NAME V_CABOUT=$COMPANY_ABOUT V_CWEB=$COMPANY_WEBSITE V_CLEGAL=$COMPANY_LEGAL_NAME V_CADDR=$COMPANY_ADDRESS V_BOT=$BOT \
  V_PG=$(openssl rand -hex 24) V_REDIS=$(openssl rand -hex 24) V_ACCESS=$(openssl rand -hex 32) V_REFRESH=$(openssl rand -hex 32) \
  V_ENC=$(openssl rand -base64 32) V_PUSH=$(openssl rand -hex 24) V_HOOK=$(openssl rand -hex 32) V_VERIFY=$(openssl rand -hex 16) \
  awk '
    BEGIN {
      v["NODE_ENV"] = "production"; v["DOMAIN"] = ENVIRON["V_DOMAIN"]; v["ACME_EMAIL"] = ENVIRON["V_ACME"]
      v["API_PUBLIC_URL"] = v["DASHBOARD_URL"] = "https://" ENVIRON["V_DOMAIN"]
      v["POSTGRES_PASSWORD"] = ENVIRON["V_PG"]; v["REDIS_PASSWORD"] = ENVIRON["V_REDIS"]
      v["JWT_ACCESS_SECRET"] = ENVIRON["V_ACCESS"]; v["JWT_REFRESH_SECRET"] = ENVIRON["V_REFRESH"]; v["ENCRYPTION_KEY"] = ENVIRON["V_ENC"]
      v["SEED_COMPANY_NAME"] = ENVIRON["V_CNAME"]; v["SEED_COMPANY_ABOUT"] = ENVIRON["V_CABOUT"]; v["SEED_COMPANY_WEBSITE"] = ENVIRON["V_CWEB"]
      v["SEED_COMPANY_LEGAL_NAME"] = ENVIRON["V_CLEGAL"]; v["SEED_COMPANY_ADDRESS"] = ENVIRON["V_CADDR"]
      v["BOT_NAME"] = ENVIRON["V_BOT"]; v["BOT_INFO_URL"] = ENVIRON["V_CWEB"]
      v["SEED_ADMIN_EMAIL"] = ENVIRON["V_ADMIN"]; v["SEED_ADMIN_PASSWORD"] = ENVIRON["V_PASS"]
      v["INDIAMART_PUSH_SECRET"] = ENVIRON["V_PUSH"]; v["ENQUIRY_WEBHOOK_TOKEN"] = ENVIRON["V_HOOK"]; v["WHATSAPP_VERIFY_TOKEN"] = ENVIRON["V_VERIFY"]
    }
    /^(DATABASE_URL|REDIS_URL|API_INTERNAL_URL|STORAGE_DIR)=/ { next }  # Compose sets these
    /^[A-Z_]+=/ { k = substr($0, 1, index($0, "=") - 1); if (k in v) { print k "=" v[k]; next } }
    { print }
    END {
      print ""
      print "# ── Written by install.sh ──"
      print "# Which Compose files every script uses; APP_VERSION tags the images."
      print "COMPOSE_FILE=" ENVIRON["V_FILES"]
      print "APP_VERSION=" ENVIRON["V_VERSION"]
    }' .env.example > .env.new
  mv .env.new .env
  umask 022
  echo "Wrote .env with newly generated secrets. Keep a copy of it in a password manager."
fi
$ENV_ONLY && exit 0

# shellcheck source=infrastructure/scripts/lib.sh
source infrastructure/scripts/lib.sh
DOMAIN=$(env_value DOMAIN)
chmod +x infrastructure/scripts/*.sh

# ── 3. Docker, swap ──
if ! docker compose version >/dev/null 2>&1; then
  say "Installing Docker from docker.com"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -q
  apt-get install -y -q ca-certificates curl
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL "https://download.docker.com/linux/$ID/gpg" -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$ID $VERSION_CODENAME stable" > /etc/apt/sources.list.d/docker.list
  chmod 644 /etc/apt/sources.list.d/docker.list
  apt-get update -q
  apt-get install -y -q docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
if [ "$ram" -lt 7000 ] && [ -z "$(swapon --show --noheadings)" ]; then
  say "Adding 2 GB swap"
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

# ── 4. Build and database ──
say "Building (10 to 20 minutes the first time)"
COMPOSE_PARALLEL_LIMIT=1 docker compose build api worker dashboard
docker compose --profile tools build migrate
say "Database"
docker compose up -d --wait postgres redis
docker compose --profile tools run --rm migrate
if [ -n "$(env_value SEED_ADMIN_PASSWORD)" ]; then
  docker compose --profile tools run --rm migrate pnpm db:seed
  set_env SEED_ADMIN_PASSWORD ""   # only needed once
fi

# ── 5. TLS and start ──
say "Certificate and start"
if [ "$MODE" = host ]; then
  site=/etc/nginx/sites-available/$DOMAIN.conf
  docker compose up -d --wait
  if [ ! -f "$site" ]; then
    command -v certbot >/dev/null || apt-get install -y -q certbot python3-certbot-nginx
    [ -f "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" ] || certbot certonly --nginx --non-interactive --agree-tos --no-eff-email -m "$(env_value ACME_EMAIL)" -d "$DOMAIN"
    sed -e "s/\${DOMAIN}/$DOMAIN/g" -e "s/\${DASHBOARD_PORT}/3410/g" -e "s/\${API_PORT}/4410/g" infrastructure/nginx/host/appzeto-ai.conf.template > "$site"
    chmod 644 "$site"
    ln -s "$site" "/etc/nginx/sites-enabled/$DOMAIN.conf"
    # Never leave a broken config behind: the other sites on this server depend on it.
    if ! nginx -t; then
      rm -f "/etc/nginx/sites-enabled/$DOMAIN.conf" "$site"
      die "Nginx rejected the new site file, so it was removed. The other sites are not affected."
    fi
    systemctl reload nginx
  fi
else
  infrastructure/scripts/init-tls.sh
  docker compose up -d --wait
fi

# ── 6. Backups ──
say "Nightly backups"
mkdir -p /var/backups/appzeto-ai
chmod 700 /var/backups/appzeto-ai
{
  echo "# Appzeto AI: nightly backup, weekly restore test$([ "$MODE" = host ] || echo ', certificate renewal')"
  echo "30 2 * * * root $PWD/infrastructure/scripts/backup.sh >> /var/log/appzeto-backup.log 2>&1"
  echo "0 4 * * 0 root $PWD/infrastructure/scripts/backup-verify.sh >> /var/log/appzeto-backup.log 2>&1"
  [ "$MODE" = host ] || echo "17 3 * * * root $PWD/infrastructure/scripts/renew-tls.sh >> /var/log/appzeto-tls.log 2>&1"
} > /etc/cron.d/appzeto-ai
chmod 644 /etc/cron.d/appzeto-ai

say "Final checks"
sleep 5
trap - ERR
infrastructure/scripts/smoke.sh || echo "Some checks failed: see docs/deploy.md, section 10."
cat <<DONE

Ready: https://$DOMAIN  (sign in as $(env_value SEED_ADMIN_EMAIL))

Next:
  1. Save a copy of $PWD/.env in a password manager.
  2. Backups off this server: $PWD/infrastructure/scripts/setup-offsite.sh
  3. Turn on the AI: $PWD/infrastructure/scripts/set-key.sh claude   (until then it is a labelled mock)
     Then Gmail:     $PWD/infrastructure/scripts/set-key.sh google
  4. In the panel: Setup > Company (logo), then products, then sales agents.
DONE
