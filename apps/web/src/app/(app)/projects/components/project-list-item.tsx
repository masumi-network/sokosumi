import { Pin } from "lucide-react";
import { useTranslations } from "next-intl";
import { useOptimistic } from "react";
import { ProjectAvatar } from "@/app/projects/components/project-avatar";
import {
  ProjectDetailActions,
  type ProjectDetailActionsLabels,
} from "@/app/projects/components/project-detail-actions";
import type { ProjectMenuChange } from "@/app/projects/components/use-project-menu-actions";
import type { ProjectsListProject } from "@/app/projects/constants";
import { type ListColumn, ListRow } from "@/components/list-table";
import { TimeAgo } from "@/components/time-ago";
import { Badge } from "@/components/ui/badge";
import { stripMarkdownToText } from "@/lib/utils/strip-markdown";

interface ProjectListItemLabels {
  lastActivity: string;
  created: string;
  /** Read out beside a Pinned project's name; the mark itself is an icon. */
  pinned: string;
  closed: string;
  /** The "CMO" badge on a CMO Project. */
  cmo: string;
  /** The project menu without Edit: a row opens the project to edit it. */
  actions: Omit<ProjectDetailActionsLabels, "edit">;
}

export type ProjectListColumn = ListColumn<"tasks" | "activity">;

interface ProjectListItemProps {
  project: ProjectsListProject;
  columns: readonly ProjectListColumn[];
  labels: ProjectListItemLabels;
  /** The project sits in the Hidden view: no Pin, and its menu offers Show. */
  hidden?: boolean;
}

export function ProjectListItem({
  project,
  columns,
  labels,
  hidden = false,
}: ProjectListItemProps) {
  const t = useTranslations("App.Projects.list");
  const briefing = stripMarkdownToText(project.briefing);
  // Core floors lastActivityAt at createdAt (GREATEST(p."createdAt", …)), so
  // an equal pair means nothing has happened in the project yet. Calling that
  // "active" would be a lie, and a bare stamp would be read as one.
  // Exact equality holds because both sides are the same column value at the
  // same precision; if Core ever rounds or recomputes the floor, this silently
  // falls back to the plain activity stamp rather than breaking.
  const isUntouched =
    new Date(project.lastActivityAt).getTime() ===
    new Date(project.createdAt).getTime();
  // Only a finished close counts: closing and close-failed projects stay Open.
  const closedAt = project.closedAt;
  const isClosing = project.closingAt != null && !closedAt;
  const closeFailed = project.closeStatus?.state === "CLOSE_FAILED";
  const closingNote =
    isClosing && project.closeStatus
      ? closeFailed
        ? t("closing.failed")
        : t("closing.remaining", {
            count: project.closeStatus.owedOccurrenceCount,
          })
      : null;
  // A Closed project shows no Pin: the Closed view never sorts by one. A Hidden
  // project has none, since hiding unpinned it.
  const savedIsPinned = !closedAt && project.starredAt != null;
  // What the row's own menu changed, shown before Core answers. A Hide or a
  // Show moves the project to the other view, so here it leaves this list. React
  // drops the change when the write ends: with the revalidated list, or
  // alone when the write failed.
  const [{ isPinned, isListed }, showChange] = useOptimistic(
    { isPinned: savedIsPinned, isListed: true },
    (shown, change: ProjectMenuChange) =>
      change === "hide" || change === "show"
        ? { ...shown, isListed: false }
        : { ...shown, isPinned: change === "pin" },
  );
  if (!isListed) return null;

  return (
    <ListRow
      columns={columns}
      className="group/row"
      href={`/projects/${project.id}`}
      lead={
        <ProjectAvatar
          name={project.name}
          logo={project.logo}
          className="size-5 rounded-sm text-xs"
        />
      }
      title={project.name}
      meta={
        <>
          {project.cmo ? (
            <Badge
              variant="outline"
              data-testid="project-cmo-badge"
              className="shrink-0"
            >
              {labels.cmo}
            </Badge>
          ) : null}
          {isPinned ? (
            <span
              data-testid="project-pinned-mark"
              className="text-foreground -ms-1 shrink-0"
            >
              <Pin aria-hidden className="size-3.5 fill-current" />
              <span className="sr-only">{labels.pinned}</span>
            </span>
          ) : null}
          {isClosing ? (
            <Badge
              data-testid="project-closing"
              variant={closeFailed ? "destructive" : "secondary"}
              className="shrink-0"
            >
              {t(closeFailed ? "closing.failedBadge" : "closing.badge")}
            </Badge>
          ) : null}
        </>
      }
      // A close in progress matters more than the briefing it replaces, and
      // shows at every width; `sub` needs a wide list.
      sub={isClosing ? null : briefing}
      below={
        closingNote ? (
          <p className="text-muted-foreground truncate ps-7.5">{closingNote}</p>
        ) : null
      }
      cells={{
        tasks: (
          <span className="truncate">
            {t("taskCount", { count: project.taskCount })}
            {project.jobCount > 0
              ? ` · ${t("jobCount", { count: project.jobCount })}`
              : null}
          </span>
        ),
        activity: closedAt ? (
          <span className="flex min-w-0 items-center gap-2">
            <Badge variant="secondary">{labels.closed}</Badge>
            <TimeAgo date={closedAt} titlePrefix={labels.closed} />
          </span>
        ) : (
          <span className="truncate">
            {isUntouched ? `${labels.created} ` : null}
            <TimeAgo
              date={project.lastActivityAt}
              titlePrefix={isUntouched ? labels.created : labels.lastActivity}
            />
          </span>
        ),
      }}
      // A Closed project has no menu: it lists there Hidden or not, and the
      // project header still offers Unpin and Show for what a close left.
      actions={
        closedAt ? null : (
          <ProjectDetailActions
            projectId={project.id}
            projectRevision={project.projectRevision}
            isClosingOrClosed={project.closingAt != null}
            isHidden={hidden}
            isPinned={isPinned}
            readOnly={project.cmo}
            onChanging={showChange}
            labels={labels.actions}
            triggerClassName="text-muted-foreground hover:text-foreground size-10 md:size-8"
          />
        )
      }
    />
  );
}
