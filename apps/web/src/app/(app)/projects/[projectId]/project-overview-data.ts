import "server-only";

import { cacheLife } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { connection } from "next/server";

import { PROJECT_SECTION_ROWS } from "@/app/projects/components/project-overview-section";
import { loadTaskScheduleAssigneeOptions } from "@/app/tasks/utils/task-schedule-assignee-options";
import { taskScheduleAssigneeId } from "@/app/tasks/utils/task-schedule-view";
import { PREFETCHED_CONTENT_STALE_SECONDS } from "@/lib/navigation/prefetched-content-stale-time";
import { projectService } from "@/lib/services/project.service";
import { sokoBotService } from "@/lib/services/soko-bot.service";
import { taskService } from "@/lib/services/task.service";
import { taskScheduleService } from "@/lib/services/task-schedule.service";
import { userService } from "@/lib/services/user.service";

// Thrown, never returned, inside the cache: a missing project must not be
// kept as a 404 for the stale window. Nothing on a 404 page refreshes it.
class ProjectNotAvailable extends Error {
  override name = "ProjectNotAvailable";

  constructor() {
    super("Project not available; reading it again fresh");
  }
}

/**
 * The Project's schedules and the names of their assignees, which only a
 * schedule with an assignee needs. Null leaves the section out.
 */
async function readProjectSchedules(projectId: string) {
  try {
    const { schedules, nextCursor } = await taskScheduleService.listSchedules({
      projectId,
      limit: PROJECT_SECTION_ROWS,
    });
    const assigneeOptions = schedules.some(taskScheduleAssigneeId)
      ? await userService
          .getActiveOrganizationId()
          .then(loadTaskScheduleAssigneeOptions)
          .then((options) => options.displayOptions)
          .catch((error: unknown) => {
            unstable_rethrow(error);
            console.warn("Project Overview schedule assignees failed", {
              error,
            });
            return null;
          })
      : [];
    return { schedules, hasMore: nextCursor !== null, assigneeOptions };
  } catch (error) {
    unstable_rethrow(error);
    console.warn("Project Overview schedules failed", { error });
    return null;
  }
}

async function readProjectOverviewData(projectId: string) {
  const project = await projectService.getProjectById(projectId);
  if (!project) return null;

  const [
    closeStatus,
    stats,
    sharedBots,
    organizationId,
    isHidden,
    tables,
    tasks,
    schedules,
  ] = await Promise.all([
    project.closingAt || project.closedAt
      ? projectService.getProjectCloseStatus(project.id)
      : Promise.resolve(null),
    // Without counts the strip is left out rather than showing zeros.
    projectService
      .getProjectsStats([project.id])
      .then(([entry]) => entry ?? null)
      .catch((error: unknown) => {
        unstable_rethrow(error);
        console.warn("Project Overview task counts failed", { error });
        return null;
      }),
    // The Bots tab: Core sends shared bots to a member, and shared bots
    // exist only in an organization.
    sokoBotService.listShared().catch((error: unknown) => {
      unstable_rethrow(error);
      return null;
    }),
    userService.getActiveOrganizationId(),
    // Read here for the header's menu, which would read it outside this
    // cache. A failed read offers Hide, which Core treats as a no-op if it
    // is Hidden.
    projectService.isProjectHidden(project.id).catch((error: unknown) => {
      unstable_rethrow(error);
      return false;
    }),
    // Without them the Tables section is left out rather than shown empty.
    projectService
      .listProjectTables(project.id, PROJECT_SECTION_ROWS)
      .catch((error: unknown) => {
        unstable_rethrow(error);
        console.warn("Project Overview tables failed", { error });
        return null;
      }),
    // The Tasks and Schedules sections follow the same rule.
    taskService
      .listTasks({
        projectId: project.id,
        scope: "workspace",
        sort: "updatedAt",
        limit: PROJECT_SECTION_ROWS,
      })
      .then(({ tasks: rows, pagination }) => ({
        tasks: rows,
        hasMore: Boolean(pagination?.nextCursor),
      }))
      .catch((error: unknown) => {
        unstable_rethrow(error);
        console.warn("Project Overview tasks failed", { error });
        return null;
      }),
    readProjectSchedules(project.id),
  ]);
  return {
    project,
    closeStatus,
    stats,
    showBots: Boolean(sharedBots && organizationId),
    isHidden,
    tables,
    tasks,
    schedules,
  };
}

type ProjectOverviewData = NonNullable<
  Awaited<ReturnType<typeof readProjectOverviewData>>
>;

async function readPrivateCachedProjectOverviewData(
  projectId: string,
): Promise<ProjectOverviewData> {
  "use cache: private";
  cacheLife({ stale: PREFETCHED_CONTENT_STALE_SECONDS });
  const data = await readProjectOverviewData(projectId);
  if (!data) throw new ProjectNotAvailable();
  return data;
}

/**
 * The project, its close status, its task counts and whether it shows the
 * Bots tab, cached for the browser only, so a link prefetch carries the
 * Overview. Null when the project is not available; that answer is never
 * kept. A read that throws is never kept either: the page then renders fresh
 * on the click, with the same reads uncached. Counts that failed into a missing
 * strip are kept for the stale window, until the refresh on mount replaces
 * them.
 */
export function loadProjectOverviewData(
  projectId: string,
): Promise<ProjectOverviewData | null> {
  return readPrivateCachedProjectOverviewData(projectId).catch(
    async (error: unknown) => {
      unstable_rethrow(error);
      await connection();
      return readProjectOverviewData(projectId);
    },
  );
}
