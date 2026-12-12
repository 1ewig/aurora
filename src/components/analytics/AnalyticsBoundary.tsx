/**
 * Aurora — src/components/analytics/AnalyticsBoundary.tsx
 *
 * Vercel Analytics wrapper for the root layout.
 *
 * `@vercel/analytics/next` reads `useParams()`, `useSearchParams()` and
 * `usePathname()` to derive the route name. On a route whose dynamic param is
 * not known at build time (`/products/[slug]`, `/products/category/[category]`)
 * those hooks suspend during the prerender pass, and neither a `<Suspense>`
 * boundary in the server layout nor one inside this client component stops
 * Next.js from reporting it as URL data read in a Client Component outside of
 * `<Suspense>`.
 *
 * So we use the framework-agnostic React build instead. It reads no router
 * state; the injected script auto-tracks pageviews from the browser URL and
 * history changes, which is what the Next.js build ends up doing anyway.
 * The trade-off is that pageviews are grouped by real path rather than by
 * Next.js route template.
 */

"use client";

import { Analytics } from "@vercel/analytics/react";

export function AnalyticsBoundary() {
  return <Analytics />;
}
