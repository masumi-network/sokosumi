import type { AdminSeoAlerts } from "@sokosumi/core-client";
import Link from "next/link";
import { SeoAlertCopyButton } from "./seo-alert-copy-button";
import { SeoAlertHandledForm } from "./seo-alert-handled-form";
import { handlingSummary, REOPEN_CAUSE_KEYS } from "./seo-alert-handling";
import { seoAlertIssueText } from "./seo-alert-issue-text";
import {
  Field,
  type Format,
  NO_VALUE,
  Reference,
  type Translate,
  workspaceHref,
} from "./seo-alerts-cells";
import { SeverityLabel } from "./seo-alerts-severity";

type Alert = AdminSeoAlerts["items"][number];
/** Only web pages become links. A stored value with another scheme stays text. */
const WEB_URL = /^https?:\/\//i;

/** Long text from Core or the worker: kept as written, scrolls when long. */
function Message({ text }: { text: string }) {
  return (
    <pre className="bg-background max-h-48 overflow-auto rounded-md border p-2 font-mono text-xs whitespace-pre-wrap">
      {text}
    </pre>
  );
}

/** Everything staff need to fix one alert: what happened, how to fix it, and who and what it touches. */
export function SeoAlertDetail({
  row,
  importGraceMinutes,
  t,
  format,
}: {
  row: Alert;
  importGraceMinutes: number;
  t: Translate;
  format: Format;
}) {
  const dateTime = (at: Date) => format.dateTime(at, "dateTimeMedium");
  const { failedPageUrls, runs } = row;
  return (
    <div className="space-y-4">
      <SeoAlertCopyButton
        text={seoAlertIssueText(row, { t, format, importGraceMinutes })}
        labels={{
          copy: t("copySummary"),
          copied: t("copied"),
          failed: t("copyFailed"),
        }}
      />
      <section className="space-y-2">
        <h3 className="text-sm font-medium">{t("alertProblems")}</h3>
        <ul className="space-y-2 text-sm">
          {row.reasons.map((reason) => (
            <li key={reason}>
              <p>
                {t(`reason.${reason}`, {
                  failed: row.failedPages,
                  attempted: row.attemptedPages,
                  minutes: importGraceMinutes,
                })}
              </p>
              <p className="text-muted-foreground">
                {t("alertFixWithReason", {
                  label: t("alertFix"),
                  reason: t(`fix.${reason}`),
                })}
              </p>
            </li>
          ))}
        </ul>
      </section>
      {runs.length > 1 && (
        <section className="space-y-2">
          <h3 className="text-sm font-medium">{t("alertRuns")}</h3>
          <ul className="space-y-2 text-sm">
            {runs.map((run) => (
              <li key={run.id} className="flex flex-wrap gap-x-4 gap-y-1">
                <time dateTime={run.at.toISOString()} className="tabular-nums">
                  {dateTime(run.at)}
                </time>
                <SeverityLabel severity={run.severity} t={t} />
                <span className="text-muted-foreground">
                  {run.reasons
                    .map((reason) => t(`problem.${reason}`))
                    .join(", ")}
                </span>
                {run.taskId && (
                  <Reference
                    label={t("taskId")}
                    value={run.taskId}
                    href={`/admin/tasks/${encodeURIComponent(run.taskId)}`}
                  />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {(row.failureReason || row.workerMessage) && (
        <dl className="grid gap-3 md:grid-cols-2">
          {row.failureReason && (
            <Field label={t("alertFailureReason")}>
              <Message text={row.failureReason} />
            </Field>
          )}
          {row.workerMessage && (
            <Field label={t("alertWorkerMessage")}>
              <Message text={row.workerMessage} />
            </Field>
          )}
        </dl>
      )}
      {row.failedPages > 0 && failedPageUrls.length === 0 && (
        <section className="space-y-1">
          <h3 className="text-sm font-medium">{t("alertFailedPages")}</h3>
          <p className="text-muted-foreground text-sm">
            {t("alertFailedPagesUnlisted")}
          </p>
        </section>
      )}
      {failedPageUrls.length > 0 && (
        <section className="space-y-1">
          <h3 className="text-sm font-medium">{t("alertFailedPages")}</h3>
          <ul className="space-y-1 text-xs">
            {failedPageUrls.map((url, index) => (
              <li key={`${url}\n${index}`} className="break-all">
                {WEB_URL.test(url) ? (
                  <a
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    className="underline"
                  >
                    {url}
                  </a>
                ) : (
                  <code className="select-all">{url}</code>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label={t("alertRequester")}>
          {row.requesterId ? (
            <Link
              href={`/admin/users/${encodeURIComponent(row.requesterId)}`}
              className="underline"
            >
              {row.requesterName ?? row.requesterId}
            </Link>
          ) : (
            NO_VALUE
          )}
          {row.requesterEmail && (
            <span className="text-muted-foreground block text-xs break-all">
              {row.requesterEmail}
            </span>
          )}
        </Field>
        <Field label={t("search_console")}>
          {row.searchConsole
            ? t("alertSearchConsole", {
                status: row.searchConsole.status,
                date: dateTime(row.searchConsole.since),
              })
            : t("alertSearchConsoleNone")}
        </Field>
        <Field label={t("alertTask")}>
          {row.taskName ?? NO_VALUE}
          {row.taskStatus && (
            <span className="text-muted-foreground block text-xs">
              {row.taskStatus}
            </span>
          )}
        </Field>
        <Field label={t("alertStarted")}>
          <time dateTime={row.startedAt.toISOString()}>
            {dateTime(row.startedAt)}
          </time>
        </Field>
      </dl>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        <Reference
          label={t(
            row.auditId ? "auditId" : row.projectId ? "projectId" : "recordId",
          )}
          value={row.auditId ?? row.projectId ?? row.id}
        />
        {row.workspaceId && (
          <Reference
            label={t("workspaceId")}
            value={row.workspaceId}
            href={workspaceHref(row)}
          />
        )}
        {(row.auditId ?? row.projectId ?? row.id) !== row.id && (
          <Reference label={t("recordId")} value={row.id} />
        )}
        {row.taskId && (
          <Reference
            label={t("taskId")}
            value={row.taskId}
            href={`/admin/tasks/${encodeURIComponent(row.taskId)}`}
          />
        )}
      </div>
      <section className="space-y-2 border-t pt-4">
        <h3 className="text-sm font-medium">{t("handledTitle")}</h3>
        {row.reopened && (
          <div className="text-muted-foreground space-y-1 text-sm">
            <p>
              {handlingSummary(row.reopened, { reopened: true, t, format })}
            </p>
            <p>{t(REOPEN_CAUSE_KEYS[row.reopened.cause])}</p>
            {row.reopened.note && (
              <p className="whitespace-pre-wrap">{row.reopened.note}</p>
            )}
          </div>
        )}
        <SeoAlertHandledForm
          id={row.id}
          runId={row.runId}
          reasons={row.reasons}
          seenAt={row.handled?.at ?? row.reopened?.at ?? null}
          earlierNote={row.reopened?.note ?? null}
          handled={
            row.handled
              ? {
                  summary: handlingSummary(row.handled, {
                    reopened: false,
                    t,
                    format,
                  }),
                  note: row.handled.note,
                }
              : null
          }
          labels={{
            note: t("handledNote"),
            markHandled: t("markHandled"),
            reopen: t("reopen"),
            clearHandling: t("clearHandling"),
            saving: t("saving"),
            failed: t("handledFailed"),
            help: t("handledHelp"),
          }}
        />
      </section>
    </div>
  );
}
