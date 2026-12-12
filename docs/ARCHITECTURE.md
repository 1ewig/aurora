# Aurora — Architecture

> The single architecture reference for this repository. It explains what the system is, how the pieces fit together, where the invariants live, and which conventions are not negotiable. Line-level detail belongs in the code.

---

## 1. What Aurora is

Aurora is a quiet-luxury clothing storefront — "singular pieces for the considered wardrobe". A single Next.js application serves three surfaces: the public storefront (home, products, story, checkout), the customer account area (profile and order history), and a role-gated admin console (dashboard, orders, users, inventory and activity).

Two decisions shape almost everything else. Checkout is open to guests, so `orders.user_id` is nullable and accounts remain optional; signing up only buys order history and profile management. And payment runs through a Lemon Squeezy overlay: the server creates the checkout session with prices it computes itself, and a signed webhook creates the order once the customer has paid.

The catalog is authored as static definitions in `src/data/` and seeded into PostgreSQL. Those files are seed input only — every runtime read goes to the database.

---

## 2. Stack

| Concern        | Choice                              | Notes                                                                                                 |
| :------------- | :---------------------------------- | :---------------------------------------------------------------------------------------------------- |
| Framework      | Next.js 16.4.6 (App Router)         | Server Components, route handlers, `'use cache'` with `cacheComponents` and `partialPrefetching`.      |
| UI runtime     | React 19.2                          | Server rendering by default; async `params` and `searchParams`; Suspense for streaming.               |
| Language       | TypeScript 7 on Bun                 | Strict, `noUnusedLocals`, `noUnusedParameters`; `@/*` maps to `src/`. Bun is the only tool runner.     |
| Database       | PostgreSQL 18 on Neon               | Raw `pg` pool, no ORM. The app uses the pooled connection string; scripts use the unpooled one.       |
| Object storage | Neon object storage (S3 API)        | One public-read bucket; the app writes to it only through the admin upload route.                     |
| Authentication | Better Auth 1.6                     | Email and password, own `better_auth` schema, session cookies.                                        |
| Payments       | Lemon Squeezy                       | Overlay checkout plus a signed `order_created` webhook.                                               |
| Server state   | TanStack React Query 5              | Five-minute stale time by default; admin lists use 30 seconds and keep previous rows while refetching. |
| Client state   | Zustand 5                           | Cart persisted to `localStorage`; auth state held in a React context store.                           |
| Styling        | Tailwind CSS 4 and Framer Motion 12 | Design tokens declared with `@theme`; motion for entrances and drawers.                                |
| Email          | Nodemailer with Brevo SMTP          | Verification, password reset and order mail. Silently skipped when unconfigured in development.        |
| Fonts          | Inter and Playfair Display          | Loaded through `next/font`, exposed as CSS variables.                                                  |
| Testing        | Vitest 4 and Oxlint                 | Tests run against mocked database access, so no live database is needed.                              |

`next.config.ts` also sets the security headers for every route. The content security policy and the image optimizer allowlist are both derived from the storage base URL, so pointing the app at a different Neon project is an environment change rather than a code change.

---

## 3. How the code is laid out

```
src/
  app/           routes: (store), (auth), (user), (admin), api, proxy.ts
  components/    feature folders plus ui/; XxxClient.tsx orchestrators live here
  hooks/         feature hooks and queries/ for React Query definitions
  stores/        Zustand stores for cart, auth, admin and product form state
  utils/         database, storage, pricing, rate limiting, validation, admin queries
  lib/           Better Auth, Lemon Squeezy, email and its templates
  data/          static catalog and editorial seed definitions
scripts/         Neon bootstrap, schema, seeding, catalog sync, user management
docs/            this guide, coding standards, backend setup, performance notes
```

Data flows in one direction. A server page resolves its route and query parameters, may read the database, and renders a client orchestrator. The orchestrator owns layout and interaction state, and reaches business logic through hooks and stores. Below that sit presentational components that receive everything as props and import neither hooks nor stores, even when they carry `"use client"`.

