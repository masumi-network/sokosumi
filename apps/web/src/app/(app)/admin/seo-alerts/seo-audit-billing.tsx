import type { AdminSeoAlerts } from "@sokosumi/core-client";
import { ExperimentComparison } from "@/components/admin/experiment-comparison";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  CustomerCell,
  type Format,
  NO_VALUE,
  type Translate,
  WhenCell,
} from "./seo-alerts-cells";
import { SeoAlertsDetailRow } from "./seo-alerts-detail-row";
import type { SeoAlertsQuery } from "./seo-alerts-query";
import { SeoAlertsSortHead } from "./seo-alerts-sort-head";
import {
  costTotalMicroUsd,
  SeoAuditBillingDetail,
} from "./seo-audit-billing-detail";

const MICRO_USD_PER_USD = 1_000_000;
const COLUMNS = 8;

export function SeoAuditBilling({
  rows,
  experiments,
  query,
  total,
  now,
  t,
  format,
}: {
  rows: AdminSeoAlerts["billing"];
  experiments?: AdminSeoAlerts["experiments"];
  query: SeoAlertsQuery;
  total: number;
  now: Date;
  t: Translate;
  format: Format;
}) {
  const dollars = (microUsd: number) =>
    format.number(microUsd / MICRO_USD_PER_USD, {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: 6,
    });
  const credits = (value: number | null | undefined) =>
    value == null ? NO_VALUE : t("credits", { credits: value });
  return (
    <>
      {experiments?.length ? (
        <ExperimentComparison
          groups={experiments}
          outcome={t("verifiedFixes")}
          explanation={t("testContext")}
        />
      ) : null}
      <p className="text-muted-foreground text-sm">{t("billingDescription")}</p>
      {rows.length ? (
        <Table
          containerClassName="@container scroll-edge-x focus-visible:ring-ring rounded-sm focus-visible:ring-2 focus-visible:outline-none"
          containerProps={{
            role: "region",
            "aria-label": t("billingTab"),
            tabIndex: 0,
          }}
        >
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <SeoAlertsSortHead
                query={query}
                sortKey="status"
                label={t("colStatus")}
              />
              <SeoAlertsSortHead
                query={query}
                sortKey="customer"
                label={t("colCustomer")}
              />
              <TableHead>{t("colAudit")}</TableHead>
              <SeoAlertsSortHead
                query={query}
                sortKey="charged"
                label={t("charged")}
                align="end"
                className="text-end"
              />
              <TableHead className="text-end">{t("colCap")}</TableHead>
              <SeoAlertsSortHead
                query={query}
                sortKey="cost"
                label={t("colCost")}
                align="end"
                className="text-end"
              />
              <SeoAlertsSortHead
                query={query}
                sortKey="at"
                label={t("colWhen")}
              />
              <TableHead>
                <span className="sr-only">{t("colActions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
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
                      <Badge
                        variant={
                          row.status === "settled" ? "secondary" : "outline"
                        }
                      >
                        {t(row.status)}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <CustomerCell row={row} />
                    </TableCell>
                    <TableCell>
                      <div className="max-w-64 truncate">
                        {row.auditName ?? NO_VALUE}
                      </div>
                      {row.experiment && (
                        <div className="text-muted-foreground text-xs">
                          {t("testAssignment", row.experiment)}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-end tabular-nums">
                      {/* A run that tried a charge shows what it charged, 0 included. */}
                      {credits(
                        row.chargedCredits ??
                          (row.attemptedCredits != null ? 0 : null),
                      )}
                    </TableCell>
                    <TableCell className="text-end tabular-nums">
                      {credits(row.approvedMaxCredits)}
                    </TableCell>
                    <TableCell className="text-end tabular-nums">
                      {row.cost
                        ? dollars(costTotalMicroUsd(row.cost))
                        : NO_VALUE}
                    </TableCell>
                    <TableCell>
                      <WhenCell at={row.at} now={now} format={format} />
                    </TableCell>
                  </>
                }
                detail={
                  <SeoAuditBillingDetail
                    row={row}
                    dollars={dollars}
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
          {t(total ? "emptyPage" : "billingEmpty")}
        </p>
      )}
    </>
  );
}
