"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useMemo } from "react";
import { standaloneTaskLinkRefs } from "@/app/chat/utils/room-message-task-links";
import { TaskCard } from "@/app/tasks/components/task-card";
import { buildTaskStatusLabels } from "@/app/tasks/utils/task-status-labels";
import { useTaskLinkCardRecheck } from "@/hooks/effects/use-task-link-card-recheck";
import { useSession } from "@/lib/auth/auth.client";
import { taskLinkCardQuery } from "@/queries/task-link-card";

function TaskLinkCard({ taskRef }: { taskRef: string }) {
  const { data: session } = useSession();
  const tStatus = useTranslations("App.Tasks.Filters.statusOptions");
  const statusLabels = useMemo(
    () => buildTaskStatusLabels((key) => tStatus(key)),
    [tStatus],
  );
  const userId = session?.user.id;
  const { data, isError, isStale } = useQuery(
    taskLinkCardQuery(
      { userId, workspaceId: session?.session.activeOrganizationId },
      taskRef,
    ),
  );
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