`utils/` holds helpers that both layers can use, plus the modules that must never reach the browser: `db.ts`, `admin.ts`, `admin-queries.server.ts` and `storage.server.ts`. The last three are marked `server-only` so an accidental client import fails the build instead of leaking a connection string. `lib/` holds the third-party integrations.

---

## 4. Routing and access control

Four route groups keep the access rules legible.

| Group      | Pages                                                    | Who gets in           | How it is enforced                     |
| :--------- | :------------------------------------------------------- | :-------------------- | :------------------------------------- |
| `(store)`  | `/`, `/products/*`, `/story`, `/checkout/*`              | Everyone              | Nothing to enforce                     |
| `(auth)`   | `/login`, `/register`, `/verify`, `/reset-password`      | Guests                | Redirects away once signed in          |
| `(user)`   | `/profile`, `/profile/orders`                            | Signed-in customers   | Edge proxy plus the layout             |
| `(admin)`  | `/admin/dashboard`, `/orders`, `/users`, `/inventory`, `/activity` | Administrators | Edge proxy, layout and API checks |

Next.js 16 renamed middleware to `proxy`, so `src/proxy.ts` is the active edge layer. It matches `/profile/*` and `/admin*`, short-circuits to the login page when the session cookie is absent, checks the role through `/api/auth/role` for admin routes, and confirms the session through `/api/auth/get-session` for profile routes. The profile and admin layouts then repeat the check on the server, and every admin route handler repeats it a third time. That repetition is deliberate: the proxy is the first gate, not the only one.

Every route handler sits under `src/app/api/`. Public reads are `/api/products`, `/api/products/[slug]`, `/api/categories`, `/api/editorial` and `/api/landing`, all cached on the server. Checkout and newsletter signup are the public mutations, both rate limited. `/api/orders` serves signed-in order history and answers a guest lookup by Lemon Squeezy order id. `/api/auth/*` is Better Auth, with `/api/auth/role` as a small helper for the proxy and the admin UI. Everything under `/api/admin/` requires an administrator and logs mutations to the audit table. The webhook lives at `/api/webhooks/lemonsqueezy`.

The admin list pages do not wait on the browser. Each one resolves its filters inside a Suspense boundary, loads the first page through `@/utils/admin-queries.server`, and passes it to the client as `initialData`. The same query functions back the corresponding `/api/admin/*` route, and `@/utils/admin-params` parses filters identically on both sides, so the hydrated data and the API response cannot drift apart.

---

## 5. Data model

`scripts/create-tables.sql` is the master definition and is safe to run repeatedly. There are no row-level security policies: the application owns every table and reaches Postgres from the server with a single role.

The catalog lives in `categories` and `products`, with `product_images`, `product_sizes`, `product_details` and `product_keywords` hanging off each product by ID. Product updates rewrite those child rows in the same transaction and refresh the row's `updated_at` through a trigger.

Orders live in `orders`. Line items are stored as a JSONB snapshot rather than a normalised table, which keeps historical prices and names intact after a catalog change. `shipping_address` is JSONB for the same reason. `processed_webhooks` records every Lemon Squeezy event id so retries are harmless, and `product_reservations` holds the temporary stock holds described below.

Site content lives in `lookbook_slides`, `editorial_content` and `materials`, with `newsletter_subscriptions` alongside them. Operational tables are `rate_limits` (a per-IP sliding window) and `audit_logs`, which records the actor, the action, the target and a before/after diff for every admin mutation.

Authentication data lives in the `better_auth` schema, managed by Better Auth itself. The `user` table is created by the schema script because it carries an Aurora-specific `role` column and a Lemon Squeezy customer id; sessions, accounts, verification tokens and Better Auth's own rate-limit counters are created and maintained by Better Auth.

---

## 6. Checkout, concurrency and stock

Stock integrity is the part of the system that needs the most care.

