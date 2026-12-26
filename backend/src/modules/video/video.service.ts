import { db, pgPool } from "../../prisma/db";
import { AppError } from "../../utils/AppError";
import * as storageService from "../../services/storageService";
import {
  STORAGE_PROCESSED_BUCKET,
  STORAGE_RAW_BUCKET,
  STORAGE_THUMBNAILS_BUCKET,
  ADMIN_EMAILS,
  isStorageConfigured,
} from "../../config/config";
import {
  publishVideoSchema,
  updateVideoSchema,
  type PublishVideoInput,
  type UpdateVideoInput,
} from "./video.schema";
import * as interactionService from "../interaction/interaction.service";
import { invalidatePublicVideoCaches, queryCache } from "../../utils/memoryCache";
import { getPendingViewDelta, queueViewIncrement } from "../../utils/viewBatcher";

const { Upload, Channel, Video, User, Interaction, Comment, WatchHistory } = db.orm.public;

// In-memory sliding view cooldown cache: `${clientIdentifier}:${videoId}` -> timestamp
const viewCooldownMap = new Map<string, number>();

export function shouldIncrementView(clientIdentifier: string, videoId: string): boolean {
  const key = `${clientIdentifier}:${videoId}`;
  const now = Date.now();
  const lastTime = viewCooldownMap.get(key);
  // Cooldown window: 60 seconds (prevents rapid polling/refresh inflation)
  if (lastTime && now - lastTime < 60000) {
    return false;
  }
  viewCooldownMap.set(key, now);
  // Prune cache periodically
  if (viewCooldownMap.size > 10000) {
    const cutoff = now - 60000;
    for (const [k, time] of viewCooldownMap.entries()) {
      if (time < cutoff) viewCooldownMap.delete(k);
    }
  }
  return true;
}

export interface GetVideoOptions {
  clientIdentifier?: string;
  recordView?: boolean;
}

export async function publishVideo(input: PublishVideoInput, userId: string) {
  const data = publishVideoSchema.parse(input);

  const channel = await Channel.where({ userId }).first();
  if (!channel) {
    throw new AppError("Channel not found for this user.", 404, "CHANNEL_NOT_FOUND");
  }

  const upload = await Upload.where({ id: data.uploadId, isDeleted: false }).first();
  if (!upload) {
    throw new AppError("Upload record not found.", 404, "UPLOAD_NOT_FOUND");
  }

  if (upload.channelId !== channel.id) {
    throw new AppError("You do not own this upload.", 403, "FORBIDDEN");
  }

  // Publication gate: an upload can be published if it is COMPLETED and has either HLS manifest or raw video renditions
  if (upload.processingStatus !== "COMPLETED") {
    throw new AppError(
      `Cannot publish upload with status '${upload.processingStatus}'. Video upload must be COMPLETED before publication.`,
      409,
      "PROCESSING_NOT_COMPLETED",
    );
  }

  const videoRecords = await Video.where({ uploadId: data.uploadId }).all();
  const hasPlayableSource = Boolean(upload.hlsManifestUrl) || (videoRecords && videoRecords.length > 0);
  if (!hasPlayableSource) {
    throw new AppError(
      "Cannot publish upload: No playable video asset found.",
      409,
      "MEDIA_NOT_FOUND",
    );
  }

  const published = await Upload.where({ id: data.uploadId }).updateFirst({
    ...(data.title ? { title: data.title } : {}),
    ...(data.description !== undefined ? { description: data.description || null } : {}),
    ...(data.thumbnailUrl !== undefined ? { thumbnailUrl: data.thumbnailUrl || null } : {}),
    visibility: data.visibility || upload.visibility || "PUBLIC",
    processingStatus: "COMPLETED",
  });

  invalidatePublicVideoCaches(data.uploadId);
  return published;
}

