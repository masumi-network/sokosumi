import { getFormatter, getTranslations } from "next-intl/server";
import { Fragment } from "react";
import { CoreAuthReadRetry } from "@/components/auth/core-auth-read-retry";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { coreClient } from "@/lib/clients/core.client";

/** People charted one by one; everyone after them shares one bar, so the chart has at most six. */
const CHART_PEOPLE = 5;

interface OrganizationCreditSpendCardProps {
  organizationId: string;
}

/** Owner/admin card: credits billed to each person this month and last. */
export async function OrganizationCreditSpendCard({
  organizationId,
}: OrganizationCreditSpendCardProps) {
  const t = await getTranslations(
    "App.Organizations.OrganizationDetail.CreditSpend",
  );
  const format = await getFormatter();

  let spend: Awaited<
    ReturnType<typeof coreClient.getOrganizationCreditSpend>
  >["data"];
  try {
    spend = (await coreClient.getOrganizationCreditSpend(organizationId)).data;
  } catch (error) {
    console.error("Failed to load organization credit spend", error);
    return (
      <CoreAuthReadRetry
        description={t("loadError")}
        retryLabel={t("retry")}
        title={t("title")}
      />
    );
  }

  const monthLabel = (month: string) =>
    format.dateTime(new Date(`${month}-01T00:00:00Z`), {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
  const credits = (value: number) =>
    format.number(value, { maximumFractionDigits: 2 });
  const name = (row: (typeof spend.rows)[number]) =>
    row.userId === null ? t("noPerson") : (row.name ?? t("unknownPerson"));
  const spenders = spend.rows.filter(
    (row) => row.credits > 0 || row.previousCredits > 0,
  );
  // Core sorts by this month's spend; the chart keeps the top people and
  // folds the rest into one bar so it stays short (never a bar for just one
  // other person: that slot shows the person). The table lists everyone.
  // The rest can include organization charges billed to no person, so the
  // folded bar gets a neutral label rather than a count of people.
  const shown =
    spenders.length > CHART_PEOPLE + 1 ? CHART_PEOPLE : spenders.length;
  const others = spenders.slice(shown);
  const bars = [
    ...spenders
      .slice(0, shown)
      .map((row) => ({ ...row, key: row.userId ?? "none", label: name(row) })),
    ...(others.length > 0
      ? [
          {
            key: "others",
            label: t("otherSpend"),
            credits: others.reduce((sum, row) => sum + row.credits, 0),
            previousCredits: others.reduce(
              (sum, row) => sum + row.previousCredits,
              0,
            ),
          },
        ]
      : []),
  ];
  const peak = Math.max(
    ...bars.flatMap((row) => [row.credits, row.previousCredits]),
  );
  const bar = (value: number, max = peak) =>
    value > 0 ? `${Math.max((value / max) * 100, 1)}%` : "0%";
  // Phones list everyone with figures, so their bars share the largest
  // single figure rather than the folded chart's.
  const rowPeak = Math.max(
    ...spenders.flatMap((row) => [row.credits, row.previousCredits]),
  );
  const shortMonth = (month: string) =>
    format.dateTime(new Date(`${month}-01T00:00:00Z`), {
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    });
  const personName = (row: (typeof spend.rows)[number]) => (
    <>
      {name(row)}
      {row.userId !== null && !row.isMember ? (
        <Badge variant="secondary">{t("formerMember")}</Badge>
      ) : null}
    </>
  );

  return (
    <Card>
      <CardHeader className="space-y-2">
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent>
        {spenders.length > 0 ? (
          <div className="space-y-6">
            {/* Phones: one row per person with both months, no sideways scroll. */}
            <ul className="divide-border grid grid-cols-[auto_minmax(0,1fr)_auto] gap-x-3 divide-y sm:hidden">
              {spend.rows.map((row) => (
                <li
                  key={row.userId ?? "none"}
                  className="col-span-full grid grid-cols-subgrid gap-y-1.5 py-3 first:pt-0 last:pb-0"
                >
                  <p className="col-span-full flex flex-wrap items-center gap-2 text-sm font-medium">
                    {personName(row)}
                  </p>
                  <dl className="col-span-full grid grid-cols-subgrid items-center gap-y-1.5 text-sm">
                    {[
                      [spend.month, row.credits, "bg-chart-1"] as const,
                      [
                        spend.previousMonth,
                        row.previousCredits,
                        "bg-chart-2",
                      ] as const,
                    ].map(([month, value, color]) => (
                      <Fragment key={month}>
                        <dt className="text-muted-foreground">
                          {shortMonth(month)}
                        </dt>
                        <dd
                          aria-hidden="true"
                          className="bg-muted h-2 rounded-sm"
                        >
                          <div
                            className={`${color} h-2 rounded-sm`}
                            style={{ width: bar(value, rowPeak) }}
                          />
                        </dd>
                        <dd className="text-right tabular-nums">
                          {credits(value)}
                        </dd>
                      </Fragment>
                    ))}
                  </dl>
                </li>
              ))}
            </ul>
            {/* Visual comparison only; the table below carries the same figures for assistive tech. */}
            <figure aria-hidden="true" className="space-y-3 max-sm:hidden">
              <figcaption className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-xs">
                <span className="flex items-center gap-1.5">
                  <span className="bg-chart-1 size-2.5 rounded-sm" />
                  {monthLabel(spend.month)}
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="bg-chart-2 size-2.5 rounded-sm" />
                  {monthLabel(spend.previousMonth)}
                </span>
              </figcaption>
              <ul className="space-y-3">
                {bars.map((row) => (
                  <li key={row.key} className="min-w-0 space-y-1">
                    <p className="truncate text-sm">{row.label}</p>
                    <div
                      className="bg-chart-1 h-2 rounded-sm"
                      style={{ width: bar(row.credits) }}
                      title={credits(row.credits)}
                    />
                    <div
                      className="bg-chart-2 h-2 rounded-sm"
                      style={{ width: bar(row.previousCredits) }}
                      title={credits(row.previousCredits)}
                    />
                  </li>
                ))}
              </ul>
            </figure>
            <Table containerClassName="max-sm:hidden">
              <TableHeader>
                <TableRow>
                  <TableHead>{t("person")}</TableHead>
                  <TableHead className="text-right">
                    {monthLabel(spend.month)}
                  </TableHead>
                  <TableHead className="text-right">
                    {monthLabel(spend.previousMonth)}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {spend.rows.map((row) => (
                  <TableRow key={row.userId ?? "none"}>
                    <TableCell>
                      <span className="flex flex-wrap items-center gap-2">
                        {personName(row)}
                      </span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {credits(row.credits)}
                    </TableCell>
                    <TableCell className="text-muted-foreground text-right tabular-nums">
                      {credits(row.previousCredits)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : (
          <p className="text-muted-foreground text-sm">{t("empty")}</p>
        )}
      </CardContent>
    </Card>
  );
}
