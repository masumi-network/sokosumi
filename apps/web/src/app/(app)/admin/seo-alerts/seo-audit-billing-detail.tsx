import type { AdminSeoAlerts } from "@sokosumi/core-client";
import { Download, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Field,
  type Format,
  Reference,
  type Translate,
} from "./seo-alerts-cells";
import { SeoAuditCostDetail } from "./seo-audit-cost-detail";
import { SeoAuditWaterfall } from "./seo-audit-waterfall";

type BillingRow = AdminSeoAlerts["billing"][number];
type Cost = NonNullable<BillingRow["cost"]>;

export const COST_CATEGORIES = [
  "gatewayMicroUsd",
  "directModelMicroUsd",
  "dataForSeoMicroUsd",
  "otherApiMicroUsd",
] as const;

/** Our provider cost for one run: the sum of its four categories. */
export function costTotalMicroUsd(cost: Cost): number {
  return COST_CATEGORIES.reduce((sum, key) => sum + cost[key], 0);
}

function Recheck({
  recheck,
  t,
  format,
}: {
  recheck: NonNullable<BillingRow["recheck"]>;
  t: Translate;
  format: Format;
}) {
  const { actions, findings } = recheck;
  return (
    <section className="space-y-2 text-sm">
      <h3 className="font-medium">
        {t("recheckSummary", {
          date: format.dateTime(recheck.baselineAt, "dateTimeMedium"),
        })}
      </h3>
      <dl className="flex flex-wrap gap-x-5 gap-y-2 tabular-nums">
        <Field label={t("recheckActions")}>
          {t("recheckActionCounts", {
            ...actions,
            total:
              actions.passed +
              actions.partial +
              actions.stillOpen +
              actions.unverified,
          })}
        </Field>
        <Field label={t("recheckFindings")}>
          {t("recheckFindingCounts", {
            ...findings,
            total: findings.passed + findings.stillOpen + findings.unverified,
          })}
        </Field>
      </dl>
      <p className="text-muted-foreground text-xs">{t("recheckCost")}</p>
    </section>
  );
}

function Recovery({
  recovery,
  t,
  format,
}: {
  recovery: NonNullable<BillingRow["recovery"]>;
  t: Translate;
  format: Format;
}) {
  return (
    <section className="space-y-2 text-sm">
      <h3 className="font-medium">{t("recoverySummary")}</h3>
      <dl className="flex flex-wrap gap-x-5 gap-y-2 text-xs">
        {(
          [
            ["recoveryBrightData", recovery.brightData],
            ["recoveryArchive", recovery.archive],
          ] as const
        ).map(([label, counts]) => (
          <div key={label}>
            <dt className="text-muted-foreground">{t(label)}</dt>
            <dd className="tabular-nums">
              {t("recoveryCounts", {
                succeeded: counts.succeeded,
                failed: counts.failed,
                skipped: counts.skipped,
              })}
            </dd>
          </div>
        ))}
        <div>
          <dt className="text-muted-foreground">{t("recoveryUnresolved")}</dt>
          <dd className="tabular-nums">{format.number(recovery.unresolved)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">{t("recoveryLimitSkipped")}</dt>
          <dd className="tabular-nums">
            {format.number(recovery.limitSkipped)}
          </dd>
        </div>
      </dl>
      {recovery.failures.length > 0 && (
        <details>
          <summary className="text-muted-foreground w-fit cursor-pointer rounded-sm py-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            {t("recoveryFailureUrls", { count: recovery.failures.length })}
          </summary>
          <ul className="list-disc space-y-1 ps-5 pt-1 text-xs">
            {recovery.failures.map((failure, index) => (
              <li key={`${failure.reason}\n${failure.url}\n${index}`}>
                <code className="select-all break-all">{failure.url}</code>{" "}
                <span className="text-muted-foreground">
                  ({t(`recoveryReason.${failure.reason}`)})
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/** A billing run's figures behind its row: the cost split, the attempted charge, the data budget and the page recovery. */
export function SeoAuditBillingDetail({
  row,
  dollars,
  t,
  format,
}: {
  row: BillingRow;
  dollars: (microUsd: number) => string;
  t: Translate;
  format: Format;
}) {
  const files = row.reportFormats ?? [];
  const preview = (["pdf", "markdown", "json"] as const).find((f) =>
    files.includes(f),
  );
  return (
    <div className="space-y-4">
      <dl className="flex flex-wrap gap-x-5 gap-y-2 tabular-nums">
        {row.attemptedCredits != null &&
          row.attemptedCredits !== row.chargedCredits && (
            <Field label={t("attemptedCharge")}>
              {t("credits", { credits: row.attemptedCredits })}
            </Field>
          )}
        {row.dataBudgetUsd != null && (
          <Field label={t("dataBudget")}>
            {format.number(row.dataBudgetUsd, {
              style: "currency",
              currency: "USD",
              maximumFractionDigits: 6,
            })}
          </Field>
        )}
        {row.cost &&
          COST_CATEGORIES.map((key) => (
            <Field key={key} label={t(key)}>
              {dollars(row.cost![key])}
            </Field>
          ))}
      </dl>
      {row.recheck && <Recheck recheck={row.recheck} t={t} format={format} />}
      {row.taskId && (
        <div className="space-y-2">
          {preview && (
            <div className="flex flex-wrap gap-2">
              {(
                [
                  ["viewReport", preview],
                  ["reportPdf", "pdf"],
                  ["reportMarkdown", "markdown"],
                  ["reportJson", "json"],
                ] as const
              )
                .filter(([, file]) => files.includes(file))
                .map(([label, file]) => (
                  <Button
                    key={label}
                    size="sm"
                    variant={label === "viewReport" ? "secondary" : "outline"}
                    asChild
                  >
                    <a
                      href={
                        "/api/admin/seo-alerts/" +
                        encodeURIComponent(row.id) +
                        "/report/" +
                        file +
                        (label === "viewReport" ? "?view=1" : "")
                      }
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {label === "viewReport" ? (
                        <FileText aria-hidden />
                      ) : (
                        <Download aria-hidden />
                      )}
                      {t(label)}
                    </a>
                  </Button>
                ))}
            </div>
          )}
          {(preview || row.hasTimeline) && (
            <p className="text-muted-foreground text-xs">
              {t("reportPrivacy")}
            </p>
          )}
        </div>
      )}
      {row.hasTimeline && (
        <SeoAuditWaterfall
          key={row.id}
          runId={row.id}
          title={t("timeline.title")}
        />
      )}
      {row.recovery && (
        <Recovery recovery={row.recovery} t={t} format={format} />
      )}
      {row.cost && row.costDetail && (
        <SeoAuditCostDetail
          detail={row.costDetail}
          cost={row.cost}
          dollars={dollars}
          t={t}
          format={format}
        />
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {(
          [
            ["runId", row.id],
            ["auditId", row.auditId],
            ["projectId", row.projectId],
            ["workspaceId", row.workspaceId],
          ] as const
        ).map(
          ([label, value]) =>
            value && <Reference key={label} label={t(label)} value={value} />,
        )}
        {row.taskId && (
          <Reference
            label={t("taskId")}
            value={row.taskId}
            href={`/admin/tasks/${encodeURIComponent(row.taskId)}`}
          />
        )}
      </div>
    </div>
  );
}
