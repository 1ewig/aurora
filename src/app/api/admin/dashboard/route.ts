/**
 * Aurora — src/app/api/admin/dashboard/route.ts
 *
 * GET /api/admin/dashboard — returns aggregate metrics and recent orders.
 * Admin-only. Requires authentication and admin role.
 *
 * The queries live in `@/utils/admin-queries.server` so the dashboard page
 * can render on the server with the same code.
 */

import { NextResponse } from "next/server";
import { requireAdmin } from "@/utils/admin";
import { getAdminDashboard } from "@/utils/admin-queries.server";
import { rethrowIfDynamicServerError } from "@/utils/errors";

export async function GET() {
  try {
    const { error } = await requireAdmin();
    if (error) return error;

    return NextResponse.json(await getAdminDashboard());
  } catch (err: unknown) {
    rethrowIfDynamicServerError(err);
    console.error("Failed to load dashboard metrics:", err);
    return NextResponse.json(
      { error: "Failed to load dashboard metrics" },
      { status: 500 },
    );
  }
}
