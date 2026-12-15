#!/usr/bin/env bash
# Sets up the encrypted off-server backup copy (Backblaze B2, or any S3-compatible storage
# such as AWS S3, Cloudflare R2 or Wasabi). Run as root; keys are typed hidden and stay here.
#   infrastructure/scripts/setup-offsite.sh
# shellcheck source=infrastructure/scripts/lib.sh
source "$(dirname "$0")/lib.sh"
umask 077
[ "$(id -u)" = 0 ] || { echo "Run this as root." >&2; exit 1; }
for tool in rclone gpg openssl; do command -v $tool >/dev/null || { echo "Install $tool first: apt install rclone gnupg openssl" >&2; exit 1; }; done

echo "Create a PRIVATE bucket first, and a key that can only use that bucket."
read -r -p "Storage type: 1) Backblaze B2  2) S3-compatible [1]: " kind; kind=${kind:-1}
read -r -p "Bucket name: " bucket
[[ "$bucket" =~ ^[A-Za-z0-9.-]{3,63}$ ]] || { echo "That is not a bucket name." >&2; exit 1; }
read -r -p "Key ID: " id
read -r -s -p "Secret key (hidden): " secret; echo
[[ "$id" =~ ^[A-Za-z0-9_+/=-]+$ && "$secret" =~ ^[A-Za-z0-9_+/=-]+$ ]] || { echo "The key has unexpected characters. Nothing saved." >&2; exit 1; }

mkdir -p "$(dirname "$RCLONE_CONF")"
new=$(mktemp "$RCLONE_CONF.XXXXXX")
trap 'rm -f "$new"' EXIT
case "$kind" in
  1) printf '[offsite]\ntype = b2\naccount = %s\nkey = %s\nhard_delete = true\n' "$id" "$secret" > "$new" ;;
  2)
    read -r -p "Endpoint (https://...): " endpoint
    read -r -p "Region [auto]: " region
    [[ "$endpoint" =~ ^https://[A-Za-z0-9./-]+$ && "${region:-auto}" =~ ^[A-Za-z0-9-]+$ ]] || { echo "Bad endpoint or region. Nothing saved." >&2; exit 1; }
    printf '[offsite]\ntype = s3\nprovider = Other\naccess_key_id = %s\nsecret_access_key = %s\nendpoint = %s\nregion = %s\nno_check_bucket = true\n' "$id" "$secret" "$endpoint" "${region:-auto}" > "$new" ;;
  *) echo "Choose 1 or 2." >&2; exit 1 ;;
esac

remote="offsite:$bucket/appzeto-ai"
log "Testing access"
probe=$(mktemp)
date > "$probe"
rclone --config "$new" copyto "$probe" "$remote/access-test.txt" && rclone --config "$new" deletefile "$remote/access-test.txt" || { rm -f "$probe"; echo "Could not write to the bucket. Nothing saved." >&2; exit 1; }
rm -f "$probe"
mv "$new" "$RCLONE_CONF"
set_env BACKUP_RCLONE_REMOTE "$remote"
if [ -z "$(env_value BACKUP_PASSPHRASE)" ]; then
  set_env BACKUP_PASSPHRASE "$(openssl rand -hex 24)"
  echo
  echo "Save this backup passphrase in your password manager NOW. Without it, the off-server"
  echo "copy cannot be opened if this server is lost:"
  echo
  echo "  $(env_value BACKUP_PASSPHRASE)"
  echo
  read -r -p "Press Enter once it is saved. " _
fi
"$(pwd)/infrastructure/scripts/backup.sh"
"$(pwd)/infrastructure/scripts/backup-verify.sh"
echo "Done. Every night's backup is now also copied, encrypted, to $bucket."
