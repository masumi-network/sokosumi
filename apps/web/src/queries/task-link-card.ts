import { queryOptions } from "@tanstack/react-query";
import type { TaskCardData } from "@/app/tasks/components/task-card";
import { type ChatQueryScopeInput, chatQueryKeys } from "@/queries/chat";

/**
 * A Task card's data counts as confirmed access this long. The shared re-check
 * (`useTaskLinkCardRecheck`) runs every minute while the window is in front; a
 * card whose re-check is late (a background tab, a throttled read, a failure)
 * is withdrawn, not left up.
 */
export const TASK_LINK_CARD_CONFIRMED_MS = 90_000;

/**
 * The card for a Task link, read with the reader's own session. Per reader
 * and workspace, so one reader's card never shows for another. `null`: no
 * access, gone or archived; the link stays plain.
 */
export function taskLinkCardQuery(scope: ChatQueryScopeInput, taskRef: string) {
  return queryOptions({
    queryKey: chatQueryKeys.taskLinkCard(scope, taskRef),
    enabled: !!scope.userId,
    queryFn: async ({ signal }): Promise<TaskCardData | null> => {
      const response = await fetch(
        // Names the workspace this key is for; the route answers null when
        // the session is in another one, so no card lands under a wrong key.
        `/api/tasks/${encodeURIComponent(taskRef)}/card?workspace=${encodeURIComponent(scope.workspaceId ?? "")}`,
        { signal, credentials: "same-origin", cache: "no-store" },
      );
      if (!response.ok) throw new Error("Task card unavailable");
      return (await response.json()) as TaskCardData | null;
    },
    staleTime: TASK_LINK_CARD_CONFIRMED_MS,
    // The shared re-check owns re-reads (useTaskLinkCardRecheck).
    refetchOnWindowFocus: false,
    retry: false,
  });
}