When the browser asks for a checkout session, it sends a cart of product ids, quantities and sizes. The server ignores any price the client claims and re-reads every price and stock row from `products` and `product_sizes`. Pricing is then calculated server-side: shipping is $25, waived above a $500 subtotal, and tax is 8%. Prices are stored with cents and displayed without them, which is why `formatCurrency` rounds for the interface.

Stock is verified and held, not spent. The reservation transaction locks the relevant `product_sizes` rows with `SELECT ... FOR UPDATE` in a deterministic order (`product_id`, then `size`) so concurrent carts cannot deadlock, writes a 35-minute hold into `product_reservations`, and commits. A Lemon Squeezy checkout is created only after that succeeds, and the customer pays in the overlay.

The webhook is the only place stock is decremented. `POST /api/webhooks/lemonsqueezy` reads the raw body, verifies the HMAC-SHA256 signature with a timing-safe comparison, ignores everything except `order_created`, and records the event id in `processed_webhooks` inside the same transaction that debits stock, deletes the reservations and inserts the order. The order number (`AUR-XXXXXXXX`) is generated there, and `orders.ls_order_id` has its own unique index as a second line of defence. A repeated delivery hits the ledger and returns 200 without touching stock.

Orders have five states — `pending`, `confirmed`, `shipped`, `delivered` and `cancelled` — checked by a database constraint. The console lets an administrator set any of them, and every change is written to the audit log with the previous value, so the intent of the sequence is visible even though the database does not forbid a step backwards.

Housekeeping happens after the response. A small share of checkout requests (about one in twenty) triggers `@/utils/cleanup`, which deletes expired reservations and rate-limit rows older than an hour through `after()`. Nothing waits on it and correctness never depends on it, which is why there is no scheduled database job: on Neon, `pg_cron` only runs while the compute is awake.

After payment, `/checkout/success` polls `/api/orders?lsOrderId=…` up to ten times at 1.5-second intervals to pick up the order the webhook wrote, and only then clears the cart.

---

## 7. Authentication and sessions

Better Auth owns authentication end to end, configured in `src/lib/auth.ts` with its own pool whose connections set `search_path` to `better_auth`. There is no external identity provider and no client-side database access.

Accounts use email and password with verification required, passwords between 8 and 128 characters, and a one-hour lifetime on both verification and reset tokens. Sessions last seven days, extend by one day when used, and are cached in a five-minute cookie (`better-auth.session_token`, secure in production). CSRF protection is on, and session reads are deliberately exempt from rate limiting because the interface checks sessions often.

Rate limiting exists in two places, for different reasons. Better Auth limits its own endpoints in the database: five sign-in attempts and five sign-ups per minute, three password-reset requests, and the same for verification mail. The application's `rate_limits` table covers newsletter signup (three per minute) and checkout session creation (ten per minute), keyed by a client IP taken from the trusted edge headers first.

Roles are a level on `better_auth."user".role`: `user` is 0 and `admin` is 10. `requireAdmin()` and `requireRole()` in `@/utils/admin` are the helpers used by route handlers, and `ADMIN_EMAILS` exists only as an environment-level fallback. The root layout hydrates the session through `getServerAuthUser()`, memoised per request with `React.cache()`, so the header and the profile page share one lookup.

---

## 8. Caching, data loading and rendering

The public read routes are cached with `'use cache'`, `cacheLife` and `cacheTag`: landing for a minute, products and categories for five minutes, editorial for ten, and the sitemap for an hour. Admin catalog mutations call `revalidateTag` with `{ expire: 0 }` for `products` and `landing`, so a change made in the console is visible immediately rather than on the next revalidation.

Because `cacheComponents` is enabled, anything that reads uncached data or URL state has to sit inside a Suspense boundary. That is why the root layout wraps session hydration and why the admin pages wrap their first-page query. The two dynamic product routes (`/products/[slug]` and `/products/category/[category]`) go the other way and declare `instant = false`, which lets them block on their dynamic params rather than prerender a shell.

