#!/usr/bin/env bash
# Restore test: loads the newest backup into a temporary database, checks it, and drops it.
# Live data is not touched. With an off-server copy set up, the test uses that copy, so it also
# proves the download and the passphrase work.
# Cron:  0 4 * * 0  /opt/appzeto-ai/infrastructure/scripts/backup-verify.sh >> /var/log/appzeto-backup.log 2>&1
# shellcheck source=infrastructure/scripts/lib.sh
source "$(dirname "$0")/lib.sh"
umask 077

BACKUP_DIR=${BACKUP_DIR:-$(env_value BACKUP_DIR)}; BACKUP_DIR=${BACKUP_DIR:-/var/backups/appzeto-ai}
REMOTE=${BACKUP_RCLONE_REMOTE:-$(env_value BACKUP_RCLONE_REMOTE)}
TEST_DB=appzeto_verify
work=$(mktemp -d "$BACKUP_DIR/.verify.XXXXXX")
admin() { docker compose exec -T postgres psql -U appzeto -d appzeto -v ON_ERROR_STOP=1 -qAtc "$1" < /dev/null; }
finish() {
  local code=$?
  admin "DROP DATABASE IF EXISTS $TEST_DB" || true
  rm -rf "$work"
  if [ "$code" != 0 ]; then
    log "Restore test FAILED"
    set_status backup.verify "{\"at\":\"$(date -u +%FT%TZ)\",\"ok\":false}"
  fi
}
trap finish EXIT

if [ -n "$REMOTE" ]; then
  name=$(rclone_cmd lsf "$REMOTE/" --files-only --include 'db-*.dump.gpg' | sort | tail -n 1)
  [ -n "$name" ] || { echo "No database backup found at $REMOTE" >&2; exit 1; }
  log "Testing the off-server copy $name"
  rclone_cmd copyto "$REMOTE/$name" "$work/db.gpg"
  printf '%s' "${BACKUP_PASSPHRASE:-$(env_value BACKUP_PASSPHRASE)}" > "$work/pass"
  gpg --batch --quiet --pinentry-mode loopback --passphrase-file "$work/pass" -o "$work/db.dump" --decrypt "$work/db.gpg"
  dump="$work/db.dump"
else
  dump=$(find "$BACKUP_DIR" -maxdepth 1 -name 'db-*.dump' | sort | tail -n 1)
  [ -n "$dump" ] || { echo "No database backup in $BACKUP_DIR" >&2; exit 1; }
  log "Testing $dump"
fi

admin "DROP DATABASE IF EXISTS $TEST_DB"
admin "CREATE DATABASE $TEST_DB"
docker compose exec -T postgres pg_restore -U appzeto -d "$TEST_DB" --no-owner --exit-on-error < "$dump"
count() { docker compose exec -T postgres psql -U appzeto -d "$TEST_DB" -v ON_ERROR_STOP=1 -qAtc "SELECT count(*) FROM \"$1\"" < /dev/null; }
users=$(count User); leads=$(count Lead)
[ "$users" -gt 0 ] || { echo "The restored database has no users" >&2; exit 1; }
set_status backup.verify "{\"at\":\"$(date -u +%FT%TZ)\",\"ok\":true,\"leads\":$leads}"
log "Restore test passed: $users users, $leads leads readable"
