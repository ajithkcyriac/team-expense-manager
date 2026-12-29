# Deploying to LunreServer (expenses.huettun.com)

The expense app runs on **LunreServer** (EC2 `i-0e2050643bb58845a`, ap-south-1, t4g.medium, IP `3.109.65.182`) next to Lunre, without changing how Lunre runs.

```
internet ──443──▶ Lunre's Caddy ──┬── app/admin/api.lunre.co ──▶ Lunre (lunre_default network)
                                  └── expenses.huettun.com ──▶ tem-web:3000 (lunre_edge network)
                                                                  │
                                         team-expense-manager: web ──▶ api ──▶ db (own networks)
```

**How it stays clear of Lunre:**
- **Routing.** Lunre's Caddy already owns ports 80/443, so it routes one more domain. It reaches only the expense app's web container, over a network the two share and nothing else uses.
- **No builds on the server.** Images are built by GitHub Actions (`.github/workflows/images.yml`, ARM64) after CI passes on `main`. The server only pulls them.
- **Capped memory.** Database 256 MB, API 320 MB, web 320 MB. Normal use is about 450 MB, against the roughly 1.1 GB plus 2 GB swap that Lunre leaves free.
- **Data on `/data/tem`.** The `/data` volume is kept if the CDK stack replaces the instance. Lunre's own data stays in `/data/postgres` and `/data/caddy`.
- **Email through SES with the server's IAM role**, which may send from any SES identity in ap-south-1. No AWS keys are stored.

> Lunre's deploy re-syncs `/opt/lunre/release` from its S3 ops bucket with `--delete`, so hand edits to its Caddyfile or compose file are lost at the next Lunre release. Step 1 makes the change in Lunre's deploy source instead.

## 1. Lunre: route the domain and share a network (once)

Make these two changes in the source that produces Lunre's `deploy/` files (Caddyfile and compose.json), then release Lunre the usual way.

**Caddyfile:** add a block for the expense app.

```
expenses.huettun.com {
	encode zstd gzip
	reverse_proxy tem-web:3000
}
```

**compose.json:** give Caddy one more network, which Lunre creates.

```json
"services": {
  "caddy": {
    "networks": ["default", "edge"]
  }
},
"networks": {
  "edge": { "name": "lunre_edge" }
}
```

Merge these into the existing objects and keep everything else. Once a service lists `networks`, it must list `default` too.

**Expect a short Caddy restart.** Caddy's settings change, so Lunre's `up -d` recreates the Caddy container. Lunre's sites drop for a second or two while it restarts, so release at a quiet time. The new container also picks up the new Caddyfile.

**Why this is safe for Lunre:**
- Lunre owns the network, and its deploy only runs `up`, never `down`, so the expense app can't block a Lunre release.
- If the expense app is stopped, only `expenses.huettun.com` shows a 502.
- If the DNS record isn't in place yet, Caddy keeps retrying that one certificate in the background, and Lunre's sites are unaffected.

## 2. SES and DNS (once)

**1. Create the SES identity.** In AWS CloudShell (ap-south-1):

```bash
aws sesv2 create-email-identity --region ap-south-1 --email-identity expenses.huettun.com \
  --query 'DkimAttributes.Tokens' --output text
aws sesv2 put-email-identity-mail-from-attributes --region ap-south-1 --email-identity expenses.huettun.com \
  --mail-from-domain bounce.expenses.huettun.com --behavior-on-mx-failure USE_DEFAULT_VALUE
```

**2. Add the records at the huettun.com registrar.** Each `<token>` is one of the three values the first command prints.

| Type | Name (host) | Value |
|---|---|---|
| A | `expenses` | `3.109.65.182` |
| CNAME | `<token1>._domainkey.expenses` | `<token1>.dkim.amazonses.com` |
| CNAME | `<token2>._domainkey.expenses` | `<token2>.dkim.amazonses.com` |
| CNAME | `<token3>._domainkey.expenses` | `<token3>.dkim.amazonses.com` |
| MX | `bounce.expenses` | `10 feedback-smtp.ap-south-1.amazonses.com` |
| TXT | `bounce.expenses` | `v=spf1 include:amazonses.com ~all` |

Some registrars want the full name (`expenses.huettun.com`), others just the part before `huettun.com`.

**3. Check verification.** It shows `SUCCESS` once DNS has spread, usually within an hour:

```bash
aws sesv2 get-email-identity --region ap-south-1 --email-identity expenses.huettun.com \
  --query '[VerifiedForSendingStatus, DkimAttributes.Status, MailFromAttributes.MailFromDomainStatus]'
```

The account is already out of the SES sandbox, so emails reach any address.

## 3. First install on the server

Open a shell with **EC2 > Instances > LunreServer > Connect > Session Manager** (there is no SSH key). The commands use `sudo` because Session Manager signs in as `ssm-user`.

