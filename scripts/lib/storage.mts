/**
 * Aurora — scripts/lib/storage.mts
 *
 * Shared S3 helpers for the provisioning and seeding scripts. Reads the same
 * `AWS_*` / `STORAGE_BUCKET` variables the app uses, so a bucket verified by
 * scripts/neon-bootstrap.mts is the bucket these scripts write to.
 *
 * Values are read when a helper is called, not at import time, so the scripts
 * can load `.env.local` first.
 */

import {
  DeleteObjectsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import * as fs from "fs";
import * as path from "path";

/** Media prefixes inside the single bucket, mirroring `public/images`. */
export const MEDIA_PREFIXES = [
  "products/",
  "lookbook/",
  "editorial/",
  "materials/",
  "categories/",
] as const;

export function bucketName(): string {
  return process.env.STORAGE_BUCKET || "aurora-media";
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} is not set. Run scripts/neon-bootstrap.mts, or copy the Neon storage block into .env.local.`,
    );
  }
  return value;
}

/** Builds an S3 client from the environment. */
export function createStorageClient(): S3Client {
  return new S3Client({
    region: process.env.AWS_REGION || "us-east-1",
    endpoint: requireEnv("AWS_ENDPOINT_URL_S3"),
    credentials: {
      accessKeyId: requireEnv("AWS_ACCESS_KEY_ID"),
      secretAccessKey: requireEnv("AWS_SECRET_ACCESS_KEY"),
    },
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
}

/** Public URL for an object key. */
export function buildStorageUrl(key: string): string {
  const base = (process.env.NEXT_PUBLIC_STORAGE_BASE_URL || "").replace(
    /\/+$/,
    "",
  );
  const encoded = key
    .split("/")
    .filter((segment) => segment.length > 0)
    .map(encodeURIComponent)
    .join("/");
  return `${base}/${bucketName()}/${encoded}`;
}

/** `/images/products/x.webp` becomes `products/x.webp`. */
export function localPathToKey(localPath: string): string {
  return localPath.replace(/^\/?images\//, "");
}

const MIME_TYPES: Record<string, string> = {
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".gif": "image/gif",
};

/** Content type for a file, by extension. */
export function getMimeType(filePath: string): string {
  return (
    MIME_TYPES[path.extname(filePath).toLowerCase()] ||
    "application/octet-stream"
  );
}

/** Lists every object key in the bucket. */
export async function listKeys(s3: S3Client): Promise<Set<string>> {
  const keys = new Set<string>();
  let token: string | undefined;

  do {
    const page = await s3.send(
      new ListObjectsV2Command({
        Bucket: bucketName(),
        ContinuationToken: token,
      }),
    );
    for (const object of page.Contents ?? []) {
      if (object.Key) keys.add(object.Key);
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);

  return keys;
}

/** Uploads a local file to `key`. */
export async function putFile(
  s3: S3Client,
  key: string,
  filePath: string,
): Promise<void> {
  await s3.send(
    new PutObjectCommand({
      Bucket: bucketName(),
      Key: key,
      Body: fs.readFileSync(filePath),
      ContentType: getMimeType(filePath),
      CacheControl: "public, max-age=31536000, immutable",
    }),
  );
}

/** Deletes the given keys in batches of 1000 (the S3 limit per request). */
export async function deleteKeys(
  s3: S3Client,
  keys: string[],
): Promise<number> {
  let deleted = 0;
  for (let i = 0; i < keys.length; i += 1000) {
    const batch = keys.slice(i, i + 1000);
    await s3.send(
      new DeleteObjectsCommand({
        Bucket: bucketName(),
        Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
      }),
    );
    deleted += batch.length;
  }
  return deleted;
}

/** Deletes every media object (all known prefixes) in the bucket. */
export async function clearMedia(s3: S3Client): Promise<number> {
  const keys = await listKeys(s3);
  const media = [...keys].filter((key) =>
    MEDIA_PREFIXES.some((prefix) => key.startsWith(prefix)),
  );
  return deleteKeys(s3, media);
}
