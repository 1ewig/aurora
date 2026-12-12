/**
 * Aurora — src/app/(admin)/admin/inventory/page.tsx
 *
 * Admin inventory page. The server render resolves the URL filters and loads
 * the first page of products, so the table paints with real rows instead of a
 * skeleton. InventoryClient keeps the same data in React Query for filtering,
 * pagination and product edits (image uploads go to the media bucket through
 * POST /api/admin/media).
 *
 * The `searchParams` read happens inside <Suspense>, which keeps the route
 * shell instant to navigate to.
 */

import { Suspense } from "react";
import type { Metadata } from "next";
import { InventoryClient } from "@/components/admin/inventory/InventoryClient";
import { InventorySkeleton } from "@/components/admin/inventory/InventorySkeleton";
import { getAdminProducts } from "@/utils/admin-queries.server";
import {
  parseAdminProductsParams,
  toSearchParams,
  type SearchParamsInput,
} from "@/utils/admin-params";
import type { AdminPaginatedProductsResponse } from "@/hooks/queries";

/** Metadata for the admin inventory page. */
export const metadata: Metadata = {
  title: "Inventory | Admin | Aurora",
  description: "Manage the product inventory.",
  robots: {
    index: false,
    follow: false,
  },
};

interface AdminInventoryPageProps {
  searchParams: Promise<SearchParamsInput>;
}

/** Admin inventory management page. */
export default function AdminInventoryPage({
  searchParams,
}: AdminInventoryPageProps) {
  return (
    <Suspense fallback={<InventorySkeleton />}>
      <InventoryWithData searchParams={searchParams} />
    </Suspense>
  );
}

async function InventoryWithData({ searchParams }: AdminInventoryPageProps) {
  const params = parseAdminProductsParams(toSearchParams(await searchParams));

  let initialData: AdminPaginatedProductsResponse | undefined;
  try {
    initialData = await getAdminProducts(params);
  } catch (error) {
    // See the orders page for why a failed prefetch falls through.
    console.error("Failed to prefetch admin products:", error);
  }

  return <InventoryClient initialData={initialData} />;
}
