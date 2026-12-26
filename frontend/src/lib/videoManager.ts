"use client";

import {
  downgradeDeviceTier,
  getDeviceTier,
  getMaxConcurrentVideos,
  shouldAutoplayPreviews,
} from "@/lib/deviceTier";

/**
 * Centralized preview video playback manager for Vion.
 *
 * Responsibilities:
 * - Enforces a single global concurrency budget across stacked & grid views
 * - Attaches/releases <video> sources lazily and calls load() on teardown to free HW decoders
 * - Handles hover intent delay (80ms) so fast cursor sweeps never spin up decoders
 * - Pauses all previews when tab is hidden or when a watch player takes over
 * - Samples getVideoPlaybackQuality() to detect excessive dropped frames and downgrade tier
 * - Exposes window.__vionMedia diagnostics in development
 */

type ManagedEntry = {
  el: HTMLVideoElement;
  src: string;
  context: "stack" | "grid";
  priority: number; // higher = more important (front card > slot 1 > slot 2)
  hovered: boolean;
  ratio: number;
  hoverTimer: ReturnType<typeof setTimeout> | null;
  loaded: boolean;
};

class VideoPlaybackManager {
  private entries = new Map<HTMLVideoElement, ManagedEntry>();
  private activeHlsInstances = new Set<{ stopLoad?: () => void; startLoad?: () => void; destroy: () => void }>();
  private scheduled = false;
  private suspended = false;
  private visibilityListenerAttached = false;
  private qualityCheckTimer: ReturnType<typeof setInterval> | null = null;
  private droppedFrameChecks = 0;

  private ensureListeners() {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    if (!this.visibilityListenerAttached) {
      this.visibilityListenerAttached = true;
      document.addEventListener("visibilitychange", this.handleVisibilityChange);
      window.addEventListener("pagehide", this.handlePageHide);

      // Expose dev diagnostics
      if (process.env.NODE_ENV === "development") {
        (window as unknown as Record<string, unknown>).__vionMedia = {
          getStats: () => this.getStats(),
          pauseAll: () => this.suspend(),
          resume: () => this.resume(),
        };
      }
    }

    if (!this.qualityCheckTimer && shouldAutoplayPreviews()) {
      this.qualityCheckTimer = setInterval(() => this.checkPlaybackQuality(), 8000);
    }
  }

  private handleVisibilityChange = () => {
    if (document.hidden) {
      this.pauseAllElements();
      this.activeHlsInstances.forEach((hls) => {
        try {
          hls.stopLoad?.();
        } catch {}
      });
    } else if (!this.suspended) {
      this.activeHlsInstances.forEach((hls) => {
        try {
          hls.startLoad?.();
        } catch {}
      });
      this.schedule();
    }
  };

  private handlePageHide = () => {
    this.pauseAllElements();
  };

  private checkPlaybackQuality() {
    if (typeof document === "undefined" || document.hidden || this.droppedFrameChecks > 5) return;
    this.droppedFrameChecks++;
    let total = 0;
    let dropped = 0;
    this.entries.forEach((entry) => {
      if (entry.el.paused) return;
      const q = entry.el.getVideoPlaybackQuality?.();
      if (q) {
        total += q.totalVideoFrames;
        dropped += q.droppedVideoFrames;
      }
    });
    if (total >= 120 && dropped / total > 0.05) {
      downgradeDeviceTier(`dropped frames: ${dropped}/${total}`);
      this.schedule();
    }
  }

  trackHls(hls: { stopLoad?: () => void; startLoad?: () => void; destroy: () => void }): () => void {
    this.ensureListeners();
    this.activeHlsInstances.add(hls);
    return () => {
      this.activeHlsInstances.delete(hls);
    };
  }

  register(
    el: HTMLVideoElement,
    src: string,
    options: { context?: "stack" | "grid"; priority?: number; ratio?: number } = {},
  ): () => void {
    this.ensureListeners();
    const existing = this.entries.get(el);
    if (existing?.hoverTimer) clearTimeout(existing.hoverTimer);

    const entry: ManagedEntry = {
      el,
      src,
      context: options.context ?? "grid",
      priority: options.priority ?? 0,
      hovered: existing?.hovered ?? false,
      ratio: options.ratio ?? existing?.ratio ?? 0,
      hoverTimer: null,
      loaded: Boolean(el.getAttribute("src")),
    };
    this.entries.set(el, entry);
    this.schedule();

    return () => {
      if (entry.hoverTimer) clearTimeout(entry.hoverTimer);
      this.unloadElement(el);
      this.entries.delete(el);
      this.schedule();
    };
  }

