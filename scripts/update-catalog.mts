/**
 * update-catalog.mts
 * ==================
 *
 * All-rounder catalog management script.
 * Can sync the full catalog, add new products, or delete products interactively.
 * Auto-synchronizes local src/data/*.ts and updates the Neon database and the
 * media bucket (prefixes: products/, lookbook/, editorial/, materials/,
 * categories/).
 *
 * Usage:
 *   bun scripts/update-catalog.mts
 */

import { Client } from "pg";
import * as fs from "fs";
import * as path from "path";
import * as readline from "readline";
import { loadDotenv } from "./lib/env-file.mts";
import {
  buildStorageUrl,
  bucketName,
  createStorageClient,
  deleteKeys,
  listKeys,
  localPathToKey,
  putFile,
} from "./lib/storage.mts";

// Reads definitions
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
//  Interactive Input Helpers
// ════════════════════════════════════════════════════════

function askQuestion(query: string): Promise<string> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return new Promise((resolve) =>
    rl.question(query, (ans) => {
      rl.close();
      resolve(ans.trim());
    }),
  );
}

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

// ════════════════════════════════════════════════════════
//  Serialization helper to sync src/data/products.ts
// ════════════════════════════════════════════════════════

function serializeProduct(p: Product): string {
  return `  {
    id: ${JSON.stringify(p.id)},
    slug: ${JSON.stringify(p.slug)},
    name: ${JSON.stringify(p.name)},
    category: ${JSON.stringify(p.category)},
    price: ${p.price},
    ${p.badge ? `badge: ${JSON.stringify(p.badge)},` : ""}
    image: ${JSON.stringify(p.image)},
    images: ${JSON.stringify(p.images || [p.image])},
    altText: ${JSON.stringify(p.altText)},
    ${p.span ? `span: ${JSON.stringify(p.span)},` : ""}
    ${p.aspectRatio ? `aspectRatio: ${JSON.stringify(p.aspectRatio)},` : ""}
    ${p.description ? `description: ${JSON.stringify(p.description)},` : ""}
    ${p.details ? `details: ${JSON.stringify(p.details)},` : ""}
    sizes: ${JSON.stringify(p.sizes || [])},
  }`;
}

function saveProductsLocal(
  hero: Product[],
  featured: Product[],
  all: Product[],
) {
  const filePath = path.resolve(process.cwd(), "src", "data", "products.ts");
  const content = `export interface Product {
  id: string;
  slug: string;
  name: string;
  category: string;
  price: number;
  badge?: string;
  image: string;
  images?: string[];
  altText: string;
  span?: string;
  aspectRatio?: string;
  description?: string;
  details?: string[];
  sizes?: string[];
}

export { categories, type Category } from "./categories";

const sizeOptions = {
  apparel: ["XS", "S", "M", "L", "XL"],
  accessories: ["One Size"],
};

export const heroProducts: Product[] = [
${hero.map(serializeProduct).join(",\n")}
];

export const featuredProducts: Product[] = [
${featured.map(serializeProduct).join(",\n")}
];

export const allProducts: Product[] = [
${all.map(serializeProduct).join(",\n")}
];
`;
  fs.writeFileSync(filePath, content, "utf-8");
}

// ════════════════════════════════════════════════════════
//  Storage helpers
// ════════════════════════════════════════════════════════

