import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";

import {
  ProjectBrandCard,
  ProjectBrandProvider,
} from "@/app/projects/components/project-brand-card";
import { ProjectBriefing } from "@/app/projects/components/project-briefing";
import { ProjectCloseStatusCard } from "@/app/projects/components/project-close-status";
import { ProjectHeaderActions } from "@/app/projects/components/project-header-actions";
import { ProjectLatestUpdate } from "@/app/projects/components/project-latest-update";
import { ProjectSchedules } from "@/app/projects/components/project-schedules";
import {
  ProjectStatusStrip,
  projectTaskCounts,
} from "@/app/projects/components/project-status-strip";
import { ProjectTables } from "@/app/projects/components/project-tables";
import { ProjectTasks } from "@/app/projects/components/project-tasks";
import {
  getProjectWorkspaceLabelsFor,
  ProjectWorkspaceShell,
} from "@/app/projects/components/project-workspace-shell";
import {
  requestPanelFeed,
  WorkspaceColumn,
} from "@/app/projects/components/workspace-column";
import {
  PROJECT_LINE_DATE,
  WORKSPACE_COLUMN_ROWS,
} from "@/app/projects/constants";
import { organizationBrandName } from "@/app/projects/organization-brand-name";
import {
  formatTaskScheduleRule,
  formatTaskScheduleTime,
} from "@/app/tasks/utils/task-schedule-view";
import { buildTaskStatusLabels } from "@/app/tasks/utils/task-status-labels";
import { mapTaskToTaskWithCoworker } from "@/app/tasks/utils/task-view-model";
import { RefreshPrefetchedPage } from "@/components/refresh-prefetched-page.client";
import { notificationService } from "@/lib/services/notification.service";
import { projectService } from "@/lib/services/project.service";

import { loadProjectOverviewData } from "./project-overview-data";
import { projectPageMetadata } from "./project-page-metadata";

