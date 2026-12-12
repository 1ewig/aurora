/**
 * Aurora — src/app/api/admin/users/route.ts
 *
 * GET /api/admin/users — returns all users with account links and session metadata.
 * Admin-only.
 *
 * The query itself lives in `@/utils/admin-queries.server` so the admin
 * users page can render the first page on the server with the same code.
 */

import { NextResponse } from "next/server";
import { requireAdmin } from "@/utils/admin";
import { getAdminUsers } from "@/utils/admin-queries.server";
import { parseAdminUsersParams } from "@/utils/admin-params";
import { rethrowIfDynamicServerError } from "@/utils/errors";

export async function GET(request: Request) {
  try {
    const { error } = await requireAdmin();
    if (error) return error;

    const { searchParams } = new URL(request.url);
    const data = await getAdminUsers(parseAdminUsersParams(searchParams));

    return NextResponse.json(data);
  } catch (err: unknown) {
    rethrowIfDynamicServerError(err);
    console.error("Failed to list users:", err);
    return NextResponse.json(
      { error: "Failed to list users" },
      { status: 500 },
    );
  }
}
