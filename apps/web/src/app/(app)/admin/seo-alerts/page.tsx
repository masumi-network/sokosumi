import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { Button } from "@/components/ui/button";
import {
  SEGMENTED_CONTROL_CLASS_NAME,
  SEGMENTED_CONTROL_ITEM_CLASS_NAME,
} from "@/components/ui/segmented-control-classes";
import {
  readAdminSeoActionImpact,
  readAdminSeoAlerts,
} from "@/lib/services/admin-seo-alerts.service";
import { cn } from "@/lib/utils";
import { SeoActionImpactList } from "./seo-action-impact-list";
import {
  alertsRequest,
  IMPACT_WINDOWS,
  PERIODS,
  parseSeoAlertsQuery,
  type SeoAlertsQuery,
  type SeoAlertsSearchParams,
  seoAlertsHref,
  type View,
} from "./seo-alerts-query";
import { SeoAuditBilling } from "./seo-audit-billing";
import { SeoAuditRuns } from "./seo-audit-runs";
import { SeoConnectionsTable } from "./seo-connections-table";

export const instant = false;
// Wrap translated filters when they outgrow the track so every choice remains visible.
const SEGMENTS_CLASS = cn(SEGMENTED_CONTROL_CLASS_NAME, "flex-wrap");
const SEGMENT_CLASS = cn(
  SEGMENTED_CONTROL_ITEM_CLASS_NAME,
  "flex-none max-sm:px-1",
);

function TabLink({
  query,
  view,
  label,
  count,
}: {
  query: SeoAlertsQuery;
  view?: View;
  label: string;
  count?: string;
}) {
  const active = query.view === view;
  return (
    <Link
      href={seoAlertsHref(query, { view, page: 1 })}
      aria-current={active ? "page" : undefined}
      className={cn(
        "focus-visible:ring-ring -mb-px inline-flex items-center gap-1.5 border-b-2 px-1 py-2 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none",
        active
          ? "border-foreground text-foreground"
          : "text-muted-foreground hover:text-foreground border-transparent",
      )}
    >
      {label}
      {count !== undefined && (
        <span className="text-muted-foreground tabular-nums">{count}</span>
      )}
    </Link>
  );
}

export default async function AdminSeoAlertsPage({
  searchParams,
}: {
  searchParams: Promise<SeoAlertsSearchParams>;
}) {
  const query = parseSeoAlertsQuery(await searchParams);
  const { view, page, period, days } = query;
  const [alerts, impact, t, format] = await Promise.all([
    readAdminSeoAlerts(alertsRequest(query)),
    view === "impact" ? readAdminSeoActionImpact({ days, page }) : null,
    getTranslations("App.Admin.SeoAlerts"),
    getFormatter(),
  ]);
  const now = new Date();
  // A severity filter narrows the rows only. Its own count is the list's total.
  const total = impact
    ? 0
    : view === "connections"
      ? alerts.connectionTotal
      : view === "billing"
        ? alerts.billingTotal
        : query.severity
          ? alerts[query.severity]
          : alerts.total;
  const pageSize = impact ? impact.pageSize : alerts.pageSize;
  // The impact list is not counted. Core tells whether a later page exists.
  const hasNext = impact ? impact.hasNext : page * pageSize < total;
  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 px-4 py-2">
      <h1 className="text-2xl font-semibold tracking-tight">{t("title")}</h1>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 border-b">
        <nav aria-label={t("type")} className="flex flex-wrap gap-x-5">
          <TabLink
            query={query}
            label={t("auditTab")}
            count={format.number(alerts.total)}
          />
          <TabLink
            query={query}
            view="connections"
            label={t("connectionTab")}
            count={format.number(alerts.connectionTotal)}
          />
          <TabLink
            query={query}
            view="billing"
            label={t("billingTab")}
            count={format.number(alerts.billingTotal ?? 0)}
          />
          <TabLink query={query} view="impact" label={t("impactTab")} />
        </nav>
        {impact ? (
          <nav
            aria-label={t("impactWindow")}
            className={cn(SEGMENTS_CLASS, "mb-2")}
          >
            {IMPACT_WINDOWS.map((value) => (
              <Link
                key={value}
                href={seoAlertsHref(query, { days: value, page: 1 })}
                aria-current={days === value ? "page" : undefined}
                data-state={days === value ? "on" : "off"}
                className={SEGMENT_CLASS}
              >
                {t("days", { days: value })}
              </Link>
            ))}
          </nav>
        ) : (
          view !== "connections" && (
            <nav
              aria-label={t("period")}
              className={cn(SEGMENTS_CLASS, "mb-2")}
            >
              {PERIODS.map((value) => (
                <Link
                  key={value}
                  href={seoAlertsHref(query, { period: value, page: 1 })}
                  aria-current={period === value ? "page" : undefined}
                  data-state={period === value ? "on" : "off"}
                  className={SEGMENT_CLASS}
                >
                  {value === "all"
                    ? t("all")
                    : t("days", { days: Number(value) })}
                </Link>
              ))}
            </nav>
          )
        )}
      </div>
      {impact ? (
        <section className="space-y-6">
          <p className="text-muted-foreground text-sm">
            {t("impactDescription")}
          </p>
          <SeoActionImpactList
            items={impact.items}
            page={page}
            t={t}
            format={format}
          />
        </section>
      ) : (
        <section className="space-y-6">
          {view === "billing" ? (
            <SeoAuditBilling
              rows={alerts.billing}
              experiments={alerts.experiments}
              query={query}
              total={total}
              now={now}
              t={t}
              format={format}
            />
          ) : view === "connections" ? (
            <SeoConnectionsTable
              rows={alerts.connections}
              query={query}
              total={total}
              now={now}
              t={t}
              format={format}
            />
          ) : (
            <SeoAuditRuns
              alerts={alerts}
              query={query}
              total={total}
              now={now}
              t={t}
              format={format}
            />
          )}
        </section>
      )}
      {(page > 1 || hasNext) && (
        <nav aria-label={t("pagination")} className="flex gap-2">
          {page > 1 && (
            <Button asChild variant="outline">
              <Link href={seoAlertsHref(query, { page: page - 1 })}>
                {t("previous")}
              </Link>
            </Button>
          )}
          {hasNext && (
            <Button asChild variant="outline" className="ms-auto">
              <Link href={seoAlertsHref(query, { page: page + 1 })}>
                {t("next")}
              </Link>
            </Button>
          )}
        </nav>
      )}
    </div>
  );
}
