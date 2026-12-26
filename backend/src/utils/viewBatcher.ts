import { pgPool } from "../prisma/db";

/**
 * Write-behind view counter batcher.
 *
 * Why: Every individual `UPDATE upload SET "viewCount" = ...` wakes Neon compute,
 * writes WAL, creates dead tuples (bloat), and risks lost increments under concurrency.
 *
 * Instead, deltas accumulate in memory and flush atomically in a SINGLE SQL statement
 * only when there are dirty counts (zero DB queries when idle so Neon can scale to zero).
 */
const FLUSH_INTERVAL_MS = 30_000;
const MAX_PENDING_KEYS = 200;

const pendingDeltas = new Map<string, number>();
let flushTimer: ReturnType<typeof setInterval> | null = null;
let isFlushing = false;

export function queueViewIncrement(videoId: string): void {
  if (!videoId) return;
  pendingDeltas.set(videoId, (pendingDeltas.get(videoId) ?? 0) + 1);

  if (pendingDeltas.size >= MAX_PENDING_KEYS) {
    void flushViewIncrements();
    return;
  }

  if (!flushTimer) {
    flushTimer = setInterval(() => {
      void flushViewIncrements();
    }, FLUSH_INTERVAL_MS);
    flushTimer.unref?.();
  }
}

export function getPendingViewDelta(videoId: string): number {
  return pendingDeltas.get(videoId) ?? 0;
}

export async function flushViewIncrements(): Promise<number> {
  if (isFlushing || pendingDeltas.size === 0) return 0;
  isFlushing = true;

  // Snapshot and clear immediately so concurrent increments keep accumulating cleanly
  const batch = Array.from(pendingDeltas.entries());
  pendingDeltas.clear();

  try {
    const values: unknown[] = [];
    const tuples: string[] = [];
    batch.forEach(([id, delta], idx) => {
      const p1 = idx * 2 + 1;
      const p2 = idx * 2 + 2;
      tuples.push(`($${p1}::text, $${p2}::int)`);
      values.push(id, delta);
    });

    await pgPool.query(
      `
      UPDATE public.upload AS u
      SET "viewCount" = u."viewCount" + v.delta
      FROM (VALUES ${tuples.join(", ")}) AS v(id, delta)
      WHERE u.id = v.id
        AND u."isDeleted" = false;
      `,
      values,
    );

    return batch.length;
  } catch (err: any) {
    // Re-queue deltas on transient error so counts are never silently lost
    for (const [id, delta] of batch) {
      pendingDeltas.set(id, (pendingDeltas.get(id) ?? 0) + delta);
    }
    console.warn("[ViewBatcher] Flush deferred:", err?.message || err);
    return 0;
  } finally {
    isFlushing = false;
    if (pendingDeltas.size === 0 && flushTimer) {
      clearInterval(flushTimer);
      flushTimer = null;
    }
  }
}

export function stopViewBatcherTimer(): void {
  if (flushTimer) {
    clearInterval(flushTimer);
    flushTimer = null;
  }
}
