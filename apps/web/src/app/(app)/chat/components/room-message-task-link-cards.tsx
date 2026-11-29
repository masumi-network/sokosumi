"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useMemo } from "react";
import { standaloneTaskLinkRefs } from "@/app/chat/utils/room-message-task-links";
import { TaskCard, type TaskCardData } from "@/app/tasks/components/task-card";
import { buildTaskStatusLabels } from "@/app/tasks/utils/task-status-labels";
import { useSession } from "@/lib/auth/auth.client";
import { chatQueryKeys } from "@/queries/chat";

/** Live enough for a chat glance; a refocus reads it again. */
const TASK_LINK_CARD_STALE_MS = 30_000;
/** An open room re-checks its cards, so lost access hides one within this. */
const TASK_LINK_CARD_RECHECK_MS = 60_000;

function TaskLinkCard({ taskRef }: { taskRef: string }) {
  const { data: session } = useSession();
  const tStatus = useTranslations("App.Tasks.Filters.statusOptions");
  const statusLabels = useMemo(
    () => buildTaskStatusLabels((key) => tStatus(key)),
    [tStatus],
  );
  const userId = session?.user.id;
  const { data, isError } = useQuery({
    // Per reader and workspace: one reader's card never shows for another.
    queryKey: chatQueryKeys.taskLinkCard(
      { userId, workspaceId: session?.session.activeOrganizationId },
      taskRef,
    ),
    enabled: !!userId,
    queryFn: async ({ signal }): Promise<TaskCardData | null> => {
      const response = await fetch(
        `/api/tasks/${encodeURIComponent(taskRef)}/card`,
        { signal, credentials: "same-origin", cache: "no-store" },
      );
      if (!response.ok) throw new Error("Task card unavailable");
      // null: no access, gone or archived. The message keeps its plain link.
      return (await response.json()) as TaskCardData | null;
    },
    staleTime: TASK_LINK_CARD_STALE_MS,
    refetchInterval: TASK_LINK_CARD_RECHECK_MS,
    retry: false,
  });
  // A failed re-check keeps the last data; showing it could outlive access.
  if (!data || isError) return null;
  return (
    <TaskCard
      task={data}
      compact
      statusLabels={statusLabels}
      headingLevel={2}
    />
  );
}

/**
 * A Task linked on a line of its own shows as its board card, read with the
 * reader's own session. The link above stays, so nothing is lost when the
 * reader cannot open the Task.
 */
export function RoomMessageTaskLinkCards({ content }: { content: string }) {
  const refs = useMemo(() => standaloneTaskLinkRefs(content), [content]);
  if (refs.length === 0) return null;
  return (
    // Empty until a card loads, and stays empty without access: no gap then.
    <div
      className="mt-1.5 flex w-full max-w-[min(100%,25rem)] flex-col gap-1.5 empty:hidden"
      data-testid="room-message-task-links"
    >
      {refs.map((ref) => (
        <TaskLinkCard key={ref} taskRef={ref} />
      ))}
    </div>
  );
}
