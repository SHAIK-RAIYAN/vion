"use client";

import React, { useEffect, useRef } from "react";
import type { Upload } from "@/types/api";
import { useGSAP } from "@gsap/react";
import { gsap, prefersReducedMotion } from "@/lib/gsap";
import { Play, User as UserIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useViewMode } from "@/context/ViewModeContext";
import { MediaImage } from "@/components/media/MediaImage";
import { videoManager } from "@/lib/videoManager";
import { isTouchPrimaryDevice, shouldAutoplayPreviews } from "@/lib/deviceTier";

interface GalleryGridProps {
  videos: Upload[];
  hasNextPage?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
}

function formatCardDate(dateString: string): string {
  try {
    const d = new Date(dateString);
    if (isNaN(d.getTime())) return "October 2026";
    return d.toLocaleDateString("en-US", {
      month: "short",
      year: "numeric",
    });
  } catch {
    return "October 2026";
  }
}

function resolvePreviewMp4(video: Upload): string | null {
  const renditions = video.videos ?? [];
  const parseHeight = (res?: string) => {
    if (!res) return 9999;
    if (res.toLowerCase() === "4k") return 2160;
    const m = res.match(/(\d+)/);
    return m?.[1] ? parseInt(m[1], 10) : 9999;
  };
  const mp4s = renditions
    .filter((item) => item.url && !item.url.includes(".m3u8"))
    .sort((a, b) => parseHeight(a.resolution) - parseHeight(b.resolution));
  const preferred =
    mp4s.find((item) => item.resolution === "480p") ??
    mp4s.find((item) => item.resolution === "360p") ??
    mp4s.find((item) => parseHeight(item.resolution) <= 720) ??
    mp4s[0];
  return preferred?.url ?? null;
}