```bash
# Code (for the compose file, database setup script and backup job)
sudo dnf install -y git
sudo git clone https://github.com/ajithkcyriac/team-expense-manager.git /srv/team-expense-manager
cd /srv/team-expense-manager/deploy/lunre-server

# Settings: generate the secrets, then fill in ADMIN_EMAIL, ADMIN_PASSWORD (12+ characters) and COMPANY_NAME
sudo install -m 600 .env.example .env
sudo sed -i -e "s/^POSTGRES_PASSWORD=$/POSTGRES_PASSWORD=$(openssl rand -hex 24)/" \
  -e "s/^POSTGRES_SUPERUSER_PASSWORD=$/POSTGRES_SUPERUSER_PASSWORD=$(openssl rand -hex 24)/" \
  -e "s/^JWT_SECRET=$/JWT_SECRET=$(openssl rand -hex 32)/" .env
sudo vi .env

# Images (skip the login if the two packages are public; see "Image access" below)
echo '<github token with read:packages>' | sudo docker login ghcr.io -u ajithkcyriac --password-stdin
sudo docker compose pull

# Data folders on /data. Receipts must be writable by the image's "app" user.
sudo install -d -m 700 /data/tem /data/tem/backups
sudo install -d /data/tem/postgres
api_image=$(sudo docker compose config --images | grep -- '-api:')
owner=$(sudo docker run --rm --entrypoint sh "$api_image" -c 'echo "$(id -u app):$(id -g app)"')
sudo install -d -m 750 -o "${owner%:*}" -g "${owner#*:}" /data/tem/uploads

# Start (the API applies database migrations on start), then create the first admin
sudo docker compose up -d
sudo docker compose run --rm api node apps/api/dist/seed.js
sudo docker compose ps

# Nightly backup at 02:30 IST
sudo cp tem-backup.service tem-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now tem-backup.timer
sudo systemctl start tem-backup.service && sudo journalctl -u tem-backup.service -n 5 --no-pager
```

**Check it:**
- `sudo docker stats --no-stream`: the three `team-expense-manager-*` containers sit well under their limits, and Lunre's are unchanged.
- Open https://expenses.huettun.com. The first visit can take a few seconds while Caddy gets the certificate.
- Sign in as the admin, then use **Forgot password** on another account to check that SES delivers.
- Delete `ADMIN_PASSWORD` from `.env` after the first sign-in.

**Image access:** GitHub creates the `team-expense-manager-api` and `-web` packages as private.
- **Easiest:** the package owner makes both public: github.com/ajithkcyriac?tab=packages, open each package, then Package settings > Change visibility.
- **Otherwise:** keep the `docker login` step, with a classic token that has only `read:packages`.

## Updating

Every merge to `main` that passes CI publishes new `:main` images.

```bash
cd /srv/team-expense-manager && sudo git pull --ff-only
cd deploy/lunre-server && sudo docker compose pull && sudo docker compose up -d
```

**Rolling back:**
1. Set `TEM_TAG` in `.env` to an earlier commit SHA. Each image is also tagged with the commit it was built from.
2. Run `sudo docker compose up -d`.

## Backups

- **What runs:** `tem-backup.timer` writes `/data/tem/backups/expenses-<UTC time>.dump` every night and keeps 14 days.
- **Where they are:** on the same disk as the data. That protects against mistakes, not against losing the volume.
- **Off-server copies:** set `TEM_BACKUP_S3_URI` to a bucket the server's role can write to. The dump and the receipts are then copied there too. Lunre's buckets aren't meant for this, so it needs a bucket of its own.

**Restore a backup** (this replaces everything in the database):

```bash
cd /srv/team-expense-manager/deploy/lunre-server
sudo docker compose stop api web
sudo docker compose exec -T db sh -c 'pg_restore -U postgres -d "$POSTGRES_DB" --clean --if-exists --no-owner --role="$APP_DB_USER"' < /data/tem/backups/expenses-YYYYMMDD-HHMMSS.dump
sudo docker compose start api web
```

## If the instance is replaced

`/data` (database, receipts, backups) survives, but `/srv` and the Docker images don't. Repeat the first-install steps, skipping the `.env` secrets if you saved `.env` elsewhere. Existing data is picked up as it is.

If `.env` is lost, the database passwords in it are lost too. Keep a copy of `.env` somewhere safe, such as a password manager.

## Before Lunre's change is released (temporary)

To try the app before step 1 is out, connect Caddy by hand. This lasts only until the next Lunre release.

1. Create a temporary network and connect Lunre's Caddy to it. Use a different name from `lunre_edge`, so Lunre's release can create its own later:
   ```bash
   sudo docker network create tem_edge
   sudo docker network connect tem_edge lunre-caddy-1
   ```
2. Set `TEM_EDGE_NETWORK=tem_edge` in `.env`, then run `sudo docker compose up -d`.
3. Append the step 1 Caddyfile block and reload Caddy:
   ```bash
   printf '\nexpenses.huettun.com {\n\tencode zstd gzip\n\treverse_proxy tem-web:3000\n}\n' | sudo tee -a /opt/lunre/release/Caddyfile >/dev/null
   sudo docker exec lunre-caddy-1 caddy reload --config /etc/caddy/Caddyfile
   ```
   Use `tee -a`, not an editor. The file is mounted into the container on its own, and an editor that saves a new copy leaves Caddy still reading the old one.

**Undo, once Lunre's release with step 1 is out:**
1. Set `TEM_EDGE_NETWORK=lunre_edge`, then run `sudo docker compose up -d`.
2. Run:
   ```bash
   sudo docker network disconnect tem_edge lunre-caddy-1
   sudo docker network rm tem_edge
   ```
