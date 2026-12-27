"use client";

import { PageListSearchField } from "@/components/page-list-search-field";
import type { TalkingVideoPage } from "@/lib/services/image-studio.service";
import { useRecentTalkingVideos } from "./use-talking-video-history";

/** The header search, from the first video on, also one made on this visit. */
export function TikTokStudioSearch({
  projectId,
  initialVideos,
}: {
  projectId: string;
  initialVideos: TalkingVideoPage;
}) {
  // The studio below polls. This only reads what it holds.
  const { data } = useRecentTalkingVideos(projectId, initialVideos, false);
  return data.jobs.length > 0 ? <PageListSearchField /> : null;
}
