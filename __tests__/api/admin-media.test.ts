/**
 * Aurora — __tests__/api/admin-media.test.ts
 *
 * Tests for POST /api/admin/media: authorization, multipart handling,
 * signature-based type checks, size limits, key layout and audit logging.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const mockRequireAdmin = vi.fn();
const mockUploadObject = vi.fn();
const mockLogAudit = vi.fn();

vi.mock("@/utils/admin", () => ({
  requireAdmin: (...args: unknown[]) => mockRequireAdmin(...args),
}));

vi.mock("@/utils/storage.server", () => ({
  uploadObject: (...args: unknown[]) => mockUploadObject(...args),
  deleteObject: vi.fn(),
}));

vi.mock("@/utils/audit", () => ({
  logAudit: (...args: unknown[]) => mockLogAudit(...args),
}));

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);

function makeUploadRequest(
  file: Blob | null,
  fields: Record<string, string> = {},
): Request {
  const form = new FormData();
  if (file) form.append("file", file, "My Photo.png");
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  return new Request("http://localhost:3000/api/admin/media", {
    method: "POST",
    body: form,
  });
}

async function loadRoute() {
  const mod = await import("@/app/api/admin/media/route");
  return mod.POST as (req: Request) => Promise<Response>;
}

beforeEach(() => {
  vi.resetModules();
  mockRequireAdmin.mockReset();
  mockUploadObject.mockReset();
  mockLogAudit.mockReset();

  mockRequireAdmin.mockResolvedValue({
    user: { id: "admin-1", email: "admin@example.com" },
    error: undefined,
  });
  mockUploadObject.mockResolvedValue({
    key: "products/p1/my-photo-abc12345.png",
    url: "https://storage.test/aurora-media/products/p1/my-photo-abc12345.png",
  });
  mockLogAudit.mockResolvedValue(undefined);
});

describe("POST /api/admin/media", () => {
  it("returns the guard's error when the caller is not an admin", async () => {
    mockRequireAdmin.mockResolvedValue({
      user: null,
      error: Response.json({ error: "Forbidden" }, { status: 403 }),
    });

    const POST = await loadRoute();
    const res = await POST(makeUploadRequest(new File([PNG_BYTES], "a.png", { type: "image/png" })));

    expect(res.status).toBe(403);
    expect(mockUploadObject).not.toHaveBeenCalled();
  });

  it("rejects requests that are not multipart", async () => {
    const POST = await loadRoute();
    const res = await POST(
      new Request("http://localhost:3000/api/admin/media", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }),
    );

    expect(res.status).toBe(415);
  });

  it("requires a file field", async () => {
    const POST = await loadRoute();
    const res = await POST(makeUploadRequest(null));

    expect(res.status).toBe(400);
  });

  it("rejects files larger than 5 MB", async () => {
    const oversized = new File(
      [new Uint8Array(5 * 1024 * 1024 + 1)],
      "huge.png",
      { type: "image/png" },
    );

    const POST = await loadRoute();
    const res = await POST(makeUploadRequest(oversized));

    expect(res.status).toBe(413);
    expect(mockUploadObject).not.toHaveBeenCalled();
  });

  it("rejects content that is not a supported image", async () => {
    const fake = new File([new TextEncoder().encode("not an image")], "x.png", {
      type: "image/png",
    });

    const POST = await loadRoute();
    const res = await POST(makeUploadRequest(fake));

    expect(res.status).toBe(415);
    expect(mockUploadObject).not.toHaveBeenCalled();
  });

  it("uploads under the product prefix using the sniffed type", async () => {
    const POST = await loadRoute();
    const res = await POST(
      makeUploadRequest(new File([WEBP_BYTES], "My Photo.webp"), {
        productId: "p15",
      }),
    );

    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.key).toMatch(/^products\/p15\/my-photo-[0-9a-f]{8}\.webp$/);
    expect(json.url).toBe(
      "https://storage.test/aurora-media/products/p1/my-photo-abc12345.png",
    );

    const [key, body, contentType] = mockUploadObject.mock.calls[0];
    expect(key).toMatch(/^products\/p15\/my-photo-[0-9a-f]{8}\.webp$/);
    expect(Buffer.from(body).subarray(0, 4).toString()).toBe("RIFF");
    expect(contentType).toBe("image/webp");
  });

  it("falls back to the temp prefix for an invalid product id", async () => {
    const POST = await loadRoute();
    const res = await POST(
      makeUploadRequest(new File([PNG_BYTES], "a.png", { type: "image/png" }), {
        productId: "../etc/passwd",
      }),
    );

    expect(res.status).toBe(201);
    expect(mockUploadObject.mock.calls[0][0]).toMatch(/^products\/temp\//);
  });

  it("logs an audit entry and still succeeds if logging fails", async () => {
    mockLogAudit.mockRejectedValue(new Error("audit table is down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const POST = await loadRoute();
    const res = await POST(
      makeUploadRequest(new File([PNG_BYTES], "a.png", { type: "image/png" })),
    );

    expect(res.status).toBe(201);
    expect(mockLogAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        adminId: "admin-1",
        action: "media.upload",
        targetType: "media",
      }),
    );

    warn.mockRestore();
  });
});
