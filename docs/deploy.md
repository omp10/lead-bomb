# Deploying to a VPS

One Linux server runs the whole platform with Docker Compose: Nginx (TLS) in front, the dashboard, the API, the worker (with Chromium), PostgreSQL + pgvector and Redis. Only Nginx is reachable from the internet.

```
internet ──443──► nginx ──► dashboard ──(internal)──► api ──► postgres, redis
                    │                                   ▲
                    └── only: WhatsApp webhook,         │
                        unsubscribe links,          worker (agents, Chromium)
                        Google OAuth callback ──────────┘
```

## Quick install

On a fresh Ubuntu or Debian server with the DNS record in place, copy the code to `/opt/appzeto-ai` and run:

```bash
sudo ./install.sh
```

It asks for the domain, two email addresses, the company and an admin password, and does sections 2 to 6 below. For any company other than Appzeto it leaves out Appzeto's products and sales agents: add your own under **Products and services**, then **Sales agents → New agent**. The name, logo and email details are in **Setup → Company**. Run it again if it stops: it continues with the same `.env`. If the server's own Nginx already serves other sites, it only adds one site file and puts memory limits on our containers. Do the SSH and firewall hardening in section 2 yourself.

The rest of this page explains each step for a manual install.

## 1. What you need

| Item | Notes |
|---|---|
| VPS | Ubuntu 24.04 LTS, **2 vCPU, 4 GB RAM, 40 GB disk** minimum (Chromium audits are the heavy part). 4 vCPU / 8 GB if you raise `BROWSER_MAX_CONCURRENCY` above 2 |
| Domain | One host name, e.g. `ai.appzeto.com`, with an **A record** (and AAAA if you have IPv6) pointing at the server |
| Open ports | 22 (SSH), 80 (certificate challenges, redirects), 443 |
| Code | Push this repository to a private Git host (GitHub, GitLab…) or copy it with `rsync` |

## 2. Prepare the server (once)

As root, then as your own user:

```bash
adduser deploy && usermod -aG sudo deploy          # log in as this user from now on
# SSH keys only: in /etc/ssh/sshd_config set PasswordAuthentication no, PermitRootLogin no; then
systemctl restart ssh

apt update && apt -y upgrade && apt -y install unattended-upgrades git
dpkg-reconfigure -plow unattended-upgrades          # automatic security updates

ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp && ufw enable

# 2 GB swap: Chromium spikes can otherwise kill a 4 GB box
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
```

Install Docker Engine and the Compose plugin following Docker's official guide for Ubuntu (docs.docker.com/engine/install/ubuntu), then `usermod -aG docker deploy` and log in again.

> Docker publishes ports past `ufw`. That is fine here because only Nginx publishes ports; the smoke test checks it.

## 3. Get the code and configure

```bash
sudo mkdir -p /opt/appzeto-ai && sudo chown deploy: /opt/appzeto-ai
git clone <your-private-repo-url> /opt/appzeto-ai
cd /opt/appzeto-ai
cp .env.example .env && chmod 600 .env
```

Edit `.env`. Generate every secret on the server; never reuse the development values:

```bash
openssl rand -base64 32   # ENCRYPTION_KEY (exactly this form: 32 bytes, base64)
openssl rand -hex 32      # JWT_ACCESS_SECRET, then again for JWT_REFRESH_SECRET
openssl rand -hex 24      # POSTGRES_PASSWORD, REDIS_PASSWORD (hex: safe inside URLs)
```

| Variable | Production value |
|---|---|
| `NODE_ENV` | `production` |
| `DOMAIN` | `ai.appzeto.com` |
| `ACME_EMAIL` | an address that receives certificate expiry notices |
| `API_PUBLIC_URL`, `DASHBOARD_URL` | `https://ai.appzeto.com` (both the same host) |
| `POSTGRES_PASSWORD`, `REDIS_PASSWORD` | generated; Compose builds `DATABASE_URL` and `REDIS_URL` from them, so those two lines in `.env` are ignored |
| `JWT_*`, `ENCRYPTION_KEY` | generated |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` | the first administrator; remove the password from `.env` after the first sign-in |
| `AI_MODE`, `CHANNELS_MOCK`, `DISCOVERY_MOCK` | start with `mock` / `true` / `true` for a dry run, then go live (section 7) |

The API and worker refuse to start in production with example secrets, the development database password, or `localhost` public URLs.

**Keep a copy of `.env` in a password manager.** `ENCRYPTION_KEY` decrypts stored Google tokens; without it a database backup cannot restore integrations.

## 4. TLS certificate

```bash
infrastructure/scripts/init-tls.sh
```

Uses Let's Encrypt (you accept its subscriber agreement for your domain). DNS must already point at the server.

## 5. Build, migrate, start

```bash
docker compose build
docker compose run --rm migrate                  # apply database migrations
docker compose run --rm migrate pnpm db:seed     # roles, settings, catalogue, first admin (safe to re-run)
docker compose up -d
docker compose ps                                # all services "running"/"healthy" after ~2 minutes
infrastructure/scripts/smoke.sh                  # every line should say ok
```

Open `https://<DOMAIN>`, sign in with the seed admin, then change the password under **Settings → Users** and delete `SEED_ADMIN_PASSWORD` from `.env`.

## 6. Scheduled jobs (cron)

`crontab -e` as `deploy`:

```cron
30 2 * * *  /opt/appzeto-ai/infrastructure/scripts/backup.sh     >> /var/log/appzeto-backup.log 2>&1
0 4 * * 0   /opt/appzeto-ai/infrastructure/scripts/backup-verify.sh >> /var/log/appzeto-backup.log 2>&1
17 3 * * *  /opt/appzeto-ai/infrastructure/scripts/renew-tls.sh  >> /var/log/appzeto-tls.log 2>&1
```

