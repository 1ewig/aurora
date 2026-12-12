/**
 * Aurora — src/app/(admin)/admin/orders/page.tsx
 *
 * Admin order management page. The server render resolves the URL filters and
 * loads the first page of orders, so the table paints with real rows instead
 * of a skeleton. OrdersClient keeps the same data in React Query for filtering,
 * pagination and status updates.
 *
 * The `searchParams` read happens inside <Suspense>, which keeps the route
 * shell instant to navigate to.
 */

import { Suspense } from "react";
import type { Metadata } from "next";
import { OrdersClient } from "@/components/admin/orders/OrdersClient";
import { OrdersSkeleton } from "@/components/admin/orders/OrdersSkeleton";
import { getAdminOrders } from "@/utils/admin-queries.server";
import {
  parseAdminOrdersParams,
  toSearchParams,
  type SearchParamsInput,
} from "@/utils/admin-params";
import type { PaginatedOrdersResponse } from "@/hooks/queries";

/** Metadata for the admin orders page. */
export const metadata: Metadata = {
  title: "Orders | Admin | Aurora",
  description: "Process and manage customer orders.",
  robots: {
    index: false,
    follow: false,
  },
};

interface AdminOrdersPageProps {
  searchParams: Promise<SearchParamsInput>;
}

/** Admin orders management page. */
export default function AdminOrdersPage({ searchParams }: AdminOrdersPageProps) {
  return (
    <Suspense fallback={<OrdersSkeleton />}>
      <OrdersWithData searchParams={searchParams} />
    </Suspense>
  );
}

async function OrdersWithData({ searchParams }: AdminOrdersPageProps) {
  const params = parseAdminOrdersParams(toSearchParams(await searchParams));

  let initialData: PaginatedOrdersResponse | undefined;
  try {
    initialData = await getAdminOrders(params);
  } catch (error) {
    /*
     * Fall through with no initial data: the client query fetches through
     * /api/admin/orders, which renders the error state inside the page
     * instead of crashing the whole route.
     */
    console.error("Failed to prefetch admin orders:", error);
  }

  return <OrdersClient initialData={initialData} />;
}
