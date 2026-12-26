"use client";

import { useEffect } from "react";
import { syncAllDOMVideos } from "@/lib/videoSync";

/**
 * ViewTransitionManager
 *
 * Coordinates native cross-document View Transitions:
 * 1. Handles `pageswap` to detect navigation direction (forward vs. back traversal)
 *    and tag the transition with types / dataset.
 * 2. Handles `pagereveal` to clean up transition state once finished.
 * 3. Handles `pageshow` (specifically BFCache restoration: event.persisted === true)
 *    to immediately re-synchronize active HTML5 videos to the deterministic wall clock.
 */
export function ViewTransitionManager() {
  useEffect(() => {
    if (typeof window === "undefined") return;

    // Ensure session welcome class is synchronized on html element
    try {
      if (sessionStorage.getItem("vion_welcomed_session") === "true") {
        document.documentElement.classList.add("vion-welcomed");
      }
    } catch {}

    const onPageSwap = (event: any) => {
      if (event.viewTransition) {
        let isBack = false;

        // Check Navigation API if available
        if (event.activation) {
          const act = event.activation;
          if (act.navigationType === "traverse") {
            if (act.from && act.entry && typeof act.from.index === "number" && typeof act.entry.index === "number") {
              isBack = act.entry.index < act.from.index;
            } else {
              isBack = true;
            }
          }
        }

        const direction = isBack ? "back" : "forward";
        document.documentElement.dataset.transitionDirection = direction;

        if (event.viewTransition.types) {
          try {
            event.viewTransition.types.add(direction);
          } catch {}
        }
      }
    };

    const onPageReveal = (event: any) => {
      if (event.viewTransition) {
        const direction = document.documentElement.dataset.transitionDirection || "forward";
        if (event.viewTransition.types) {
          try {
            event.viewTransition.types.add(direction);
          } catch {}
        }

        // Clean up data attribute after transition completes
        if (event.viewTransition.finished) {
          event.viewTransition.finished
            .catch(() => {})
            .finally(() => {
              delete document.documentElement.dataset.transitionDirection;
            });
        }
      }
    };

    const onPageShow = (event: PageTransitionEvent) => {
      // Clean up any stale navigation lock
      delete document.documentElement.dataset.transitionDirection;

      // Re-synchronize all active videos to global wall clock upon BFCache restoration
      if (event.persisted) {
        syncAllDOMVideos();
      }
    };

    window.addEventListener("pageswap", onPageSwap);
    window.addEventListener("pagereveal", onPageReveal);
    window.addEventListener("pageshow", onPageShow);

    return () => {
      window.removeEventListener("pageswap", onPageSwap);
      window.removeEventListener("pagereveal", onPageReveal);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, []);

  return null;
}

