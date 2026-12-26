import { describe, expect, it } from "bun:test";
import { LruSwrCache } from "./memoryCache";

describe("LruSwrCache (Neon compute shield)", () => {
  it("evicts least-recently-used entries when bounded capacity is reached", () => {
    const cache = new LruSwrCache(2);
    cache.set("a", 1, 10_000);
    cache.set("b", 2, 10_000);
    // Access 'a' so 'b' becomes LRU
    expect(cache.get("a")?.value).toBe(1);
    cache.set("c", 3, 10_000);

    expect(cache.get("b")).toBeNull();
    expect(cache.get("a")?.value).toBe(1);
    expect(cache.get("c")?.value).toBe(3);
  });

  it("coalesces concurrent cache misses (singleflight) into a single DB loader call", async () => {
    const cache = new LruSwrCache(10);
    let calls = 0;

    const loader = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 30));
      return { ok: true, count: calls };
    };

    const results = await Promise.all([
      cache.getOrLoad("feed:1", loader, { ttlMs: 10_000 }),
      cache.getOrLoad("feed:1", loader, { ttlMs: 10_000 }),
      cache.getOrLoad("feed:1", loader, { ttlMs: 10_000 }),
      cache.getOrLoad("feed:1", loader, { ttlMs: 10_000 }),
    ]);

    expect(calls).toBe(1);
    expect(results.every((r) => r.count === 1)).toBe(true);
    expect(cache.getStats().coalesced).toBe(3);
  });

  it("serves stale value immediately during SWR window and refreshes in background", async () => {
    const cache = new LruSwrCache(10);
    let version = 1;
    cache.set("video:1", { v: version }, 10, 500);
    await new Promise((r) => setTimeout(r, 25));

    const first = await cache.getOrLoad(
      "video:1",
      async () => {
        version = 2;
        return { v: version };
      },
      { ttlMs: 5000, swrMs: 5000 },
    );

    expect(first.v).toBe(1); // served stale immediately
    await new Promise((r) => setTimeout(r, 25));
    expect(cache.get<{ v: number }>("video:1")?.value.v).toBe(2); // refreshed in background
  });

  it("invalidates keys by prefix cleanly", () => {
    const cache = new LruSwrCache(10);
    cache.set("feed:all:p1", [1], 10_000);
    cache.set("feed:all:p2", [2], 10_000);
    cache.set("video:abc", { id: "abc" }, 10_000);

    const removed = cache.invalidatePrefix("feed:");
    expect(removed).toBe(2);
    expect(cache.get("feed:all:p1")).toBeNull();
    expect(cache.get("video:abc")).not.toBeNull();
  });
});
