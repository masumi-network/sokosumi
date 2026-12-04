import type { TaskStatus } from "@sokosumi/core-client";
import { QueriesObserver, type QueryClient } from "@tanstack/react-query";
import type { TaskCardData } from "@/app/tasks/components/task-card";
import { RECHECK_EMPTY } from "@/hooks/effects/use-task-link-card-recheck";
import type { ChatQueryScopeInput } from "@/queries/chat";
import {
  TASK_LINK_CARD_CONFIRMED_MS,
  taskLinkCardQuery,
} from "@/queries/task-link-card";
import type { TaskChip, TaskChipSource } from "./task-chips";

interface Options {
  queryClient: QueryClient;
  scope: ChatQueryScopeInput;
  statusLabel(status: TaskStatus): string;
  /** `dueOn` is `YYYY-MM-DD`. */
  dueLabel(dueOn: string, status: TaskStatus): string;
  open(href: string): void;
}

/**
 * Task chips from the same per-reader card read as chat's Task link cards,
 * so the shared re-check keeps both honest. A chip shows only while its
 * access is confirmed: no data, a failed re-check or data past its confirmed
 * time withdraws it.
 */
export function createTaskChipSource(options: Options): TaskChipSource {
  const { queryClient, scope } = options;
  return {
    open(chip) {
      // Back from the Task, the Document reads the card again instead of
      // showing the copy from before the visit for up to a minute.
      void queryClient.invalidateQueries({
        queryKey: taskLinkCardQuery(scope, chip.ref).queryKey,
        refetchType: "none",
      });
      options.open(chip.href);
    },
    watch(refs, emit) {
      if (!scope.userId || refs.length === 0) {
        emit(new Map());
        return () => {};
      }
      const observer = new QueriesObserver(
        queryClient,
        refs.map((ref) => ({
          ...taskLinkCardQuery(scope, ref),
          meta: { [RECHECK_EMPTY]: true },
        })),
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      const publish = () => {
        clearTimeout(timer);
        const now = Date.now();
        let nextExpiry = Number.POSITIVE_INFINITY;
        const chips = new Map<string, TaskChip>();
        observer.getCurrentResult().forEach((result, i) => {
          const ref = refs[i];
          const data = result.data as TaskCardData | null | undefined;
          const until = result.dataUpdatedAt + TASK_LINK_CARD_CONFIRMED_MS;
          if (!ref || !data || result.isError || until <= now) return;
          nextExpiry = Math.min(nextExpiry, until);
          chips.set(ref, {
            ref,
            href: `/tasks/${encodeURIComponent(ref)}`,
            name: data.name,
            status: data.status,
            statusLabel: options.statusLabel(data.status),
            owner: data.assignee?.name,
            due: data.dueOn
              ? options.dueLabel(data.dueOn, data.status)
              : undefined,
          });
        });
        emit(chips);
        if (Number.isFinite(nextExpiry))
          timer = setTimeout(publish, nextExpiry - now);
      };
      const unsubscribe = observer.subscribe(publish);
      publish();
      return () => {
        clearTimeout(timer);
        unsubscribe();
      };
    },
  };
}
