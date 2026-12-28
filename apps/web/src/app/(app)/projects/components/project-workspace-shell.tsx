import { getTranslations } from "next-intl/server";
import { ProjectAvatar } from "@/app/projects/components/project-avatar";
import { ProjectFindableContent } from "@/app/projects/components/project-findable-content";
import {
  type ProjectPropertiesLabels,
  ProjectPropertiesLine,
} from "@/app/projects/components/project-properties";
import {
  type ProjectTab,
  ProjectTabs,
} from "@/app/projects/components/project-tabs";
import { PROJECTS_WORKSPACE_SHELL_CLASS } from "@/app/projects/constants";
import { CmoProjectBanner } from "@/components/cmo-project-banner";
import { PageHeader } from "@/components/page-header";
import { sokoBotService } from "@/lib/services/soko-bot.service";
import { userService } from "@/lib/services/user.service";

export interface ProjectWorkspaceLabels {
  ariaLabel: string;
  /** Present only while Core offers shared bots in this organization. */
  bots?: string;
  design: string;
  memory: string;
  overview: string;
  properties: ProjectPropertiesLabels;
}

/**
 * The shell's own strings, resolved by the page.
 *
 * A plain async function rather than an async component. Nesting an async
 * Server Component inside a page makes the page untestable with the harness
 * the project pages already use — React will not render an async component
 * below the one being awaited — and every one of these pages is an `async`
 * function that already awaits its translations. One more await is cheaper
 * than an async boundary in the tree.
 *
 * It also decides the Bots tab: Core sends `sharedBots` to a member, and
 * shared bots exist only in an organization.
 */
export async function getProjectWorkspaceLabels(): Promise<ProjectWorkspaceLabels> {
  const [sharedBots, organizationId] = await Promise.all([
    sokoBotService.listShared().catch(() => null),
    userService.getActiveOrganizationId(),
  ]);
  return getProjectWorkspaceLabelsFor(Boolean(sharedBots && organizationId));
}

/**
 * {@link getProjectWorkspaceLabels} for a page that has already decided the
 * Bots tab, such as one that reads it inside a prefetch cache.
 */
export async function getProjectWorkspaceLabelsFor(
  showBots: boolean,
): Promise<ProjectWorkspaceLabels> {
  const t = await getTranslations("App.Projects.Detail");
  return {
    ariaLabel: t("tabs.ariaLabel"),
    ...(showBots ? { bots: t("tabs.bots") } : {}),
    design: t("tabs.design"),
    memory: t("tabs.memory"),
    overview: t("tabs.overview"),
    properties: {
      title: t("header.properties"),
      identifier: t("header.identifier"),
      website: t("header.website"),
      updated: t("header.updated"),
      created: t("header.created"),
    },
  };
}

interface ProjectWorkspaceShellProps {
  actions?: React.ReactNode;
  /** A CMO Project: the "Managed by CMO" banner leads the page. */
  cmo?: boolean;
  children: React.ReactNode;
  labels: ProjectWorkspaceLabels;
  /** Formatted by the page, which already holds a formatter. */
  createdAt: string;
  updatedAt: string;
  /** The dates without the time, which the Properties line shows. */
  createdOn?: string;
  updatedOn?: string;
  projectId: string;
  projectLogo?: string | null;
  projectName: string;
  identifier?: string | null;
  websiteUrl?: string | null;
  /** Overview has Find on this page in its header. */
  find?: boolean;
  /** After the tab's content: Overview's Needs you and Recent activity. */
  panels?: React.ReactNode;
}

/**
 * A project page, laid out like every page the sidebar opens.
 *
 * The page header holds the project's mark and name, its actions and its tabs;
 * the Properties are one quiet line under it. The active area and any panels
 * follow in one full-width column, so a section's edge meets the header's.
 *
 * No card: content sits on the page ground, as it does on a task.
 */
export function ProjectWorkspaceShell({
  actions,
  cmo = false,
  children,
  labels,
  createdAt,
  updatedAt,
  createdOn = createdAt,
  updatedOn = updatedAt,
  projectId,
  projectLogo,
  projectName,
  identifier,
  websiteUrl,
  find = false,
  panels,
}: ProjectWorkspaceShellProps) {
  /**
   * What a project *is*, in three views.
   *
   * The image studio, the calendar and Social used to be tabs here. None of
   * them is part of a project's own record: all three are workspace surfaces
   * that happen to be scoped to one, and they are top-level destinations now.
   * What is left are the three things that only exist because this project
   * exists — what it is, how it should look, and what has been learned about
   * it.
   */
  const tabs: ProjectTab[] = [
    {
      id: "overview",
      // Exact: `/projects/:id/edit` is not the overview tab.
      exact: true,
      href: `/projects/${projectId}`,
      label: labels.overview,
    },
    {
      id: "design",
      href: `/projects/${projectId}/design-md`,
      label: labels.design,
    },
    {
      id: "memory",
      href: `/projects/${projectId}/memory`,
      label: labels.memory,
    },
    ...(labels.bots
      ? [
          {
            id: "bots",
            href: `/projects/${projectId}/bots`,
            label: labels.bots,
          },
        ]
      : []),
  ];

  const header = {
    lead: (
      <ProjectAvatar
        name={projectName}
        logo={projectLogo}
        className="size-7 rounded-md text-xs"
      />
    ),
    title: <span title={projectName}>{projectName}</span>,
    // Pin and the ⋯ menu are one group; as the menu they stay right of search.
    menu: actions,
    tabs: <ProjectTabs ariaLabel={labels.ariaLabel} tabs={tabs} />,
  };
  const body = (
    <div className="min-w-0 space-y-8 pb-8">
      <ProjectPropertiesLine
        createdAt={createdOn}
        createdTitle={createdAt}
        identifier={identifier}
        labels={labels.properties}
        updatedAt={updatedOn}
        updatedTitle={updatedAt}
        websiteUrl={websiteUrl}
      />
      {children}
      {panels}
    </div>
  );

  return (
    <div className={PROJECTS_WORKSPACE_SHELL_CLASS}>
      {cmo ? <CmoProjectBanner className="mb-4" projectId={projectId} /> : null}
      {find ? (
        <ProjectFindableContent header={header}>{body}</ProjectFindableContent>
      ) : (
        <>
          <PageHeader {...header} />
          {body}
        </>
      )}
    </div>
  );
}
