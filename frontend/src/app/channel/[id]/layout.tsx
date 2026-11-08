import React from "react";
import type { Metadata } from "next";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const canonicalUrl = `/channel/${id}`;

  try {
    const apiUrl =
      process.env.BACKEND_URL ||
      process.env.NEXT_PUBLIC_API_URL ||
      "http://localhost:5000/api/v1";
    const res = await fetch(`${apiUrl}/channels/${encodeURIComponent(id)}`, {
      next: { revalidate: 60 },
    });

    if (res.ok) {
      const payload = await res.json();
      const channel = payload?.data;
      if (channel) {
        const title = `${channel.channelName} (@${channel.handle})`;
        const description =
          channel.description?.trim() ||
          `Explore live wallpapers and video backgrounds uploaded by ${channel.channelName} on Vion.`;
        const channelImage = channel.profilePictureUrl || "https://vion.raiyan.app/og-vion.png";

        return {
          title,
          description,
          alternates: {
            canonical: canonicalUrl,
          },
          robots: {
            index: true,
            follow: true,
          },
          openGraph: {
            title: `${title} | Vion — Free Video Wallpaper Library`,
            description,
            url: `https://vion.raiyan.app${canonicalUrl}`,
            type: "profile",
            images: [
              {
                url: channelImage,
                alt: channel.channelName,
              },
            ],
          },
          twitter: {
            card: "summary_large_image",
            title: `${title} | Vion — Free Video Wallpaper Library`,
            description,
            images: [channelImage],
          },
        };
      }
    }
  } catch {
    // Graceful fallback
  }

  return {
    title: "Creator Channel",
    description: "View creator profile and live video wallpaper uploads on Vion.",
    alternates: {
      canonical: canonicalUrl,
    },
    robots: {
      index: true,
      follow: true,
    },
    openGraph: {
      title: "Creator Channel | Vion — Free Video Wallpaper Library",
      description: "View creator profile and live video wallpaper uploads on Vion.",
      url: `https://vion.raiyan.app${canonicalUrl}`,
      images: [
        {
          url: "https://vion.raiyan.app/og-vion.png",
          width: 1200,
          height: 630,
          type: "image/png",
          alt: "Vion Creator Channel",
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: "Creator Channel | Vion — Free Video Wallpaper Library",
      description: "View creator profile and live video wallpaper uploads on Vion.",
      images: ["https://vion.raiyan.app/og-vion.png"],
    },
  };
}

export default function ChannelLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
