/**
 * Aurora — src/utils/cleanup.ts
 *
 * Housekeeping for the two tables that accumulate rows: expired checkout
 * reservations and old rate-limit windows. InsForge ran this from scheduled
 * database jobs; Neon's pg_cron only runs while the compute is awake, so the
 * checkout route sweeps instead — after the response, and only on a small
 * share of requests.
 *
 * Frequency is not a correctness concern: stock checks already ignore rows
 * with `expires_at <= now()`, and a stale rate-limit row belongs to a past
 * minute. A missed sweep only leaves rows for a later one.
 */

import { after } from "next/server";
import { pool } from "@/utils/db";

/** Share of checkout requests that trigger a sweep. */
export const CLEANUP_SAMPLE_RATE = 0.05;

const DELETE_EXPIRED_RESERVATIONS = `DELETE FROM product_reservations WHERE expires_at < now()`;

const DELETE_STALE_RATE_LIMITS = `DELETE FROM rate_limits WHERE created_at < now() - interval '1 hour'`;

/**
 * Deletes expired reservations and rate-limit windows older than an hour.
 * Never throws: housekeeping must not be able to fail a checkout.
 */
export async function purgeExpiredRows(): Promise<void> {
  try {
    await pool.query(DELETE_EXPIRED_RESERVATIONS);
  } catch (err) {
    console.warn("Failed to purge expired reservations:", err);
  }

  try {
    await pool.query(DELETE_STALE_RATE_LIMITS);
  } catch (err) {
    console.warn("Failed to purge stale rate limits:", err);
  }
}

/** Decides whether this request should sweep. */
export function shouldCleanup(sample: number = Math.random()): boolean {
  return sample < CLEANUP_SAMPLE_RATE;
}

async function maybePurge(): Promise<void> {
  if (!shouldCleanup()) return;
  await purgeExpiredRows();
}

/**
 * Schedules a sampled sweep for after the response has been sent.
 * Outside a request scope (unit tests calling the handler directly) it falls
 * back to running in the background so nothing is lost.
 */
export function scheduleExpiredRowCleanup(): void {
  try {
    after(async () => {
      await maybePurge();
    });
  } catch {
    void maybePurge();
  }
}
