import { db } from "../../prisma/db";
import { getPaginationMeta, type Pagination } from "../../utils/pagination";
import * as storageService from "../../services/storageService";
import { STORAGE_RAW_BUCKET, isStorageConfigured } from "../../config/config";
import { queryCache } from "../../utils/memoryCache";

const { Upload, Subscription } = db.orm.public;

export async function getFeed(
  pagination: Pagination & { cursor?: string; feed?: "all" | "subscriptions" },
  currentUserId?: string,
) {
  const { page, limit, cursor, feed } = pagination;

  // Cache public anonymous feed pages with TTL 45s + SWR 120s + singleflight coalescing
  if (feed !== "subscriptions") {
    const cacheKey = `feed:all:p${page}:l${limit}:c${cursor || ""}`;
    return queryCache.getOrLoad(
      cacheKey,
      () => fetchFeedFromDb({ page, limit, cursor, feed }, undefined),
      { ttlMs: 45_000, swrMs: 120_000 },
    );
  }

  return fetchFeedFromDb({ page, limit, cursor, feed }, currentUserId);
}

async function fetchFeedFromDb(
  pagination: Pagination & { cursor?: string; feed?: "all" | "subscriptions" },
  currentUserId?: string,
) {
  const { page, limit, cursor, feed } = pagination;
  const offset = (page - 1) * limit;

  let subscribedChannelIds: string[] | null = null;
  if (feed === "subscriptions") {
    if (!currentUserId) {
      return {
        items: [],
        nextCursor: null,
        pagination: getPaginationMeta(0, page, limit),
      };
    }
    const userSubs = await Subscription.where({ subscriberId: currentUserId }).all();
    subscribedChannelIds = userSubs.map((s) => s.channelId);
    if (subscribedChannelIds.length === 0) {
      return {
        items: [],
        nextCursor: null,
        pagination: getPaginationMeta(0, page, limit),
      };
    }
  }

  let cursorCreatedAt: string | null = null;
  if (cursor) {
    const cursorUpload = await Upload.where({ id: cursor }).first();
    if (cursorUpload) {
      cursorCreatedAt = cursorUpload.createdAt;
    }
  }

  let baseQuery = Upload.where({
    isDeleted: false,
    visibility: "PUBLIC",
    processingStatus: "COMPLETED",
  });

  if (subscribedChannelIds) {
    baseQuery = baseQuery.where((u) => u.channelId.in(subscribedChannelIds!));
  }

  const queryWithCursor = cursorCreatedAt
    ? baseQuery.where((u) => u.createdAt.lt(cursorCreatedAt!))
    : baseQuery;

  const items = await queryWithCursor
    .include("channel", (c) =>
      c.select("id", "handle", "channelName", "profilePictureUrl"),
    )
    .include("videos", (v) => v.select("id", "resolution", "url"))
    .include("comments", (c) => c.count())
    .include("interactions", (i) => i.count())
    .orderBy([(u) => u.createdAt.desc(), (u) => u.id.desc()])
    .limit(limit)
    .offset(cursor ? 0 : offset)
    .all();

  // Fast path: if on page 1 and fewer than limit returned, total count is exact items length
  let totalCount = items.length;
  if (page > 1 || items.length === limit) {
    const countResult = await baseQuery.aggregate((agg) => ({
      count: agg.count(),
    }));
    totalCount = countResult.count;
  }

  const nextCursor =
    items.length === limit && items[items.length - 1]
      ? items[items.length - 1]!.id
      : null;

  const resolvedItems = await Promise.all(
    items.map(async (item) => {
      const resolvedVideos = await Promise.all(
        (item.videos || []).map(async (v) => {
          let streamUrl = v.url;
          if (!streamUrl.startsWith("http") || streamUrl.includes(`/${STORAGE_RAW_BUCKET}/`)) {
            try {
              const rawKey = streamUrl.startsWith("http")
                ? streamUrl.split(`/${STORAGE_RAW_BUCKET}/`)[1]?.split("?")[0]
                : streamUrl;
              if (rawKey && isStorageConfigured()) {
                streamUrl = await storageService.createSignedDownloadUrl(
                  STORAGE_RAW_BUCKET,
                  decodeURIComponent(rawKey),
                  86400,
                );
              }
            } catch {}
          }
          return { ...v, url: streamUrl };
        })
      );
      return { ...item, videos: resolvedVideos };
    })
  );

  return {
    items: resolvedItems,
    nextCursor,
    pagination: getPaginationMeta(totalCount, page, limit),
  };
}
