# Team Expense Manager

Internal expense app for a construction company. Each construction site is a **project**; the team records **debits** (expenses) and **credits** (payments received from the client) against it, and sees received, spent and net per project.

Installable on phones and desktops (PWA). Standard package: 1 admin + 4 members.

## Status

| Phase | Scope | State |
|---|---|---|
| 1 | Login, temporary passwords, team & seat limit, categories, projects (create / close / delete with 30-day recycle bin / restore), debit & credit entries, filters, dashboard | **Done** |
| 2 | Receipt photos and payment proof (Amazon S3, Cloudflare R2 or server disk), Excel / PDF reports (individual, team, category-wise; day, month, whole project, date range), forgot-password email (Amazon SES or Resend), offline app shell and install button | **Done** |
| 3 | Oracle Cloud deployment, nightly backups to R2, restore drill | Next |

## Stack

- **apps/web**: Next.js 16 (App Router) + React 19 + Tailwind CSS 4 + TanStack Query. Talks to the API through a same-origin `/api` proxy, so the session cookie stays first-party.
- **apps/api**: Fastify 5 + Drizzle ORM + PostgreSQL. JWT in an httpOnly cookie, bcrypt passwords, rate-limited login.
- **packages/shared**: Zod schemas, money helpers and response types used by both apps.

Money is stored and sent as **integer paise** (`bigint`), never floats.

## Run it locally

Needs Node 26 (the version in `.nvmrc`, which the Docker images and CI also use) and a PostgreSQL 15+ server.

```bash
npm install
cp apps/api/.env.example apps/api/.env        # point DATABASE_URL at your Postgres
createdb expenses_dev

npm run db:seed                               # migrations + admin + default categories
SEED_DEMO=true npm run db:seed -w @tem/api    # optional: 4 demo members, 2 projects, 8 entries

npm run dev:api                               # http://localhost:4000
npm run dev:web                               # http://localhost:3000
```

Sign in with `ADMIN_EMAIL` / `ADMIN_PASSWORD` from `apps/api/.env`; you'll be asked to set your own password. Demo members sign in as `member1@example.com` … `member4@example.com` with `demo-member-1`.

## Tests and checks

```bash
createdb expenses_test
TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5432/expenses_test npm test   # API integration tests (wipes that database)
# Optional: the R2/S3 driver against a local mock (pip install "moto[server]")
moto_server -p 9010 &  S3_TEST_ENDPOINT=http://127.0.0.1:9010 npm test
npm run typecheck
npm run build
```

## Database changes

Edit `apps/api/src/db/schema.ts`, then `npm run db:generate -w @tem/api` and commit the new SQL in `apps/api/drizzle/`. The API applies pending migrations when it starts (`RUN_MIGRATIONS=true`).

## Deploy (Docker Compose)

**expenses.huettun.com** runs on the shared Huettun web server, behind its Caddy, from images that GitHub Actions builds. The setup is in [deploy/huettun-server/README.md](deploy/huettun-server/README.md). The steps below are for a server of its own.

```bash
cp .env.example .env            # fill in POSTGRES_PASSWORD, POSTGRES_SUPERUSER_PASSWORD, JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD
docker compose up -d --build
docker compose run --rm api node apps/api/dist/seed.js    # first run only: admin + categories
```

Only the web app is published, on `127.0.0.1:${WEB_PORT}` (default 8090). Put HTTPS in front with the host's Caddy:

```
expenses.example.com {
    reverse_proxy 127.0.0.1:8090
    # Uploads go to R2 directly; this only caps what reaches the server.
    request_body max_size 12MB
    header -Server
}
```

Caddy replaces any `X-Forwarded-For` a client sends with the real address. The web app passes it on unchanged, and the API believes it only from the web app's private network (`TRUST_PROXY=uniquelocal`), so rate limits can't be dodged by inventing an IP. Behind a different proxy, make sure it does the same. Don't use a hop count: Fastify 5.12 trusts no one for one, which makes every user share one address and one set of limits.

The database container creates the app's own, non-superuser login on its first start (`deploy/db-init`). An install whose data folder was created before this keeps working as before. To switch it to the separate login, back up, run `docker compose down`, move `./data/postgres` aside, start again and restore. For a test install, just delete the folder.

If nobody can sign in to reset a password (usually the only admin, with email not set up), run `docker compose run --rm api node apps/api/dist/reset-password.js <email>` on the server. It prints a one-time temporary password.

