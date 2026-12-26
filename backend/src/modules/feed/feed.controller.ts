import type { Request, Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { paginationSchema } from "../../utils/pagination";
import * as feedService from "./feed.service";

export const getFeed = asyncHandler(async (req: Request, res: Response) => {
  const pagination = paginationSchema.parse(req.query);
  const cursor = req.query.cursor ? String(req.query.cursor) : undefined;
  const feed = req.query.feed === "subscriptions" ? "subscriptions" : "all";
  const result = await feedService.getFeed(
    { ...pagination, cursor, feed },
    req.user?.id,
  );

  res.setHeader("Vary", "Cookie, Authorization");
  if (feed === "subscriptions" || req.user?.id) {
    res.setHeader("Cache-Control", "private, no-cache, no-store, must-revalidate");
  } else {
    res.setHeader("Cache-Control", "public, max-age=30, stale-while-revalidate=60");
  }

  res.status(200).json({
    success: true,
    message: "Feed fetched successfully",
    data: result,
    ...result,
  });
});
