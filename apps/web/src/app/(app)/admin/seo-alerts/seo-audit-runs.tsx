import type { AdminSeoAlerts } from "@sokosumi/core-client";
import { SEO_ALERT_CRITICAL_REASONS } from "@sokosumi/utils";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  SEGMENTED_CONTROL_CLASS_NAME,
  SEGMENTED_CONTROL_ITEM_CLASS_NAME,
} from "@/components/ui/segmented-control-classes";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { SeoAlertDetail } from "./seo-alert-detail";
import { handledRowText } from "./seo-alert-handling";
import {
  CustomerCell,
  type Format,
  NO_VALUE,
  type Translate,
  WhenCell,
} from "./seo-alerts-cells";
import { SeoAlertsDetailRow } from "./seo-alerts-detail-row";
import {
  ALERT_STATES,
  type AlertState,
  type SeoAlertsQuery,
  seoAlertsHref,
} from "./seo-alerts-query";
import { SeverityLabel } from "./seo-alerts-severity";
import { SeoAlertsSortHead } from "./seo-alerts-sort-head";

const TILES = [undefined, "critical", "warning", "info"] as const;
const COLUMNS = 7;
const STATE_LABEL = {
  open: "stateOpen",
  reopened: "stateReopened",
  handled: "stateHandled",
} as const satisfies Record<AlertState, string>;
const STATE_EMPTY = {
  open: "empty",
  reopened: "reopenedEmpty",
  handled: "handledEmpty",
} as const satisfies Record<AlertState, string>;

