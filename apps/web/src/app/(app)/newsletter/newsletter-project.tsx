import type { Project } from "@sokosumi/core-client";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { createLoader, parseAsString, type SearchParams } from "nuqs/server";

import { ProjectScopeRequired } from "@/app/components/project-scope/project-scope-required";
import { WorkspacePageShell } from "@/app/components/workspace-page-shell";
import { projectService } from "@/lib/services/project.service";
import { isUuidString } from "@/lib/utils/uuid";

/** The browser tab's title on every newsletter page. */
export async function generateNewsletterMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Newsletter");
  return { title: t("title") };
}

const loadScopeParams = createLoader({
  projectId: parseAsString,
});

/**
 * The project the sidebar's switcher put in `?projectId=`. `unavailable`
 * when the URL names one this workspace does not have (or not a project id at
 * all), so the page can say so instead of 404-ing the whole section.
 */
export async function loadNewsletterProject(
  searchParams: Promise<SearchParams>,
): Promise<{ project: Project } | { project: null; unavailable: boolean }> {
  const { projectId } = await loadScopeParams(searchParams);
  const id = projectId?.trim();
  if (!id) return { project: null, unavailable: false };
  const project = isUuidString(id)
    ? await projectService.getProjectById(id)
    : null;
  return project ? { project } : { project: null, unavailable: true };
}

/**
 * The workspace view of every newsletter tab: newsletters belong to a
 * project, so it lists the projects to choose from. A pick keeps the tab the
 * reader is on, as the switcher always does.
 *
 * A plain async function rather than an async component, for the same reason
 * as `getProjectWorkspaceLabels`: the pages' tests render the tree it returns.
 */
export async function newsletterWorkspacePage({
  unavailable,
}: {
  unavailable: boolean;
}) {
  const t = await getTranslations("App.Newsletter");

  return (
    <WorkspacePageShell>
      <ProjectScopeRequired
        body={unavailable ? t("pickUnavailable") : t("description")}
        page="newsletter"
        pageTitle={t("title")}
        testId="newsletter-no-project"
      />
    </WorkspacePageShell>
  );
}
