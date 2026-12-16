import type { AdminSeoAlerts } from "@sokosumi/core-client";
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
      {row.cost && row.hasTimeline && (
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