/** Open, reopened or handled alerts. Reopened and Handled carry their counts for the period. */
function StateSwitch({
  alerts,
  query,
  t,
  format,
}: {
  alerts: AdminSeoAlerts;
  query: SeoAlertsQuery;
  t: Translate;
  format: Format;
}) {
  return (
    <nav
      aria-label={t("stateFilter")}
      className={cn(SEGMENTED_CONTROL_CLASS_NAME, "max-w-full flex-wrap")}
    >
      {ALERT_STATES.map((state) => {
        const active = query.state === state;
        return (
          <Link
            key={state}
            href={seoAlertsHref(query, { state, page: 1 })}
            aria-current={active ? "page" : undefined}
            data-state={active ? "on" : "off"}
            className={cn(
              SEGMENTED_CONTROL_ITEM_CLASS_NAME,
              "flex-none gap-1.5",
            )}
          >
            {t(STATE_LABEL[state])}
            {state !== "open" && (
              <span className="text-muted-foreground tabular-nums">
                {format.number(alerts[state])}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}

function SeverityTiles({
  alerts,
  query,
  t,
  format,
}: {
  alerts: AdminSeoAlerts;
  query: SeoAlertsQuery;
  t: Translate;
  format: Format;
}) {
  return (
    <nav aria-label={t("severityFilter")}>
      {/* Four equal tiles on a phone too: two per row there, four from sm. */}
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {TILES.map((severity) => {
          const active = query.severity === severity;
          return (
            <li key={severity ?? "all"}>
              <Link
                href={seoAlertsHref(query, { severity, page: 1 })}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "hover:bg-accent focus-visible:ring-ring block rounded-lg border px-3 py-2 transition-colors focus-visible:ring-2 focus-visible:outline-none",
                  active ? "border-foreground" : "border-border",
                )}
              >
                <span className="text-muted-foreground text-sm">
                  {severity ? (
                    <SeverityLabel severity={severity} t={t} />
                  ) : (
                    t("allSeverities")
                  )}
                </span>
                <span className="block text-2xl font-semibold tabular-nums">
                  {format.number(severity ? alerts[severity] : alerts.total)}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export function SeoAuditRuns({
  alerts,
  query,
  total,
  now,
  t,
  format,
}: {
  alerts: AdminSeoAlerts;
  query: SeoAlertsQuery;
  total: number;
  now: Date;
  t: Translate;
  format: Format;
}) {
  return (
    <>
      <StateSwitch alerts={alerts} query={query} t={t} format={format} />
      <SeverityTiles alerts={alerts} query={query} t={t} format={format} />
      <p className="text-muted-foreground text-sm">
        {t("description", { percent: alerts.failurePercent })}
      </p>
      {alerts.items.length ? (
        <Table
          containerClassName="@container scroll-edge-x focus-visible:ring-ring rounded-sm focus-visible:ring-2 focus-visible:outline-none"
          containerProps={{
            role: "region",
            "aria-label": t("auditTab"),
            tabIndex: 0,
          }}
        >
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <SeoAlertsSortHead
                query={query}
                sortKey="severity"
                label={t("colSeverity")}
              />
              <SeoAlertsSortHead
                query={query}
                sortKey="customer"
                label={t("colCustomer")}
              />
              <TableHead>{t("colAudit")}</TableHead>
              <TableHead>{t("colProblems")}</TableHead>
              <SeoAlertsSortHead
                query={query}
                sortKey="pages"
                label={t("colPages")}
                align="end"
                className="text-end"
              />
              <SeoAlertsSortHead
                query={query}
                sortKey="at"
                label={t("colLastEvent")}
              />
              <TableHead>
                <span className="sr-only">{t("colActions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {alerts.items.map((row) => (
              <SeoAlertsDetailRow
                key={row.id}
                columns={COLUMNS}
                label={t("details")}
                itemLabel={t("detailsFor", {
                  label: t("details"),
                  item:
                    row.auditName ?? row.siteUrl ?? row.workspaceName ?? row.id,
                })}
                cells={
                  <>
                    <TableCell>
                      <SeverityLabel severity={row.severity} t={t} />
                    </TableCell>
                    <TableCell>
                      <CustomerCell row={row} />
                    </TableCell>
                    <TableCell>
                      <div className="max-w-64 truncate">
                        {row.auditName ?? NO_VALUE}
                      </div>
                      <div className="text-muted-foreground flex items-center gap-2 text-xs">
                        {t(row.kind === "light" ? "kindLight" : "kindFull")}
                        {row.runs.length > 1 && (
                          <Badge variant="outline">
                            {t("runCount", { count: row.runs.length })}
                          </Badge>
                        )}
                        {row.reopened && (
                          <Badge variant="outline">{t("reopenedBadge")}</Badge>
                        )}
                      </div>
                      {row.handled && (
                        <div className="text-muted-foreground text-xs">
                          {handledRowText(row.handled, { t, format, now })}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-normal">
                      <ul className="flex min-w-48 flex-wrap gap-x-3 gap-y-1">
                        {row.reasons.map((reason) => (
                          <li
                            key={reason}
                            className={
                              SEO_ALERT_CRITICAL_REASONS.includes(reason)
                                ? "font-medium"
                                : "text-muted-foreground"
                            }
                          >
                            {t(`problem.${reason}`)}
                          </li>
                        ))}
                      </ul>
                    </TableCell>
                    <TableCell className="text-end tabular-nums">
                      {row.attemptedPages
                        ? `${format.number(row.failedPages)} / ${format.number(row.attemptedPages)}`
                        : NO_VALUE}
                    </TableCell>
                    <TableCell>
                      <WhenCell at={row.at} now={now} format={format} />
                    </TableCell>
                  </>
                }
                action={
                  row.taskId && (
                    <Button asChild variant="outline" size="sm">
                      <Link
                        href={`/admin/tasks/${encodeURIComponent(row.taskId)}`}
                      >
                        {t("openTask")}
                      </Link>
                    </Button>
                  )
                }
                detail={
                  <SeoAlertDetail
                    row={row}
                    importGraceMinutes={alerts.importGraceMinutes}
                    t={t}
                    format={format}
                  />
                }
              />
            ))}
          </TableBody>
        </Table>
      ) : (
        <p className="text-muted-foreground">
          {t(total ? "emptyPage" : STATE_EMPTY[query.state])}
        </p>
      )}
    </>
  );
}
