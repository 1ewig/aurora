# AGENTS.md

## Neon backend

Aurora runs on [Neon](https://neon.com): Postgres, plus S3-compatible object storage on the same branch. There is no BaaS layer — the app talks to Postgres with `pg` and to storage with `@aws-sdk/client-s3`.

- **Project:** `sparkling-wildflower-57365109`, branch `br-green-wind-aq6o3rd6`, region `aws-us-east-1`.
- **Provisioning:** `scripts/neon-bootstrap.mts` creates the project, storage credential and bucket from an organization API key, verifies the bucket round-trip, and writes the connection strings and `AWS_*` values into `.env.local`.
- **Credentials:** app code reads `.env.local`; nothing else. Never hardcode or commit keys, and never print `.env.local` values.

Key patterns:

- `DATABASE_URL` is the pooled string the app uses; `DATABASE_URL_UNPOOLED` is for `scripts/*` that need a direct connection.
- One public-read bucket, `aurora-media`. Keys mirror `public/images`: `/images/products/x.webp` is key `products/x.webp`, served from `NEXT_PUBLIC_STORAGE_BASE_URL/aurora-media/products/x.webp`.
- Uploads go through `POST /api/admin/media`; key mapping lives in `@/utils/storage-url`, S3 calls in `@/utils/storage.server`.
- There is no RLS. The server connects with one owning role, so every authorization check is an application-level check (`requireAdmin`).

## Runtime & Commands

- **Use `bun`**, not npm/pnpm
- `bun run dev` — dev server
- `bun run typecheck` — `bun check`, the TypeScript 7 native type checker; the same rules `next build` applies
- `bun run build` — builds + typechecks (via the project-local `tsc`)
- `bun run lint` — Oxlint
- `bun run test` — Vitest (single run), tests in `__tests__/`
- `bun run test -- __tests__/api/categories.test.ts` — single test file
- `bun run test:watch` — Vitest watch mode
- `bun run test:coverage` — istanbul coverage report (v8 provider is unsupported under Bun; `coverage/` output is gitignored)
- `bun run db:bootstrap` — provision Neon and write `.env.local`
- `bun run db:setup` — Better Auth schema + `scripts/create-tables.sql`
- `bun run db:seed` — upload media and seed the catalog
- `bun run db:catalog` — interactive catalog sync/add/delete
- `bun run db:wipe` — drop everything (`--yes`, optional `--storage`)

## Architecture

- **`docs/ARCHITECTURE.md` is the single architecture reference** — read it before modifying anything: the product surfaces, stack, code layout, routing and access control, data model, checkout flow, auth, caching, and the conventions in §10. Keep it in sync when architecture, routes, or schema change.
- **4-layer unidirectional**: Page (server) → `XxxClient.tsx` (client bridge) → Hooks/Stores → Presentational (pure props, zero store/hook imports)
- **`@/` alias** → `src/`
- **No ORM**: raw `pg` Pool via `@/utils/db`, parameterized `$1, $2`
- **Auth**: Better Auth handles auth (email/password); there is no external auth provider
- **Guest checkout is default**: `orders.user_id` is nullable

## Middleware Caveat

`src/proxy.ts` is the **active** Next.js 16 edge proxy. In v16 the `middleware` convention was renamed to `proxy` — `proxy.ts` exporting `proxy` is the correct, active form. It gates `/profile/*` and `/admin*` (session-cookie fast path → login redirect; admin role check via `/api/auth/role`; profile session check via `/api/auth/get-session`). Keep it in sync with Better Auth config.

## Backend & Storage

- Used for: Postgres (via `pg`) and object storage (one `aurora-media` bucket, five key prefixes: `products/`, `lookbook/`, `editorial/`, `materials/`, `categories/`).
- Reads use public URLs. Writes happen only on the server: `POST /api/admin/media` for uploads, `deleteObject()` for orphan cleanup.
- Expired reservations and stale rate-limit rows are pruned by `@/utils/cleanup` during checkout; there are no scheduled database jobs.

## Verification Order

`bun run lint` → `bun run typecheck` → `bun run test` → `bun run build`

GitHub Actions (`.github/workflows/ci.yml`) runs `bun run lint`, `bun run typecheck` and `bun run test` on every PR and push to `main`. `bun run build` completes the full verification order by building the production bundle and typechecking it with the project-local `tsc` (TypeScript 7).

## Testing

- Vitest 4, config in `vitest.config.ts`
- 26 test files across `__tests__/api/` (13), `__tests__/stores/` (2), `__tests__/utils/` (11)
- Tests mock the DB via `vi.mock` (shared helpers in `__tests__/utils/mocks.ts`) — no live database required

## .gitignore

Excludes `.env*.local`, `.neon`, and all AI agent config dirs (`.agent`, `.claude`, `.github/copilot*`, etc.).

