# Deploying to the Huettun web server (expenses.huettun.com)

The expense app runs on the shared Huettun web server, next to the apps already there, without touching them. The server:
- AWS account "Huettun" (2771-0392-1260), ap-southeast-2;
- EC2 `i-022b2d2b41cb487b9` (`huetunLabs_webserver`), t3.medium, Ubuntu 26.04;
- IP `32.236.60.133`.

```
internet ──443──▶ Caddy (systemd) ──┬── hardosoft, huettun, russell, central-apps … (unchanged)
                                    └── expenses.huettun.com ──▶ 127.0.0.1:8096
                                                                   │
                        /home/ubuntu/team-expense-manager: web ──▶ api ──▶ db (own networks)
```

**How it stays clear of the other apps:**
- **Its own Compose project** (`team-expense-manager`), with its own database and private networks. No other app's containers, networks or files are used.
- **One new Caddy block.** A reload is graceful, so the other sites don't drop.
- **A free port, 127.0.0.1:8096.** Port 8090 is huettun.com's, and the other used ports are listed in `.env.example`.
- **No builds on the server.** Images are built by GitHub Actions (`.github/workflows/images.yml`) after CI passes on `main`, and the server only pulls them. A build needs 1.5–2 GB of memory, and the server has about 1.5 GB free.
- **Capped memory:** database 256 MB, API 320 MB, web 320 MB. Normal use is 350–450 MB.
- **Little extra disk.** The images take about 0.7 GB. `postgres:16-alpine` is already on the server, used by hardosoft and huettun. The disk was 74% full on 29 Dec, so check `df -h /` before installing.
- **Receipts in their own S3 bucket**, `huettun-expenses-receipts` in Sydney, not on the server's disk. Phones upload to it and view from it through 15-minute signed links.
- **Email through SES in Sydney, and S3, using the server's IAM role** (`ec32-instanceprofile-role`). No AWS keys are stored.
- **Nightly backups** to `s3://huettun-backup/team-expense-manager`, plus 14 days of copies on the server.

## 1. SES and DNS (once)

**1. Create the SES identity.** In AWS CloudShell (ap-southeast-2):

```bash
aws sesv2 create-email-identity --region ap-southeast-2 --email-identity expenses.huettun.com \
  --query 'DkimAttributes.Tokens' --output text
aws sesv2 put-email-identity-mail-from-attributes --region ap-southeast-2 --email-identity expenses.huettun.com \
  --mail-from-domain bounce.expenses.huettun.com --behavior-on-mx-failure USE_DEFAULT_VALUE
```

**2. Add the records at the huettun.com registrar.** Each `<token>` is one of the three values the first command prints.

| Type | Name (host) | Value |
|---|---|---|
| A | `expenses` | `32.236.60.133` |
| CNAME | `<token1>._domainkey.expenses` | `<token1>.dkim.amazonses.com` |
| CNAME | `<token2>._domainkey.expenses` | `<token2>.dkim.amazonses.com` |
| CNAME | `<token3>._domainkey.expenses` | `<token3>.dkim.amazonses.com` |
| MX | `bounce.expenses` | `10 feedback-smtp.ap-southeast-2.amazonses.com` |
| TXT | `bounce.expenses` | `v=spf1 include:amazonses.com ~all` |

Some registrars want the full name (`expenses.huettun.com`), others just the part before `huettun.com`. None of these records touch huettun.com's existing records.

**3. Check verification.** It shows `SUCCESS` once DNS has spread:

```bash
aws sesv2 get-email-identity --region ap-southeast-2 --email-identity expenses.huettun.com \
  --query '[VerifiedForSendingStatus, DkimAttributes.Status, MailFromAttributes.MailFromDomainStatus]'
```

The account is already out of the SES sandbox in Sydney, so emails reach any address.

## 2. Receipts bucket (once)

In AWS CloudShell (ap-southeast-2). The bucket is private, encrypted, https-only, and keeps replaced or deleted files for 30 days:

