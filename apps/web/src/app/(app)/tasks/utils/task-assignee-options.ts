import "server-only";

import { unstable_rethrow } from "next/navigation";

import { taskService } from "@/lib/services/task.service";
import type { CoworkerOption } from "@/lib/types/coworker";

import { type AwayStretch, awayByUser, withAway } from "./assignee-away";
import { listTaskAssigneeMemberOptions } from "./task-assignee-members";
import { shiftDay } from "./task-due";
import { listTaskScheduleAssigneeOptions } from "./task-schedule-assignee-options";

/**
 * Members on Company leave on `day` (`YYYY-MM-DD`), as far as the viewer may
 * see it there: everyone for owners and admins, themselves for a member.
 * Empty when the read fails or the workspace has no Company.
 */
export async function listAwayOn(
  day: string,
): Promise<Map<string, AwayStretch>> {
  try {
    // ponytail: one page of 100; more members away on one day is unlikely.
    const page = await taskService.getWorkspaceCalendar({
      from: new Date(`${day}T00:00:00.000Z`),
      to: new Date(`${shiftDay(day, 1)}T00:00:00.000Z`),
      types: "leave",
      limit: 100,
    });
    return awayByUser(page.items);
  } catch (error) {
    unstable_rethrow(error);
    return new Map();
  }
}

/**
 * Everything a Task can be assigned to in a workspace, as picker options:
 * the owner Soko Bot first, then workspace members and coworkers. Core's
 * schedule assignee endpoint supplies the eligible agents for future runs.
 */
export async function listTaskAssigneeOptions(
  organizationId: string | null,
  memberOptions?: CoworkerOption[],
): Promise<CoworkerOption[]> {
  // ponytail: "today" is the UTC day; leave is whole days.
  const today = new Date().toISOString().slice(0, 10);
  const [members, agentOptions, away] = await Promise.all([
    memberOptions ?? listTaskAssigneeMemberOptions(organizationId),
    listTaskScheduleAssigneeOptions().catch((error: unknown) => {
      unstable_rethrow(error);
      return [];
    }),
    organizationId ? listAwayOn(today) : new Map<string, AwayStretch>(),
  ]);

  return [
    ...agentOptions.filter((option) => option.kind === "sokoBot"),
    ...withAway(members, away),
    ...agentOptions.filter((option) => option.kind !== "sokoBot"),
  ];
}