export async function getVideoById(
  videoId: string,
  currentUserId?: string,
  options: GetVideoOptions = {},
) {
  const cacheKey = `video:${videoId}`;

  const loadVideo = async () => {
    const found = await Upload.where({ id: videoId, isDeleted: false })
      .include("channel", (c) =>
        c.select("id", "userId", "handle", "channelName", "profilePictureUrl"),
      )
      .include("videos", (v) => v.select("id", "resolution", "url"))
      .include("comments", (c) => c.count())
      .include("interactions", (i) => i.count())
      .first();

    if (!found) {
      throw new AppError("Video not found.", 404, "VIDEO_NOT_FOUND");
    }

    const isReady =
      found.processingStatus === "COMPLETED" &&
      (Boolean(found.hlsManifestUrl) || (found.videos && found.videos.length > 0));

    // Resolve signed URLs for direct playback (cached inside storageService)
    const resolvedVideos = await Promise.all(
      (found.videos || []).map(async (v) => {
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
                86400, // 24-hour signed playback token
              );
            }
          } catch {
            // Keep existing URL if signing fails
          }
        }
        return {
          ...v,
          url: streamUrl,
        };
      }),
    );

    return {
      ...found,
      videos: resolvedVideos,
      isReady,
    };
  };

  let video: Awaited<ReturnType<typeof loadVideo>>;
  const cached = queryCache.get<Awaited<ReturnType<typeof loadVideo>>>(cacheKey);
  if (cached && cached.value.visibility === "PUBLIC" && cached.value.processingStatus === "COMPLETED") {
    video = cached.value;
    if (cached.isStale) {
      void queryCache.getOrLoad(cacheKey, loadVideo, { ttlMs: 60_000, swrMs: 180_000 }).catch(() => {});
    }
  } else {
    video = await loadVideo();
    // Only cache PUBLIC, COMPLETED videos so private/draft records never enter shared cache
    if (video.visibility === "PUBLIC" && video.processingStatus === "COMPLETED") {
      queryCache.set(cacheKey, video, 60_000, 180_000);
    }
  }

  // Authorization gate for private videos: only the channel owner can access
  if (video.visibility === "PRIVATE") {
    if (!currentUserId || video.channel?.userId !== currentUserId) {
      throw new AppError("This video is private.", 403, "PRIVATE_VIDEO");
    }
  }

  // Batched write-behind view increment (debounced 60s per client, flushed every 30s atomically)
  let pendingDelta = getPendingViewDelta(videoId);
  if (options.recordView && options.clientIdentifier) {
    if (shouldIncrementView(options.clientIdentifier, videoId)) {
      queueViewIncrement(videoId);
      pendingDelta += 1;
    }
  }

  return {
    ...video,
    viewCount: video.viewCount + pendingDelta,
  };
}

export async function updateVideo(
  videoId: string,
  input: UpdateVideoInput,
  userId: string,
) {
  const data = updateVideoSchema.parse(input);

  const video = await Upload.where({ id: videoId, isDeleted: false })
    .include("channel", (c) => c.select("id", "userId"))
    .first();

  if (!video) {
    throw new AppError("Video not found.", 404, "VIDEO_NOT_FOUND");
  }

  if (video.channel?.userId !== userId) {
    throw new AppError("You do not have permission to update this video.", 403, "FORBIDDEN");
  }

  const updated = await Upload.where({ id: videoId }).updateFirst({
    ...(data.title ? { title: data.title } : {}),
    ...(data.description !== undefined ? { description: data.description || null } : {}),
    ...(data.thumbnailUrl !== undefined ? { thumbnailUrl: data.thumbnailUrl || null } : {}),
    ...(data.visibility ? { visibility: data.visibility } : {}),
  });

  invalidatePublicVideoCaches(videoId);
  return updated;
}

