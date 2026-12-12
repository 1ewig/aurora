/**
 * Aurora — src/hooks/useAdminDashboard.ts
 *
 * Admin dashboard data hook: aggregates metrics, recent orders, and summary stats.
 */

"use client";

import {
  useAdminDashboardQuery,
  type AdminDashboardResponse,
} from "@/hooks/queries";

export function useAdminDashboard(initialData?: AdminDashboardResponse) {
  const { data, isLoading, error } = useAdminDashboardQuery(initialData);

  return {
    metrics: data?.metrics ?? null,
    recentOrders: data?.recentOrders ?? [],
    loading: isLoading,
    error: error?.message ?? null,
  };
}
