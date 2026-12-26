"use client";

export type DeviceTier = "low" | "mid" | "high";

interface NavigatorConnection {
  saveData?: boolean;
  effectiveType?: string;
}

interface ExtendedNavigator extends Navigator {
  deviceMemory?: number;
  connection?: NavigatorConnection;
}

const MAX_HOMEPAGE_VIDEOS_HARD_CAP = 3;

let cachedTier: DeviceTier | null = null;
let runtimeDowngraded = false;
let initialized = false;
let av1SupportPromise: Promise<boolean> | null = null;

function prefersReducedMotionQuery(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function isSaveDataEnabled(): boolean {
  if (typeof navigator === "undefined") return false;
  const conn = (navigator as ExtendedNavigator).connection;
  return Boolean(conn?.saveData || /(^|[^0-9])2g/i.test(conn?.effectiveType ?? ""));
}

/**
 * Classifies the device into low / mid / high hardware capability tier.
 * Respects Save-Data, 2G networks, and prefers-reduced-motion.
 */
export function getDeviceTier(): DeviceTier {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return "mid";
  }

  if (prefersReducedMotionQuery() || isSaveDataEnabled()) {
    return "low";
  }

  if (cachedTier) {
    return cachedTier;
  }

  const extNav = navigator as ExtendedNavigator;
  const cores = extNav.hardwareConcurrency ?? 4;
  const mem = extNav.deviceMemory ?? 4;

  if (cores <= 4 || mem <= 4) {
    cachedTier = "low";
  } else if (cores >= 8 && mem >= 8) {
    cachedTier = "high";
  } else {
    cachedTier = "mid";
  }

  return cachedTier;
}

export function prefersReducedMotion(): boolean {
  return prefersReducedMotionQuery();
}

export function isTouchPrimaryDevice(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(hover: none) and (pointer: coarse)").matches;
}

export function shouldAutoplayPreviews(): boolean {
  if (typeof window === "undefined") return false;
  if (prefersReducedMotionQuery() || isSaveDataEnabled()) return false;
  return true;
}

/**
 * Returns the maximum number of simultaneously playing preview videos.
 * Hard-capped at 3 on Vion's homepage stack to protect memory & decoders.
 */
export function getMaxConcurrentVideos(context: "stack" | "grid" = "stack"): number {
  if (prefersReducedMotionQuery() || isSaveDataEnabled()) return 0;

  const tier = getDeviceTier();
  if (context === "stack") {
    if (tier === "low") return 2;
    return MAX_HOMEPAGE_VIDEOS_HARD_CAP; // 3 max on homepage stack
  }

  // Grid hover/viewport previews
  if (isTouchPrimaryDevice()) {
    return tier === "low" ? 1 : 2;
  }
  if (tier === "low") return 2;
  if (tier === "mid") return 4;
  return 6;
}

export function applyDeviceTierAttribute(tier: DeviceTier): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.tier = tier;
}

/**
 * Drops the cached tier by one step if runtime frame sampling or dropped video
 * frames indicate the device is struggling.
 */
export function downgradeDeviceTier(reason?: string): DeviceTier {
  const current = getDeviceTier();
  let next: DeviceTier = current;
  if (current === "high") next = "mid";
  else if (current === "mid") next = "low";

  if (next !== current) {
    cachedTier = next;
    runtimeDowngraded = true;
    applyDeviceTierAttribute(next);
    if (process.env.NODE_ENV === "development") {
      console.info(`[Vion DeviceTier] Downgraded ${current} -> ${next}${reason ? ` (${reason})` : ""}`);
    }
  }
  return next;
}

/**
 * Initializes `data-tier` on <html>, listens for reduced-motion changes, and
 * samples ~2s of animation frames after startup to downgrade struggling GPUs.
 */
export function initDeviceTier(): () => void {
  if (typeof window === "undefined") return () => {};
  const tier = getDeviceTier();
  applyDeviceTierAttribute(tier);

  if (initialized) return () => {};
  initialized = true;

  const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
  const onMotionChange = () => {
    applyDeviceTierAttribute(getDeviceTier());
  };
  mq.addEventListener?.("change", onMotionChange);

  // One-time ~2s RAF frame-time monitor to catch integrated GPUs under load
  let rafId = 0;
  let lastTime = 0;
  let totalFrames = 0;
  let slowFrames = 0;
  const startTime = performance.now();

  const sampleFrame = (now: number) => {
    if (lastTime > 0) {
      const delta = now - lastTime;
      totalFrames++;
      // Ignore tab switches / massive stalls (> 250ms)
      if (delta > 25 && delta < 250) {
        slowFrames++;
      }
    }
    lastTime = now;

    if (now - startTime < 2200 && totalFrames < 180) {
      rafId = requestAnimationFrame(sampleFrame);
    } else if (!runtimeDowngraded && totalFrames >= 20 && slowFrames / totalFrames > 0.15) {
      downgradeDeviceTier(`slow frames: ${slowFrames}/${totalFrames}`);
    }
  };

  if (!prefersReducedMotionQuery()) {
    rafId = requestAnimationFrame(sampleFrame);
  }

  return () => {
    mq.removeEventListener?.("change", onMotionChange);
    if (rafId) cancelAnimationFrame(rafId);
  };
}

/**
 * Detects whether this browser can decode AV1 smoothly and power-efficiently
 * via hardware decoding before opting into AV1 sources.
 */
export function canDecodeHwAv1(): Promise<boolean> {
  if (av1SupportPromise) return av1SupportPromise;
  if (typeof navigator === "undefined" || !("mediaCapabilities" in navigator)) {
    av1SupportPromise = Promise.resolve(false);
    return av1SupportPromise;
  }

  av1SupportPromise = navigator.mediaCapabilities
    .decodingInfo({
      type: "file",
      video: {
        contentType: 'video/mp4; codecs="av01.0.08M.08"',
        width: 1280,
        height: 720,
        bitrate: 1_500_000,
        framerate: 30,
      },
    })
    .then((info) => Boolean(info.supported && info.smooth && info.powerEfficient))
    .catch(() => false);

  return av1SupportPromise;
}