Create the log files once: `sudo touch /var/log/appzeto-{backup,tls}.log && sudo chown deploy: /var/log/appzeto-*.log`, and the backup folder: `sudo mkdir -p /var/backups/appzeto-ai && sudo chown deploy: /var/backups/appzeto-ai`.

**Backups** (`backup.sh`): nightly PostgreSQL dump (checked readable) and the storage volume (screenshots, reports; the newest 3 copies stay, `BACKUP_KEEP_FILES`), kept 14 days (`BACKUP_KEEP_DAYS`). A backup on the same server does not survive losing the server: run `infrastructure/scripts/setup-offsite.sh` to also copy each one to Backblaze B2 or S3-compatible storage. Those copies are encrypted (gpg, AES-256) and include `.env`; keep the passphrase it shows in a password manager. The result shows in **Setup → Integrations → Backups**, and admins are alerted when a backup fails or none ran for 36 hours.

**Restore test** (`backup-verify.sh`, weekly): loads the newest backup into a temporary database and checks it, using the off-server copy when there is one. Live data is not touched.

**After losing the server**: download the newest `env-*`, `db-*` and `storage-*` files, open each with `gpg --output <name> --decrypt <name>.gpg`, put the first in place as `.env`, then run `install.sh` and the restore below.

**Restore**: `infrastructure/scripts/restore.sh /var/backups/appzeto-ai/db-<ts>.dump /var/backups/appzeto-ai/storage-<ts>.tgz`. It asks you to type `RESTORE`, replaces all data, re-applies migrations and restarts.

**Logs** go to Docker's json-file driver, rotated at 10 MB × 5 files per container: `docker compose logs -f --tail=200 worker`. Redis keeps its queue on disk (append-only file); it is not backed up because agents reschedule their own work.

## 7. Connect the real services and go live

| Service | Where | Value |
|---|---|---|
| Google OAuth client | Google Cloud console → Credentials | Authorised redirect URI `https://<DOMAIN>/api/v1/integrations/google/callback`; then `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` in `.env`, and **Settings → Integrations → Connect Google** in the dashboard |
| Mailbox for client emails (Hostinger) | Hostinger → Emails | Create an address clients can answer, such as hello@. Run `infrastructure/scripts/set-key.sh mailbox`: it checks the sign-in first. Used instead of Gmail once set; replies are read every minute |
| WhatsApp, direct from Meta | Meta app → WhatsApp | Run `infrastructure/scripts/set-key.sh whatsapp`: it checks the token and app secret, then connects the webhook in Meta. Full AI chats |
| WhatsApp through WATI | WATI → API | Run `infrastructure/scripts/set-key.sh wati`, then paste the webhook address from **Setup → Integrations** into WATI. Full AI chats. Switch off WATI's own bot |
| WhatsApp through AiSensy | AiSensy → API campaign | Run `infrastructure/scripts/set-key.sh aisensy`. Templates only: AiSensy has no public API for incoming messages or free replies, so the AI cannot chat |
| OpenAI | platform.openai.com | Run `infrastructure/scripts/set-key.sh openai`, then pick its models in **Settings → ai.modelRouting**. Set a monthly limit in the OpenAI dashboard as well as in **Settings → budget.global** |
| Anthropic | platform.claude.com | Run `infrastructure/scripts/set-key.sh claude`: it checks the key and switches every task to Claude models. Set a spend limit in the Claude Console too |
| Google Gemini (optional) | aistudio.google.com | `GEMINI_API_KEY`, only if a route uses `gemini:` models; add its prices in Settings |
| Discovery | Brave / Google Places | `BRAVE_SEARCH_API_KEY`, `GOOGLE_PLACES_API_KEY`, `DISCOVERY_MOCK=false` |
| Sending | `.env` | `CHANNELS_MOCK=false` only after SPF, DKIM and DMARC pass for the sending domain |

After changing `.env`: `docker compose up -d` (recreates the containers that use it). After switching `AI_MODE`, re-index the knowledge base (the embedding model changed): **Knowledge base → Re-index all**.

Start with one small campaign, approval required for every first email, and watch **Agents** and **Usage** for a few days.

## 8. Updating

```bash
cd /opt/appzeto-ai
infrastructure/scripts/backup.sh                 # before every update
git pull
export APP_VERSION=$(git rev-parse --short HEAD)
docker compose build
docker compose run --rm migrate
docker compose up -d
infrastructure/scripts/smoke.sh
```

Images are tagged with `APP_VERSION`, so the previous release stays on disk. To roll back: `APP_VERSION=<previous sha> docker compose up -d`. Migrations only move forward; if a release changed the database, restore the backup taken before the update instead. Clean old images now and then: `docker image prune`.

## 9. Emergency stop

Dashboard → **Agents → Emergency stop** halts all research, sending and booking within seconds; nothing queued is lost. From the server, if the dashboard is unavailable: `docker compose stop worker`.

## 10. Troubleshooting

| Symptom | Check |
|---|---|
| A service keeps restarting | `docker compose logs <service>`: the first lines name any invalid or unsafe environment value |
| `smoke.sh` HTTPS checks fail | DNS (`dig +short <DOMAIN>`), certificate (`docker compose run --rm certbot certificates`), `docker compose logs nginx` |
| Audits fail or the worker is killed | Memory: `docker stats`. Lower `BROWSER_MAX_CONCURRENCY` or add RAM |
| Live updates stop | The Nginx `/bff/events` location must not buffer; a CDN or proxy in front of Nginx must not buffer `text/event-stream` either |
| Google connection fails | The redirect URI in Google Cloud must match `https://<DOMAIN>/api/v1/integrations/google/callback` exactly |
