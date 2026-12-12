/**
 * Aurora — src/utils/admin-params.ts
 *
 * Shared parsing for the admin list endpoints.
 *
 * The admin server pages parse the resolved `searchParams` prop, the route
 * handlers parse the request URL, and the admin client components parse
 * `useSearchParams()` — all through the functions below. Because everyone
 * produces the same object shape, the TanStack Query key hydrated on the
 * server always matches the key the client computes, so the first render
 * reuses the server data instead of firing a duplicate request.
 */

/** Rows per page for every admin list. Mirrors the client-side default. */
export const ADMIN_PAGE_LIMIT = 20;

export interface AdminOrdersParams {
  page: number;
  limit: number;
  search: string;
  status?: string;
}

export interface AdminUsersParams {
  page: number;
  limit: number;
  search: string;
  verified?: "verified" | "unverified";
  sortBy: string;
  sortDir: "asc" | "desc";
}

export interface AdminProductsParams {
  page: number;
  limit: number;
  search: string;
  category?: string;
}

export interface AdminAuditParams {
  page: number;
  limit: number;
  search?: string;
  targetType?: string;
  action?: string;
}

/** Shape of the `searchParams` prop Next.js hands to a page. */
export type SearchParamsInput = Record<string, string | string[] | undefined>;

/** Converts a Next.js `searchParams` object into a `URLSearchParams`. */
export function toSearchParams(input: SearchParamsInput): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) {
    if (Array.isArray(value)) {
      for (const entry of value) params.append(key, entry);
    } else if (value !== undefined) {
      params.append(key, value);
    }
  }
  return params;
}

function readPage(params: URLSearchParams): number {
  return Math.max(1, Number(params.get("page")) || 1);
}

function readLimit(params: URLSearchParams): number {
  const limit = Number(params.get("limit"));
  if (!Number.isFinite(limit) || limit < 1) return ADMIN_PAGE_LIMIT;
  return Math.min(100, Math.max(1, Math.floor(limit)));
}

/** Returns the trimmed value, or undefined when absent or "all". */
function readFilter(params: URLSearchParams, key: string): string | undefined {
  const value = params.get(key);
  if (!value || value === "all") return undefined;
  return value;
}

export function parseAdminOrdersParams(
  params: URLSearchParams,
): AdminOrdersParams {
  return {
    page: readPage(params),
    limit: readLimit(params),
    search: params.get("search") || "",
    status: readFilter(params, "status"),
  };
}

export function parseAdminUsersParams(
  params: URLSearchParams,
): AdminUsersParams {
  const verified = params.get("verified");
  return {
    page: readPage(params),
    limit: readLimit(params),
    search: params.get("search") || "",
    verified:
      verified === "verified" || verified === "unverified"
        ? verified
        : undefined,
    sortBy: params.get("sortBy") || "createdAt",
    sortDir: params.get("sortDir") === "asc" ? "asc" : "desc",
  };
}

export function parseAdminProductsParams(
  params: URLSearchParams,
): AdminProductsParams {
  return {
    page: readPage(params),
    limit: readLimit(params),
    search: params.get("search") || "",
    category: readFilter(params, "category"),
  };
}

export function parseAdminAuditParams(
  params: URLSearchParams,
): AdminAuditParams {
  return {
    page: readPage(params),
    limit: readLimit(params),
    search: readFilter(params, "search"),
    targetType: readFilter(params, "targetType"),
    action: readFilter(params, "action"),
  };
}
