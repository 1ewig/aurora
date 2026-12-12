/**
 * Aurora — src/utils/admin-queries.server.ts
 *
 * Server-only data access for the admin console.
 *
 * These functions back both the admin route handlers (`GET /api/admin/*`)
 * and the admin server pages, which run them during the server render and
 * hand the result to the client components as `initialData`. Keeping one
 * implementation means the API and the server-rendered payload can never
 * disagree.
 *
 * Authorization lives in the route handlers (`requireAdmin`) and in the
 * admin layout guard; this module assumes the caller is already authorized.
 */

import "server-only";

import { pool } from "@/utils/db";
import type { OrderData, OrderItem } from "@/stores/useAdminStore";
import type {
  AdminAuditParams,
  AdminOrdersParams,
  AdminProductsParams,
  AdminUsersParams,
} from "@/utils/admin-params";

const USER_SORT_MAP: Record<string, string> = {
  name: "u.name",
  email: "u.email",
  emailVerified: 'u."emailVerified"',
  createdAt: 'u."createdAt"',
  sessionCount: '"sessionCount"',
};

/**
 * Paginated order list, newest first, with product images backfilled for
 * line items that were snapshotted without one.
 */
export async function getAdminOrders(params: AdminOrdersParams) {
  const { page, limit, search, status } = params;
  const offset = (page - 1) * limit;

  const conditions: string[] = [];
  const values: unknown[] = [];
  let paramIndex = 1;

  if (search) {
    conditions.push(`(
        order_number ILIKE $${paramIndex} OR
        shipping_address->>'email' ILIKE $${paramIndex} OR
        shipping_address->>'firstName' ILIKE $${paramIndex} OR
        shipping_address->>'lastName' ILIKE $${paramIndex}
      )`);
    values.push(`%${search}%`);
    paramIndex++;
  }

  if (status) {
    conditions.push(`status = $${paramIndex++}`);
    values.push(status);
  }

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const result = await pool.query(
    `
      SELECT
        id,
        user_id as "userId",
        order_number as "orderNumber",
        items,
        subtotal,
        shipping,
        tax,
        total,
        shipping_address as "shippingAddress",
        status,
        is_paid as "isPaid",
        created_at as "createdAt",
        COUNT(*) OVER() AS "totalCount"
      FROM orders
      ${whereClause}
      ORDER BY created_at DESC
      LIMIT $${paramIndex++} OFFSET $${paramIndex++}
    `,
    [...values, limit, offset],
  );

  const total =
    result.rows.length > 0 ? Number(result.rows[0].totalCount) : 0;
  const orders: OrderData[] = result.rows.map((row) => ({
    ...row,
    items: row.items as OrderItem[],
    subtotal: Number(row.subtotal),
    shipping: Number(row.shipping),
    tax: Number(row.tax),
    total: Number(row.total),
  }));

  const missingImageIds = [
    ...new Set(
      orders.flatMap((order) =>
        order.items.filter((item) => !item.image).map((item) => item.id),
      ),
    ),
  ];

  if (missingImageIds.length > 0) {
    const imgResult = await pool.query(
      `SELECT id, image FROM products WHERE id = ANY($1)`,
      [missingImageIds],
    );
    const imageMap: Record<string, string> = Object.fromEntries(
      imgResult.rows.map((row) => [row.id, row.image]),
    );
    for (const order of orders) {
      for (const item of order.items) {
        if (!item.image && imageMap[item.id]) {
          item.image = imageMap[item.id];
        }
      }
    }
  }

  return {
    orders,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  };
}

/** Paginated users with account links and session metadata. */
export async function getAdminUsers(params: AdminUsersParams) {
  const { page, limit, search, verified, sortBy, sortDir } = params;
  const offset = (page - 1) * limit;

  const conditions: string[] = [];
  const values: unknown[] = [];
  let paramIndex = 1;

  if (search) {
    conditions.push(
      `(u.name ILIKE $${paramIndex} OR u.email ILIKE $${paramIndex})`,
    );
    values.push(`%${search}%`);
    paramIndex++;
  }

  if (verified === "verified") {
    conditions.push(`u."emailVerified" = TRUE`);
  } else if (verified === "unverified") {
    conditions.push(`u."emailVerified" = FALSE`);
  }

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const sortColumn = USER_SORT_MAP[sortBy] || USER_SORT_MAP.createdAt;
  const sortDirection = sortDir === "asc" ? "ASC" : "DESC";

  const result = await pool.query(
    `
      SELECT
        u.id,
        u.name,
        u.email,
        u."emailVerified" AS "emailVerified",
        u.image,
        u.role,
        u."createdAt" AS "createdAt",
        u."updatedAt" AS "updatedAt",
        COALESCE(
          json_agg(DISTINCT jsonb_build_object(
            'id', a.id,
            'providerId', a."providerId",
            'createdAt', a."createdAt"
          )) FILTER (WHERE a.id IS NOT NULL),
          '[]'::json
        ) AS accounts,
        (SELECT COUNT(*)::int FROM better_auth."session" s WHERE s."userId" = u.id) AS "sessionCount",
        (SELECT MAX(s."createdAt") FROM better_auth."session" s WHERE s."userId" = u.id) AS "lastSessionAt",
        COUNT(*) OVER() AS total
      FROM better_auth."user" u
      LEFT JOIN better_auth."account" a ON a."userId" = u.id
      ${whereClause}
      GROUP BY u.id
      ORDER BY ${sortColumn} ${sortDirection}
      LIMIT $${paramIndex++} OFFSET $${paramIndex++}
    `,
    [...values, limit, offset],
  );

  const total = result.rows.length > 0 ? Number(result.rows[0].total) : 0;

  return {
    users: result.rows,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  };
}