```bash
bucket=huettun-expenses-receipts; region=ap-southeast-2
aws s3api create-bucket --bucket $bucket --region $region --create-bucket-configuration LocationConstraint=$region
aws s3api put-public-access-block --bucket $bucket \
  --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-encryption --bucket $bucket \
  --server-side-encryption-configuration '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'
aws s3api put-bucket-versioning --bucket $bucket --versioning-configuration Status=Enabled
aws s3api put-bucket-lifecycle-configuration --bucket $bucket --lifecycle-configuration '{"Rules":[{"ID":"old-versions-30-days","Status":"Enabled","Filter":{"Prefix":""},"NoncurrentVersionExpiration":{"NoncurrentDays":30},"AbortIncompleteMultipartUpload":{"DaysAfterInitiation":1}}]}'
aws s3api put-bucket-cors --bucket $bucket --cors-configuration '{"CORSRules":[{"AllowedOrigins":["https://expenses.huettun.com"],"AllowedMethods":["PUT","GET","HEAD"],"AllowedHeaders":["content-type"],"MaxAgeSeconds":3600}]}'
aws s3api put-bucket-policy --bucket $bucket --policy "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Sid\":\"HttpsOnly\",\"Effect\":\"Deny\",\"Principal\":\"*\",\"Action\":\"s3:*\",\"Resource\":[\"arn:aws:s3:::$bucket\",\"arn:aws:s3:::$bucket/*\"],\"Condition\":{\"Bool\":{\"aws:SecureTransport\":\"false\"}}}]}"
aws s3api put-bucket-tagging --bucket $bucket --tagging 'TagSet=[{Key=app,Value=team-expense-manager}]'
```

**Access.** The server's role, `ec32-instanceprofile-role`, has `AmazonS3FullAccess`, so the app needs nothing more. Containers can get the role's credentials because the instance's metadata hop limit is 2. If that policy is ever narrowed, the app needs at least the following. `ListBucket` makes a missing file answer 404 instead of 403.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"], "Resource": "arn:aws:s3:::huettun-expenses-receipts/entries/*" },
    { "Effect": "Allow", "Action": "s3:ListBucket", "Resource": "arn:aws:s3:::huettun-expenses-receipts" }
  ]
}
```

## 3. First install on the server

Run these as `root`, or with `sudo`, in an SSH session.

```bash
df -h /            # keep at least 3 GB free for the images and the first receipts

# Code (for the compose file, database setup script and backup job)
git clone https://github.com/ajithkcyriac/team-expense-manager.git /home/ubuntu/team-expense-manager
cd /home/ubuntu/team-expense-manager/deploy/huettun-server

# Settings: generate the secrets, then fill in ADMIN_EMAIL, ADMIN_PASSWORD (12+ characters) and COMPANY_NAME
install -m 600 .env.example .env
sed -i -e "s/^POSTGRES_PASSWORD=$/POSTGRES_PASSWORD=$(openssl rand -hex 24)/" \
  -e "s/^POSTGRES_SUPERUSER_PASSWORD=$/POSTGRES_SUPERUSER_PASSWORD=$(openssl rand -hex 24)/" \
  -e "s/^JWT_SECRET=$/JWT_SECRET=$(openssl rand -hex 32)/" .env
nano .env

# Images (skip the login if the two packages are public; see "Image access" below)
echo '<github token with read:packages>' | docker login ghcr.io -u ajithkcyriac --password-stdin
docker compose pull

# Data folders, outside the checkout. Receipts must be writable by the image's "app" user.
install -d -m 700 /home/ubuntu/team-expense-manager-data /home/ubuntu/team-expense-manager-data/backups
install -d /home/ubuntu/team-expense-manager-data/postgres
api_image=$(docker compose config --images | grep -- '-api:')
owner=$(docker run --rm --entrypoint sh "$api_image" -c 'echo "$(id -u app):$(id -g app)"')
install -d -m 750 -o "${owner%:*}" -g "${owner#*:}" /home/ubuntu/team-expense-manager-data/uploads

# Start (the API applies database migrations on start), then create the first admin
docker compose up -d
docker compose run --rm api node apps/api/dist/seed.js
docker compose ps
curl -sI http://127.0.0.1:8096/login | head -1      # expect: HTTP/1.1 200 OK
```

**Add the site to Caddy.** Do this once the DNS A record points at the server. Back up the Caddyfile first, append the block, and validate it before reloading:

```bash
cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.before-expenses
cat >> /etc/caddy/Caddyfile <<'EOF'

