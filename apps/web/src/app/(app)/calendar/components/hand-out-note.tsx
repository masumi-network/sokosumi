"use client";

import { CalendarOff } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import {
  DUE_DAY_FORMAT,
  dueDayDate,
  FINISHED_STATUSES,
  shiftDay,
} from "@/app/tasks/utils/task-due";
import { useCoreNetwork } from "@/contexts/core-network-context";
import { useSession } from "@/lib/auth/auth.client";
import { getNetworkCoreClient } from "@/lib/clients/core.browser.client";
import { networkQueryKey } from "@/lib/network/network-query-key";
import type { AwayStretch } from "@/lib/types/coworker";
import { TASK_STATUS_DISPLAY_ORDER } from "@/lib/utils/task-status-order";
import { useScopedQuery } from "@/queries/scoped-queries";

const OPEN_STATUSES = TASK_STATUS_DISPLAY_ORDER.filter(
  (status) => !FINISHED_STATUSES.includes(status),
);

/** Open Tasks the viewer can see, assigned to `userId` and due on `day`. */
async function countDueOn(
  client: ReturnType<typeof getNetworkCoreClient>,
  userId: string,
  day: string,
) {
  const total = async (dueOnTo: string) => {
    const { meta } = await client.getTasks({
      scope: "workspace",
      assigneeUserId: userId,
      dueOnTo,
      status: OPEN_STATUSES,
      limit: 1,
      includeSubtasks: "true",
    });
    return meta.pagination.total;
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
  const format = useFormatter();
  const network = useCoreNetwork();
  const { data: session } = useSession();
  const viewerId = session?.user.id;
  const due = useScopedQuery({
    scope: workspaceId,
    queryKey: networkQueryKey(network, [
      "calendar-hand-out-due",
      viewerId,
      userId,
      day,
    ]),
    enabled: Boolean(viewerId),
    queryFn: (context) =>
      countDueOn(getNetworkCoreClient(network, context), userId, day),
  });
  const count = due.data ?? 0;
  if (!away && count === 0) return null;
  const date = format.dateTime(dueDayDate(day), DUE_DAY_FORMAT);
  return (
    <div className="space-y-1 px-5 pb-1 md:px-6" data-testid="hand-out-note">
      {away ? (
        <p className="flex min-h-8 items-center gap-2 text-sm font-medium">
          <CalendarOff className="ml-0.5 size-4 shrink-0" aria-hidden />
          {t("awayOnCellDay", { name, date })}
        </p>
      ) : null}
      {count > 0 ? (
        <p className="text-muted-foreground text-sm">
          {t("dueThatDay", { name, count, date })}
        </p>
      ) : null}
    </div>
  );
}
