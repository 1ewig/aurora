# Backend Deployment Guide

This guide walks you through standing up the Aurora backend on **Neon** from scratch — Postgres plus S3-compatible object storage on the same branch. There is no data to migrate: the catalog is reseeded from the repository.

---

## Prerequisites

- **Bun 1.0+** installed
- A **Neon account** with access to an organization, and an **organization API key** (Neon Console → Organization → Settings → API keys)
- This project cloned to your machine

---

## Step 1 — Install dependencies

```bash
bun install
```

---

## Step 2 — Provision the project, bucket and credentials

```bash
export NEON_API_KEY="napi_..."
bun run db:bootstrap
```

The script (`scripts/neon-bootstrap.mts`) does the following:

1. Validates the key and looks for an existing project named `aurora`.
2. Creates the project (defaults: `aurora`, `aws-us-east-1`, latest Postgres) and waits for the default branch.
3. Creates a storage credential with `storage:read` and `storage:write`.
4. Creates the `aurora-media` bucket with public read access.
5. Verifies the bucket with a real PutObject → GetObject → anonymous GET → DeleteObject round-trip.
6. Resolves the pooled and direct connection strings.
7. Writes the values into `.env.local`, preserving every other key in the file.

Useful flags: `--dry-run` (validate and report only), `--project-id <id>` (re-attach to an existing project), `--force-new` (allow a duplicate project name), `--no-env` (print masked values instead of writing), `--bucket <name>`, `--region <region>`.

---

## Step 3 — Configure the remaining environment variables

The bootstrap writes the database and storage block. Fill in the rest in `.env.local` (see `.env.example`):

| Variable                          | Where to find it                                                                                             |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `DATABASE_URL`                    | Written by `db:bootstrap` — pooled connection string the app uses                                             |
| `DATABASE_URL_UNPOOLED`           | Written by `db:bootstrap` — direct string used by the scripts                                                |
| `AWS_ENDPOINT_URL_S3`             | Written by `db:bootstrap` — storage endpoint                                                                  |
| `AWS_ACCESS_KEY_ID`               | Written by `db:bootstrap` — storage credential token                                                         |
| `AWS_SECRET_ACCESS_KEY`           | Written by `db:bootstrap` — storage credential secret                                                        |
| `AWS_REGION`                      | Written by `db:bootstrap` (`us-east-1` for `aws-us-east-1`)                                                  |
| `STORAGE_BUCKET`                  | Written by `db:bootstrap` (`aurora-media`)                                                                   |
| `NEXT_PUBLIC_STORAGE_BASE_URL`    | Written by `db:bootstrap` — public base URL of the storage endpoint                                          |
| `NEON_PROJECT_ID`                 | Written by `db:bootstrap` — used to re-attach with `--project-id`                                            |
| `NEON_BRANCH_ID`                  | Written by `db:bootstrap` — the branch the schema and bucket live on                                         |
| `NEON_API_KEY`                    | Neon Console → Organization → Settings → API keys (bootstrap only; the app never reads it)                   |
| `BETTER_AUTH_SECRET`              | Generate: `bun -e "console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'))"` |
| `BETTER_AUTH_URL`                 | `http://localhost:3000` (dev) or production URL                                                              |
| `NEXT_PUBLIC_BETTER_AUTH_URL`     | Same as `BETTER_AUTH_URL`                                                                                    |
| `ADMIN_EMAILS`                    | Comma-separated admin email addresses (environment-level fallback for the DB role)                           |
| `BREVO_SMTP_HOST`                 | `smtp-relay.brevo.com`                                                                                       |
| `BREVO_SMTP_PORT`                 | `587`                                                                                                        |
| `BREVO_SMTP_USER`                 | Your Brevo SMTP login email                                                                                  |
| `BREVO_SMTP_PASS`                 | Your Brevo SMTP API key                                                                                      |
| `BREVO_FROM_EMAIL`                | Sender email address                                                                                         |
| `BREVO_FROM_NAME`                 | `Aurora`                                                                                                     |
| `LEMON_SQUEEZY_API_KEY`           | Lemon Squeezy Dashboard → Settings → API (create key)                                                        |
| `LEMON_SQUEEZY_STORE_ID`          | Lemon Squeezy Dashboard → Settings → Store (numerical ID)                                                    |
| `LEMON_SQUEEZY_WEBHOOK_SECRET`    | Custom random string of your choice (6-40 chars)                                                             |
| `NEXT_PUBLIC_LS_ORDER_VARIANT_ID` | Lemon Squeezy Dashboard → Products → variant ID                                                              |

> Keep `NEON_API_KEY` in `.env.local` only if you want to re-run the bootstrap; the app never reads it.

---

## Step 4 — Create the schema

```bash
bun run db:setup
```

Creates the `better_auth` schema and its tables (`user`, `session`, `account`, `verification`, `rateLimit`), then applies [`scripts/create-tables.sql`](../scripts/create-tables.sql) for the catalog, orders, reservations, rate limits and audit tables. Safe to run repeatedly.

There are no row-level security policies: the app is the only client and reaches the database from the server with one owning role.

---

## Step 5 — Upload media and seed the catalog

```bash
bun run db:seed
```

This:

1. Clears the media prefixes (`products/`, `lookbook/`, `editorial/`, `materials/`, `categories/`) in the bucket.
2. Scans `public/images` recursively and uploads every asset that is missing, with a one-year immutable cache header.
3. Drops and rebuilds the catalog tables from `create-tables.sql` (orders, webhooks and other tables are also dropped unless you pass `--catalog-only`).
4. Seeds categories, products, gallery relations, sizes, detail bullets, keywords, lookbook slides, editorial content and materials.