expenses.huettun.com {
	encode zstd gzip
	request_body {
		max_size 12MB
	}
	reverse_proxy localhost:8096
}
EOF
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile && systemctl reload caddy
```

If `caddy validate` reports an error, nothing has been reloaded. Put the old file back with `cp /etc/caddy/Caddyfile.before-expenses /etc/caddy/Caddyfile`. Receipts are at most 10 MB, so `max_size 12MB` leaves headroom.

**Nightly backup at 02:30 IST:**

```bash
cp tem-backup.service tem-backup.timer /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now tem-backup.timer
systemctl start tem-backup.service && journalctl -u tem-backup.service -n 5 --no-pager
```

**Moving receipts from the server's disk to the bucket** (only if the app ran with `STORAGE_DRIVER=local` before). The file names in the database stay the same, so nothing else changes. The files on disk stay as a copy until you delete them:

```bash
cd /home/ubuntu/team-expense-manager/deploy/huettun-server
aws s3 sync /home/ubuntu/team-expense-manager-data/uploads/entries s3://huettun-expenses-receipts/entries --exclude '*.meta.json'
sed -i -e 's/^STORAGE_DRIVER=local$/STORAGE_DRIVER=s3/' .env
grep -q '^S3_BUCKET=' .env || printf 'S3_REGION=ap-southeast-2\nS3_BUCKET=huettun-expenses-receipts\n' >> .env
docker compose up -d api web
```

**Check it:**
- `docker stats --no-stream`: the three `team-expense-manager-*` containers sit well under their limits, and the other apps are unchanged.
- Open https://expenses.huettun.com. The first visit can take a few seconds while Caddy gets the certificate.
- Sign in as the admin, then use **Forgot password** on another account to check that SES delivers.
- Delete `ADMIN_PASSWORD` from `.env` after the first sign-in.
- Keep a copy of `.env` somewhere safe, such as a password manager. Its database passwords can't be recovered.

**Image access:** GitHub creates the `team-expense-manager-api` and `-web` packages as private.
- **Easiest:** the package owner makes both public: github.com/ajithkcyriac?tab=packages, open each package, then Package settings > Change visibility.
- **Otherwise:** keep the `docker login` step, with a classic token that has only `read:packages`.

## Updating

Every merge to `main` that passes CI publishes new `:main` images.

```bash
cd /home/ubuntu/team-expense-manager && git pull --ff-only
cd deploy/huettun-server && docker compose pull && docker compose up -d
# Free the disk the replaced versions took. The label filter keeps it to this app's images.
docker image prune -f --filter "label=org.opencontainers.image.source=https://github.com/ajithkcyriac/team-expense-manager"
```

**Rolling back:**
1. Set `TEM_TAG` in `.env` to an earlier commit SHA. Each image is also tagged with the commit it was built from.
2. Run `docker compose up -d`.

## Restore a backup

This replaces everything in the expense database:

```bash
cd /home/ubuntu/team-expense-manager/deploy/huettun-server
docker compose stop api web
docker compose exec -T db sh -c 'pg_restore -U postgres -d "$POSTGRES_DB" --clean --if-exists --no-owner --role="$APP_DB_USER"' \
  < /home/ubuntu/team-expense-manager-data/backups/expenses-YYYYMMDD-HHMMSS.dump
docker compose start api web
```

The S3 copies are in `s3://huettun-backup/team-expense-manager/db/`, with the receipts under `uploads/`. The receipts themselves are in `s3://huettun-expenses-receipts/entries/`. A receipt deleted or replaced there in the last 30 days can be brought back from its older version (S3 console > the bucket > Show versions).

## Remove it completely

This leaves the other apps untouched:

```bash
cd /home/ubuntu/team-expense-manager/deploy/huettun-server && docker compose down
cp /etc/caddy/Caddyfile.before-expenses /etc/caddy/Caddyfile && caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile && systemctl reload caddy
systemctl disable --now tem-backup.timer && rm /etc/systemd/system/tem-backup.{service,timer}
rm -rf /home/ubuntu/team-expense-manager    # and team-expense-manager-data once you no longer need the data
```

The receipts bucket, `huettun-expenses-receipts`, is separate. Delete it in the S3 console (Empty, then Delete) once you no longer need the receipts.

Only restore `Caddyfile.before-expenses` if no other change was made to the Caddyfile since. Otherwise delete just the `expenses.huettun.com { … }` block.
