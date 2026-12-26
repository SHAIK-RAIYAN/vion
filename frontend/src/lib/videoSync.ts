/**
 * Vion — Deterministic Wall-Clock Video Synchronization Utility
 *
 * Implements the browser-native video synchronization technique across documents.
 * Looping video wallpapers calculate their playback position from the system clock:
 *   targetTime = (Date.now() / 1000) % duration
 *
 * Because both the homepage card and destination hero player use this shared clock,
 * the destination player starts at the exact frame the user was watching without
 * needing state transfers, routers, or WebSockets.
 */

export function getSharedVideoTime(duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  return (Date.now() / 1000) % duration;
}

export interface VideoSyncOptions {
  muted?: boolean;
  autoplay?: boolean;
  toleranceSeconds?: number;
  onSynced?: (time: number) => void;
}

/**
 * Synchronizes an HTML5 video element to the global shared wall clock.
 * Sets up listeners for loadedmetadata and durationchange, avoids unnecessary
 * seeking micro-stutters during normal playback, and handles autoplay policy fallbacks.
 */
export function syncVideoElement(
  video: HTMLVideoElement,
  options: VideoSyncOptions = {},
): () => void {
  const {
    muted = true,
    autoplay = true,
    toleranceSeconds = 0.35,
    onSynced,
  } = options;

  let isCleanedUp = false;

  const performSync = () => {
    if (isCleanedUp || !video) return;

    const duration = video.duration;
    if (!Number.isFinite(duration) || duration <= 0) return;

    const targetTime = getSharedVideoTime(duration);
    const diff = Math.abs(video.currentTime - targetTime);

    // Only seek if the difference is larger than tolerance to avoid micro-stutters
    if (diff > toleranceSeconds) {
      try {
        video.currentTime = targetTime;
      } catch {
        // Video might not be seekable yet (HAVE_METADATA not ready)
      }
    }

    if (muted !== undefined) {
      video.muted = muted;
    }

    if (autoplay) {
      const playPromise = video.play();
      if (playPromise !== undefined) {
        playPromise.catch(() => {
          // Fallback if browser blocked unmuted autoplay: mute and retry
          if (!video.muted) {
            video.muted = true;
            video.play().catch(() => {});
          }
        });
      }
    }

    onSynced?.(targetTime);
  };

  // If metadata is already present, synchronize immediately
  if (
    video.readyState >= HTMLMediaElement.HAVE_METADATA &&
    Number.isFinite(video.duration) &&
    video.duration > 0
  ) {
    performSync();
  }

  const onLoadedMetadata = () => performSync();
  const onDurationChange = () => performSync();
  const onLoadedData = () => {
    if (video.currentTime === 0 && Number.isFinite(video.duration) && video.duration > 0) {
      performSync();
    }
  };

  video.addEventListener("loadedmetadata", onLoadedMetadata);
  video.addEventListener("durationchange", onDurationChange);
  video.addEventListener("loadeddata", onLoadedData);

  return () => {
    isCleanedUp = true;
    video.removeEventListener("loadedmetadata", onLoadedMetadata);
    video.removeEventListener("durationchange", onDurationChange);
    video.removeEventListener("loadeddata", onLoadedData);
  };
}

/**
 * Re-synchronizes all video elements currently attached to the DOM.
 * Useful during BFCache restoration (pageshow) or tab visibility change.
 */
export function syncAllDOMVideos(root: Document | HTMLElement = document): void {
  const videos = root.querySelectorAll<HTMLVideoElement>("video");
  videos.forEach((video) => {
    if (Number.isFinite(video.duration) && video.duration > 0) {
      const targetTime = getSharedVideoTime(video.duration);
      if (Math.abs(video.currentTime - targetTime) > 0.35) {
        try {
          video.currentTime = targetTime;
        } catch {}
      }
      if (video.paused && !video.ended) {
        video.play().catch(() => {});
      }
    }
  });
}

