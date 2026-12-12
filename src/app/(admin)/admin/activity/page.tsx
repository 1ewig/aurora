/**
 * Aurora — src/app/(admin)/admin/activity/page.tsx
 *
 * Admin activity / audit log page. The server render resolves the URL filters
 * and loads the first page of audit entries, so the table paints with real
 * rows instead of a skeleton.
 *
 * The `searchParams` read happens inside <Suspense>, which keeps the route
 * shell instant to navigate to.
 *
 * robots: noindex — admin pages should not appear in search results.
 */

import { Suspense } from "react";
import type { Metadata } from "next";
import { ActivityClient } from "@/components/admin/activity/ActivityClient";
import { ActivitySkeleton } from "@/components/admin/activity/ActivitySkeleton";
import { getAdminAuditLogs } from "@/utils/admin-queries.server";
import {
  parseAdminAuditParams,
  toSearchParams,
  type SearchParamsInput,
} from "@/utils/admin-params";
import type { PaginatedAuditLogsResponse } from "@/hooks/queries/admin";

export const metadata: Metadata = {
  title: "Activity | Admin | Aurora",
  description: "Audit trail of admin actions.",
  robots: { index: false, follow: false },
};

interface AdminActivityPageProps {
  searchParams: Promise<SearchParamsInput>;
}

export default function AdminActivityPage({
  searchParams,
}: AdminActivityPageProps) {
  return (
    <Suspense fallback={<ActivitySkeleton />}>
      <ActivityWithData searchParams={searchParams} />
    </Suspense>
  );
}

async function ActivityWithData({ searchParams }: AdminActivityPageProps) {
  const params = parseAdminAuditParams(toSearchParams(await searchParams));

  let initialData: PaginatedAuditLogsResponse | undefined;
  try {
    initialData = await getAdminAuditLogs(params);
  } catch (error) {
    // See the orders page for why a failed prefetch falls through.
    console.error("Failed to prefetch admin audit logs:", error);
  }

  return <ActivityClient initialData={initialData} />;
}
