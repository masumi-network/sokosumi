"use client";

import type {
  EnterpriseContractPeriod,
  EnterpriseContractPreviewPeriod,
} from "@sokosumi/core-client";
import { useFormatter, useTranslations } from "next-intl";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { formatCreditsForDisplay } from "@/lib/utils/credits";

type PeriodRow = EnterpriseContractPeriod | EnterpriseContractPreviewPeriod;

interface ContractPeriodsTableProps {
  periods: PeriodRow[];
  showStatus?: boolean;
}

export function ContractPeriodsTable({
  periods,
  showStatus = false,
}: ContractPeriodsTableProps) {
  const t = useTranslations("App.Admin.EnterpriseContracts.Periods");
  const formatter = useFormatter();

  if (periods.length === 0) {
    return <p className="text-muted-foreground text-sm">{t("empty")}</p>;
  }

  return (
    <div className={HOLDER_CLASS}>
      <div className={cn(HOLDER_ITEM_CLASS, "app-scrollbar overflow-x-auto")}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("periodStart")}</TableHead>
              <TableHead>{t("periodEnd")}</TableHead>
              <TableHead>{t("creditsToGrant")}</TableHead>
              <TableHead>{t("seats")}</TableHead>
              {showStatus ? <TableHead>{t("status")}</TableHead> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {periods.map((period, index) => (
              <TableRow key={"id" in period ? period.id : `preview-${index}`}>
                <TableCell>
                  {formatter.dateTime(period.periodStart, "dateTimeMedium")}
                </TableCell>
                <TableCell>
                  {formatter.dateTime(period.periodEnd, "dateTimeMedium")}
                </TableCell>
                <TableCell className="tabular-nums">
                  {formatter.number(
                    formatCreditsForDisplay(period.creditsToGrant),
                  )}
                </TableCell>
                <TableCell className="tabular-nums">
                  {period.purchasedSeats}
                </TableCell>
                {showStatus && "status" in period ? (
                  <TableCell className="capitalize">{period.status}</TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
