#!/usr/bin/env bash
# Hourly / daily PostgreSQL backup script to a private Cloudflare R2 bucket.
# Usage (via crontab, e.g. `15 * * * * /opt/shopnex/deploy/cloudflare/backup-postgres-to-r2.sh`):
# Requires `aws` CLI v2 (configured with R2 endpoint/credentials) or `rclone`.
#
# Required env vars (in /opt/shopnex/.env.backup, chmod 600):
#   R2_BACKUP_ENDPOINT=https://<account_id>.r2.cloudflarestorage.com
#   R2_BACKUP_BUCKET=shopnex-backups
#   AWS_ACCESS_KEY_ID=<backup_key_id>
#   AWS_SECRET_ACCESS_KEY=<backup_secret_key>
#   COMPOSE_DIR=/opt/shopnex

set -euo pipefail

COMPOSE_DIR="${COMPOSE_DIR:-/opt/shopnex}"
if [ -f "$COMPOSE_DIR/.env.backup" ]; then
  # shellcheck disable=SC1091
  set -a && . "$COMPOSE_DIR/.env.backup" && set +a
fi

: "${R2_BACKUP_ENDPOINT:?Set R2_BACKUP_ENDPOINT}"
: "${R2_BACKUP_BUCKET:?Set R2_BACKUP_BUCKET}"

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DATE_PREFIX="$(date -u +%Y-%m)"
TMP_FILE="$(mktemp "/tmp/shopnex-pg-${TIMESTAMP}-XXXXXX.sql.gz")"
trap 'rm -f "$TMP_FILE"' EXIT

docker compose --project-directory "$COMPOSE_DIR" exec -T db \
  pg_dump -U "${POSTGRES_USER:-shopnex}" -d "${POSTGRES_DB:-shopnex}" --no-owner --no-acl \
  | gzip -9 > "$TMP_FILE"

if [ ! -s "$TMP_FILE" ]; then
  echo "ERROR: pg_dump output is empty" >&2
  exit 1
fi

OBJECT_KEY="postgres/${DATE_PREFIX}/shopnex-${TIMESTAMP}.sql.gz"
AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-auto}" \
  aws s3 cp "$TMP_FILE" "s3://${R2_BACKUP_BUCKET}/${OBJECT_KEY}" \
  --endpoint-url "$R2_BACKUP_ENDPOINT" \
  --only-show-errors

echo "Backup uploaded: s3://${R2_BACKUP_BUCKET}/${OBJECT_KEY}"
