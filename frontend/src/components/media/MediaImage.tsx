"use client";

import Image, { type ImageProps } from "next/image";
import React, { useCallback, useRef } from "react";
import { cn } from "@/lib/utils";

export interface MediaImageProps
  extends Omit<ImageProps, "onLoad" | "onError"> {
  fallback?: React.ReactNode;
  fadeIn?: boolean;
  onImageError?: () => void;
}

/**
 * Responsive, GPU-friendly image component wrapping `next/image`.
 * - Uses AVIF/WebP negotiation from next.config.ts
 * - Zero React re-renders on load/error (mutates `data-loaded` / `data-error` via ref)
 * - Async decoding and smooth opacity fade-in once decoded
 */
export function MediaImage({
  className,
  fadeIn = true,
  decoding = "async",
  quality = 75,
  fallback,
  onImageError,
  alt,
  ...props
}: MediaImageProps) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const hasFailedRef = useRef(false);

  const handleLoad = useCallback(
    (e: React.SyntheticEvent<HTMLImageElement>) => {
      e.currentTarget.dataset.loaded = "true";
    },
    [],
  );

  const handleError = useCallback(
    (e: React.SyntheticEvent<HTMLImageElement>) => {
      if (hasFailedRef.current) return;
      hasFailedRef.current = true;
      e.currentTarget.style.display = "none";
      onImageError?.();
    },
    [onImageError],
  );

  // If image already came straight from cache synchronously, reveal immediately
  const setRef = useCallback((node: HTMLImageElement | null) => {
    imgRef.current = node;
    if (node && node.complete && node.naturalWidth > 0) {
      node.dataset.loaded = "true";
    }
  }, []);

  if (!props.src) {
    return fallback ? <>{fallback}</> : null;
  }

  return (
    <Image
      {...props}
      ref={setRef}
      alt={alt}
      quality={quality}
      decoding={decoding}
      onLoad={handleLoad}
      onError={handleError}
      className={cn(
        fadeIn && "opacity-0 transition-opacity duration-300 ease-out data-[loaded=true]:opacity-100",
        className,
      )}
    />
  );
}
