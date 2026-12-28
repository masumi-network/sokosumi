import type { AdminSeoAlerts } from "@sokosumi/core-client";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import type { SeoAlertsQuery } from "./seo-alerts-query";
import { SeoAlertsSortHead } from "./seo-alerts-sort-head";

export function SeoConnectionsTable({
  rows,
  query,
  total,
  now,
  t,
  format,
}: {
  rows: AdminSeoAlerts["connections"];
  query: SeoAlertsQuery;
  total: number;
  now: Date;
  t: Translate;
  format: Format;
}) {
  return (
    <>
      <p className="text-muted-foreground text-sm">
        {t("connectionDescription")}
      </p>
      {rows.length ? (
        <Table
          containerClassName="scroll-edge-x focus-visible:ring-ring rounded-sm focus-visible:ring-2 focus-visible:outline-none"
          containerProps={{
            role: "region",
            "aria-label": t("connectionTab"),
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
                sortKey="provider"
                label={t("colProvider")}
              />
              <SeoAlertsSortHead
                query={query}
                sortKey="customer"
                label={t("colCustomer")}
              />
              <TableHead>{t("colAccount")}</TableHead>
              <TableHead className="text-end">{t("colAudits")}</TableHead>
              <SeoAlertsSortHead
                query={query}
                sortKey="at"
                label={t("colSince")}
              />
              <TableHead>
                <span className="sr-only">{t("colActions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell>
                  <Badge variant="secondary">
                    {t(
                      row.status === "NEEDS_RECONNECT"
                        ? "reconnect"
                        : "disconnected",
                    )}
                  </Badge>
                </TableCell>
                <TableCell>{t(row.provider)}</TableCell>
                <TableCell>
                  <CustomerCell row={row} />
                </TableCell>
                <TableCell>
                  <div>{row.userName ?? NO_VALUE}</div>
                  {row.userEmail && (
                    <div className="text-muted-foreground text-xs">
                      {row.userEmail}
                    </div>
                  )}
                </TableCell>
                <TableCell className="text-end tabular-nums">
                  {format.number(row.auditCount)}
                </TableCell>
                <TableCell>
                  <WhenCell at={row.at} now={now} format={format} />
                </TableCell>
                <TableCell className="text-end">
                  <Button asChild variant="outline" size="sm">
                    <Link
                      href={`/admin/users/${encodeURIComponent(row.userId)}`}
                    >
                      {t("openAccount")}
                    </Link>
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <p className="text-muted-foreground">
          {t(total ? "emptyPage" : "connectionEmpty")}
        </p>
      )}
    </>
  );
}
