#!/usr/bin/env bash
# Nightly backup: PostgreSQL (custom format) and the storage volume (screenshots, reports).
# Cron:  30 2 * * *  /opt/appzeto-ai/infrastructure/scripts/backup.sh >> /var/log/appzeto-backup.log 2>&1
#
# Settings (environment or .env):
#   BACKUP_DIR         where to write (default /var/backups/appzeto-ai)
#   BACKUP_KEEP_DAYS   delete local backups older than this (default 14)
#   BACKUP_RCLONE_REMOTE  optional rclone destination for an off-server copy, e.g. "b2:my-bucket/appzeto"
#
# Backups contain personal data and encrypted credentials: they are written owner-only (umask 077).
# The ENCRYPTION_KEY that decrypts those credentials lives in .env; keep a copy of .env somewhere
# safe and separate, or stored Google tokens cannot be read after a restore.
# shellcheck source=infrastructure/scripts/lib.sh
source "$(dirname "$0")/lib.sh"
umask 077

BACKUP_DIR=${BACKUP_DIR:-$(env_value BACKUP_DIR)}; BACKUP_DIR=${BACKUP_DIR:-/var/backups/appzeto-ai}
KEEP_DAYS=${BACKUP_KEEP_DAYS:-$(env_value BACKUP_KEEP_DAYS)}; KEEP_DAYS=${KEEP_DAYS:-14}
REMOTE=${BACKUP_RCLONE_REMOTE:-$(env_value BACKUP_RCLONE_REMOTE)}
mkdir -p "$BACKUP_DIR"
ts=$(date -u +%Y%m%dT%H%M%SZ)
db="$BACKUP_DIR/db-$ts.dump"
files="$BACKUP_DIR/storage-$ts.tgz"

log "Dumping database"
docker compose exec -T postgres pg_dump -U appzeto -d appzeto -Fc --no-owner > "$db.part"
# A dump that pg_restore cannot list is not a backup.
docker compose exec -T postgres pg_restore --list < "$db.part" > /dev/null
mv "$db.part" "$db"

log "Archiving storage"
docker compose exec -T api tar -czf - -C /data/storage . > "$files.part"
gzip -t "$files.part"
mv "$files.part" "$files"

log "Wrote $(du -h "$db" | cut -f1) database, $(du -h "$files" | cut -f1) storage"

if [ -n "$REMOTE" ]; then
  command -v rclone >/dev/null || { echo "BACKUP_RCLONE_REMOTE is set but rclone is not installed" >&2; exit 1; }
  log "Copying to $REMOTE"
  rclone copy "$db" "$REMOTE/" && rclone copy "$files" "$REMOTE/"
fi

find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'db-*.dump' -o -name 'storage-*.tgz' \) -mtime +"$KEEP_DAYS" -print -delete
find "$BACKUP_DIR" -maxdepth 1 -type f -name '*.part' -mmin +240 -delete
log "Backup finished"
