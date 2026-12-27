import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { useFormatter, useTranslations } from "next-intl";
import { seoWorkspaceOwner } from "@/lib/seo/owner";
import { SeoConsoleExportActions } from "./seo-console-export-actions";

import { SeoFoldSummary } from "./seo-shared";

type Evidence = NonNullable<
  NonNullable<ProjectSeoWorkspace["auditSearchConsole"]>[number]["discovery"]
>;

export function SeoDiscoveryActions({
  evidence,
  embedded = false,
}: {
  evidence: Evidence;
  embedded?: boolean;
}) {
  const t = useTranslations("App.Seo.discovery");
  const format = useFormatter();
  const formatDate = (value: Date | string) =>
    format.dateTime(new Date(value), {
      dateStyle: "medium",
      timeZone: "UTC",
    });
  if (!evidence.actions.length && !evidence.changes.length) return null;
  return (
    <section className="min-w-0 space-y-4 text-sm">
      {!embedded && <h4 className="font-medium">{t("actions")}</h4>}
      {evidence.actions.length > 0 && (
        <ul className="space-y-2">
          {evidence.actions.map((a) => (
            <li key={a.url + a.action} className="space-y-2 border-s-2 ps-4">
              <p className="max-w-prose font-medium">{a.evidence}</p>
              <p className="break-all text-xs text-muted-foreground">{a.url}</p>
              {embedded ? (
                <details>
                  <SeoFoldSummary className="min-h-9">
                    {t("actions")}
                  </SeoFoldSummary>
                  <p className="max-w-prose py-2">{a.action}</p>
                </details>
              ) : (
                <p>{a.action}</p>
              )}
            </li>
          ))}
        </ul>
      )}
      {evidence.changes.length > 0 && (
        <ul className="space-y-2">
          {evidence.changes.map((c) => (
            <li key={c.url + c.text} className="space-y-2 border-s-2 ps-4">
              <p className="break-all">{c.url}</p>
              <p className="tabular-nums">
                {t("change", {
                  previous: formatDate(c.previousDay),
                  current: formatDate(c.currentDay ?? evidence.checkedAt),
                })}{" "}
                {c.text}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function SeoAuditDiscovery({ evidence }: { evidence: Evidence }) {
  const source = useTranslations("App.Seo.indexReview");
  const t = useTranslations("App.Seo.discovery");
  const format = useFormatter();
  const formatDate = (value: Date | string) =>
    format.dateTime(new Date(value), {
      dateStyle: "medium",
      timeZone: "UTC",
    });
  return (
    <details className="rounded-md border px-3">
      <SeoFoldSummary className="min-h-10 font-medium">
        {t("heading")}
      </SeoFoldSummary>
      <div className="space-y-3 pb-3">
        <p className="tabular-nums">
          {t(evidence.status, {
            count: evidence.sitemaps.length,
            date: formatDate(evidence.checkedAt),
          })}
        </p>
        {evidence.sitemaps.length > 0 && (
          <details>
            <SeoFoldSummary>{t("files")}</SeoFoldSummary>
            <ul className="space-y-2">
              {evidence.sitemaps.map((s) => (
                <li key={s.path}>
                  <p className="break-all">{s.path}</p>
                  {s.pending && <p>{t("pending")}</p>}
                  <p className="tabular-nums">
                    {t("counts", {
                      errors: s.errors != null ? format.number(s.errors) : "?",
                      warnings:
                        s.warnings != null ? format.number(s.warnings) : "?",
                    })}
                  </p>
                  {s.errors ? <p>{t("countsNext")}</p> : null}
                  {s.webUrls !== null && (
                    <p className="tabular-nums">
                      {t("webUrls", { count: format.number(s.webUrls) })}
                    </p>
                  )}
                  {s.submittedAt && (
                    <p className="tabular-nums">
                      {t("submitted", { date: formatDate(s.submittedAt) })}
                    </p>
                  )}
                  {s.downloadedAt && (
                    <p className="tabular-nums">
                      {t("read", { date: formatDate(s.downloadedAt) })}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </details>
        )}
        {evidence.inspections.length > 0 && (
          <details>
            <SeoFoldSummary className="tabular-nums">
              {t("inspections", {
                count: format.number(evidence.inspections.length),
              })}
            </SeoFoldSummary>
            <ul className="space-y-2">
              {evidence.inspections.map((p) => (
                <li key={p.page}>
                  <p className="break-all">{p.page}</p>
                  <p lang="" dir="auto">
                    {source("googleReason", { reason: p.reason ?? p.verdict })}
                  </p>
                  {p.canonical && (
                    <p className="break-all">
                      {t("canonical", { url: p.canonical })}
                    </p>
                  )}
                  {p.reportedSitemaps?.length ? (
                    <div>
                      {t("reportedSitemaps")}
                      <ul>
                        {p.reportedSitemaps.map((url) => (
                          <li className="break-all" key={url}>
                            {url}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {p.referringPages?.length ? (
                    <div>
                      {t("referringPages")}
                      <ul>
                        {p.referringPages.map((url) => (
                          <li className="break-all" key={url}>
                            {url}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {p.crawledAt && (
                    <p className="tabular-nums">
                      {t("crawl", { date: formatDate(p.crawledAt) })}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </details>
        )}
        <SeoDiscoveryActions evidence={evidence} />
      </div>
    </details>
  );
}

export function currentDiscoveryResult(
  workspace: ProjectSeoWorkspace,
  filterPages = false,
) {
  const selected = new Set(workspace.scope.pageIds);
  const urls = new Set(
    workspace.pages.filter((p) => selected.has(p.id)).map((p) => p.url),
  );
  const latest = workspace.observations
    .filter(
      (o) =>
        o.kind === "audit_full" &&
        o.sourceTaskId &&
        o.pageIds.length &&
        o.pageIds.every((id) => selected.has(id)),
    )
    .sort(
      (a, b) =>
        new Date(b.observedAt).valueOf() - new Date(a.observedAt).valueOf(),
    )[0];
  const result =
    latest &&
    workspace.auditSearchConsole?.find(
      (row) =>
        row.taskId === latest.sourceTaskId &&
        row.pageUrls.every((url) => urls.has(url)),
    );
  if (!filterPages || !result?.pageDiscovery) return result;
  return {
    ...result,
    pageDiscovery: {
      ...result.pageDiscovery,
      pages: result.pageDiscovery.pages.filter((page) =>
        urls.has(page.pageUrl),
      ),
    },
  };
}

export function SeoCurrentDiscoveryActions({
  workspace,
  result,
}: {
  workspace: ProjectSeoWorkspace;
  result: ReturnType<typeof currentDiscoveryResult>;
}) {
  return (
    <>
      {result && (
        <SeoConsoleExportActions
          owner={seoWorkspaceOwner(workspace)}
          taskId={result.taskId}
        />
      )}
    </>
  );
}
