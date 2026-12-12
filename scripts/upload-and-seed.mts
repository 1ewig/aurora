/**
 * upload-and-seed.mts
 * ===================
 *
 * First-time setup / Wiping & Seeding script:
 * - Clears the media prefixes in the `aurora-media` bucket (unless --catalog-only)
 * - Drops and rebuilds all catalog tables from scripts/create-tables.sql
 * - Recursively scans public/images and uploads every asset that is missing
 * - Seeds catalog, lookbook slides, editorial content, materials and categories
 *
 * Usage:
 *   bun scripts/upload-and-seed.mts                # fresh seed (wipes catalog + media)
 *   bun scripts/upload-and-seed.mts --catalog-only # keep orders, webhooks, materials
 */

import * as fs from "fs";
import * as fsPromises from "fs/promises";
import * as path from "path";
import { Client } from "pg";
import { loadDotenv } from "./lib/env-file.mts";
import {
  MEDIA_PREFIXES,
  buildStorageUrl,
  clearMedia,
  createStorageClient,
  listKeys,
  localPathToKey,
  putFile,
} from "./lib/storage.mts";

// Reads the static definitions.
import {
  heroProducts,
  featuredProducts,
  allProducts,
  type Product,
} from "../src/data/products";
import { lookbookSlides } from "../src/data/lookbook";
import { editorialItems } from "../src/data/editorial";
import { materials } from "../src/data/materials";
import { categoryDataList } from "../src/data/categories";

// ════════════════════════════════════════════════════════
//  Credential loading
// ════════════════════════════════════════════════════════

const dotenvPath = path.resolve(process.cwd(), ".env.local");
loadDotenv(dotenvPath);

const DATABASE_URL =
  process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error(
    "Error: DATABASE_URL_UNPOOLED (or DATABASE_URL) not found in .env.local.\n" +
      "Run scripts/neon-bootstrap.mts first.",
  );
  process.exit(1);
}

// Deduplicate products
const productMap = new Map<string, Product>();
function addProducts(products: Product[]) {
  for (const p of products) {
    const existing = productMap.get(p.slug);
    if (existing) {
      if (existing.id.startsWith("h") && !p.id.startsWith("h")) {
        productMap.set(p.slug, p);
      }
    } else {
      productMap.set(p.slug, p);
    }
  }
}

addProducts(heroProducts);
addProducts(featuredProducts);
addProducts(allProducts);
const uniqueProducts = Array.from(productMap.values());

function resolveFullPath(localRelPath: string): string {
  return path.resolve(
    process.cwd(),
    "public",
    localRelPath.replace(/^\//, ""),
  );
}

async function runConcurrent<T>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  const iterator = items[Symbol.iterator]();
  let stopped = false;

  async function worker() {
    while (!stopped) {
      const { value, done } = iterator.next();
      if (done) return;
      await fn(value);
    }
  }

  const workers = Array(Math.min(concurrency, items.length))
    .fill(null)
    .map(worker);
  await Promise.all(workers);
}

// ════════════════════════════════════════════════════════
//  Image resolution
// ════════════════════════════════════════════════════════

type ImageResult = {
  url: string | null;
  status: "uploaded" | "exists" | "missing";
};

async function resolveImage(
  s3: ReturnType<typeof createStorageClient>,
  localRelPath: string,
  existingKeys: Set<string>,
): Promise<ImageResult> {
  const key = localPathToKey(localRelPath);

  if (existingKeys.has(key)) {
    return { url: buildStorageUrl(key), status: "exists" };
  }

  const fullPath = resolveFullPath(localRelPath);
  if (!fs.existsSync(fullPath)) {
    return { url: null, status: "missing" };
  }

  await putFile(s3, key, fullPath);
  existingKeys.add(key);
  return { url: buildStorageUrl(key), status: "uploaded" };
}

// ════════════════════════════════════════════════════════
//  Main Seeding Logic
// ════════════════════════════════════════════════════════