export async function deleteVideo(videoId: string, userId: string, userEmail?: string) {
  if (!videoId || typeof videoId !== "string") {
    throw new AppError("Invalid video ID.", 400, "INVALID_ID");
  }

  // Look up video/upload record with channel and video renditions
  const video = await Upload.where({ id: videoId })
    .include("channel", (c) => c.select("id", "userId"))
    .include("videos", (v) => v.select("id", "resolution", "url"))
    .first();

  if (!video) {
    throw new AppError("Video not found.", 404, "VIDEO_NOT_FOUND");
  }

  const isOwner = video.channel?.userId === userId;
  const isAdmin = Boolean(userEmail && ADMIN_EMAILS.includes(userEmail.toLowerCase()));

  if (!isOwner && !isAdmin) {
    throw new AppError("You do not have permission to delete this video.", 403, "FORBIDDEN");
  }

  // Step 1: Immediately hide the video from public queries/feeds
  await Upload.where({ id: videoId }).updateFirst({
    isDeleted: true,
    visibility: "PRIVATE",
  });

  // Step 2: Remove all storage objects (raw ingests, HLS manifests & segments, MP4 renditions, thumbnails)
  const renditionUrls = (video.videos || []).map((v) => v.url).filter(Boolean);
  await storageService.deleteAllVideoAssets(video.channel!.id, videoId, {
    renditionUrls,
    thumbnailUrl: video.thumbnailUrl,
  });

  // Step 3: Hard-delete child records and upload record within a PostgreSQL transaction
  let txSucceeded = false;
  try {
    const client = await pgPool.connect();
    try {
      await client.query("BEGIN");
      await client.query('DELETE FROM "comment" WHERE "uploadId" = $1', [videoId]);
      await client.query('DELETE FROM "interaction" WHERE "uploadId" = $1', [videoId]);
      await client.query('DELETE FROM "watchHistory" WHERE "uploadId" = $1', [videoId]);
      await client.query('DELETE FROM "video" WHERE "uploadId" = $1', [videoId]);
      await client.query('DELETE FROM "upload" WHERE "id" = $1', [videoId]);
      await client.query("COMMIT");
      txSucceeded = true;
    } catch (txErr: any) {
      await client.query("ROLLBACK");
      throw txErr;
    } finally {
      client.release();
    }
  } catch (poolErr: any) {
    // If direct pgPool transaction is unavailable (e.g. mock unit test environment), fallback to ORM queries
    if (!txSucceeded) {
      try {
        await Comment.where({ uploadId: videoId }).deleteAndCount().catch(() => {});
        await Interaction.where({ uploadId: videoId }).deleteAndCount().catch(() => {});
        await WatchHistory.where({ uploadId: videoId }).deleteAndCount().catch(() => {});
        await Video.where({ uploadId: videoId }).deleteAndCount().catch(() => {});
        await Upload.where({ id: videoId }).deleteFirst();
      } catch (ormErr: any) {
        throw new AppError(
          `Failed to complete database deletion: ${ormErr.message}`,
          500,
          "DATABASE_DELETE_ERROR",
        );
      }
    }
  }

  invalidatePublicVideoCaches(videoId);
  return {
    success: true,
    videoId,
    message: "Video and all associated files have been permanently deleted.",
  };
}

export async function getPlayback(videoId: string, currentUserId?: string) {
  const video = await Upload.where({ id: videoId, isDeleted: false })
    .include("channel", (c) =>
      c.select("id", "userId", "handle", "channelName", "profilePictureUrl"),
    )
    .include("videos", (v) => v.select("id", "resolution", "url"))
    .first();

  if (!video) {
    throw new AppError("Video not found.", 404, "VIDEO_NOT_FOUND");
  }

  // Server-side authorization check for private playback
  if (video.visibility === "PRIVATE") {
    if (!currentUserId || video.channel?.userId !== currentUserId) {
      throw new AppError("This video is private.", 403, "PRIVATE_VIDEO");
    }
  }

  const isReady =
    video.processingStatus === "COMPLETED" &&
    (Boolean(video.hlsManifestUrl) || (video.videos && video.videos.length > 0));

  const resolvedRenditions = await Promise.all(
    (video.videos || []).map(async (v) => {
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
        } catch {
          // Keep existing URL if signing fails
        }
      }
      return {
        id: v.id,
        resolution: v.resolution,
        url: streamUrl,
      };
    }),
  );

  return {
    videoId: video.id,
    title: video.title,
    description: video.description,
    thumbnailUrl: video.thumbnailUrl,
    streamType: video.hlsManifestUrl ? "HLS" : "DIRECT",
    hlsManifestUrl: video.hlsManifestUrl,
    manifestRoute: `/api/v1/videos/${video.id}/manifest`,
    processingStatus: video.processingStatus,
    isReady,
    visibility: video.visibility,
    renditions: resolvedRenditions,
    channel: video.channel
      ? {
          id: video.channel.id,
          handle: video.channel.handle,
          channelName: video.channel.channelName,
          profilePictureUrl: video.channel.profilePictureUrl,
        }
      : null,
  };
}

