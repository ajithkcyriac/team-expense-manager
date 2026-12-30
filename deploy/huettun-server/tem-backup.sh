#!/usr/bin/env bash
# Nightly backup of the expense database and receipts, run by tem-backup.timer (see README.md here).
#   - writes <TEM_DATA_DIR>/backups/expenses-<UTC time>.dump (pg_dump custom format), keeps 14 days
#   - with TEM_BACKUP_S3_URI set in .env, also copies the dump and the receipts (from the receipts
#     bucket, or from the server's disk with STORAGE_DRIVER=local) to that S3 location
#     (uses the AWS CLI if installed, otherwise the official AWS CLI container)
# Restore: see "Restore a backup" in README.md.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
env_value() { sed -n "s/^$1=//p" "$here/.env" | tail -n 1; }

data="$(env_value TEM_DATA_DIR)"; data="${data:-/home/ubuntu/team-expense-manager-data}"
s3_uri="$(env_value TEM_BACKUP_S3_URI)"
storage="$(env_value STORAGE_DRIVER)"
receipts_bucket="$(env_value S3_BUCKET)"
keep_days="${TEM_BACKUP_KEEP_DAYS:-14}"
out="$data/backups"

aws_cli() {
  if command -v aws >/dev/null 2>&1; then
    aws "$@"
  else
    docker run --rm -v "$data:$data:ro" public.ecr.aws/aws-cli/aws-cli:latest "$@"
  fi
}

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
  aws_cli s3 cp --only-show-errors "$out/expenses-$stamp.dump" "${s3_uri%/}/db/expenses-$stamp.dump"
  if [[ "$storage" == "s3" && -n "$receipts_bucket" ]]; then
    # Receipts already live in S3: copy the bucket's files across. Nothing is deleted from the backup.
    aws_cli s3 sync --only-show-errors "s3://$receipts_bucket/entries" "${s3_uri%/}/uploads/entries"
  else
    aws_cli s3 sync --only-show-errors "$data/uploads" "${s3_uri%/}/uploads"
  fi
  echo "Copied to $s3_uri"
fi
