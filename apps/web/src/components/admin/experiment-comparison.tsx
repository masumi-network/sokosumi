import type { AdminSeoAlerts } from "@sokosumi/core-client";
import { getFormatter, getTranslations } from "next-intl/server";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

type Comparison = NonNullable<AdminSeoAlerts["experiments"]>[number];

export async function ExperimentComparison({
  groups,
  outcome,
  explanation,
}: {
  groups: Comparison[];
  outcome: string;
  explanation: string;
}) {
  const [t, format] = await Promise.all([
    getTranslations("App.Admin.Experiments"),
    getFormatter(),
  ]);
  const percent = (n: number) =>
    format.number(n, { style: "percent", maximumFractionDigits: 2 });
  const amount = (cost: number | null) =>
    cost === null
      ? t("unknown")
      : format.number(cost / 1_000_000, {
          style: "currency",
          currency: "USD",
          maximumFractionDigits: 4,
        });
  const duration = (ms: number | null) =>
    ms === null
      ? t("unknown")
      : format.number(ms / 1000, {
          style: "unit",
          unit: "second",
          maximumFractionDigits: 1,
        });
  const change = (ratio: number | null) =>
    ratio === null
      ? t("unknown")
      : format.number(ratio - 1, {
          style: "percent",
          signDisplay: "exceptZero",
          maximumFractionDigits: 2,
        });
  return (
    <section className="min-w-0 space-y-4 pb-4">
      <div className="space-y-1">
        <h2 className="font-medium">{t("title")}</h2>
        <p className="text-muted-foreground text-sm">{explanation}</p>
      </div>
      {groups.map((group) => {
        const {
          environment,
          test,
          epoch,
          enrollmentBps,
          candidateBps,
          arms,
          windowDays,
          timeRatio,
          costRatio,
        } = group;
        const id = [
          environment,
          test,
          epoch,
          enrollmentBps,
          candidateBps,
          ...arms.map((a) => a.release),
        ].join("/");
        return (
          <div className="space-y-2" key={id}>
            <h3 className="text-sm font-medium wrap-anywhere">
              {t("cohort", { test, epoch, environment })}
            </h3>
            <p className="text-muted-foreground text-sm">
              {t("traffic", {
                enrolled: percent(enrollmentBps / 10000),
                candidate: percent(candidateBps / 10000),
                days: windowDays,
              })}
            </p>
            <Table aria-label={t("cohort", { test, epoch, environment })}>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead scope="col">{t("release")}</TableHead>
                  {[
                    outcome,
                    t("observed"),
                    t("mature"),
                    t("assigned"),
                    t("exposureConfirmed"),
                    t("delivered"),
                    t("failed"),
                    t("p95"),
                    t("cost"),
                  ].map((label) => (
                    <TableHead key={label} scope="col" className="text-end">
                      {label}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {arms.map((row) => (
                  <TableRow key={row.arm} className="text-end tabular-nums">
                    <TableHead
                      className="bg-background sticky start-0 text-start"
                      scope="row"
                    >
                      {row.arm} · {row.release}
                    </TableHead>
                    <TableCell className="font-medium">
                      {row.mature
                        ? t("result", {
                            rate: percent(row.verified / row.mature),
                            count: row.verified,
                          })
                        : t("pending")}
                    </TableCell>
                    <TableCell>{format.number(row.observed)}</TableCell>
                    <TableCell>{format.number(row.mature)}</TableCell>
                    <TableCell>{format.number(row.assigned)}</TableCell>
                    <TableCell>
                      {format.number(row.exposureConfirmed)}
                    </TableCell>
                    <TableCell>{format.number(row.delivered)}</TableCell>
                    <TableCell>{format.number(row.failed)}</TableCell>
                    <TableCell>{duration(row.p95Ms)}</TableCell>
                    <TableCell>{amount(row.meanCostMicroUsd)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <p className="text-muted-foreground text-sm tabular-nums">
              {t("limits", {
                time: change(timeRatio),
                timeLimit: change(group.timeLimit),
                cost: change(costRatio),
                costLimit: change(group.costLimit),
              })}
            </p>
          </div>
        );
      })}
    </section>
  );
}
