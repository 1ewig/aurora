/**
 * Aurora — __tests__/utils/cleanup.test.ts
 *
 * Expired reservation and rate-limit sweeping used by the checkout route.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const mockQuery = vi.fn();

vi.mock("@/utils/db", () => ({
  pool: { query: (...args: unknown[]) => mockQuery(...args) },
}));

vi.mock("next/server", () => ({
  after: vi.fn(),
}));

const { purgeExpiredRows, shouldCleanup, CLEANUP_SAMPLE_RATE } = await import(
  "@/utils/cleanup"
);

beforeEach(() => {
  mockQuery.mockReset().mockResolvedValue({ rows: [] });
});

describe("purgeExpiredRows", () => {
  it("deletes expired reservations and stale rate limits", async () => {
    await purgeExpiredRows();

    expect(mockQuery).toHaveBeenCalledTimes(2);
    expect(mockQuery.mock.calls[0][0]).toContain("DELETE FROM product_reservations");
    expect(mockQuery.mock.calls[0][0]).toContain("expires_at < now()");
    expect(mockQuery.mock.calls[1][0]).toContain("DELETE FROM rate_limits");
    expect(mockQuery.mock.calls[1][0]).toContain("interval '1 hour'");
  });

  it("swallows failures so housekeeping cannot break checkout", async () => {
    mockQuery.mockRejectedValue(new Error("connection reset"));
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(purgeExpiredRows()).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalled();

    spy.mockRestore();
  });

  it("still attempts the second delete when the first fails", async () => {
    mockQuery
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({ rows: [] });
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});

    await purgeExpiredRows();

    expect(mockQuery).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });
});

describe("shouldCleanup", () => {
  it("samples a small share of requests", () => {
    expect(CLEANUP_SAMPLE_RATE).toBeGreaterThan(0);
    expect(CLEANUP_SAMPLE_RATE).toBeLessThan(0.5);
    expect(shouldCleanup(0)).toBe(true);
    expect(shouldCleanup(CLEANUP_SAMPLE_RATE)).toBe(false);
    expect(shouldCleanup(0.99)).toBe(false);
  });
});
