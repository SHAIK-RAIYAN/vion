"use client";

import { useEffect } from "react";
import { initDeviceTier } from "@/lib/deviceTier";

/**
 * Mounts once at root layout to classify hardware tier (`data-tier` on <html>),
 * track prefers-reduced-motion changes, and sample initial frame timing.
 */
export function DeviceTierInit() {
  useEffect(() => {
    return initDeviceTier();
  }, []);

  return null;
}
