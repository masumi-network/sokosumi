import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import type { SearchParams } from "nuqs/server";
import { z } from "zod";

import { CoreApiRequestError } from "@/lib/clients/core.client";
import { newsletterService } from "@/lib/services/newsletter.service";

import { NewsletterPageShell } from "../components/newsletter-page-shell";
import { NewsletterTabs } from "../components/newsletter-tabs";
import {
  loadNewsletterProject,
  newsletterWorkspacePage,
} from "../newsletter-project";
import { getNewsletterTabs, newsletterHref } from "../newsletter-tabs";
import { Issues } from "./issues";
import {
  ISSUE_SEARCH_MAX_LENGTH,
  loadIssueSearchParams,
} from "./search-params";

export const instant = false;

export { generateNewsletterMetadata as generateMetadata } from "@/app/newsletter/newsletter-project";

export default async function NewsletterIssuesPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  await connection();
  if (!(await newsletterService.isEnabled())) notFound();

  const scope = await loadNewsletterProject(searchParams);
  if (!scope.project) {
    return newsletterWorkspacePage({ unavailable: scope.unavailable });
  }
  const { project } = scope;
  const newsletter = await newsletterService.getSettings(project.id);
  if (!newsletter) redirect(newsletterHref("/newsletter/settings", project.id));

  const query = await loadIssueSearchParams(searchParams);
  const search = query.q.trim().slice(0, ISSUE_SEARCH_MAX_LENGTH);
  const cursor = z.uuid().safeParse(query.cursor);
  const [response, subscribers, page, t] = await Promise.all([
    newsletterService
      .listIssues(project.id, {
        limit: 25,
        ...(search ? { search } : {}),
        ...(cursor.success ? { cursor: cursor.data } : {}),
      })
      .catch((error: unknown) => {
        if (error instanceof CoreApiRequestError && error.status === 404)
          notFound();
        throw error;
      }),
    newsletterService.listSubscribers(project.id, {
      limit: 1,
      status: "ACTIVE",
    }),
    getTranslations("App.Newsletter"),
    getTranslations("App.Projects.Newsletter"),
  ]);

  return (
    <NewsletterPageShell
      cmoProjectId={project.cmo ? project.id : undefined}
      ownHeader
    >
      <Issues
        title={page("title")}
        tabs={
          <NewsletterTabs
            ariaLabel={t("navigation")}
            tabs={getNewsletterTabs(project.id, true, t, project.cmo)}
          />
        }
        projectId={project.id}
        issues={response.data}
        pagination={response.meta.pagination}
        activeSubscribers={subscribers.data.counts.ACTIVE}
        readOnly={project.cmo}
      />
    </NewsletterPageShell>
  );
}
