"use client";

import { useQuery } from "@tanstack/react-query";

import { TaskAssigneeAway } from "@/app/tasks/components/task-assignee-away";
import type { AwayStretch } from "@/lib/types/coworker";
import { chatQueryKeys } from "@/queries/chat";

async function fetchAway(userId: string): Promise<AwayStretch | null> {
  const response = await fetch(
    `/api/chat/away?userId=${encodeURIComponent(userId)}`,
    { cache: "no-store", redirect: "error" },
  );
  if (!response.ok) return null;
  const body = (await response.json()) as { data: AwayStretch | null };
  return body.data;
}

/** "Away until …" in a Direct's header while the other person is on leave. */
export function DirectAway({
  userId,
  fallback,
}: {
  userId: string;
  fallback: string;
}) {
  const { data } = useQuery({
    queryKey: chatQueryKeys.away(userId),
    queryFn: () => fetchAway(userId),
    staleTime: 10 * 60_000,
  });
  return data ? <TaskAssigneeAway away={data} /> : fallback;
}
