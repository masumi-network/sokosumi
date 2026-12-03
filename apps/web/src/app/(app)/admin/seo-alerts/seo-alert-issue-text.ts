import type { AdminSeoAlerts } from "@sokosumi/core-client";
import { type Format, NO_VALUE, type Translate } from "./seo-alerts-cells";

type Alert = AdminSeoAlerts["items"][number];

/**
 * Plain text for a support ticket: who and what the alert touches, each
 * problem with its fix, the evidence and every run that alerts now. Labels
 * and fixes are the same translated texts the Details panel shows.
 */
export function seoAlertIssueText(
  row: Alert,
  {
    t,
    format,
    importGraceMinutes,
  }: { t: Translate; format: Format; importGraceMinutes: number },
): string {
  const dateTime = (at: Date) => format.dateTime(at, "dateTimeMedium");
  const field = (label: string, value?: string | null) =>
    `${label}: ${value || NO_VALUE}`;
  const workspace = [
    row.workspaceName,
    row.workspaceId && `(${row.workspaceId})`,
  ]
    .filter(Boolean)
    .join(" ");
  const requester = [
    row.requesterName ?? row.requesterId,
    row.requesterEmail && `<${row.requesterEmail}>`,
  ]
    .filter(Boolean)
    .join(" ");
  const lines = [
    field(t("colAudit"), row.auditName),
    field(t("site"), row.siteUrl),
    field(t("colCustomer"), workspace),
    field(t("alertRequester"), requester),
    field(t("alertId"), row.id),
    field(t("runId"), row.runId),
    field(t("taskId"), row.taskId),
    field(t("colSeverity"), t(row.severity)),
    "",
    `${t("alertProblems")}:`,
  ];
  for (const reason of row.reasons) {
    lines.push(
      `- ${t(`reason.${reason}`, {
        failed: row.failedPages,
        attempted: row.attemptedPages,
        minutes: importGraceMinutes,
      })}`,
      `  ${t("alertFix")} ${t(`fix.${reason}`)}`,
    );
  }
  if (row.failedPageUrls.length > 0) {
    lines.push("", `${t("alertFailedPages")}:`);
    for (const url of row.failedPageUrls) lines.push(`- ${url}`);
  }
  if (row.failureReason)
    lines.push("", `${t("alertFailureReason")}:`, row.failureReason);
  if (row.workerMessage)
    lines.push("", `${t("alertWorkerMessage")}:`, row.workerMessage);
  const runs = row.runs;
  if (runs.length > 0) {
    lines.push("", `${t("alertRuns")}:`);
    for (const run of runs) {
      lines.push(
        [
          `- ${dateTime(run.at)}`,
          t(run.severity),
          run.reasons.map((reason) => t(`problem.${reason}`)).join(", "),
          field(t("runId"), run.id),
          ...(run.taskId ? [field(t("taskId"), run.taskId)] : []),
        ].join(" · "),
      );
    }
  }
  return lines.join("\n");
}
