/**
 * Aurora — src/utils/storage.server.ts
 *
 * Server-only S3 client for Neon Object Storage. The client is created lazily
 * so importing this module (for example during a build) never requires
 * credentials that are only needed when an upload or delete actually happens.
 */

import "server-only";

import {
  DeleteObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { STORAGE_BUCKET, buildStorageUrl } from "@/utils/storage-url";

let client: S3Client | null = null;

/** Returns the shared S3 client, creating it on first use. */
function getStorageClient(): S3Client {
  if (client) return client;

  const endpoint = process.env.AWS_ENDPOINT_URL_S3;
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;

  const missing = [
    !endpoint && "AWS_ENDPOINT_URL_S3",
    !accessKeyId && "AWS_ACCESS_KEY_ID",
    !secretAccessKey && "AWS_SECRET_ACCESS_KEY",
  ].filter(Boolean);

  if (missing.length > 0) {
    throw new Error(
      `Object storage is not configured (missing ${missing.join(", ")}). Run scripts/neon-bootstrap.mts.`,
    );
  }

  client = new S3Client({
    region: process.env.AWS_REGION || "us-east-1",
    endpoint,
    credentials: {
      accessKeyId: accessKeyId as string,
      secretAccessKey: secretAccessKey as string,
    },
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });

  return client;
}

/**
 * Uploads an object and returns its public URL.
 * Media is immutable once written, so it can be cached forever: callers
 * generate a fresh key per upload instead of overwriting one.
 */
export async function uploadObject(
  key: string,
  body: Uint8Array,
  contentType: string,
): Promise<{ key: string; url: string }> {
  await getStorageClient().send(
    new PutObjectCommand({
      Bucket: STORAGE_BUCKET,
      Key: key,
      Body: body,
      ContentType: contentType,
      CacheControl: "public, max-age=31536000, immutable",
    }),
  );

  return { key, url: buildStorageUrl(key) };
}

/** Deletes an object. S3 treats a missing key as success. */
export async function deleteObject(key: string): Promise<void> {
  await getStorageClient().send(
    new DeleteObjectCommand({ Bucket: STORAGE_BUCKET, Key: key }),
  );
}
