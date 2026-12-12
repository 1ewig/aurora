/**
 * Aurora — src/app/api/admin/orders/route.ts
 *
 * GET /api/admin/orders — returns all orders for the admin panel.
 * Admin-only. Includes full order details with shipping info.
 *
 * The query itself lives in `@/utils/admin-queries.server` so the admin
 * orders page can render the first page on the server with the same code.
 */

import { NextResponse } from "next/server";
import { requireAdmin } from "@/utils/admin";
import { getAdminOrders } from "@/utils/admin-queries.server";
import { parseAdminOrdersParams } from "@/utils/admin-params";
import { rethrowIfDynamicServerError } from "@/utils/errors";

export async function GET(request: Request) {
  try {
    const { error } = await requireAdmin();
    if (error) return error;

    const { searchParams } = new URL(request.url);
    const data = await getAdminOrders(parseAdminOrdersParams(searchParams));

    return NextResponse.json(data);
  } catch (err: unknown) {
    rethrowIfDynamicServerError(err);
    console.error("Failed to list orders:", err);
    return NextResponse.json(
      { error: "Failed to list orders" },
      { status: 500 },
    );
  }
}
