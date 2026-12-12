/**
 * Aurora — src/app/(admin)/admin/users/page.tsx
 *
 * Admin user management page. The server render resolves the URL filters and
 * loads the first page of users, so the table paints with real rows instead of
 * a skeleton. UsersClient keeps the same data in React Query for filtering,
 * sorting, email-verification toggles, role assignment and deletion.
 *
 * The `searchParams` read happens inside <Suspense>, which keeps the route
 * shell instant to navigate to.
 *
 * Self-deletion is blocked at the API level (route.ts).
 */

import { Suspense } from "react";
import type { Metadata } from "next";
import { UsersClient } from "@/components/admin/users/UsersClient";
import { UsersSkeleton } from "@/components/admin/users/UsersSkeleton";
import { getAdminUsers } from "@/utils/admin-queries.server";
import {
  parseAdminUsersParams,
  toSearchParams,
  type SearchParamsInput,
} from "@/utils/admin-params";
import type { PaginatedUsersResponse } from "@/hooks/queries";

/** Metadata for the admin users page. */
export const metadata: Metadata = {
  title: "Users | Admin | Aurora",
  description:
    "Manage registered user accounts, sessions, and authentication methods.",
  robots: {
    index: false,
    follow: false,
  },
};

interface AdminUsersPageProps {
  searchParams: Promise<SearchParamsInput>;
}

/** Admin user management page. */
export default function AdminUsersPage({ searchParams }: AdminUsersPageProps) {
  return (
    <Suspense fallback={<UsersSkeleton />}>
      <UsersWithData searchParams={searchParams} />
    </Suspense>
  );
}

async function UsersWithData({ searchParams }: AdminUsersPageProps) {
  const params = parseAdminUsersParams(toSearchParams(await searchParams));

  let initialData: PaginatedUsersResponse | undefined;
  try {
    initialData = await getAdminUsers(params);
  } catch (error) {
    // See the orders page for why a failed prefetch falls through.
    console.error("Failed to prefetch admin users:", error);
  }

  return <UsersClient initialData={initialData} />;
}