/**
 * The project's name as the tab title. Set here, not on the project layout:
 * a layout's own title keeps the app's "Sokosumi - %s" template from every
 * page below it.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ projectId: string }>;
}): Promise<Metadata> {
  const { projectId } = await params;
  return projectPageMetadata(projectId);
}

export default async function ProjectDetailPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const data = await loadProjectOverviewData(projectId);

  if (!data) {
    notFound();
  }
  const {
    project,
    closeStatus,
    stats,
    showBots,
    isHidden,
    tables,
    tasks,
    schedules,
  } = data;

  // Started before the page's own awaits, awaited inside their panels'
  // boundaries, so a slow feed holds up nothing above it. Each waits for the
  // request, so a link prefetch leaves the panels as holes.
  const needsYou = requestPanelFeed(() =>
    notificationService.listNeedsYou(WORKSPACE_COLUMN_ROWS, project.id),
  );
  const activity = requestPanelFeed(() =>
    projectService.listRecentActivity(WORKSPACE_COLUMN_ROWS, project.id),
  );

  const [
    t,
    tTasks,
    tSchedule,
    tTables,
    formatter,
    workspaceLabels,
    organizationName,
  ] = await Promise.all([
    getTranslations("App.Projects.Detail"),
    getTranslations("App.Tasks"),
    getTranslations("App.Tasks.Schedule"),
    getTranslations("App.Tables"),
    getFormatter(),
    getProjectWorkspaceLabelsFor(showBots),
    organizationBrandName(project),
  ]);

  return (
    <ProjectWorkspaceShell
      actions={
        <ProjectHeaderActions
          cmo={project.cmo}
          closedAt={project.closedAt}
          closingAt={project.closingAt}
          isHidden={isHidden}
          projectId={project.id}
          projectRevision={project.projectRevision}
          scheduledSocialPostCount={project.scheduledSocialPostCount}
        />
      }
      cmo={project.cmo}
      createdAt={formatter.dateTime(project.createdAt, "dateTime")}
      updatedAt={formatter.dateTime(project.updatedAt, "dateTime")}
      createdOn={formatter.dateTime(project.createdAt, PROJECT_LINE_DATE)}
      updatedOn={formatter.dateTime(project.updatedAt, PROJECT_LINE_DATE)}
      labels={workspaceLabels}
      identifier={project.identifier}
      projectId={project.id}
      projectLogo={project.logo}
      projectName={project.name}
      websiteUrl={project.websiteUrl}
      find
      // A Closed project keeps both panels: its history stays readable, and
      // Needs you is simply empty once nothing in it waits.
      panels={
        <WorkspaceColumn
          needsYou={needsYou}
          activity={activity}
          projects={{
            [project.id]: { name: project.name, logo: project.logo },
          }}
          projectScoped
        />
      }
    >
      {/* Outside the keyed brand provider, so a new design file does not
          remount it and refresh the page a second time. */}
      <RefreshPrefetchedPage />
      {/*
        One column of sections, each with the same heading; the close status
        stays a card because it is an alert. It fills the
        column, so every section ends on the same edge as the tabs and the
        header's actions.
      */}
      <ProjectBrandProvider
        key={project.designMd?.url ?? "project-brand-empty"}
        // CMO writes a CMO Project's brand; never start one from here.
        // The design file can be up to the prefetch's stale window old, so a
        // start can read a brand that just finished. Accepted: the refresh on
        // mount brings the current file, and the key then remounts this.
        autoStart={!project.cmo}
        projectId={project.id}
        initialDesignMd={project.designMd}
        websiteUrl={project.websiteUrl}
      >
        <div className="min-w-0 space-y-8">
          {closeStatus ? <ProjectCloseStatusCard status={closeStatus} /> : null}

          {stats ? (
            <ProjectStatusStrip
              projectId={project.id}
              counts={projectTaskCounts(stats.tasks)}
              formatCount={(value) => formatter.number(value)}
              labels={{
                label: t("stats.label"),
                running: t("stats.running"),
                waiting: t("stats.waiting"),
                done: t("stats.done"),
              }}
            />
          ) : null}

          {project.latestUpdate ? (
            <ProjectLatestUpdate
              title={t("latestUpdate")}
              content={project.latestUpdate.content}
              showMoreLabel={t("showMore")}
              showLessLabel={t("showLess")}
            />
          ) : null}

          <ProjectBriefing
            title={t("briefing")}
            briefing={project.briefing}
            emptyLabel={t("emptyBriefing")}
            emptyActionLabel={t("writeBriefing")}
            editHref={project.cmo ? undefined : `/projects/${project.id}/edit`}
            showMoreLabel={t("showMore")}
            showLessLabel={t("showLess")}
          />

          {tasks ? (
            <ProjectTasks
              projectId={project.id}
              tasks={tasks.tasks.map((task) =>
                mapTaskToTaskWithCoworker(
                  task,
                  new Map(),
                  new Map(),
                  tTasks("personalAssistant"),
                ),
              )}
              hasMore={tasks.hasMore}
              statusLabels={buildTaskStatusLabels((key) =>
                tTasks(`Filters.statusOptions.${key}`),
              )}
              labels={{
                title: tTasks("Page.heading"),
                empty: tTasks("List.empty.title"),
                viewAll: t("viewAll"),
                name: tTasks("List.columns.name"),
                noTitle: tTasks("noTitle"),
                status: tTasks("Filters.statusLabel"),
                people: tTasks("List.columns.people"),
                due: tTasks("List.columns.due"),
              }}
            />
          ) : null}

          {schedules ? (
            <ProjectSchedules
              projectId={project.id}
              schedules={schedules.schedules}
              hasMore={schedules.hasMore}
              assigneeOptions={schedules.assigneeOptions}
              formatRule={(rule) =>
                formatTaskScheduleRule(rule, formatter, tSchedule)
              }
              formatNextRun={(date, timeZone) =>
                formatTaskScheduleTime(date, timeZone, formatter).schedule
              }
              labels={{
                title: tTasks("Schedules.Page.title"),
                empty: tTasks("Schedules.empty.title"),
                viewAll: t("viewAll"),
                name: tTasks("Schedules.columns.name"),
                status: tTasks("Schedules.columns.state"),
                assignee: tTasks("Schedules.columns.assignee"),
                nextRun: tTasks("Schedules.columns.nextRun"),
                noNextRun: tTasks("Schedules.noNextRun"),
                unassigned: tTasks("Schedules.unassigned"),
                unavailable: tTasks("Schedules.unavailableAssignee"),
                state: {
                  ACTIVE: tTasks("Schedules.state.ACTIVE"),
                  PAUSED: tTasks("Schedules.state.PAUSED"),
                  ENDED: tTasks("Schedules.state.ENDED"),
                },
              }}
            />
          ) : null}

          {tables ? (
            <ProjectTables
              projectId={project.id}
              tables={tables}
              formatDate={(value) =>
                formatter.dateTime(value, PROJECT_LINE_DATE)
              }
              formatColumnCount={(count) => tTables("columnCount", { count })}
              labels={{
                title: t("tables.title"),
                empty: t("tables.empty"),
                open: t("tables.open"),
                viewAll: t("viewAll"),
                name: tTables("list.colName"),
                columns: tTables("list.colColumns"),
                updated: tTables("list.colUpdated"),
              }}
            />
          ) : null}

          <ProjectBrandCard
            readOnly={project.cmo}
            projectId={project.id}
            websiteUrl={project.websiteUrl}
            organizationName={organizationName}
          />
        </div>
      </ProjectBrandProvider>
    </ProjectWorkspaceShell>
  );
}
