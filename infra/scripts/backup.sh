#!/usr/bin/env bash
# Logical backup of the system of record. Custom format = compressed + selective restore.
# Usage: DATABASE_URL=... BACKUP_DIR=/var/backups/marketsphere RETENTION_DAYS=14 infra/scripts/backup.sh
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL required}"
DIR="${BACKUP_DIR:-./backups}"; KEEP="${RETENTION_DAYS:-14}"
mkdir -p "$DIR"
FILE="$DIR/marketsphere-$(date -u +%Y%m%dT%H%M%SZ).dump"
pg_dump --format=custom --no-owner --no-privileges --file="$FILE" "$DATABASE_URL"
sha256sum "$FILE" > "$FILE.sha256"
echo "backup written: $FILE ($(du -h "$FILE" | cut -f1))"
find "$DIR" -name 'marketsphere-*.dump*' -mtime +"$KEEP" -delete   # retention
# Off-site copy (configure one): aws s3 cp "$FILE" "s3://$S3_BUCKET/db/" --sse AES256
