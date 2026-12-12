/**
 * Aurora — src/app/api/admin/products/route.ts
 *
 * GET  /api/admin/products — paginated admin product listing with nested
 *       images, sizes, and details (uses json_agg subqueries). The query
 *       lives in `@/utils/admin-queries.server` so the inventory page can
 *       render the first page on the server.
 * POST /api/admin/products — creates a new product in a transaction:
 *       inserts base row + related images/sizes/details, checks for
 *       duplicate ID/slug, invalidates cache tags, and logs an audit entry.
 *
 * Both endpoints require admin role (requireAdmin).
 */

import { NextResponse } from "next/server";
import { withTransaction } from "@/utils/db";
import { requireAdmin } from "@/utils/admin";
import { logAudit } from "@/utils/audit";
import { getAdminProducts } from "@/utils/admin-queries.server";
import { parseAdminProductsParams } from "@/utils/admin-params";
import { revalidateTag } from "next/cache";
import { rethrowIfDynamicServerError } from "@/utils/errors";
import { createProductSchema } from "@/utils/schemas";

export async function GET(request: Request) {
  try {
    const { error } = await requireAdmin();
    if (error) return error;

    const { searchParams } = new URL(request.url);
    const data = await getAdminProducts(parseAdminProductsParams(searchParams));

    return NextResponse.json(data);
  } catch (err) {
    rethrowIfDynamicServerError(err);
    console.error("Failed to list products:", err);
    return NextResponse.json(
      { error: "Failed to list products" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const { error } = await requireAdmin();
    if (error) return error;

    const body = await request.json();
    const parseResult = createProductSchema.safeParse(body);
    if (!parseResult.success) {
      return NextResponse.json(
        {
          error:
            parseResult.error.issues[0]?.message || "Invalid product payload",
        },
        { status: 400 },
      );
    }

    const {
      id,
      slug,
      name,
      category,
      price,
      badge,
      image,
      altText,
      span,
      aspectRatio,
      description,
      images,
      sizes,
      details,
    } = parseResult.data;

    return await withTransaction(async (client) => {
      // Check for duplicate ID or slug before attempting insert
      const existingProduct = await client.query(
        "SELECT 1 FROM products WHERE id = $1 OR slug = $2",
        [id, slug],
      );
      if (existingProduct.rows.length > 0) {
        return NextResponse.json(
          { error: "Product with this ID or slug already exists" },
          { status: 400 },
        );
      }

      // Insert the base product row
      await client.query(
        `INSERT INTO products (
          id, slug, name, category, price, badge, image, alt_text, span, aspect_ratio, description
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          id,
          slug,
          name,
          category,
          price,
          badge || null,
          image,
          altText,
          span || null,
          aspectRatio || null,
          description,
        ],
      );

      // Insert related gallery images
      for (const imgUrl of images) {
        await client.query(
          "INSERT INTO product_images (product_id, image_url) VALUES ($1, $2)",
          [id, imgUrl],
        );
      }

      // Insert size/stock variants
      for (const sizeObj of sizes) {
        const stock = typeof sizeObj.stock === "number" ? sizeObj.stock : 0;
        await client.query(
          "INSERT INTO product_sizes (product_id, size, stock) VALUES ($1, $2, $3)",
          [id, sizeObj.size, stock],
        );
      }

      // Insert detail bullets
      for (const detailText of details) {
        await client.query(
          "INSERT INTO product_details (product_id, detail) VALUES ($1, $2)",
          [id, detailText],
        );
      }

      /*
       * Invalidate cached product and landing data so the storefront
       * picks up the new product on next request.
       */
      revalidateTag("products", { expire: 0 });
      revalidateTag("landing", { expire: 0 });

      const { user } = await requireAdmin();
      await logAudit({
        adminId: user.id,
        adminEmail: user.email,
        action: "product.create",
        targetType: "product",
        targetId: id,
        metadata: { slug, name },
      });

      return NextResponse.json({ success: true, id });
    });
  } catch (err: any) {
    rethrowIfDynamicServerError(err);
    console.error("Failed to create product:", err);
    return NextResponse.json(
      { error: err.message || "Failed to create product" },
      { status: 500 },
    );
  }
}