See [SECURITY.md](SECURITY.md) for how the app is protected, the audit, and what to do if a password or key leaks.

HTTPS is required for installing the app on phones and for the camera.

### Receipt files: Amazon S3, Cloudflare R2 or the server disk

`STORAGE_DRIVER=local` keeps files in the `uploads` Docker volume; include it in backups. `STORAGE_DRIVER=s3` sends them to a bucket instead: the browser uploads and views files directly through 15-minute signed links, so file bytes never pass through the server.

For Amazon S3, set `S3_BUCKET` and the bucket's region in `S3_REGION`, and leave `S3_ENDPOINT` empty. On EC2, leave the keys empty too: the API uses the instance's IAM role. The bucket needs the CORS policy below. The Huettun server's full setup is in [deploy/huettun-server/README.md](deploy/huettun-server/README.md#receipts-in-s3).

For Cloudflare R2:

1. Create a bucket (e.g. `tem-receipts`); leave public access off.
2. Create an R2 API token with **Object Read & Write** on that bucket only. Put its keys in `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY`, the bucket name in `S3_BUCKET`, and `https://<account id>.r2.cloudflarestorage.com` in `S3_ENDPOINT`.
3. Add a CORS policy to the bucket so phones can upload to it (use your real app address):

```json
[
  {
    "AllowedOrigins": ["https://expenses.example.com"],
    "AllowedMethods": ["PUT", "GET"],
    "AllowedHeaders": ["content-type"],
    "MaxAgeSeconds": 3600
  }
]
```

Files of deleted entries and projects are removed from the bucket when the 30-day recycle bin is purged.

### Forgot-password email (Amazon SES or Resend)

Pick one service. Without one, the login page tells people to ask the admin, who can still reset passwords from Team & access. For local development, `MAIL_LOG=true` prints the email, link included, to the API console instead.

**Amazon SES**
1. In SES, verify the sending domain (Identities > Create identity > Domain, with Easy DKIM). Add the three DKIM CNAME records it shows at your DNS provider.
2. Request production access. Until then, SES only delivers to addresses you have verified one by one.
3. Give the API permission to send. Either attach an IAM role to the EC2 instance, or create an IAM user with keys and put them in `SES_ACCESS_KEY_ID` / `SES_SECRET_ACCESS_KEY`. Either way, allow only `ses:SendEmail` on that identity. With a role, run `aws ec2 modify-instance-metadata-options --instance-id <id> --http-put-response-hop-limit 2` so the container can reach it.
4. Set `SES_REGION`, `MAIL_FROM` (e.g. `Expenses <no-reply@expenses.example.com>`) and `APP_URL`.

**Resend:** verify your sending domain in Resend, then set `RESEND_API_KEY`, `MAIL_FROM` and `APP_URL`.

## Project rules

- Projects: only **active** projects take new or changed entries. Only a **closed** project can be deleted, and the admin must type its name. Deleted projects stay in the recycle bin for 30 days (restorable), then are purged with their entries.
- Entries: the person who recorded an entry, or the admin, can edit or delete it while its project is active. Debits need a category; credits take "Received from" (defaults to the project's client). Dates can't be later than today, India time: entries record money that has already moved, so a post-dated cheque is entered on the day it clears.
- Accounts: the admin adds members up to `SEAT_LIMIT` and gets a one-time temporary password to share. Switching a member off, resetting their password or "Sign out everywhere" ends all their sign-ins.
- Sign-in: five wrong passwords lock that email for 15 minutes. New passwords are 8+ characters and not a common or breached password. Sign-in and Forgot password are limited per email, so one person's mistakes don't block colleagues on the same Wi-Fi. People see and end their signed-in devices on the Account page.
- Files: JPG, PNG, WebP or PDF, up to 10 MB and 5 per entry. Photos are shrunk to 1600 px JPEG on the phone before upload. The same people who can edit an entry can add or remove its files, and only while the project is active.
- Reports: every signed-in person can download any report (they can already see every entry). Excel has a summary, the client payments and every line; PDF stops at 3,000 lines and asks for Excel instead.
- Password reset by email: the answer is the same whether or not the email has an account; links work once, for 30 minutes; at most 3 per person per hour; using one signs out every other session.
- Offline: the service worker keeps the app shell and the pages already opened, never anything from `/api`. With no connection the app says so; entries are not queued offline.
