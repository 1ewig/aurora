/**
 * Aurora — src/utils/storage-url.ts
 *
 * Pure mapping between local asset paths, object keys and public URLs for the
 * single Neon Object Storage bucket. No Node or Next imports, so the admin
 * routes, the seed scripts and tests all share it.
 *
 * Key layout mirrors `public/images`, one folder prefix per media family:
 *   /images/products/x.webp  -> products/x.webp
 *   /images/lookbook/x.webp  -> lookbook/x.webp
 *   ...and the same for editorial, materials and categories.
 *
 * Public URL:
 *   {NEXT_PUBLIC_STORAGE_BASE_URL}/{STORAGE_BUCKET}/{key}
 */

/** Bucket that holds every media object. */
export const STORAGE_BUCKET = process.env.STORAGE_BUCKET || "aurora-media";

/** Public base URL of the storage endpoint, without a trailing slash. */
export function storageBaseUrl(): string {
  return (process.env.NEXT_PUBLIC_STORAGE_BASE_URL || "").replace(/\/+$/, "");
}

/**
 * Converts a local `/images/...` path to its object key.
 * Returns null for anything that is not a local image path.
 */
export function localPathToKey(localPath: string): string | null {
  if (typeof localPath !== "string") return null;
  const trimmed = localPath.trim();
  if (!trimmed.startsWith("/images/")) return null;
  const key = trimmed.slice("/images/".length);
  if (!key || key.includes("..")) return null;
  return key;
}

/** Encodes an object key for use in a URL, keeping the slashes literal. */
function encodeKey(key: string): string {
  return key
    .split("/")
    .filter((segment) => segment.length > 0)
    .map(encodeURIComponent)
    .join("/");
}

/** Builds the public URL for an object key. */
export function buildStorageUrl(key: string): string {
  const base = storageBaseUrl();
  if (!base) return `/${STORAGE_BUCKET}/${encodeKey(key)}`;
  return `${base}/${STORAGE_BUCKET}/${encodeKey(key)}`;
}

/**
 * Extracts the object key from a stored URL.
 * Accepts both storage URLs and local `/images/...` paths (which are stored
 * when an asset file was missing at seed time). Returns null for anything else.
 */
export function urlToStorageKey(url: string): string | null {
  if (typeof url !== "string" || !url.trim()) return null;
  const trimmed = url.trim();

  const base = storageBaseUrl();
  if (base) {
    const prefix = `${base}/${STORAGE_BUCKET}/`;
    if (trimmed.startsWith(prefix)) {
      const raw = trimmed.slice(prefix.length).split(/[?#]/)[0];
      if (!raw) return null;
      try {
        return raw.split("/").map(decodeURIComponent).join("/");
      } catch {
        return raw;
      }
    }
  }

  return localPathToKey(trimmed);
}

/**
 * Resolves a local image path to its public storage URL.
 * Values that are already URLs are returned unchanged.
 */
export function resolveMediaUrl(pathOrUrl: string): string {
  const key = localPathToKey(pathOrUrl);
  return key ? buildStorageUrl(key) : pathOrUrl;
}
