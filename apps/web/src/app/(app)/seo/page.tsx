import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect, unstable_rethrow } from "next/navigation";
import { connection } from "next/server";
import { getLocale, getTranslations } from "next-intl/server";
import { WorkspacePageShell } from "@/app/components/workspace-page-shell";
import { MainnetOnlyNotice } from "@/components/network/mainnet-only-notice";
import { PageHeader } from "@/components/page-header";
import { PageQuerySearchField } from "@/components/page-query-search-field";
import { RefreshPrefetchedPage } from "@/components/refresh-prefetched-page.client";
import { SEO_RESULT_LOCALE } from "@/i18n/seo-result-messages";
import { requestClockHourCycle } from "@/i18n/time-format";
import { SeoResultMessagesProvider } from "@/i18n/use-seo-result-translations";
import { PREPROD } from "@/lib/network/network-choice";
import { getRequestNetwork } from "@/lib/network/request-network.server";
import type { SeoOwner } from "@/lib/seo/owner";
import { seoService } from "@/lib/services/seo.service";
import { rankPageItems } from "@/lib/utils/page-search";
import english from "../../../../messages/en.json";
import { SeoAuditIndex } from "./components/seo-audit-index";
import { SEO_AUDIT_LIST_PAGE_MAX } from "./components/seo-audit-status";
import { SeoGithubSuggestion } from "./components/seo-github-suggestion";
import { SeoPageError } from "./components/seo-page-error";
import { SeoSearchableContent } from "./components/seo-searchable-content";
import { LazySeoWorkspace } from "./components/seo-workspace-entry";
import { SeoWorkspaceSwitchDialog } from "./components/seo-workspace-switch-dialog";
import { loadSeoGithubOffer } from "./seo-github-data";
import { seoHrefWithout, seoIndexHref } from "./seo-href";
import { seoLoadErrorStatus } from "./seo-load-error-model";
import { loadSeoAuditIndex, loadSeoAuditSearch } from "./seo-page-data";
import { readSeoPageQuery, seoPageQuerySchema, seoTab } from "./seo-query";
import { seoAuditSwitchFor } from "./seo-workspace-switch";

export const instant = false;
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Seo");
  return { title: t("title") };
}

export default async function SeoPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getTranslations("App.Seo");
  if ((await getRequestNetwork()).network === PREPROD) {
    return (
      <WorkspacePageShell>
        <PageHeader title={t("title")} />
        <MainnetOnlyNotice />
      </WorkspacePageShell>
    );
  }
  const raw = await searchParams;
  const parsed = readSeoPageQuery(raw);
  if (!parsed.success) {
    const scope = seoPageQuerySchema.shape.projectId.safeParse(raw.projectId);
    return (
      <WorkspacePageShell>
        <PageHeader title={t("title")} />
        <SeoPageError
          invalidFilters
          resetHref={seoIndexHref(scope.data ?? null)}
        />
      </WorkspacePageShell>
    );
  }
  const { auditId, projectId, cursor, view, add, tab, q, ...query } =
    parsed.data;
  // The search type and the channel are Traffic controls (useSeoWorkspace): every other tab reads web search
  // in every channel, so a stale one leaves the URL before it can narrow the workspace's first data.
  if ((query.searchType || query.channel) && seoTab(tab) !== "traffic")
    redirect(seoHrefWithout(raw, "searchType", "channel"));
  // `projectId` is the header's Project scope: it filters the Audit list. With `view=project` it opens the
  // Project's own SEO workspace, where its Soko Bot keeps pages outside any Audit.
  const owner: SeoOwner | undefined = auditId
    ? { kind: "audit", id: auditId }
    : projectId && view === "project"
      ? { kind: "project", id: projectId }
      : undefined;
  // Only the Audit list is cached, so a link prefetch must not carry a workspace.
  if (owner) await connection();
  try {
    if (!owner) {
      const tSearch = await getTranslations("App.PageSearch");
      const archived = view === "archived";
      const filters = {
        projectId,
        ...(archived && { status: "archived" as const }),
      };
      const term = q?.trim();
      // A search shows its best matches up to one list page, so a poll reads them again in one request.
      const matches =
        term &&
        rankPageItems(await loadSeoAuditSearch(filters), term, (audit) => ({
          primary: [audit.name],
        }));
      const index = matches
        ? {
            audits: matches.slice(0, SEO_AUDIT_LIST_PAGE_MAX),
            pagination: null,
          }
        : await loadSeoAuditIndex({ ...filters, cursor });
      return (
        <WorkspacePageShell>
          <RefreshPrefetchedPage />
          <SeoAuditIndex
            key={JSON.stringify([projectId, cursor, archived])}
            searchField={
              <PageQuerySearchField inHeader placeholder={tSearch("audits")} />
            }
            githubSuggestion={
              archived ? null : (
                <SeoGithubSuggestion offer={loadSeoGithubOffer()} />
              )
            }
            archived={archived}
            searching={Boolean(term)}
            query={term ?? ""}
            truncated={Boolean(
              matches && matches.length > SEO_AUDIT_LIST_PAGE_MAX,
            )}
            cursor={term ? null : (cursor ?? null)}
            audits={index.audits}
            projectId={projectId ?? null}
            nextCursor={index.pagination?.nextCursor ?? null}
            addOpen={add === "1"}
          />
        </WorkspacePageShell>
      );
    }
    const workspace = await seoService.getWorkspace(owner, query);
    // The audit ID selects its data. Navigation keeps the project the reader selected.
    const results = (
      <SeoSearchableContent key={workspace.auditId ?? workspace.projectId}>
        <LazySeoWorkspace
          workspace={workspace}
          listProjectId={projectId ?? null}
          githubSuggestion={
            <SeoGithubSuggestion offer={loadSeoGithubOffer()} />
          }
        />
      </SeoSearchableContent>
    );
    return (
      // The workspace header holds the page's one h1.
      <WorkspacePageShell>
        {(await getLocale()) === SEO_RESULT_LOCALE ? (
          results
        ) : (
          <SeoResultMessagesProvider
            messages={english.App.Seo}
            hourCycle={requestClockHourCycle(await cookies())}
          >
            {results}
          </SeoResultMessagesProvider>
        )}
      </WorkspacePageShell>
    );
  } catch (error) {
    unstable_rethrow(error);
    const status = seoLoadErrorStatus(error);
    const auditSwitch = await seoAuditSwitchFor(owner, status);
    if (auditSwitch)
      return (
        <WorkspacePageShell>
          <PageHeader title={t("title")} />
          <SeoWorkspaceSwitchDialog {...auditSwitch} />
        </WorkspacePageShell>
      );
    return (
      <WorkspacePageShell>
        <PageHeader title={t("title")} />
        <SeoPageError
          resetHref={seoIndexHref(projectId ?? null)}
          listProjectId={projectId}
          status={status}
          owner={owner}
          hasSelection={Boolean(query.pageId || query.scopeId)}
        />
      </WorkspacePageShell>
    );
  }
}