Use `bun scripts/upload-and-seed.mts --catalog-only` to refresh the catalog without touching orders or webhooks.

---

## Creating the first admin

A fresh database has no users. Sign up through the app, then grant the role:

```bash
bun scripts/manage-user.ts     # option 1: Modify user role
```

Admin routes require `better_auth."user".role = 'admin'` (role level 10) unless the email is listed in `ADMIN_EMAILS`.

---

## Adding more products or updating content later

```bash
bun run db:catalog
```

Interactive menu: full catalog sync, add new products, or delete a product.

- **Tables are never dropped** — orders and users are preserved.
- **Data is upserted** — existing rows are updated, new ones inserted.
- **Missing media is uploaded** — existing objects are reused, so unchanged images are not re-uploaded. Uploads use content-addressed keys, so replacing a local file requires deleting the old object.

---

## Wiping everything

```bash
bun scripts/wipe-db.mts --yes             # drop all tables and the Better Auth schema
bun scripts/wipe-db.mts --yes --storage   # also delete every media object
```

---

## Step 6 — Verify the setup

```bash
bun run dev
```

Open [http://localhost:3000](http://localhost:3000) and check:

- The home page loads with product images
- The **Shop All** page shows products
- A product detail page renders its gallery
- Images load from `NEXT_PUBLIC_STORAGE_BASE_URL` (network tab), not from the app origin
- Uploading an image in `/admin/inventory` returns a `201` from `POST /api/admin/media`

---

## Step 7 — Build for production

```bash
bun run build
```

Set these variables in your deployment platform:

- `DATABASE_URL`, `DATABASE_URL_UNPOOLED`
- `AWS_ENDPOINT_URL_S3`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`
- `STORAGE_BUCKET`, `NEXT_PUBLIC_STORAGE_BASE_URL`
- `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `NEXT_PUBLIC_BETTER_AUTH_URL`
- `ADMIN_EMAILS`
- `BREVO_SMTP_HOST`, `BREVO_SMTP_PORT`, `BREVO_SMTP_USER`, `BREVO_SMTP_PASS`, `BREVO_FROM_EMAIL`, `BREVO_FROM_NAME`
- `LEMON_SQUEEZY_API_KEY`, `LEMON_SQUEEZY_STORE_ID`, `LEMON_SQUEEZY_WEBHOOK_SECRET`, `NEXT_PUBLIC_LS_ORDER_VARIANT_ID`

`NEXT_PUBLIC_STORAGE_BASE_URL` and `STORAGE_BUCKET` are read when `next.config.ts` is evaluated, so the CSP image allowlist and `images.remotePatterns` follow the configured endpoint automatically.

---

## Step 8 — Configure Lemon Squeezy Webhooks

To capture sandbox payment events and fulfill orders automatically, setup the webhook endpoint:

1. **Expose Local Development Port:** Expose port 3000 using ngrok or similar tunneling tools:
   ```bash
   bunx ngrok http 3000
   ```
2. **Register URL in Dashboard:**
   - Go to your Lemon Squeezy Dashboard → **Settings ➔ Webhooks**.
   - Click **+ Add Webhook**.
   - **Callback URL**:
     - Development: `https://<your-ngrok-subdomain>.ngrok-free.dev/api/webhooks/lemonsqueezy`
     - Production: `https://<your-domain>/api/webhooks/lemonsqueezy`
   - **Signing Secret**: Set the exact same string configured in your `LEMON_SQUEEZY_WEBHOOK_SECRET` variable.
   - **Events**: Check the **`order_created`** event.
   - Click **Save**.

---

## Summary of files involved

| Action                         | File                                              |
| ------------------------------ | ------------------------------------------------- |
| Provisioning (writes .env)     | `scripts/neon-bootstrap.mts`                      |
| Schema                         | `scripts/create-tables.sql`                       |
| Better Auth tables + schema    | `scripts/setup-db.mts`                            |
| Seed media and catalog         | `scripts/upload-and-seed.mts`                     |
| Catalog sync / add / delete    | `scripts/update-catalog.mts`                      |
| Drop everything                | `scripts/wipe-db.mts`                             |
| Create users / change roles    | `scripts/manage-user.ts`                          |

---

## Troubleshooting

| Problem                                       | Likely cause                              | Fix                                                                       |
| --------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------- |
| `NEON_API_KEY is not set`                     | Key missing from shell or `.env.local`    | Export it, or add it to `.env.local`                                      |
| `A project named "aurora" already exists`     | Resources exist but env was not written   | Re-run with `--project-id <id>` to re-attach                              |
| `Object storage is not configured`            | `AWS_*` values missing                    | Run `bun run db:bootstrap`, or copy the storage block into `.env.local`   |
| `relation "better_auth.user" does not exist`  | Schema not created                        | `bun run db:setup`                                                        |
| `relation "products" does not exist`          | Catalog not seeded                        | `bun run db:seed`                                                         |
| Images show as broken                         | Bucket access is private                  | Re-run the bootstrap; it creates the bucket as `public_read` and verifies |
| Upload returns 415                            | File is not WebP, JPEG, PNG or AVIF       | Convert the image; the type is checked from the file signature            |
| Upload returns 413                            | File is larger than 5 MB                  | Downscale before uploading                                                |
| Build fails with type errors                  | Stale install                             | `bun install`                                                             |
