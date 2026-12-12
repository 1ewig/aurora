/**
 * Aurora — src/app/api/admin/audit/route.ts
 *
 * GET /api/admin/audit — returns paginated audit log entries.
 * Admin-only. Supports page/limit pagination plus targetType, action and
 * free-text filters.
 *
 * The query itself lives in `@/utils/admin-queries.server` so the admin
 * activity page can render the first page on the server with the same code.
 */

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/utils/admin";
import { getAdminAuditLogs } from "@/utils/admin-queries.server";
import { parseAdminAuditParams } from "@/utils/admin-params";
import { rethrowIfDynamicServerError } from "@/utils/errors";

export async function GET(req: NextRequest) {
  try {
    const { error } = await requireAdmin();
    if (error) return error;

    const { searchParams } = new URL(req.url);
    const data = await getAdminAuditLogs(parseAdminAuditParams(searchParams));

    return NextResponse.json(data);
  } catch (err: unknown) {
    rethrowIfDynamicServerError(err);
    console.error("Failed to fetch audit logs:", err);
    return NextResponse.json(
      { error: "Failed to fetch audit logs" },
      { status: 500 },
    );
  }
}
