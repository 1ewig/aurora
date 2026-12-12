/**
 * Aurora — __tests__/utils/storage-url.test.ts
 *
 * Local path ↔ object key ↔ public URL mapping for the single media bucket.
 */

import { describe, it, expect, vi } from "vitest";

const BASE_URL =
  "https://br-green-wind-aq6o3rd6.storage.c-8.us-east-1.aws.neon.tech";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_STORAGE_BASE_URL =
    "https://br-green-wind-aq6o3rd6.storage.c-8.us-east-1.aws.neon.tech";
});

const {
  STORAGE_BUCKET,
  buildStorageUrl,
  localPathToKey,
  resolveMediaUrl,
  urlToStorageKey,
} = await import("@/utils/storage-url");

describe("STORAGE_BUCKET", () => {
  it("defaults to the aurora-media bucket", () => {
    expect(STORAGE_BUCKET).toBe("aurora-media");
  });
});

describe("localPathToKey", () => {
  it("maps a local asset path to a folder-prefixed key", () => {
    expect(localPathToKey("/images/products/coat.webp")).toBe(
      "products/coat.webp",
    );
    expect(localPathToKey("/images/lookbook/slide-1.webp")).toBe(
      "lookbook/slide-1.webp",
    );
  });

  it("rejects non-image paths and traversal", () => {
    expect(localPathToKey("/other/coat.webp")).toBeNull();
    expect(localPathToKey("https://example.com/images/coat.webp")).toBeNull();
    expect(localPathToKey("/images/../secret.env")).toBeNull();
    expect(localPathToKey("")).toBeNull();
  });
});

describe("buildStorageUrl", () => {
  it("puts the key under the bucket prefix", () => {
    expect(buildStorageUrl("products/coat.webp")).toBe(
      `${BASE_URL}/aurora-media/products/coat.webp`,
    );
  });

  it("encodes segments but keeps slashes", () => {
    expect(buildStorageUrl("products/a b.webp")).toBe(
      `${BASE_URL}/aurora-media/products/a%20b.webp`,
    );
  });
});

describe("urlToStorageKey", () => {
  it("round-trips a built URL", () => {
    const key = "products/coat with space.webp";
    expect(urlToStorageKey(buildStorageUrl(key))).toBe(key);
  });

  it("ignores query strings and fragments", () => {
    expect(urlToStorageKey(`${buildStorageUrl("products/a.webp")}?v=2`)).toBe(
      "products/a.webp",
    );
  });

  it("accepts local paths stored as a seeding fallback", () => {
    expect(urlToStorageKey("/images/editorial/story.webp")).toBe(
      "editorial/story.webp",
    );
  });

  it("returns null for foreign hosts and unrelated values", () => {
    expect(urlToStorageKey("https://example.com/aurora-media/a.webp")).toBeNull();
    expect(urlToStorageKey("/api/storage/buckets/product-media/objects/x")).toBeNull();
    expect(urlToStorageKey("")).toBeNull();
  });
});

describe("resolveMediaUrl", () => {
  it("resolves local paths and leaves URLs alone", () => {
    expect(resolveMediaUrl("/images/products/coat.webp")).toBe(
      `${BASE_URL}/aurora-media/products/coat.webp`,
    );
    expect(resolveMediaUrl(`${BASE_URL}/aurora-media/products/coat.webp`)).toBe(
      `${BASE_URL}/aurora-media/products/coat.webp`,
    );
  });
});
