"use client";

import type { Upload } from "@/types/api";

export interface HeroTransitionParams {
  cardElement?: HTMLElement;
  video: Upload;
  router?: { push: (href: string) => void };
  skipCurtainTransition?: () => void;
  onStart?: () => void;
}

/**
 * @deprecated Legacy manual GSAP flight animation.
 * Vion now uses browser-native cross-document CSS View Transitions (@view-transition).
 */
export function animateCardToWatchPage({
  video,
  onStart,
}: HeroTransitionParams) {
  onStart?.();
  try {
    sessionStorage.setItem("vion_last_active_card_id", video.id);
  } catch {}
  if (typeof window !== "undefined") {
    window.location.assign(`/watch/${video.id}`);
  }
}