Analytics are rendered by `AnalyticsBoundary` from the framework-agnostic `@vercel/analytics/react` build. The Next.js entry point derives the route name with `useParams`, `useSearchParams` and `usePathname`; on the two dynamic product routes those values are unknown at build time, the hooks suspend during prerender, and Next.js reports URL data read outside Suspense. No boundary suppresses that, because the suspension happens in Next's own prerender pass. The React build reads no router state and tracks pageviews from the URL, at the cost of grouping them by path rather than by route template.

---

## 9. Backend setup and deployment

The backend scripts run in a fixed order, and each one is safe to repeat:

- `bun run db:bootstrap` creates the Neon project, bucket and storage credential, verifies a round-trip, and writes the connection strings and `AWS_*` values into `.env.local`.
- `bun run db:setup` applies `scripts/create-tables.sql`, including the `better_auth` schema.
- `bun run db:seed` uploads product media and seeds the catalog.
- `bun run db:catalog` is the interactive path for adding or removing products later.
- `bun run db:wipe` drops everything, with `--storage` to empty the bucket as well.

Environment variables fall into five groups, with `NEXT_PUBLIC_APP_URL` alongside them for absolute links: database (`DATABASE_URL`, `DATABASE_URL_UNPOOLED`, plus the Neon project and branch ids used by scripts), storage (`AWS_ENDPOINT_URL_S3`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`, `STORAGE_BUCKET`, `NEXT_PUBLIC_STORAGE_BASE_URL`), auth (`BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `NEXT_PUBLIC_BETTER_AUTH_URL`, `ADMIN_EMAILS`), email (the six `BREVO_*` values) and payments (`LEMON_SQUEEZY_API_KEY`, `LEMON_SQUEEZY_STORE_ID`, `LEMON_SQUEEZY_WEBHOOK_SECRET`, `NEXT_PUBLIC_LS_ORDER_VARIANT_ID`). How to obtain each value is covered in `BACKEND_DEPLOYMENT.md`.

Production runs on Vercel, building `next build` with Bun from the `main` branch, with the same variables set for the Production and Preview environments. Development, preview and production currently share one Neon branch and one bucket, which keeps the project simple while it is still being built: a local seed or a wipe against `db:wipe` affects the live site too, and a test upload becomes publicly visible. Splitting that is a matter of creating a second Neon branch and swapping the database and storage variables.

---

## 10. Working in this repository

The commands are `bun run dev`, `bun run build`, `bun run lint`, `bun run typecheck`, `bun run test` and `bun run test:coverage`. Before anything ships, run them in this order: lint, typecheck, test, build. `bun run typecheck` is `bun check`, the TypeScript 7 native checker with the same rules as the build, and `next build` type-checks with the project-local compiler. CI runs lint, typecheck and tests on every push.

A few conventions carry real weight and are not worth re-litigating:

Use Bun for everything. There are no server actions; mutations are route handlers under `src/app/api/`. There is no ORM; all SQL is hand-written and parameterised with `$1, $2`. Related rows come back through `json_agg` subqueries rather than follow-up queries. Database columns are snake_case and become camelCase at the handler boundary, which is what the client sees.

Server modules stay server-side: `db.ts`, `admin.ts`, `admin-queries.server.ts` and `storage.server.ts` are `server-only`, and the browser reaches data only through route handlers. Route handler catch blocks call `rethrowIfDynamicServerError` before responding, otherwise Next's prerender signals get swallowed. The pool keeps a one-second idle timeout so `next build` can exit cleanly. Every admin mutation writes to `audit_logs`. The webhook reads the raw body before parsing JSON, and `revalidateTag` always passes `{ expire: 0 }`.

Tests mock `@/utils/db` and `@/utils/admin`, so they need no database, and `vitest.config.ts` points `server-only` at its no-op build because Vitest does not set the `react-server` condition. Coverage uses Istanbul; the v8 provider does not work under Bun.

Schema changes go through `scripts/create-tables.sql`, not ad-hoc migrations. Code style, component-level rules and motion conventions live in `CODING_STANDARDS.md`, and the reasoning behind the performance choices lives in `performance-analysis.md`.
