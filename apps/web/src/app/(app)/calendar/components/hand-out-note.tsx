"use client";

import { getTasks } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { TaskAssigneeAway } from "@/app/tasks/components/task-assignee-away";
import { FINISHED_STATUSES, shiftDay } from "@/app/tasks/utils/task-due";
import { getBrowserCoreClient } from "@/lib/clients/core.browser.client";
import type { AwayStretch } from "@/lib/types/coworker";
import { TASK_STATUS_DISPLAY_ORDER } from "@/lib/utils/task-status-order";
import { useScopedQuery } from "@/queries/scoped-queries";

const OPEN_STATUSES = TASK_STATUS_DISPLAY_ORDER.filter(
  (status) => !FINISHED_STATUSES.includes(status),
);

/** Open Tasks the viewer can see, assigned to `userId` and due on `day`. */
export async function countDueOn(userId: string, day: string) {
  const total = async (dueOnTo: string) => {
    const { data } = await getTasks({
      client: getBrowserCoreClient(),
      throwOnError: true,
      query: {
        scope: "workspace",
        assigneeUserId: userId,
        dueOnTo,
        status: OPEN_STATUSES,
        limit: 1,
      },
    });
    return data.meta.pagination.total;
  };
  // Core filters "due on or before"; the day itself is the difference.
  const [upTo, before] = await Promise.all([
    total(day),
    total(shiftDay(day, -1)),
  ]);
  return upTo - before;
}

/**
 * Above New task opened from a Team cell: the member's leave over that day,
 * and how many open Tasks they already have due then, so an empty cell is
 * never read as a free day. Nothing while the count loads or when it is 0.
 */
export function HandOutNote({
  workspaceId,
  userId,
  name,
  day,
  away,
}: {
  workspaceId: string;
  userId: string;
  name: string;
  /** `YYYY-MM-DD`. */
  day: string;
  away?: AwayStretch;
}) {
  const t = useTranslations("App.Calendar.team");
  const due = useScopedQuery({
    scope: workspaceId,
    queryKey: ["calendar-hand-out-due", userId, day],
    queryFn: () => countDueOn(userId, day),
  });
  const count = due.data ?? 0;
  if (!away && count === 0) return null;
  return (
    <div className="space-y-1 px-5 pb-1 md:px-6" data-testid="hand-out-note">
      {away ? <TaskAssigneeAway away={away} overDue variant="row" /> : null}
      {count > 0 ? (
        <p className="text-muted-foreground text-sm">
          {t("dueThatDay", { name, count })}
        </p>
      ) : null}
    </div>
  );
}
