import React, { Suspense, cache } from "react";
import type { Metadata } from "next";
import { WatchContent } from "./WatchContent";
import type { Upload } from "@/types/api";

// React cache() deduplicates generateMetadata() + WatchPage() into ONE request per SSR render,
// and ?poll=true ensures metadata crawls never trigger viewCount DB writes!
const fetchVideoById = cache(async (id: string): Promise<Upload | null> => {
  try {
    const apiUrl =
      process.env.BACKEND_URL ||
      process.env.NEXT_PUBLIC_API_URL ||
      "http://localhost:5000/api/v1";
    const res = await fetch(`${apiUrl}/videos/${id}?poll=true`, {
      next: { revalidate: 60 },
    });

    if (res.ok) {
      const payload = await res.json();
      return payload?.data || null;
    }
  } catch {
    // Graceful fallback if backend is waking up or during SSG build
  }
  return null;
});

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const canonicalUrl = `/watch/${id}`;

  const video = await fetchVideoById(id);
  if (video) {
    const isRestricted =
      video.visibility === "PRIVATE" ||
      video.visibility === "UNLISTED" ||
      (video.processingStatus && video.processingStatus !== "COMPLETED");
    const title = video.title || "Video Wallpaper";
    const description =
      video.description?.trim() ||
      `Watch and download "${title}" live video wallpaper on Vion.`;
    const rawImage = video.thumbnailUrl || "/og-vion.png";
    const previewImage = rawImage.startsWith("http")
      ? rawImage
      : `https://vion.raiyan.app${rawImage.startsWith("/") ? "" : "/"}${rawImage}`;

    return {
      title,
      description,
      alternates: {
        canonical: canonicalUrl,
      },
      robots: isRestricted
        ? { index: false, follow: false }
        : { index: true, follow: true },
      openGraph: {
        title: `${title} | Vion — Free Video Wallpaper Library`,
        description,
        url: `https://vion.raiyan.app${canonicalUrl}`,
        type: "video.other",
        images: [
          {
            url: previewImage,
            width: 1200,
            height: 630,
            alt: title,
          },
        ],
      },
      twitter: {
        card: "summary_large_image",
        title: `${title} | Vion — Free Video Wallpaper Library`,
        description,
        images: [previewImage],
      },
    };
  }

  return {
    title: "Watch Wallpaper",
    description:
      "Watch, preview, and download high-quality live video wallpapers on Vion.",
    alternates: {
      canonical: canonicalUrl,
    },
    openGraph: {
      title: "Watch Wallpaper | Vion — Free Video Wallpaper Library",
      description:
        "Watch, preview, and download high-quality live video wallpapers on Vion.",
      url: `https://vion.raiyan.app${canonicalUrl}`,
      images: [
        {
          url: "https://vion.raiyan.app/og-vion.png",
          width: 1200,
          height: 630,
          alt: "Vion Live Video Wallpaper",
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: "Watch Wallpaper | Vion — Free Video Wallpaper Library",
      description:
        "Watch, preview, and download high-quality live video wallpapers on Vion.",
      images: ["https://vion.raiyan.app/og-vion.png"],
    },
  };
}

export default async function WatchPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const initialVideo = await fetchVideoById(id);

  return (
    <Suspense
      fallback={
        <div className="max-w-5xl mx-auto py-6 px-4 space-y-4 animate-pulse">
          <div
            className="aspect-video w-full rounded-2xl bg-black"
            style={{
              viewTransitionName: "film",
              viewTransitionClass: "film",
            } as React.CSSProperties}
          />
          <div className="h-6 bg-muted rounded w-3/4" />
        </div>
      }
    >
      <WatchContent id={id} initialVideo={initialVideo} />
    </Suspense>
  );
}
