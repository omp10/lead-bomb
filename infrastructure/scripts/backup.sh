#!/usr/bin/env bash
# Nightly backup: PostgreSQL (custom format) and the storage volume (screenshots, reports).
# Cron:  30 2 * * *  /opt/appzeto-ai/infrastructure/scripts/backup.sh >> /var/log/appzeto-backup.log 2>&1
#
# Settings (environment or .env):
#   BACKUP_DIR            where to write (default /var/backups/appzeto-ai)
#   BACKUP_KEEP_DAYS      delete local and off-server backups older than this (default 14)
#   BACKUP_KEEP_FILES     how many local copies of the storage volume to keep (default 3; each one is a full copy)
#   BACKUP_RCLONE_REMOTE  rclone destination for an off-server copy, e.g. "offsite:my-bucket/appzeto"
#   BACKUP_PASSPHRASE     encrypts the off-server copy (required with a remote)
# setup-offsite.sh asks for the storage account and fills the last two in.
#
# Backups contain personal data and encrypted credentials: they are written owner-only (umask 077)
# and only ever leave this server encrypted (gpg, AES-256). The off-server copy includes .env,
# because without its ENCRYPTION_KEY stored Google tokens cannot be read after a restore.
# Keep BACKUP_PASSPHRASE in a password manager: without it the off-server copy is useless.
# shellcheck source=infrastructure/scripts/lib.sh
source "$(dirname "$0")/lib.sh"
umask 077

BACKUP_DIR=${BACKUP_DIR:-$(env_value BACKUP_DIR)}; BACKUP_DIR=${BACKUP_DIR:-/var/backups/appzeto-ai}
KEEP_DAYS=${BACKUP_KEEP_DAYS:-$(env_value BACKUP_KEEP_DAYS)}; KEEP_DAYS=${KEEP_DAYS:-14}
REMOTE=${BACKUP_RCLONE_REMOTE:-$(env_value BACKUP_RCLONE_REMOTE)}
[[ "$KEEP_DAYS" =~ ^[1-9][0-9]*$ ]] || { echo "BACKUP_KEEP_DAYS must be a whole number of days" >&2; exit 1; }
KEEP_FILES=${BACKUP_KEEP_FILES:-$(env_value BACKUP_KEEP_FILES)}; KEEP_FILES=${KEEP_FILES:-3}
[[ "$KEEP_FILES" =~ ^[1-9][0-9]*$ ]] || { echo "BACKUP_KEEP_FILES must be a whole number" >&2; exit 1; }

# The panel shows the result (Setup > Integrations > Backups) and admins are alerted on failure.
step=starting
offsite=false
finish() {
  local code=$?
  rm -rf "${work:-}"
  if [ "$code" = 0 ]; then
    set_status backup.status "{\"at\":\"$(date -u +%FT%TZ)\",\"ok\":true,\"offsite\":$offsite}"
  else
    log "Backup FAILED while $step"
    set_status backup.status "{\"at\":\"$(date -u +%FT%TZ)\",\"ok\":false,\"offsite\":$offsite,\"step\":\"$step\"}"
  fi
}
trap finish EXIT

mkdir -p "$BACKUP_DIR"
ts=$(date -u +%Y%m%dT%H%M%SZ)
db="$BACKUP_DIR/db-$ts.dump"
files="$BACKUP_DIR/storage-$ts.tgz"

step="dumping the database"
log "Dumping database"
docker compose exec -T postgres pg_dump -U appzeto -d appzeto -Fc --no-owner > "$db.part"
# A dump that pg_restore cannot list is not a backup.
docker compose exec -T postgres pg_restore --list < "$db.part" > /dev/null
mv "$db.part" "$db"

step="archiving files"
log "Archiving storage"
docker compose exec -T api tar -czf - -C /data/storage . > "$files.part"
gzip -t "$files.part"
mv "$files.part" "$files"

log "Wrote $(du -h "$db" | cut -f1) database, $(du -h "$files" | cut -f1) storage"

if [ -n "$REMOTE" ]; then
  step="copying off the server"
  command -v rclone >/dev/null || { echo "BACKUP_RCLONE_REMOTE is set but rclone is not installed" >&2; exit 1; }
  command -v gpg >/dev/null || { echo "gpg is needed to encrypt the off-server copy" >&2; exit 1; }
  work=$(mktemp -d "$BACKUP_DIR/.offsite.XXXXXX")
  printf '%s' "${BACKUP_PASSPHRASE:-$(env_value BACKUP_PASSPHRASE)}" > "$work/pass"
  [ -s "$work/pass" ] || { echo "Set BACKUP_PASSPHRASE: backups never leave this server unencrypted" >&2; exit 1; }
  mkdir "$work/out"
  encrypt() { gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-file "$work/pass" --symmetric --cipher-algo AES256 -o "$work/out/$2" "$1"; }
  log "Encrypting and copying to $REMOTE"
  encrypt "$db" "db-$ts.dump.gpg"
  encrypt "$files" "storage-$ts.tgz.gpg"
  encrypt .env "env-$ts.gpg"
  rclone_cmd copy "$work/out" "$REMOTE/"
  rclone_cmd check "$work/out" "$REMOTE/" --one-way
  offsite=true
  # Only files this script names are ever removed.
  step="removing old off-server copies"
  rclone_cmd delete "$REMOTE/" --max-depth 1 --min-age "${KEEP_DAYS}d" --include 'db-*.dump.gpg' --include 'storage-*.tgz.gpg' --include 'env-*.gpg'
fi

step="removing old local backups"
find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'db-*.dump' -o -name 'storage-*.tgz' \) -mtime +"$KEEP_DAYS" -print -delete
# Each storage copy is complete and grows with every lead: only the newest few stay. Names sort by date.
find "$BACKUP_DIR" -maxdepth 1 -type f -name 'storage-*.tgz' | sort -r | tail -n +$((KEEP_FILES + 1)) | while IFS= read -r old; do echo "$old"; rm -f -- "$old"; done
find "$BACKUP_DIR" -maxdepth 1 -type f -name '*.part' -mmin +240 -delete
log "Backup finished"