/** Paginated product list with nested images, sizes and detail bullets. */
export async function getAdminProducts(params: AdminProductsParams) {
  const { page, limit, search, category } = params;
  const offset = (page - 1) * limit;

  const conditions: string[] = [];
  const values: unknown[] = [];
  let paramIndex = 1;

  if (search) {
    conditions.push(`p.name ILIKE $${paramIndex++}`);
    values.push(`%${search}%`);
  }

  if (category) {
    conditions.push(`p.category = $${paramIndex++}`);
    values.push(category);
  }

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  /*
   * Single round trip using json_agg subqueries so related rows come back
   * nested instead of via N+1 queries. COUNT(*) OVER() carries the total.
   */
  const result = await pool.query(
    `
      SELECT
        p.id,
        p.slug,
        p.name,
        p.category,
        p.price,
        p.badge,
        p.image,
        p.alt_text as "altText",
        p.span,
        p.aspect_ratio as "aspectRatio",
        p.description,
        (
          SELECT COALESCE(json_agg(image_url ORDER BY id), '[]'::json)
          FROM product_images
          WHERE product_id = p.id
        ) as images,
        (
          SELECT COALESCE(json_agg(json_build_object('size', size, 'stock', stock) ORDER BY id), '[]'::json)
          FROM product_sizes
          WHERE product_id = p.id
        ) as sizes,
        (
          SELECT COALESCE(json_agg(detail ORDER BY id), '[]'::json)
          FROM product_details
          WHERE product_id = p.id
        ) as details,
        COUNT(*) OVER() AS total
      FROM products p
      ${whereClause}
      ORDER BY p.created_at DESC
      LIMIT $${paramIndex++} OFFSET $${paramIndex++}
    `,
    [...values, limit, offset],
  );

  const total = result.rows.length > 0 ? Number(result.rows[0].total) : 0;
  const products = result.rows.map((row) => ({
    ...row,
    price: Number(row.price),
  }));

  return {
    products,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  };
}

/** Paginated audit trail, newest first. */
export async function getAdminAuditLogs(params: AdminAuditParams) {
  const { page, limit, search, targetType, action } = params;
  const offset = (page - 1) * limit;

  const conditions: string[] = [];
  const values: unknown[] = [];
  let idx = 1;

  if (targetType) {
    conditions.push(`target_type = $${idx++}`);
    values.push(targetType);
  }
  if (action) {
    conditions.push(`action = $${idx++}`);
    values.push(action);
  }
  if (search) {
    conditions.push(
      `(action ILIKE $${idx} OR target_type ILIKE $${idx} OR target_id ILIKE $${idx} OR admin_email ILIKE $${idx})`,
    );
    values.push(`%${search}%`);
    idx++;
  }

  const where =
    conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const countResult = await pool.query(
    `SELECT COUNT(*) FROM audit_logs ${where}`,
    values,
  );
  const total = Number(countResult.rows[0].count);

  const result = await pool.query(
    `SELECT id, admin_id, admin_email, action, target_type, target_id, metadata, created_at
     FROM audit_logs ${where}
     ORDER BY created_at DESC
     LIMIT $${idx++} OFFSET $${idx++}`,
    [...values, limit, offset],
  );

  return {
    logs: result.rows,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  };
}

/** Dashboard metrics plus the five most recent orders, in one round of queries. */
export async function getAdminDashboard() {
  const [ordersAggRes, stockRes, recentRes] = await Promise.all([
    pool.query(`
      SELECT
        COALESCE(SUM(CASE WHEN status <> 'cancelled' THEN total ELSE 0 END), 0) as "totalSales",
        COUNT(CASE WHEN status <> 'cancelled' THEN 1 END) as "totalOrders",
        COUNT(CASE WHEN status = 'pending' THEN 1 END) as "pendingCount",
        COUNT(CASE WHEN status = 'shipped' THEN 1 END) as "shippedCount"
      FROM orders
    `),
    pool.query(`
      SELECT COUNT(*) as "lowStockCount"
      FROM (
        SELECT DISTINCT product_id
        FROM product_sizes
        WHERE stock < 5
      ) as low_stock
    `),
    pool.query(`
      SELECT
        order_number as "orderNumber",
        total,
        status,
        is_paid as "isPaid",
        created_at as "createdAt",
        shipping_address->>'firstName' as "firstName",
        shipping_address->>'lastName' as "lastName"
      FROM orders
      ORDER BY created_at DESC
      LIMIT 5
    `),
  ]);

  const aggRow = ordersAggRes.rows[0] || {};
  const totalSales = Number(aggRow.totalSales || 0);
  const totalOrders = Number(aggRow.totalOrders || 0);
  const averageOrderValue = totalOrders > 0 ? totalSales / totalOrders : 0;
  const pendingCount = Number(aggRow.pendingCount || 0);
  const shippedCount = Number(aggRow.shippedCount || 0);
  const lowStockCount = Number(stockRes.rows[0]?.lowStockCount || 0);

  const recentOrders = recentRes.rows.map((row) => ({
    ...row,
    total: Number(row.total),
  }));

  return {
    metrics: {
      totalSales,
      totalOrders,
      averageOrderValue,
      pendingCount,
      shippedCount,
      lowStockCount,
    },
    recentOrders,
  };
}
