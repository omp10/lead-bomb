#!/usr/bin/env bash
# Restore a backup made by backup.sh. REPLACES the current database (and storage, if given).
#   infrastructure/scripts/restore.sh /var/backups/appzeto-ai/db-<ts>.dump [/var/backups/appzeto-ai/storage-<ts>.tgz]
# The .env must hold the same ENCRYPTION_KEY as when the backup was taken.
# shellcheck source=infrastructure/scripts/lib.sh
source "$(dirname "$0")/lib.sh"

DB_FILE=${1:-}
STORAGE_FILE=${2:-}
[ -f "$DB_FILE" ] || { echo "Usage: $0 <db-dump> [storage-tgz]" >&2; exit 1; }
[ -z "$STORAGE_FILE" ] || [ -f "$STORAGE_FILE" ] || { echo "Storage archive not found: $STORAGE_FILE" >&2; exit 1; }

echo "This replaces ALL current data with the backup:"
echo "  database: $DB_FILE"
[ -n "$STORAGE_FILE" ] && echo "  storage:  $STORAGE_FILE"
read -r -p "Type RESTORE to continue: " answer
[ "$answer" = "RESTORE" ] || { echo "Cancelled."; exit 1; }

log "Stopping the apps (database and Redis keep running)"
docker compose stop nginx dashboard worker api

log "Restoring database"
docker compose exec -T postgres pg_restore -U appzeto -d appzeto --clean --if-exists --no-owner --single-transaction < "$DB_FILE"

if [ -n "$STORAGE_FILE" ]; then
  log "Restoring storage"
  docker compose run --rm --no-deps -T --entrypoint sh api -c 'find /data/storage -mindepth 1 -delete && tar -xzf - -C /data/storage' < "$STORAGE_FILE"
fi

log "Applying any newer migrations"
docker compose run --rm migrate

log "Starting the apps"
docker compose up -d
log "Restore finished. Queued jobs in Redis were not part of the backup; agents reschedule their own work."