export async function getManifest(videoId: string, currentUserId?: string) {
  const video = await Upload.where({ id: videoId, isDeleted: false })
    .include("channel", (c) => c.select("id", "userId"))
    .first();

  if (!video) {
    throw new AppError("Video not found.", 404, "VIDEO_NOT_FOUND");
  }

  // Authorization gate for private video manifests
  if (video.visibility === "PRIVATE") {
    if (!currentUserId || video.channel?.userId !== currentUserId) {
      throw new AppError("This video is private.", 403, "PRIVATE_VIDEO");
    }
  }

  if (video.processingStatus !== "COMPLETED" || !video.hlsManifestUrl) {
    throw new AppError(
      video.processingStatus === "FAILED"
        ? "Video processing failed. HLS manifest is not available."
        : "Video is still processing. HLS manifest is not yet available.",
      video.processingStatus === "FAILED" ? 422 : 409,
      "MANIFEST_NOT_READY",
    );
  }

  return {
    videoId: video.id,
    manifestUrl: video.hlsManifestUrl,
    visibility: video.visibility,
  };
}

export async function likeVideo(videoId: string, userId: string) {
  return await interactionService.setInteraction(videoId, userId, { type: "LIKE" });
}

export async function unlikeVideo(videoId: string, userId: string) {
  return await interactionService.removeInteraction(videoId, userId);
}

export async function getVideoLikeStatus(videoId: string, userId?: string) {
  return await interactionService.getInteractionCounts(videoId, userId);
}

