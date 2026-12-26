"use client";

import React, { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
  Trash2,
  AlertTriangle,
  Loader2,
  Film,
  CheckCircle2,
  ShieldAlert,
} from "lucide-react";
import { api } from "@/lib/api";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

interface DeleteVideoModalProps {
  isOpen: boolean;
  onClose: () => void;
  videoId: string;
  videoTitle: string;
  thumbnailUrl?: string | null;
  resolution?: string | null;
  onDeleted?: () => void;
}

export const DeleteVideoModal: React.FC<DeleteVideoModalProps> = ({
  isOpen,
  onClose,
  videoId,
  videoTitle,
  thumbnailUrl,
  resolution,
  onDeleted,
}) => {
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteStage, setDeleteStage] = useState<
    "idle" | "removing_storage" | "cleaning_db" | "complete"
  >("idle");

  const handleDelete = async () => {
    if (isDeleting) return;
    setIsDeleting(true);
    setDeleteStage("removing_storage");

    try {
      // 1. Trigger deletion endpoint (which securely purges storage objects + cascaded DB records)
      await api.videos.delete(videoId);

      setDeleteStage("complete");
      toast.success("Wallpaper permanently deleted");

      setTimeout(() => {
        setIsDeleting(false);
        setDeleteStage("idle");
        onClose();
        if (onDeleted) {
          onDeleted();
        }
      }, 600);
    } catch (err: any) {
      setIsDeleting(false);
      setDeleteStage("idle");
      const message =
        err?.response?.data?.message ||
        err?.message ||
        "Failed to delete video. Please try again.";
      toast.error(message);
    }
  };

  const handleOpenChange = (open: boolean) => {
    if (!open && !isDeleting) {
      onClose();
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <DialogContent className="w-[92vw] sm:max-w-md p-0 overflow-hidden border border-red-500/20 bg-[#0e0e11] text-white shadow-2xl rounded-3xl gap-0">
        {/* Top Danger Accent Gradient */}
        <div className="h-1 w-full bg-gradient-to-r from-red-600 via-[#ff3c00] to-red-600 opacity-90 shrink-0" />

        <div className="p-6 space-y-5">
          {/* Header with Warning Icon */}
          <div className="flex items-start gap-4">
            <div className="w-12 h-12 rounded-2xl bg-red-500/10 border border-red-500/25 flex items-center justify-center text-red-500 shrink-0 shadow-[0_0_20px_rgba(239,68,68,0.2)]">
              <Trash2 className="w-6 h-6 animate-pulse" />
            </div>
            <div className="space-y-1 min-w-0 flex-1">
              <span className="text-[10px] font-mono font-bold tracking-widest text-red-400 uppercase block">
                Permanent Action
              </span>
              <DialogTitle className="text-lg font-bold text-white tracking-tight">
                Delete Wallpaper?
              </DialogTitle>
              <DialogDescription className="text-xs text-neutral-400 font-light leading-relaxed">
                This action is irreversible. All high-definition renditions, storage assets, and associated data will be purged.
              </DialogDescription>
            </div>
          </div>

          {/* Video Preview Card */}
          <div className="p-3 rounded-2xl bg-white/[0.03] border border-white/10 flex items-center gap-3 overflow-hidden">
            <div className="w-16 h-11 rounded-xl bg-neutral-900 border border-white/10 overflow-hidden shrink-0 relative flex items-center justify-center">
              {thumbnailUrl ? (
                <img
                  src={thumbnailUrl}
                  alt={videoTitle}
                  loading="lazy"
                  decoding="async"
                  className="w-full h-full object-cover"
                />
              ) : (
                <Film className="w-5 h-5 text-neutral-500" />
              )}
              {resolution && (
                <span className="absolute bottom-0.5 right-0.5 px-1 py-0.2 rounded text-[8px] font-mono font-bold bg-black/80 text-neutral-300">
                  {resolution}
                </span>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p
                className="text-xs font-semibold text-neutral-200 truncate"
                title={videoTitle}
              >
                {videoTitle}
              </p>
              <p className="text-[10px] font-mono text-neutral-500 truncate mt-0.5">
                ID: {videoId.slice(0, 16)}...
              </p>
            </div>
          </div>

          {/* Detailed Warning Notice */}
          <div className="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/20 text-xs space-y-1.5 text-neutral-300">
            <div className="flex items-center gap-2 text-red-400 font-semibold text-[11px]">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>What will be removed permanently:</span>
            </div>
            <ul className="text-[11px] text-neutral-400 list-disc list-inside space-y-0.5 pl-1 font-light leading-relaxed">
              <li>Original master video & adaptive HLS streams</li>
              <li>Generated 4K / 1080p / 720p renditions & thumbnails</li>
              <li>Comments, likes, analytics, and watch history records</li>
            </ul>
          </div>

          {/* Action Buttons */}
          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-white/10">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onClose}
              disabled={isDeleting}
              className="rounded-full text-xs font-semibold px-4 h-9 text-neutral-400 hover:text-white hover:bg-white/5 cursor-pointer disabled:opacity-50"
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={handleDelete}
              disabled={isDeleting}
              className="rounded-full text-xs font-semibold px-5 h-9 bg-red-600 hover:bg-red-700 text-white shadow-[0_0_20px_rgba(220,38,38,0.4)] transition-all cursor-pointer gap-2 disabled:opacity-70 disabled:cursor-not-allowed"
            >
              {isDeleting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>
                    {deleteStage === "removing_storage"
                      ? "Purging storage assets..."
                      : "Cleaning database..."}
                  </span>
                </>
              ) : (
                <>
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Permanently</span>
                </>
              )}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};