  updateEntry(
    el: HTMLVideoElement,
    updates: Partial<Pick<ManagedEntry, "src" | "priority" | "ratio">>,
  ): void {
    const entry = this.entries.get(el);
    if (!entry) return;
    if (updates.src !== undefined && updates.src !== entry.src) {
      entry.src = updates.src;
      this.unloadElement(el);
    }
    if (updates.priority !== undefined) entry.priority = updates.priority;
    if (updates.ratio !== undefined) entry.ratio = updates.ratio;
    this.schedule();
  }

  setHovered(el: HTMLVideoElement, hovered: boolean): void {
    const entry = this.entries.get(el);
    if (!entry) return;
    if (entry.hoverTimer) {
      clearTimeout(entry.hoverTimer);
      entry.hoverTimer = null;
    }

    if (hovered) {
      // 80ms hover intent delay so fast cursor sweeps do not wake decoders
      entry.hoverTimer = setTimeout(() => {
        entry.hovered = true;
        entry.hoverTimer = null;
        this.schedule();
      }, 80);
    } else {
      entry.hovered = false;
      this.schedule();
    }
  }

  suspend(): void {
    this.suspended = true;
    this.pauseAllElements();
  }

  resume(): void {
    this.suspended = false;
    this.schedule();
  }

  pauseAllElements(): void {
    this.entries.forEach((entry) => {
      try {
        if (!entry.el.paused) entry.el.pause();
      } catch {}
    });
  }

  unloadElement(el: HTMLVideoElement): void {
    const entry = this.entries.get(el);
    if (entry) entry.loaded = false;
    try {
      el.pause();
    } catch {}
    try {
      if (el.getAttribute("src") || el.firstChild) {
        el.removeAttribute("src");
        while (el.firstChild) el.removeChild(el.firstChild);
        el.load(); // Actually frees hardware decoder & buffers
      }
      el.dataset.ready = "false";
    } catch {}
  }

  private schedule(): void {
    if (typeof window === "undefined" || this.scheduled) return;
    this.scheduled = true;
    requestAnimationFrame(() => {
      this.scheduled = false;
      this.reconcile();
    });
  }

  private reconcile(): void {
    if (this.suspended || (typeof document !== "undefined" && document.hidden)) {
      this.pauseAllElements();
      return;
    }

    const allowAutoplay = shouldAutoplayPreviews();
    const list = [...this.entries.values()];
    if (list.length === 0) return;

    const maxGrid = getMaxConcurrentVideos("grid");
    const maxStack = getMaxConcurrentVideos("stack");
    const hasStack = list.some((e) => e.context === "stack");
    const budget = hasStack ? maxStack : maxGrid;

    const ranked = list
      .filter((e) => {
        if (e.hovered) return true; // Explicit user hover always allowed
        if (!allowAutoplay) return false;
        if (e.context === "stack") return e.priority > 0;
        return e.ratio >= 0.5;
      })
      .sort(
        (a, b) =>
          Number(b.hovered) - Number(a.hovered) ||
          b.priority - a.priority ||
          b.ratio - a.ratio,
      );

    const winners = new Set(ranked.slice(0, Math.max(budget, ranked.filter((e) => e.hovered).length)).map((e) => e.el));

    for (const entry of list) {
      if (winners.has(entry.el)) {
        if (!entry.loaded && entry.src) {
          entry.el.muted = true;
          entry.el.preload = "metadata";
          entry.el.src = entry.src;
          entry.loaded = true;
        }
        if (entry.el.paused && entry.loaded) {
          entry.el.play().catch(() => {});
        }
      } else {
        if (!entry.el.paused) {
          try {
            entry.el.pause();
          } catch {}
        }
        if (entry.context === "grid" && entry.loaded && !entry.hovered && entry.ratio === 0) {
          this.unloadElement(entry.el);
        }
      }
    }
  }

  getStats() {
    let playing = 0;
    let loaded = 0;
    let totalFrames = 0;
    let droppedFrames = 0;
    this.entries.forEach((entry) => {
      if (entry.loaded || entry.el.getAttribute("src")) loaded++;
      if (!entry.el.paused) playing++;
      const q = entry.el.getVideoPlaybackQuality?.();
      if (q) {
        totalFrames += q.totalVideoFrames;
        droppedFrames += q.droppedVideoFrames;
      }
    });

    return {
      tier: getDeviceTier(),
      maxStackVideos: getMaxConcurrentVideos("stack"),
      maxGridVideos: getMaxConcurrentVideos("grid"),
      registeredVideos: this.entries.size,
      loadedVideos: loaded,
      playingVideos: playing,
      activeHlsInstances: this.activeHlsInstances.size,
      totalVideoFrames: totalFrames,
      droppedVideoFrames: droppedFrames,
      dropRatePct: totalFrames > 0 ? Number(((droppedFrames / totalFrames) * 100).toFixed(2)) : 0,
      suspended: this.suspended,
    };
  }
}

export const videoManager = new VideoPlaybackManager();
