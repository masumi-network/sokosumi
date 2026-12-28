"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import {
  useSeoResultFormatter,
  useSeoResultTranslations,
} from "@/i18n/use-seo-result-translations";
import { SeoFoldSummary } from "./seo-shared";

export function SeoRecheck({
  workspace,
  observationId,
}: {
  workspace: Pick<ProjectSeoWorkspace, "runs">;
  observationId?: string;
}) {
  const t = useSeoResultTranslations("App.Seo");
  const format = useSeoResultFormatter();
  const result = workspace.runs?.find(
    (row) => row.observationId === observationId,
  )?.recheck;
  if (!result) return null;
  const { actions, findings } = result;
  const totalActions =
    actions.passed + actions.stillOpen + actions.partial + actions.unverified;
  const totalFindings =
    findings.passed + findings.stillOpen + findings.unverified;
  if (!totalActions && !totalFindings) return null;
  const day = format.dateTime(new Date(result.baselineAt), {
    dateStyle: "medium",
    timeZone: "UTC",
  });
  return (
    <details lang="en" className="group/recheck min-w-0 py-2 text-sm">
      <SeoFoldSummary>{t("runDiff.followUp.title", { day })}</SeoFoldSummary>
      <div className="mt-2 space-y-2">
        {totalActions > 0 && (
          <p>
            {t("runDiff.followUp.actions", { ...actions, total: totalActions })}
          </p>
        )}
        {totalFindings > 0 && (
          <p>
            {t("runDiff.followUp.findings", {
              ...findings,
              total: totalFindings,
            })}
          </p>
        )}
        <p className="text-muted-foreground text-xs leading-relaxed">
          {t("runDiff.followUp.note")}
        </p>
      </div>
    </details>
  );
}
