/**
 * Aurora — src/app/api/admin/media/route.ts
 *
 * POST /api/admin/media — uploads one image to the media bucket.
 *
 * Admin-only. Accepts `multipart/form-data` with a `file` field and an
 * optional `productId`. The image type is decided from the file signature,
 * not from the client-supplied MIME type, and every upload gets a fresh key
 * so media can be cached forever and replaced without stale responses.
 *
 * Responds with `{ key, url }`.
 */

import { NextResponse } from "next/server";
import { requireAdmin } from "@/utils/admin";
import { logAudit } from "@/utils/audit";
import { uploadObject } from "@/utils/storage.server";
import { rethrowIfDynamicServerError } from "@/utils/errors";

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const PRODUCT_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,49}$/i;

/** Detects the image type from its magic bytes. */
function sniffImageType(
  buffer: Uint8Array,
): { mime: string; ext: string } | null {
  if (buffer.length < 12) return null;

  const ascii = (start: number, end: number) =>
    String.fromCharCode(...buffer.subarray(start, end));

  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" };
  }
  if (buffer[0] === 0x89 && ascii(1, 4) === "PNG") {
    return { mime: "image/png", ext: "png" };
  }
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") {
    return { mime: "image/webp", ext: "webp" };
  }
  if (ascii(4, 8) === "ftyp") {
    const brand = ascii(8, 12);
    if (brand === "avif" || brand === "avis") {
      return { mime: "image/avif", ext: "avif" };
    }
  }
  return null;
}

/** Turns a client filename into a safe, lowercase slug. */
function slugifyFilename(name: string): string {
  const base = name.replace(/\.[^.]+$/, "");
  const slug = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug || "image";
}

export async function POST(request: Request) {
  try {
    const { user, error } = await requireAdmin();
    if (error) return error;

    const contentType = request.headers.get("content-type") || "";
    if (!contentType.toLowerCase().includes("multipart/form-data")) {
      return NextResponse.json(
        { error: "Expected multipart/form-data" },
        { status: 415 },
      );
    }

    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return NextResponse.json(
        { error: "Malformed form data" },
        { status: 400 },
      );
    }

    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) {
      return NextResponse.json(
        { error: "A non-empty `file` field is required" },
        { status: 400 },
      );
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json(
        { error: "Image must be 5 MB or smaller" },
        { status: 413 },
      );
    }

    const buffer = new Uint8Array(await file.arrayBuffer());
    const type = sniffImageType(buffer);
    if (!type) {
      return NextResponse.json(
        { error: "Only WebP, JPEG, PNG or AVIF images are supported" },
        { status: 415 },
      );
    }

    const rawProductId = String(form.get("productId") ?? "").trim();
    const folder =
      rawProductId && PRODUCT_ID_PATTERN.test(rawProductId)
        ? rawProductId
        : "temp";
    const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
    const key = `products/${folder}/${slugifyFilename(file.name)}-${suffix}.${type.ext}`;

    const { url } = await uploadObject(key, buffer, type.mime);

    // Audit failures must not fail an upload that already succeeded.
    await logAudit({
      adminId: user.id,
      adminEmail: user.email,
      action: "media.upload",
      targetType: "media",
      targetId: key,
      metadata: { key, size: file.size, contentType: type.mime, folder },
    }).catch((auditError: unknown) => {
      console.warn("Failed to log media upload:", auditError);
    });

    return NextResponse.json({ key, url }, { status: 201 });
  } catch (err: any) {
    rethrowIfDynamicServerError(err);
    console.error("[POST /api/admin/media] Upload failed:", err);
    return NextResponse.json(
      { error: err.message || "Failed to upload image" },
      { status: 500 },
    );
  }
}