async function seed() {
  const catalogOnly = process.argv.includes("--catalog-only");
  if (catalogOnly) {
    console.log(
      "\n=== Mode: Catalog-Only Seed (preserving orders and webhooks) ===\n",
    );
  } else {
    console.log("\n=== Mode: Setup / Fresh seed (wipe & re-create all) ===\n");
  }

  const s3 = createStorageClient();

  if (!catalogOnly) {
    console.log(
      `Clearing media under ${MEDIA_PREFIXES.join(", ")} in the bucket...`,
    );
    const cleared = await clearMedia(s3);
    console.log(`  ${cleared} object(s) removed.`);
  }

  const existingKeys = await listKeys(s3);

  // Collect all unique image paths from data structures
  const allImagePaths = new Set<string>();

  // Add product images
  for (const product of uniqueProducts) {
    if (product.image) allImagePaths.add(product.image);
    for (const img of product.images || []) {
      allImagePaths.add(img);
    }
  }

  // Add lookbook images
  for (const slide of lookbookSlides) {
    allImagePaths.add(slide.originalImage);
  }

  // Add category images
  for (const cat of categoryDataList) {
    allImagePaths.add(cat.image);
  }

  // Add material images
  for (const mat of materials) {
    allImagePaths.add(mat.image);
  }

  // Add editorial images
  for (const item of editorialItems) {
    allImagePaths.add(item.originalImage);
  }

  // Scan directories for other public images
  const publicDir = path.resolve(process.cwd(), "public");
  const imagesDir = path.resolve(publicDir, "images");

  async function getFilesRecursively(
    dir: string,
    baseDir: string,
  ): Promise<string[]> {
    let results: string[] = [];
    try {
      await fsPromises.access(dir);
    } catch {
      return results;
    }
    const entries = await fsPromises.readdir(dir, { withFileTypes: true });
    const dirs: Promise<string[]>[] = [];
    for (const entry of entries) {
      const fullPath = path.resolve(dir, entry.name);
      if (entry.isDirectory()) {
        dirs.push(getFilesRecursively(fullPath, baseDir));
      } else {
        const ext = path.extname(entry.name).toLowerCase();
        if ([".webp", ".jpg", ".jpeg", ".png", ".svg", ".gif"].includes(ext)) {
          const rel = path.relative(baseDir, fullPath);
          results.push("/" + rel.replace(/\\/g, "/"));
        }
      }
    }
    const nested = await Promise.all(dirs);
    for (const n of nested) results.push(...n);
    return results;
  }

  const scannedImages = await getFilesRecursively(imagesDir, publicDir);
  for (const img of scannedImages) {
    allImagePaths.add(img);
  }

  console.log(`\nResolving ${allImagePaths.size} images in the bucket...\n`);

  const urlMap = new Map<string, string>();

  let uploaded = 0;
  let exists = 0;
  let missing = 0;

  await runConcurrent(Array.from(allImagePaths), 25, async (localPath) => {
    const { url, status } = await resolveImage(s3, localPath, existingKeys);
    const label = localPath.replace(/^\/images\//, "");

    if (url) {
      urlMap.set(localPath, url);
    }

    switch (status) {
      case "uploaded":
        uploaded++;
        console.log(`  ✓ ${label} (uploaded)`);
        break;
      case "exists":
        exists++;
        console.log(`  ○ ${label} (exists)`);
        break;
      case "missing":
        missing++;
        console.warn(`  ✗ ${label} (missing)`);
        break;
    }
  });

  console.log(
    `\nImage resolution summary: ${uploaded} uploaded, ${exists} exists, ${missing} missing.`,
  );

  console.log(`\nConnecting to database...`);
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();

  console.log("Dropping tables & executing create-tables.sql schema...");
  const tablesToDrop = [
    "product_images",
    "product_sizes",
    "product_details",
    "product_keywords",
    "products",
    "public.lookbook_slides",
    "public.editorial_content",
    "categories",
  ];
  if (!catalogOnly) {
    tablesToDrop.push(
      "public.materials",
      "public.orders",
      "processed_webhooks",
      "product_reservations",
    );
  }
  const dropSql = tablesToDrop
    .map((t) => `DROP TABLE IF EXISTS ${t} CASCADE;`)
    .join("\n");
  await client.query(dropSql);

  const schemaSql = fs.readFileSync(
    path.resolve(process.cwd(), "scripts", "create-tables.sql"),
    "utf-8",
  );
  await client.query(schemaSql);

  // ── Seeding Categories ──
  console.log(`Inserting ${categoryDataList.length} categories...`);
  const catParams: any[] = [];
  const catPlaceholders = categoryDataList
    .map((cat, i) => {
      const idx = i * 4;
      catParams.push(
        cat.slug,
        cat.name,
        urlMap.get(cat.image) || cat.image,
        cat.description,
      );
      return `($${idx + 1}, $${idx + 2}, $${idx + 3}, $${idx + 4})`;
    })
    .join(", ");
  if (catPlaceholders) {
    await client.query(
      `INSERT INTO categories (slug, name, image, description) VALUES ${catPlaceholders}`,
      catParams,
    );
  }

  // ── Seeding Products ──
  console.log(`Inserting ${uniqueProducts.length} products...`);
  for (const product of uniqueProducts) {
    const imageUrl = urlMap.get(product.image) || product.image;
    await client.query(
      `INSERT INTO products (
        id, slug, name, category, price, badge, image, alt_text, span, aspect_ratio, description
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        product.id,
        product.slug,
        product.name,
        product.category,
        product.price,
        product.badge || null,
        imageUrl,
        product.altText,
        product.span || null,
        product.aspectRatio || null,
        product.description,
      ],
    );

    const images = product.images?.map((p) => urlMap.get(p) || p) ?? [];
    const sizes = product.sizes ?? [];
    const details = product.details ?? [];

    if (images.length > 0) {
      const imgParams = images.map((_, i) => `($1, $${i + 2})`).join(", ");
      await client.query(
        `INSERT INTO product_images (product_id, image_url) VALUES ${imgParams}`,
        [product.id, ...images],
      );
    }

    if (sizes.length > 0) {
      const szParams: any[] = [product.id];
      const szPlaceholders = sizes
        .map((s) => {
          szParams.push(s, 10);
          return `($1, $${szParams.length - 1}, $${szParams.length})`;
        })
        .join(", ");
      await client.query(
        `INSERT INTO product_sizes (product_id, size, stock) VALUES ${szPlaceholders}`,
        szParams,
      );
    }

    if (details.length > 0) {
      const detParams = details.map((_, i) => `($1, $${i + 2})`).join(", ");
      await client.query(
        `INSERT INTO product_details (product_id, detail) VALUES ${detParams}`,
        [product.id, ...details],
      );
    }

    // Collect/Generate keywords
    const keywordsSet = new Set<string>();

    // 1. Add manual keywords if defined
    if (product.keywords) {
      for (const kw of product.keywords) {
        if (kw?.trim()) {
          keywordsSet.add(kw.trim().toLowerCase());
        }
      }
    }

    // 2. Auto-generate keywords as fallback/additions:
    // Tokenize product name (filter out short words)
    const nameTokens = product.name
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, "")
      .split(/\s+/);
    for (const t of nameTokens) {
      if (t.length > 2) keywordsSet.add(t);
    }

    // Add category as keyword
    if (product.category) {
      keywordsSet.add(product.category.toLowerCase());
    }

    // Extract interesting words from details list (e.g. fabric names)
    if (product.details) {
      for (const det of product.details) {
        const detTokens = det
          .toLowerCase()
          .replace(/[^a-z0-9\s-]/g, "")
          .split(/\s+/);
        for (const t of detTokens) {
          // Add common descriptive/material keywords
          if (
            [
              "silk",
              "wool",
              "linen",
              "cashmere",
              "cotton",
              "leather",
              "denim",
              "shearling",
              "alpaca",
              "mohair",
            ].includes(t)
          ) {
            keywordsSet.add(t);
          }
        }
      }
    }

    const keywords = Array.from(keywordsSet);
    if (keywords.length > 0) {
      const kwPlaceholders = keywords
        .map((_, i) => `($1, $${i + 2})`)
        .join(", ");
      await client.query(
        `INSERT INTO product_keywords (product_id, keyword) VALUES ${kwPlaceholders} ON CONFLICT DO NOTHING`,
        [product.id, ...keywords],
      );
    }
  }

  // ── Seeding Lookbook Slides ──
  console.log("Seeding lookbook slides...");
  const lookbookParams: any[] = [];
  const lookbookPlaceholders = lookbookSlides
    .map((slide, i) => {
      const idx = i * 7;
      lookbookParams.push(
        slide.slideNumber,
        slide.originalImage,
        urlMap.get(slide.originalImage) || slide.originalImage,
        slide.altText,
        slide.tag || null,
        slide.title || null,
        slide.link || null,
      );
      return `($${idx + 1}, $${idx + 2}, $${idx + 3}, $${idx + 4}, $${idx + 5}, $${idx + 6}, $${idx + 7})`;
    })
    .join(", ");
  if (lookbookPlaceholders) {
    await client.query(
      `INSERT INTO lookbook_slides (slide_number, original_image, image_url, alt_text, tag, title, link) VALUES ${lookbookPlaceholders}`,
      lookbookParams,
    );
  }

  // ── Seeding Editorial Content ──
  console.log("Seeding editorial content...");
  const editorialParams: any[] = [];
  const editorialPlaceholders = editorialItems
    .map((item, i) => {
      const idx = i * 6;
      editorialParams.push(
        item.id,
        item.originalImage,
        urlMap.get(item.originalImage) || item.originalImage,
        item.altText,
        item.title,
        item.description || null,
      );
      return `($${idx + 1}, $${idx + 2}, $${idx + 3}, $${idx + 4}, $${idx + 5}, $${idx + 6})`;
    })
    .join(", ");
  if (editorialPlaceholders) {
    await client.query(
      `INSERT INTO editorial_content (id, original_image, image_url, alt_text, title, description) VALUES ${editorialPlaceholders}`,
      editorialParams,
    );
  }

  // ── Seeding Materials ──
  console.log("Seeding materials...");
  const matParams: any[] = [];
  const matPlaceholders = materials
    .map((mat, i) => {
      const idx = i * 6;
      matParams.push(
        mat.name,
        mat.source,
        mat.image,
        urlMap.get(mat.image) || mat.image,
        mat.description,
        mat.properties,
      );
      return `($${idx + 1}, $${idx + 2}, $${idx + 3}, $${idx + 4}, $${idx + 5}, $${idx + 6})`;
    })
    .join(", ");
  if (matPlaceholders) {
    await client.query(
      `INSERT INTO materials (name, source, original_image, image_url, description, properties) VALUES ${matPlaceholders}`,
      matParams,
    );
  }

  await client.end();
  console.log("\n=== Seeding completed successfully. ===");
}

seed().catch((err) => {
  console.error("\nSeeding failed:", err);
  process.exit(1);
});