/** Extracts an object key from a stored URL or local path. */
function keyFromUrl(url: string): string | null {
  if (!url) return null;
  const base = (process.env.NEXT_PUBLIC_STORAGE_BASE_URL || "").replace(
    /\/+$/,
    "",
  );
  const prefix = `${base}/${bucketName()}/`;
  if (url.startsWith(prefix)) {
    const encoded = url.slice(prefix.length).split(/[?#]/)[0];
    try {
      return decodeURIComponent(encoded);
    } catch {
      return encoded;
    }
  }
  if (url.startsWith("/images/")) {
    return url.replace(/^\/images\//, "");
  }
  return null;
}

function resolveFullPath(localRelPath: string): string {
  return path.resolve(
    process.cwd(),
    "public",
    localRelPath.replace(/^\//, ""),
  );
}

async function uploadAndOverwriteImage(
  s3: ReturnType<typeof createStorageClient>,
  localRelPath: string,
  existingKeys: Set<string>,
): Promise<string> {
  const key = localPathToKey(localRelPath);
  const fullPath = resolveFullPath(localRelPath);

  if (!fs.existsSync(fullPath)) {
    console.warn(
      `  Warning: Local file not found: ${fullPath}. Database will use the URL placeholder.`,
    );
    return buildStorageUrl(key);
  }

  if (existingKeys.has(key)) {
    console.log(`  Asset already exists in the bucket: "${key}".`);
    return buildStorageUrl(key);
  }

  console.log(`  Uploading "${key}"`);
  await putFile(s3, key, fullPath);
  existingKeys.add(key);
  return buildStorageUrl(key);
}

async function getExistingKeys(
  s3: ReturnType<typeof createStorageClient>,
): Promise<Set<string>> {
  try {
    return await listKeys(s3);
  } catch (err: any) {
    console.warn(`Warning listing bucket contents: ${err.message || err}`);
    return new Set<string>();
  }
}

async function uploadCatalogImages(
  s3: ReturnType<typeof createStorageClient>,
  productsList: Product[],
  lookbookList: typeof lookbookSlides = [],
  editorialList: typeof editorialItems = [],
  materialsList: typeof materials = [],
  categoryList: typeof categoryDataList = [],
) {
  const existingKeys = await getExistingKeys(s3);
  const urlMap = new Map<string, string>();

  // Gather unique image paths
  const imagePaths = new Set<string>();
  for (const p of productsList) {
    if (p.image) imagePaths.add(p.image);
    if (p.images) {
      for (const img of p.images) {
        imagePaths.add(img);
      }
    }
  }
  for (const s of lookbookList) {
    if (s.originalImage) imagePaths.add(s.originalImage);
  }
  for (const e of editorialList) {
    if (e.originalImage) imagePaths.add(e.originalImage);
  }
  for (const cat of categoryList) {
    if (cat.image) imagePaths.add(cat.image);
  }
  for (const mat of materialsList) {
    if (mat.image) imagePaths.add(mat.image);
  }

  console.log(`Syncing ${imagePaths.size} media assets in parallel...`);
  await Promise.all(
    Array.from(imagePaths).map(async (imgPath) => {
      const url = await uploadAndOverwriteImage(s3, imgPath, existingKeys);
      urlMap.set(imgPath, url);
    }),
  );
  return urlMap;
}

async function syncProductToDb(
  client: Client,
  product: Product,
  urlMap: Map<string, string>,
) {
  const imageUrl = urlMap.get(product.image) || product.image;
  console.log(`Syncing product: "${product.name}" (ID: ${product.id})`);

  const { rows } = await client.query("SELECT 1 FROM products WHERE id = $1", [
    product.id,
  ]);
  const exists = rows.length > 0;

  if (exists) {
    console.log(
      `  -> Existing product. Running UPDATE for "${product.name}" in database...`,
    );
    await client.query(
      `UPDATE products SET 
        slug = $1, name = $2, category = $3, price = $4, badge = $5, 
        image = $6, alt_text = $7, span = $8, aspect_ratio = $9, description = $10
      WHERE id = $11`,
      [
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
        product.id,
      ],
    );
  } else {
    console.log(
      `  -> New product. Running INSERT for "${product.name}" in database...`,
    );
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
  }

  await client.query("DELETE FROM product_images WHERE product_id = $1", [
    product.id,
  ]);
  await client.query("DELETE FROM product_sizes WHERE product_id = $1", [
    product.id,
  ]);
  await client.query("DELETE FROM product_details WHERE product_id = $1", [
    product.id,
  ]);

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
}

// ════════════════════════════════════════════════════════
//  Interactive Actions
// ════════════════════════════════════════════════════════

async function addProductInteractively() {
  console.log("\n--- ADD NEW PRODUCTS FROM LOCAL CONFIG ---");
  console.log("Connecting to database to check for existing products...");
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();

  const { rows } = await client.query("SELECT id FROM products");
  const dbIds = new Set(rows.map((r) => r.id));

  // Gather unique local products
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

  // Compare and find missing ones
  const newProducts = uniqueProducts.filter((p) => !dbIds.has(p.id));

  if (newProducts.length === 0) {
    console.log(
      "No new products found in local definitions compared to the database.",
    );
    await client.end();
    return;
  }

  console.log(
    `\nFound ${newProducts.length} new product(s) in local config that are missing from the database:`,
  );
  newProducts.forEach((p) => {
    console.log(
      `  - ID: ${p.id} | Name: ${p.name} | Category: ${p.category} | Price: $${p.price}`,
    );
  });

  const confirm = await askQuestion(
    "\nDo you want to upload their images and insert them into the database? (y/N): ",
  );
  if (confirm.toLowerCase() !== "y") {
    console.log("Operation cancelled.");
    await client.end();
    return;
  }

  console.log("\nInitializing storage client...");
  const s3 = createStorageClient();

  console.log("Uploading images...");
  const urlMap = await uploadCatalogImages(s3, newProducts, [], [], [], []);

  console.log("Inserting products into the database...");
  for (const product of newProducts) {
    await syncProductToDb(client, product, urlMap);
  }

  await client.end();
  console.log(
    "\nSuccessfully added new product(s) to the database and storage!",
  );
}

async function deleteProductInteractively() {
  console.log("\n--- DELETE PRODUCT ---");
  const allMerged = Array.from(
    new Map(
      [...allProducts, ...heroProducts, ...featuredProducts].map((p) => [
        p.id,
        p,
      ]),
    ).values(),
  );

  if (allMerged.length === 0) {
    console.log("No products available to delete.");
    return;
  }

  console.log("Available Products:");
  allMerged.forEach((p, idx) => {
    console.log(`  [${idx + 1}] ID: ${p.id} | ${p.name} (${p.category})`);
  });

  const choiceInput = await askQuestion(
    `Select product to DELETE (1-${allMerged.length}): `,
  );
  const choiceIdx = parseInt(choiceInput) - 1;
  if (isNaN(choiceIdx) || choiceIdx < 0 || choiceIdx >= allMerged.length) {
    console.error("Invalid choice.");
    return;
  }

  const target = allMerged[choiceIdx];
  const confirm = await askQuestion(
    `Are you sure you want to delete ${target.name} (${target.id})? (y/N): `,
  );
  if (confirm.toLowerCase() !== "y") {
    console.log("Deletion cancelled.");
    return;
  }

  // Remove from arrays
  const filterList = (list: Product[]) =>
    list.filter((p) => p.id !== target.id);
  const newAll = filterList(allProducts);
  const newHero = filterList(heroProducts);
  const newFeatured = filterList(featuredProducts);

  // 1. Save locally
  saveProductsLocal(newHero, newFeatured, newAll);
  console.log(`\nSuccessfully deleted from local definition file.`);

  // 2. Wipe associated storage images + delete from DB
  console.log("\nConnecting to database...");
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();

  // Gather all image URLs for this product
  const imageUrls = new Set<string>();
  const { rows: productRows } = await client.query(
    "SELECT image FROM products WHERE id = $1",
    [target.id],
  );
  if (productRows.length > 0 && productRows[0].image) {
    imageUrls.add(productRows[0].image);
  }
  const { rows: galleryRows } = await client.query(
    "SELECT image_url FROM product_images WHERE product_id = $1",
    [target.id],
  );
  for (const row of galleryRows) {
    if (row.image_url) imageUrls.add(row.image_url);
  }

  // Remove orphaned storage keys
  const s3 = createStorageClient();
  console.log(`Checking storage usage for ${imageUrls.size} asset(s)...`);
  for (const url of imageUrls) {
    const { rows: usageRows } = await client.query(
      `SELECT COUNT(*) as count FROM (
        SELECT 1 FROM products WHERE image = $1 AND id <> $2
        UNION ALL
        SELECT 1 FROM product_images WHERE image_url = $1 AND product_id <> $2
      ) as usages`,
      [url, target.id],
    );
    const count = parseInt(usageRows[0].count, 10);
    if (count === 0) {
      const key = keyFromUrl(url);
      if (key) {
        console.log(`  Deleting unused storage key: "${key}"...`);
        try {
          await deleteKeys(s3, [key]);
          console.log(`  ✓ Wiped from storage.`);
        } catch (err: any) {
          console.warn(
            `  Warning: failed to delete "${key}" from storage:`,
            err.message || err,
          );
        }
      }
    } else {
      console.log(
        `  Skipping storage deletion for "${url}" (used by ${count} other product(s)).`,
      );
    }
  }

  await client.query("DELETE FROM products WHERE id = $1", [target.id]);
  await client.end();

  console.log(
    `\n=== Success! Product "${target.name}" (ID: ${target.id}) and its unused media have been wiped. ===`,
  );
}

async function runSyncCatalog() {
  console.log("\n=== Operation: Full Catalog Sync ===");
  const s3 = createStorageClient();

  // Gather unique products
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

  console.log("\n=== Phase 1: Uploading and syncing media assets ===");
  const urlMap = await uploadCatalogImages(
    s3,
    uniqueProducts,
    lookbookSlides,
    editorialItems,
    materials,
    categoryDataList,
  );

  console.log("\n=== Phase 2: Connecting to database ===");
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();

  console.log("\n=== Phase 3: Syncing categories ===");
  for (const cat of categoryDataList) {
    const imageUrl = urlMap.get(cat.image) || cat.image;
    console.log(`Syncing category: "${cat.name}"`);

    const { rows } = await client.query(
      "SELECT 1 FROM categories WHERE slug = $1",
      [cat.slug],
    );
    if (rows.length > 0) {
      console.log(`  -> Category "${cat.name}" exists. Running UPDATE...`);
      await client.query(
        `UPDATE categories SET name = $1, image = $2, description = $3 WHERE slug = $4`,
        [cat.name, imageUrl, cat.description, cat.slug],
      );
    } else {
      console.log(`  -> Category "${cat.name}" is new. Running INSERT...`);
      await client.query(
        `INSERT INTO categories (slug, name, image, description) VALUES ($1, $2, $3, $4)`,
        [cat.slug, cat.name, imageUrl, cat.description],
      );
    }
  }

  console.log("\n=== Phase 4: Syncing products and details ===");
  for (const product of uniqueProducts) {
    await syncProductToDb(client, product, urlMap);
  }

  console.log("\n=== Phase 5: Syncing lookbook slides ===");
  for (const slide of lookbookSlides) {
    const imageUrl = urlMap.get(slide.originalImage) || slide.originalImage;
    console.log(`Syncing lookbook slide: ${slide.slideNumber}`);

    const { rows } = await client.query(
      "SELECT 1 FROM lookbook_slides WHERE slide_number = $1",
      [slide.slideNumber],
    );
    if (rows.length > 0) {
      console.log(`  -> Slide ${slide.slideNumber} exists. Running UPDATE...`);
      await client.query(
        `UPDATE lookbook_slides SET original_image = $1, image_url = $2, alt_text = $3, tag = $4, title = $5, link = $6
         WHERE slide_number = $7`,
        [
          slide.originalImage,
          imageUrl,
          slide.altText,
          slide.tag || null,
          slide.title || null,
          slide.link || null,
          slide.slideNumber,
        ],
      );
    } else {
      console.log(`  -> Slide ${slide.slideNumber} is new. Running INSERT...`);
      await client.query(
        `INSERT INTO lookbook_slides (slide_number, original_image, image_url, alt_text, tag, title, link)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          slide.slideNumber,
          slide.originalImage,
          imageUrl,
          slide.altText,
          slide.tag || null,
          slide.title || null,
          slide.link || null,
        ],
      );
    }
  }

  console.log("\n=== Phase 6: Syncing editorial content ===");
  for (const item of editorialItems) {
    const imageUrl = urlMap.get(item.originalImage) || item.originalImage;
    console.log(`Syncing editorial item: "${item.id}"`);

    const { rows } = await client.query(
      "SELECT 1 FROM editorial_content WHERE id = $1",
      [item.id],
    );
    if (rows.length > 0) {
      console.log(`  -> Editorial item "${item.id}" exists. Running UPDATE...`);
      await client.query(
        `UPDATE editorial_content SET original_image = $1, image_url = $2, alt_text = $3, title = $4, description = $5
         WHERE id = $6`,
        [
          item.originalImage,
          imageUrl,
          item.altText,
          item.title,
          item.description || null,
          item.id,
        ],
      );
    } else {
      console.log(`  -> Editorial item "${item.id}" is new. Running INSERT...`);
      await client.query(
        `INSERT INTO editorial_content (id, original_image, image_url, alt_text, title, description)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          item.id,
          item.originalImage,
          imageUrl,
          item.altText,
          item.title,
          item.description || null,
        ],
      );
    }
  }

  console.log("\n=== Phase 7: Syncing materials ===");
  for (const mat of materials) {
    const imageUrl = urlMap.get(mat.image) || mat.image;
    console.log(`Syncing material: "${mat.name}"`);

    const { rows } = await client.query(
      "SELECT 1 FROM materials WHERE name = $1",
      [mat.name],
    );
    if (rows.length > 0) {
      console.log(`  -> Material "${mat.name}" exists. Running UPDATE...`);
      await client.query(
        `UPDATE materials SET source = $1, original_image = $2, image_url = $3, description = $4, properties = $5
         WHERE name = $6`,
        [
          mat.source,
          mat.image,
          imageUrl,
          mat.description,
          mat.properties,
          mat.name,
        ],
      );
    } else {
      console.log(`  -> Material "${mat.name}" is new. Running INSERT...`);
      await client.query(
        `INSERT INTO materials (name, source, original_image, image_url, description, properties)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          mat.name,
          mat.source,
          mat.image,
          imageUrl,
          mat.description,
          mat.properties,
        ],
      );
    }
  }

  await client.end();
  console.log("\n=== Success! Full Catalog update complete. ===");
}

// ════════════════════════════════════════════════════════
//  Main Run Menu
// ════════════════════════════════════════════════════════

async function main() {
  console.log("=========================================");
  console.log("  AURORA INTERACTIVE CATALOG MANAGER     ");
  console.log("=========================================");
  console.log("Choose the operation to perform:");
  console.log("  1. Sync full catalog from files to Database & Storage");
  console.log("  2. Add a new product interactively");
  console.log("  3. Delete a product interactively");
  console.log("  4. Exit");

  const choice = await askQuestion("\nEnter option (1-4): ");
  if (choice === "1") {
    await runSyncCatalog();
  } else if (choice === "2") {
    await addProductInteractively();
  } else if (choice === "3") {
    await deleteProductInteractively();
  } else {
    console.log("Exiting.");
  }
}

main().catch((err) => {
  console.error("Operation failed:", err);
  process.exit(1);
});
