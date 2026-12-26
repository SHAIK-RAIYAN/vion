/**
 * Zero-cost, zero-dependency in-memory cache optimized for free-tier Neon + Render:
 * - O(1) bounded LRU eviction using Map insertion order (strict memory ceiling)
 * - TTL + Stale-While-Revalidate (serves cached value immediately, refreshes async)
 * - Singleflight request coalescing (prevents thundering-herd DB wake-ups)
 * - Prefix invalidation on writes (publish / update / delete)
 */

interface CacheEntry<T> {
  value: T;
  freshUntil: number;
  staleUntil: number;
}

export interface CacheStats {
  hits: number;
  staleHits: number;
  misses: number;
  coalesced: number;
  size: number;
  maxEntries: number;
}

export class LruSwrCache {
  private store = new Map<string, CacheEntry<unknown>>();
  private inflight = new Map<string, Promise<unknown>>();
  private stats = { hits: 0, staleHits: 0, misses: 0, coalesced: 0 };

  constructor(private readonly maxEntries = 500) {}

  get<T>(key: string): { value: T; isStale: boolean } | null {
    const entry = this.store.get(key);
    if (!entry) return null;

    const now = Date.now();
    if (now > entry.staleUntil) {
      this.store.delete(key);
      return null;
    }

    // Refresh LRU position (move to most-recently-used end)
    this.store.delete(key);
    this.store.set(key, entry);

    return {
      value: entry.value as T,
      isStale: now > entry.freshUntil,
    };
  }

  set<T>(key: string, value: T, ttlMs: number, swrMs = 0): void {
    const now = Date.now();
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      // Evict oldest (least recently used) entry
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }

    this.store.set(key, {
      value,
      freshUntil: now + ttlMs,
      staleUntil: now + ttlMs + Math.max(0, swrMs),
    });
  }

  async getOrLoad<T>(
    key: string,
    loader: () => Promise<T>,
    options: { ttlMs: number; swrMs?: number },
  ): Promise<T> {
    const cached = this.get<T>(key);
    if (cached) {
      if (!cached.isStale) {
        this.stats.hits++;
        return cached.value;
      }

      // Serve stale immediately and refresh in background (deduplicated)
      this.stats.staleHits++;
      if (!this.inflight.has(key)) {
        const refresh = loader()
          .then((fresh) => {
            this.set(key, fresh, options.ttlMs, options.swrMs ?? 0);
            return fresh;
          })
          .catch(() => cached.value)
          .finally(() => {
            this.inflight.delete(key);
          });
        this.inflight.set(key, refresh);
      }
      return cached.value;
    }

    // Singleflight: coalesce concurrent cache misses into one DB query
    const pending = this.inflight.get(key) as Promise<T> | undefined;
    if (pending) {
      this.stats.coalesced++;
      return pending;
    }

    this.stats.misses++;
    const promise = loader()
      .then((value) => {
        this.set(key, value, options.ttlMs, options.swrMs ?? 0);
        return value;
      })
      .finally(() => {
        this.inflight.delete(key);
      });

    this.inflight.set(key, promise);
    return promise;
  }

  delete(key: string): void {
    this.store.delete(key);
  }

  invalidatePrefix(prefix: string): number {
    let removed = 0;
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
        removed++;
      }
    }
    return removed;
  }

  clear(): void {
    this.store.clear();
    this.inflight.clear();
  }

  getStats(): CacheStats {
    return {
      ...this.stats,
      size: this.store.size,
      maxEntries: this.maxEntries,
    };
  }
}

// Shared bounded caches tuned for low memory footprint on Render free tier
export const queryCache = new LruSwrCache(400);
export const signedUrlCache = new LruSwrCache(600);

export function invalidatePublicVideoCaches(videoId?: string): void {
  queryCache.invalidatePrefix("feed:");
  queryCache.invalidatePrefix("search:");
  queryCache.invalidatePrefix("suggestions:");
  if (videoId) {
    queryCache.delete(`video:${videoId}`);
  } else {
    queryCache.invalidatePrefix("video:");
  }
}
