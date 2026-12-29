#!/usr/bin/env bash
# Nightly backup of the expense database, run by tem-backup.timer (see README.md in this folder).
#   - writes /data/tem/backups/expenses-<UTC time>.dump (pg_dump custom format) and keeps 14 days
#   - with TEM_BACKUP_S3_URI set in .env, also copies the dump and syncs the receipts to S3
# Restore: see "Restore a backup" in README.md.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
env_value() { sed -n "s/^$1=//p" "$here/.env" | tail -n 1; }

data="$(env_value TEM_DATA_DIR)"; data="${data:-/data/tem}"
s3_uri="$(env_value TEM_BACKUP_S3_URI)"
keep_days="${TEM_BACKUP_KEEP_DAYS:-14}"
out="$data/backups"

install -d -m 700 "$out"
stamp="$(date -u +%Y%m%d-%H%M%S)"
partial="$out/.expenses-$stamp.dump.partial"
trap 'rm -f "$partial"' EXIT

# The database container trusts local connections, so no password is needed here.
docker compose --project-directory "$here" -f "$here/compose.yml" exec -T db \
  sh -c 'pg_dump -U postgres -d "$POSTGRES_DB" --format=custom' > "$partial"
mv "$partial" "$out/expenses-$stamp.dump"
chmod 600 "$out/expenses-$stamp.dump"
echo "Database backup: $out/expenses-$stamp.dump ($(du -h "$out/expenses-$stamp.dump" | cut -f1))"

find "$out" -maxdepth 1 -name 'expenses-*.dump' -mtime +"$keep_days" -delete

if [[ -n "$s3_uri" ]]; then
  aws s3 cp --only-show-errors "$out/expenses-$stamp.dump" "${s3_uri%/}/db/expenses-$stamp.dump"
  aws s3 sync --only-show-errors "$data/uploads" "${s3_uri%/}/uploads"
  echo "Copied to $s3_uri"
fi