function GalleryCardPreview({
  video,
  index,
  topResolution,
}: {
  video: Upload;
  index: number;
  topResolution: string;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const previewUrl = resolvePreviewMp4(video);

  // Register progressive MP4 previews with the centralized playback manager
  useEffect(() => {
    const el = videoRef.current;
    if (!el || !previewUrl) return;
    if (isTouchPrimaryDevice() && !shouldAutoplayPreviews()) return;

    const unregister = videoManager.register(el, previewUrl, {
      context: "grid",
      priority: 0,
      ratio: 0,
    });

    return () => {
      unregister();
    };
  }, [previewUrl]);

  const handlePointerEnter = () => {
    if (isTouchPrimaryDevice()) return;
    if (videoRef.current && previewUrl) {
      videoManager.setHovered(videoRef.current, true);
    }
    // Prefetch watch route HTML/metadata lightly on intent
    if (video.hlsManifestUrl && typeof document !== "undefined") {
      const id = `prefetch-hls-${video.id}`;
      if (!document.getElementById(id)) {
        const link = document.createElement("link");
        link.id = id;
        link.rel = "prefetch";
        link.as = "fetch";
        link.href = video.hlsManifestUrl;
        link.crossOrigin = "anonymous";
        document.head.appendChild(link);
      }
    }
  };

  const handlePointerLeave = () => {
    if (videoRef.current && previewUrl) {
      videoManager.setHovered(videoRef.current, false);
    }
  };

  return (
    <a
      href={`/watch/${video.id}`}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onClick={(e) => {
        try {
          sessionStorage.setItem("vion_last_active_card_id", video.id);
        } catch {}
        const target = e.currentTarget;
        target.style.viewTransitionName = "film";
        (target.style as CSSStyleDeclaration & { viewTransitionClass?: string }).viewTransitionClass = "film";
      }}
      className="gallery-preview relative aspect-video w-full bg-black overflow-hidden group/media cursor-pointer block"
      aria-label={`Watch ${video.title}`}
    >
      {video.thumbnailUrl ? (
        <MediaImage
          src={video.thumbnailUrl}
          alt={video.title}
          fill
          sizes="(min-width: 1536px) 25vw, (min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw"
          priority={index === 0}
          loading={index === 0 ? "eager" : "lazy"}
          fetchPriority={index === 0 ? "high" : "low"}
          className="media-card-media object-cover"
        />
      ) : (
        <div className="w-full h-full flex flex-col items-center justify-center bg-radial from-neutral-900 to-black text-neutral-500">
          <Play className="w-8 h-8 opacity-40 group-hover/media:opacity-80 transition-opacity" />
          <span className="text-[10px] font-mono tracking-widest uppercase mt-1 opacity-60">
            Live Wallpaper
          </span>
        </div>
      )}

      {/* Hover-to-play preview video (lazily managed, fades in over poster on playing) */}
      {previewUrl && (
        <video
          ref={videoRef}
          muted
          loop
          playsInline
          preload="none"
          disablePictureInPicture
          disableRemotePlayback
          aria-hidden="true"
          onPlaying={(e) => {
            e.currentTarget.dataset.ready = "true";
          }}
          onError={(e) => {
            videoManager.unloadElement(e.currentTarget);
          }}
          className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-0 transition-opacity duration-300 data-[ready=true]:opacity-100"
        />
      )}

      {/* Subtle Gradient Overlay */}
      <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-black/20 pointer-events-none" />

      {/* Play Button Overlay (no backdrop-blur over video frames) */}
      <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover/media:opacity-100 transition-opacity duration-200 pointer-events-none">
        <div className="w-12 h-12 rounded-full bg-black/70 border border-white/20 flex items-center justify-center shadow-xl scale-90 group-hover/media:scale-100 transition-transform duration-200">
          <Play className="w-5 h-5 text-white fill-white ml-0.5" />
        </div>
      </div>

      {/* Badges on preview */}
      <div className="absolute bottom-2 left-2.5 right-2.5 flex items-center justify-between pointer-events-none">
        <span className="px-1.5 py-0.5 rounded bg-black/80 text-[9px] font-mono font-bold text-white border border-white/10">
          {topResolution}
        </span>
        <span className="px-1.5 py-0.5 rounded bg-black/80 text-[9px] font-mono text-neutral-300">
          {video.viewCount} views
        </span>
      </div>
    </a>
  );
}

export function GalleryGrid({
  videos,
  hasNextPage = false,
  loadingMore = false,
  onLoadMore,
}: GalleryGridProps) {
  const gridRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const { getCardSnapshot, clearSnapshot } = useViewMode();

  // Infinite scroll sentinel: fetch next page ~800px before bottom
  useEffect(() => {
    if (!hasNextPage || !onLoadMore || loadingMore) return;
    const sentinel = sentinelRef.current;
    if (!sentinel) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          onLoadMore();
        }
      },
      { rootMargin: "800px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasNextPage, loadingMore, onLoadMore]);

  useGSAP(
    () => {
      if (!gridRef.current || videos.length === 0) return;
      if (prefersReducedMotion()) {
        return;
      }

      const cards = gridRef.current.querySelectorAll<HTMLElement>(".gallery-card");
      const snapshot = getCardSnapshot();
      const hasSnapshots = Boolean(snapshot && snapshot.size > 0);

      if (hasSnapshots && snapshot) {
        // FLIP Animation: Animate each card from its stack position and large size into its grid cell
        const unmatchedCards: HTMLElement[] = [];

        cards.forEach((cardEl, index) => {
          const rawId = cardEl.getAttribute("data-video-card-id");
          const baseId = rawId?.replace(/-rep-\d+$/, "");
          const firstRect = rawId
            ? snapshot.get(rawId) || (baseId ? snapshot.get(baseId) : undefined)
            : undefined;

          if (firstRect) {
            const lastRect = cardEl.getBoundingClientRect();
            const firstCenterX = firstRect.left + firstRect.width / 2;
            const firstCenterY = firstRect.top + firstRect.height / 2;
            const lastCenterX = lastRect.left + lastRect.width / 2;
            const lastCenterY = lastRect.top + lastRect.height / 2;
            const dx = firstCenterX - lastCenterX;
            const dy = firstCenterY - lastCenterY;
            const scaleMultiplier = firstRect.width / Math.max(1, lastRect.width);

            gsap.set(cardEl, {
              zIndex: Math.max(1, 40 - index),
              position: "relative",
              willChange: "transform, opacity",
            });

            gsap.fromTo(
              cardEl,
              {
                x: dx,
                y: dy,
                scale: scaleMultiplier,
                transformOrigin: "center center",
                opacity: 1,
              },
              {
                x: 0,
                y: 0,
                scale: 1,
                duration: 0.55,
                ease: "cubic",
                clearProps: "transform,zIndex,position,willChange",
              },
            );
          } else {
            unmatchedCards.push(cardEl);
          }
        });

        if (unmatchedCards.length > 0) {
          gsap.fromTo(
            unmatchedCards,
            { opacity: 0, scale: 0.94, y: 20 },
            {
              opacity: 1,
              scale: 1,
              y: 0,
              duration: 0.35,
              stagger: { each: 0.035, amount: 0.28 },
              ease: "power2.out",
              clearProps: "transform,opacity",
            },
          );
        }

        gsap.delayedCall(0.6, clearSnapshot);
      } else {
        // GPU-composited entrance (transform + opacity only — zero blur filter animations)
        gsap.fromTo(
          cards,
          {
            opacity: 0,
            scale: 0.96,
            y: 20,
          },
          {
            opacity: 1,
            scale: 1,
            y: 0,
            stagger: {
              each: 0.035,
              amount: 0.28,
              from: "start",
            },
            duration: 0.38,
            ease: "power2.out",
            clearProps: "transform,opacity",
          },
        );
      }
    },
    {
      dependencies: [videos.length],
      scope: gridRef,
    },
  );

  return (
    <div
      ref={gridRef}
      className="w-full space-y-8 select-none px-3 py-2 sm:px-5 lg:px-8"
    >
      {/* Responsive Gallery Grid */}
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
        {videos.map((video, index) => {
          const dateText = formatCardDate(video.createdAt);
          const channelName = video.channel?.channelName || "Creator";
          const topResolution = video.videos?.[0]?.resolution || "4K";

          return (
            <div
              key={video.id}
              data-video-card-id={video.id}
              className="gallery-card media-card group flex h-full min-w-0 w-full flex-col rounded-2xl border border-black/10 bg-white shadow-md hover:border-black/20 dark:border-white/10 dark:bg-neutral-950 dark:hover:border-white/25 overflow-hidden"
            >
              {/* Slim Metadata Header Bar */}
              <div className="h-10 bg-neutral-100/90 dark:bg-black/90 border-b border-black/5 dark:border-white/8 px-3.5 flex items-center justify-between text-xs text-neutral-900 dark:text-white shrink-0 gap-2">
                <span className="text-[10px] font-mono text-neutral-500 dark:text-neutral-400 tracking-wider uppercase shrink-0">
                  {dateText}
                </span>

                <a
                  href={`/watch/${video.id}`}
                  onClick={(e) => {
                    try {
                      sessionStorage.setItem("vion_last_active_card_id", video.id);
                    } catch {}
                    const card = e.currentTarget.closest<HTMLElement>(".gallery-card");
                    const preview = card?.querySelector<HTMLElement>(".gallery-preview");
                    if (preview) {
                      preview.style.viewTransitionName = "film";
                      (preview.style as CSSStyleDeclaration & { viewTransitionClass?: string }).viewTransitionClass = "film";
                    }
                  }}
                  className="font-bold text-xs tracking-wide text-neutral-900 dark:text-white truncate text-center flex-1 hover:text-neutral-600 dark:hover:text-neutral-200 transition-colors cursor-pointer"
                  title={video.title}
                >
                  {video.title}
                </a>

                <div className="flex items-center gap-1.5 shrink-0 max-w-[140px] sm:max-w-xs justify-end">
                  {video.channel?.profilePictureUrl ? (
                    <MediaImage
                      src={video.channel.profilePictureUrl}
                      alt={channelName}
                      width={18}
                      height={18}
                      sizes="18px"
                      fadeIn={false}
                      className="w-4.5 h-4.5 rounded-full object-cover border border-black/10 dark:border-white/10 shrink-0"
                    />
                  ) : (
                    <div className="w-4.5 h-4.5 rounded-full bg-neutral-200 dark:bg-neutral-800 text-neutral-800 dark:text-white flex items-center justify-center text-[9px] font-bold uppercase shrink-0">
                      {channelName[0] || <UserIcon className="w-2.5 h-2.5" />}
                    </div>
                  )}
                  <span className="text-[11px] text-neutral-700 dark:text-neutral-300 font-medium truncate">
                    {channelName}
                  </span>
                </div>
              </div>

              {/* Cinematic Thumbnail & Hover Preview */}
              <GalleryCardPreview
                video={video}
                index={index}
                topResolution={topResolution}
              />
            </div>
          );
        })}
      </div>

      {/* Infinite Scroll Sentinel + Manual Fallback Button */}
      {hasNextPage && (
        <div ref={sentinelRef} className="flex justify-center pt-6 pb-8">
          <Button
            variant="outline"
            size="sm"
            disabled={loadingMore}
            onClick={onLoadMore}
            className="rounded-full text-xs font-semibold px-6 border-black/10 dark:border-white/10 bg-neutral-100 dark:bg-neutral-900 text-neutral-900 dark:text-white hover:bg-neutral-200 dark:hover:bg-neutral-800"
          >
            {loadingMore ? "Loading..." : "Load More Wallpapers"}
          </Button>
        </div>
      )}
    </div>
  );
}
