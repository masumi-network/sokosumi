import "server-only";

import { unstable_rethrow } from "next/navigation";
import { getTimeZone } from "next-intl/server";
import { cache } from "react";

import { getSession } from "@/lib/auth/auth.server";
import { taskService } from "@/lib/services/task.service";
import type { AwayStretch, CoworkerOption } from "@/lib/types/coworker";

import { awayByUser, withAway } from "./assignee-away";
import { listTaskAssigneeMemberOptions } from "./task-assignee-members";
import { dayInTimeZone, shiftDay } from "./task-due";
import { listTaskScheduleAssigneeOptions } from "./task-schedule-assignee-options";

export const ASSIGNEE_LEAVE_LIMIT = 100;

/**
 * Members on Company leave on `day` (`YYYY-MM-DD`), as Core's Calendar shows
 * it to the viewer: dates for everyone with an account, the kind only to
 * owners, admins and the person themselves.
 * Empty when the read fails or the workspace has no Company. One read per
 * day per request.
 */
export const listAwayOn = cache(
  async (day: string): Promise<Map<string, AwayStretch>> => {
    try {
      // ponytail: one page of 100; more members away on one day is unlikely.
      const page = await taskService.getWorkspaceCalendar({
        from: new Date(`${day}T00:00:00.000Z`),
        to: new Date(`${shiftDay(day, 1)}T00:00:00.000Z`),
        types: "leave",
        limit: ASSIGNEE_LEAVE_LIMIT,
      });
      return awayByUser(page.items);
    } catch (error) {
      unstable_rethrow(error);
      return new Map();
    }
  },
);

/** Today in the reader's time zone, as `YYYY-MM-DD`. */
export async function readerToday(): Promise<string> {
  return dayInTimeZone(new Date(), await getTimeZone());
}

/**
 * Members on leave today. Leave is read in the active workspace, so another
 * organization's Task reads none.
 */
async function listAwayToday(
  organizationId: string | null,
): Promise<Map<string, AwayStretch>> {
  if (!organizationId) return new Map();
  const session = await getSession();
  if (session?.session.activeOrganizationId !== organizationId) {
    return new Map();
  }
  return listAwayOn(await readerToday());
}

/**
 * Everything a Task can be assigned to in a workspace, as picker options:
 * the owner Soko Bot first, then workspace members and coworkers. Core's
 * schedule assignee endpoint supplies the eligible agents for future runs.
 */
export async function listTaskAssigneeOptions(
  organizationId: string | null,
  options: {
    members?: CoworkerOption[] | Promise<CoworkerOption[]>;
    away?: Promise<ReadonlyMap<string, AwayStretch>>;
  } = {},
): Promise<CoworkerOption[]> {
  const [members, agentOptions, away] = await Promise.all([
    options.members ?? listTaskAssigneeMemberOptions(organizationId),
    listTaskScheduleAssigneeOptions().catch((error: unknown) => {
      unstable_rethrow(error);
      return [];
    }),
    options.away ?? listAwayToday(organizationId),
  ]);

  return [
    ...agentOptions.filter((option) => option.kind === "sokoBot"),
    ...withAway(members, away),
    ...agentOptions.filter((option) => option.kind !== "sokoBot"),
  ];
}