export async function getThumbnailPresignedUrl(
  videoId: string,
  input: { fileName: string; contentType: string },
  userId: string,
) {
  const video = await Upload.where({ id: videoId, isDeleted: false })
    .include("channel", (c) => c.select("id", "userId"))
    .first();

  if (!video) {
    throw new AppError("Video not found.", 404);
  }

  if (video.channel?.userId !== userId) {
    throw new AppError("Unauthorized.", 403);
  }

  if (!isStorageConfigured()) {
    throw new AppError(
      "Storage service is not configured. Please verify SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
      500,
      "STORAGE_NOT_CONFIGURED",
    );
  }

  const key = storageService.generateThumbnailKey(video.channel!.id, videoId, input.fileName);
  const signed = await storageService.createSignedUploadUrl(STORAGE_THUMBNAILS_BUCKET, key);
  const publicUrl = storageService.getPublicUrl(STORAGE_THUMBNAILS_BUCKET, key);

  return {
    videoId,
    uploadUrl: signed.signedUrl,
    publicUrl,
    key,
    bucket: STORAGE_THUMBNAILS_BUCKET,
    token: signed.token,
    headers: {
      "Content-Type": input.contentType,
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  };
}


export async function finalizeThumbnail(
  videoId: string,
  thumbnailUrl: string,
  userId: string,
) {
  const video = await Upload.where({ id: videoId, isDeleted: false })
    .include("channel", (c) => c.select("id", "userId"))
    .first();

  if (!video) {
    throw new AppError("Video not found.", 404);
  }

  if (video.channel?.userId !== userId) {
    throw new AppError("Unauthorized.", 403);
  }

  const updated = await Upload.where({ id: videoId }).updateFirst({ thumbnailUrl });
  invalidatePublicVideoCaches(videoId);
  return updated;
}

export interface VideoDownloadResult {
  videoId: string;
  title: string;
  resolution: string;
  downloadUrl: string;
  fileName: string;
  expiresInSeconds: number;
  availableResolutions: string[];
}

/**
 * Validates permissions, checks video readiness, resolves the requested/best MP4 rendition,
 * and creates a short-lived Supabase signed download URL with Content-Disposition attachment.
 */
export async function getVideoDownload(
  videoId: string,
  requestedQuality?: string,
  currentUserId?: string,
): Promise<VideoDownloadResult> {
  const video = await Upload.where({ id: videoId, isDeleted: false })
    .include("channel", (c) =>
      c.select("id", "userId", "handle", "channelName", "profilePictureUrl"),
    )
    .include("videos", (v) => v.select("id", "resolution", "url"))
    .first();

  if (!video) {
    throw new AppError("Video not found.", 404, "VIDEO_NOT_FOUND");
  }

  // Server-side authorization check for private video downloads
  if (video.visibility === "PRIVATE") {
    if (!currentUserId || video.channel?.userId !== currentUserId) {
      throw new AppError("This video is private.", 403, "PRIVATE_VIDEO");
    }
  }

  // Ensure video processing has succeeded and completed
  if (video.processingStatus !== "COMPLETED") {
    throw new AppError(
      video.processingStatus === "FAILED"
        ? "Video processing failed. Download is not available."
        : "Video is still processing. Download will be available once transcoding completes.",
      video.processingStatus === "FAILED" ? 422 : 409,
      "DOWNLOAD_NOT_READY",
    );
  }

  const renditions = video.videos || [];
  if (renditions.length === 0) {
    throw new AppError(
      "No downloadable renditions found for this video.",
      404,
      "NO_RENDITIONS_AVAILABLE",
    );
  }

  // Helper to parse numeric height from resolution string (e.g. "1080p" -> 1080)
  const parseHeight = (res: string) => {
    const match = res.match(/(\d+)/);
    return match && match[1] ? parseInt(match[1], 10) : 0;
  };

  // Sort renditions descending by resolution height (highest quality first)
  const sortedRenditions = [...renditions].sort(
    (a, b) => parseHeight(b.resolution) - parseHeight(a.resolution),
  );

  let targetRendition = sortedRenditions[0]!;

  if (requestedQuality) {
    const normalizedTarget = requestedQuality.trim().toLowerCase();
    const matched = renditions.find((r) => {
      const rNorm = r.resolution.toLowerCase();
      return (
        rNorm === normalizedTarget ||
        rNorm === `${normalizedTarget}p` ||
        rNorm.replace("p", "") === normalizedTarget.replace("p", "")
      );
    });

    if (!matched) {
      const available = renditions.map((r) => r.resolution).join(", ");
      throw new AppError(
        `Requested quality '${requestedQuality}' is not available. Available qualities: ${available}`,
        400,
        "INVALID_RENDITION",
      );
    }
    targetRendition = matched;
  }

  // Build clean and descriptive MP4 filename
  const cleanTitle = (video.title || "video")
    .trim()
    .replace(/[^a-zA-Z0-9_\-\s]/g, "")
    .replace(/\s+/g, "_")
    .slice(0, 60);
  const downloadFileName = `${cleanTitle}_${targetRendition.resolution}.mp4`;

  // Determine storage key
  const storageKey = storageService.generateMp4Key(
    video.channelId,
    video.id,
    targetRendition.resolution,
  );

  const expiresInSeconds = 300; // 5-minute short-lived download token
  let downloadUrl = "";

  if (isStorageConfigured()) {
    // 1. Check if the progressive MP4 rendition exists in the processed bucket
    const mp4Exists = await storageService.checkFileExists(STORAGE_PROCESSED_BUCKET, storageKey);

    if (mp4Exists) {
      try {
        downloadUrl = await storageService.createSignedDownloadUrl(
          STORAGE_PROCESSED_BUCKET,
          storageKey,
          expiresInSeconds,
          { download: downloadFileName },
        );
      } catch {
        downloadUrl = storageService.getPublicUrl(STORAGE_PROCESSED_BUCKET, storageKey);
      }
    } else {
      // 2. Fallback to raw video in STORAGE_RAW_BUCKET if specific MP4 rendition is not present
      let rawKey = targetRendition.url?.startsWith("raw/")
        ? targetRendition.url
        : targetRendition.url?.includes(`/${STORAGE_RAW_BUCKET}/`)
        ? targetRendition.url.split(`/${STORAGE_RAW_BUCKET}/`)[1]?.split("?")[0]
        : null;

      if (!rawKey) {
        rawKey = await storageService.findRawVideoKey(video.channelId, video.id);
      }

      if (rawKey) {
        try {
          downloadUrl = await storageService.createSignedDownloadUrl(
            STORAGE_RAW_BUCKET,
            decodeURIComponent(rawKey),
            expiresInSeconds,
            { download: downloadFileName },
          );
        } catch {
          downloadUrl = targetRendition.url?.startsWith("http")
            ? targetRendition.url
            : storageService.getPublicUrl(STORAGE_PROCESSED_BUCKET, storageKey);
        }
      } else if (targetRendition.url?.startsWith("http")) {
        downloadUrl = targetRendition.url;
      } else {
        // 3. Fallback to public URL for rendition
        downloadUrl = storageService.getPublicUrl(STORAGE_PROCESSED_BUCKET, storageKey);
      }
    }
  } else {
    // If running in local mock environment without remote Supabase
    downloadUrl = targetRendition.url || storageService.getPublicUrl(STORAGE_PROCESSED_BUCKET, storageKey);
  }

  return {
    videoId: video.id,
    title: video.title,
    resolution: targetRendition.resolution,
    downloadUrl,
    fileName: downloadFileName,
    expiresInSeconds,
    availableResolutions: sortedRenditions.map((r) => r.resolution),
  };
}

