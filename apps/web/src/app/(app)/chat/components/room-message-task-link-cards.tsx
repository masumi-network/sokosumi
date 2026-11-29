"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useMemo } from "react";
import { standaloneTaskLinkRefs } from "@/app/chat/utils/room-message-task-links";
import { TaskCard, type TaskCardData } from "@/app/tasks/components/task-card";
import { buildTaskStatusLabels } from "@/app/tasks/utils/task-status-labels";
import { useTaskLinkCardRecheck } from "@/hooks/effects/use-task-link-card-recheck";
import { useSession } from "@/lib/auth/auth.client";
import { chatQueryKeys } from "@/queries/chat";

/**
 * A card's data counts as confirmed access this long. The shared re-check runs
 * every minute while the window is in front; a card whose re-check is late
 * (a background tab, a throttled read, a failure) is withdrawn, not left up.
 */
const TASK_LINK_CARD_CONFIRMED_MS = 90_000;

function TaskLinkCard({ taskRef }: { taskRef: string }) {
  const { data: session } = useSession();
  const tStatus = useTranslations("App.Tasks.Filters.statusOptions");
  const statusLabels = useMemo(
    () => buildTaskStatusLabels((key) => tStatus(key)),
    [tStatus],
  );
  const userId = session?.user.id;
  const { data, isError, isStale } = useQuery({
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
    staleTime: TASK_LINK_CARD_CONFIRMED_MS,
    // The chat refresh scheduler owns re-checks (useTaskLinkCardRecheck).
    refetchOnWindowFocus: false,
    retry: false,
  });
  // Unconfirmed access shows nothing: a failed re-check keeps the last data,
  // and data past its confirmed time could outlive the reader's access.
  if (!data || isError || isStale) return null;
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
  return <TaskLinkCardList refs={refs} />;
}

function TaskLinkCardList({ refs }: { refs: string[] }) {
  useTaskLinkCardRecheck();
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
