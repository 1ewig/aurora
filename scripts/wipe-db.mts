/**
 * wipe-db.mts
 * ===========
 *
 * Drops the Better Auth schema and every public database table.
 * Inverse of setup-db.mts + create-tables.sql. Useful before a clean
 * upload-and-seed.mts run.
 *
 * Usage:
 *   bun scripts/wipe-db.mts --yes            # drop everything
 *   bun scripts/wipe-db.mts --yes --storage  # also clear media objects
 */

import { Client } from "pg";
import { loadDotenv } from "./lib/env-file.mts";
import { clearMedia, createStorageClient } from "./lib/storage.mts";

const args = process.argv.slice(2);
if (!args.includes("--yes")) {
  console.error(
    "Refusing to wipe the database without confirmation.\n" +
      "Re-run with: bun scripts/wipe-db.mts --yes",
  );
  process.exit(1);
}

loadDotenv(`${process.cwd()}/.env.local`);

const DATABASE_URL =
  process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error("Error: DATABASE_URL_UNPOOLED not found in .env.local");
  process.exit(1);
}

async function wipe() {
  console.log(
    "\n=== Wiping database: Better Auth schema + all public tables ===\n",
  );

  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();

  const publicTables = [
    "product_reservations",
    "processed_webhooks",
    "newsletter_subscriptions",
    "product_keywords",
    "product_details",
    "product_sizes",
    "product_images",
    "products",
    "orders",
    "categories",
    "lookbook_slides",
    "editorial_content",
    "materials",
    "rate_limits",
    "audit_logs",
  ];

  for (const table of publicTables) {
    console.log(`  Dropping public.${table}...`);
    await client.query(`DROP TABLE IF EXISTS public.${table} CASCADE`);
  }

  console.log("  Dropping helper functions...");
  await client.query(
    `DROP FUNCTION IF EXISTS public.update_updated_at_column()`,
  );

  console.log("  Dropping better_auth schema...");
  await client.query(`DROP SCHEMA IF EXISTS better_auth CASCADE`);

  await client.end();

  if (args.includes("--storage")) {
    console.log("\n  Clearing media objects...");
    const removed = await clearMedia(createStorageClient());
    console.log(`  ${removed} object(s) removed.`);
  }

  console.log("\n=== Wipe completed successfully. ===\n");
}

wipe().catch((err) => {
  console.error("\nWipe failed:", err);
  process.exit(1);
});
