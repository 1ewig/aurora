/**
 * Aurora — src/app/(admin)/admin/dashboard/page.tsx
 *
 * Admin dashboard (server page). Loads metrics, low-stock alerts and recent
 * orders on the server and hands them to DashboardClient, so the stats grid
 * paints with real numbers instead of a skeleton.
 *
 * The database read sits inside <Suspense>, which keeps the route shell
 * instant to navigate to.
 *
 * robots: noindex to prevent search crawling of admin pages.
 */

import { Suspense } from "react";
import type { Metadata } from "next";
import { DashboardClient } from "@/components/admin/dashboard/DashboardClient";
import { DashboardSkeleton } from "@/components/admin/dashboard/DashboardSkeleton";
import { getAdminDashboard } from "@/utils/admin-queries.server";
import type { AdminDashboardResponse } from "@/hooks/queries";

/** Metadata for the admin dashboard page. */
export const metadata: Metadata = {
  title: "Dashboard | Admin | Aurora",
  description: "Aurora administrative panel.",
  robots: {
    index: false,
    follow: false,
  },
};

/** Admin dashboard page. */
export default function AdminDashboardPage() {
  return (
    <Suspense fallback={<DashboardSkeleton />}>
      <DashboardWithData />
    </Suspense>
  );
}

async function DashboardWithData() {
  let initialData: AdminDashboardResponse | undefined;
  try {
    initialData = await getAdminDashboard();
  } catch (error) {
    // See the orders page for why a failed prefetch falls through.
    console.error("Failed to prefetch dashboard metrics:", error);
  }

  return <DashboardClient initialData={initialData} />;
}
