/**
 * Aurora — src/hooks/useOrdersManagement.ts
 *
 * Admin order management hook: list, filter, paginate, and update order status.
 * Wraps TanStack Query mutations with local UI state for tracking in-flight
 * updates. Params are parsed once by the server page and the client from the
 * same URL, which keeps the hydrated query key identical on both sides.
 */

"use client";

import { useState } from "react";
import type { OrderData } from "@/stores/useAdminStore";
import { useAuthStore } from "@/stores/useAuthStore";
import {
  useAdminOrdersQuery,
  useUpdateOrderStatusMutation,
  type PaginatedOrdersResponse,
} from "@/hooks/queries";
import type { AdminOrdersParams } from "@/utils/admin-params";

export function useOrdersManagement(
  params: AdminOrdersParams,
  initialData?: PaginatedOrdersResponse,
) {
  const { data, isLoading, error, refetch } = useAdminOrdersQuery(
    params,
    initialData,
  );
  const updateMutation = useUpdateOrderStatusMutation();
  const isAdmin = useAuthStore((s) => s.user?.isAdmin ?? false);

  const [selectedOrder, setSelectedOrder] = useState<OrderData | null>(null);
  const [updatingOrderId, setUpdatingOrderId] = useState<string | null>(null);

  const updateOrderStatus = async (orderId: string, status: string) => {
    setUpdatingOrderId(orderId);
    try {
      await updateMutation.mutateAsync({ orderId, status });
      if (selectedOrder?.id === orderId) {
        setSelectedOrder((prev) =>
          prev ? { ...prev, status: status as OrderData["status"] } : null,
        );
      }
    } catch (err: any) {
      alert(err.message || "Failed to update order status");
    } finally {
      setUpdatingOrderId(null);
    }
  };

  return {
    orders: data?.orders ?? [],
    total: data?.total ?? 0,
    totalPages: data?.totalPages ?? 0,
    // Only the very first load (no server data) shows the skeleton; background
    // refetches leave the current rows on screen.
    loading: isLoading,
    error: error?.message ?? null,
    selectedOrder,
    setSelectedOrder,
    updateOrderStatus,
    updatingOrderId,
    isAdmin,
    fetchOrders: refetch,
  };
}
