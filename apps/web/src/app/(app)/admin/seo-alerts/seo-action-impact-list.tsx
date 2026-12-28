import type { AdminSeoActionImpact } from "@sokosumi/core-client";
import Link from "next/link";
import { seoActionImpactModel } from "@/app/seo/components/seo-action-impact-model";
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
  type ImpactDelta,
  seoActionImpactDeltas,
} from "./seo-action-impact-delta";
import {
  CustomerCell,
  type Format,
  NO_VALUE,
  Reference,
  type Translate,
} from "./seo-alerts-cells";
import { SeoAlertsDetailRow } from "./seo-alerts-detail-row";

type Item = AdminSeoActionImpact["items"][number];
type Impact = Item["actions"][number]["impact"];

const METRIC_LABEL = {
  clicks: "impactClicks",
  impressions: "impactImpressions",
  position: "impactPosition",
} as const;
const COLUMNS = 9;
const POSITION_DIGITS = { minimumFractionDigits: 1, maximumFractionDigits: 1 };

function ImpactTable({
  impact,
  t,
  format,
}: {
  impact: Impact;
  t: Translate;
  format: Format;
}) {
  const figure = (
    value: number | null,
    side: "before" | "after",
    metric: keyof typeof METRIC_LABEL,
  ) =>
    value !== null
      ? format.number(
          value,
          metric === "position" ? POSITION_DIGITS : undefined,
        )
      : // A read window without impressions has no position. That is a result, not a missing read.
        t(
          impact[side]
            ? "impactNoPosition"
            : side === "after" && impact.state === "too_early"
              ? "impactPending"
              : "impactNotMeasured",
        );
  return (
    <table className="w-full max-w-lg text-start text-xs tabular-nums">
      <thead>
        <tr className="border-b">
          <th scope="col" className="sr-only">
            {t("impactMetric")}
          </th>
          <th scope="col" className="py-1 text-start font-medium">
            {t("impactBefore", { days: impact.days })}
          </th>
          <th scope="col" className="py-1 text-start font-medium">
            {t("impactAfter", { days: impact.days })}
          </th>
        </tr>
      </thead>
      <tbody>
        {seoActionImpactModel(impact).rows.map((row) => (
          <tr key={row.metric}>
            <th
              scope="row"
              className="text-muted-foreground py-1 pe-3 text-start font-normal"
            >
              {t(METRIC_LABEL[row.metric])}
            </th>
            <td className="py-1 pe-3">
              {figure(row.before, "before", row.metric)}
            </td>
            <td className="py-1">
              {figure(row.after, "after", row.metric)}
              {row.percent !== null && (
                <span className="text-muted-foreground">
                  {" "}
                  (
                  {format.number(row.percent / 100, {
                    style: "percent",
                    signDisplay: "exceptZero",
                  })}
                  )
                </span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function DeltaCell({
  delta,
  position,
  format,
}: {
  delta: ImpactDelta;
  position?: boolean;
  format: Format;
}) {
  return (
    <TableCell className="text-end tabular-nums">
      {delta === null
        ? NO_VALUE
        : delta.kind === "percent"
          ? format.number(delta.value / 100, {
              style: "percent",
              signDisplay: "exceptZero",
            })
          : format.number(delta.value, {
              signDisplay: "exceptZero",
              ...(position && POSITION_DIGITS),
            })}
    </TableCell>
  );
}

function ActionRows({
  item,
  t,
  format,
}: {
  item: Item;
  t: Translate;
  format: Format;
}) {
  const customer = (
    <TableCell>
      <CustomerCell row={item} />
      <Link
        className="text-muted-foreground text-xs hover:underline"
        href={`/admin/users/${encodeURIComponent(item.userId)}`}
      >
        {item.userName ?? t("openAccount")}
      </Link>
    </TableCell>
  );
  if (!item.actions.length)
    return (
      <TableRow>
        {customer}
        <TableCell colSpan={COLUMNS - 1} className="text-muted-foreground">
          {t("impactNoActions")}
        </TableCell>
      </TableRow>
    );
  return item.actions.map((action) => {
    const deltas = seoActionImpactDeltas(action.impact);
    return (
      <SeoAlertsDetailRow
        key={action.id}
        columns={COLUMNS}
        label={t("details")}
        itemLabel={t("detailsFor", {
          label: t("details"),
          item: action.title,
        })}
        cells={
          <>
            {customer}
            <TableCell className="whitespace-normal">
              <div className="min-w-48 font-medium">{action.title}</div>
              {item.auditName && (
                <div className="text-muted-foreground text-xs">
                  {item.auditName}
                </div>
              )}
            </TableCell>
            <TableCell>
              <div className="text-muted-foreground max-w-56 truncate text-xs">
                {action.pageUrl}
              </div>
            </TableCell>
            <TableCell>
              <Badge
                variant={
                  action.impact.state === "measured" ? "secondary" : "outline"
                }
              >
                {t(`impactState.${action.impact.state}`)}
              </Badge>
            </TableCell>
            <DeltaCell delta={deltas.clicks} format={format} />
            <DeltaCell delta={deltas.impressions} format={format} />
            <DeltaCell delta={deltas.position} position format={format} />
            <TableCell className="tabular-nums">
              {format.dateTime(
                new Date(`${action.impact.anchor}T12:00:00Z`),
                // A Search Console day is a calendar day. The reader's time zone must not move it.
                { dateStyle: "medium", timeZone: "UTC" },
              )}
            </TableCell>
          </>
        }
        detail={
          <div className="space-y-3">
            <p className="text-muted-foreground text-xs">
              <code className="select-all break-all">{action.pageUrl}</code>
              {" · "}
              {t(
                action.impact.anchorKind === "verified"
                  ? "impactVerified"
                  : "impactCompleted",
                {
                  date: format.dateTime(
                    new Date(`${action.impact.anchor}T12:00:00Z`),
                    { dateStyle: "medium", timeZone: "UTC" },
                  ),
                },
              )}
            </p>
            <ImpactTable impact={action.impact} t={t} format={format} />
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <Reference
                label={t(item.auditId ? "auditId" : "projectId")}
                value={item.auditId ?? item.projectId ?? NO_VALUE}
              />
              <Reference label={t("workspaceId")} value={item.workspaceId} />
            </div>
          </div>
        }
      />
    );
  });
}

/** Staff view: the before and after of done SEO actions, one row per action. */
export function SeoActionImpactList({
  items,
  page,
  t,
  format,
}: {
  items: AdminSeoActionImpact["items"];
  page: number;
  t: Translate;
  format: Format;
}) {
  if (!items.length)
    return (
      <p className="text-muted-foreground">
        {t(page > 1 ? "emptyPage" : "impactEmpty")}
      </p>
    );
  return (
    <Table
      containerClassName="@container scroll-edge-x focus-visible:ring-ring rounded-sm focus-visible:ring-2 focus-visible:outline-none"
      containerProps={{
        role: "region",
        "aria-label": t("impactTab"),
        tabIndex: 0,
      }}
    >
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>{t("colCustomer")}</TableHead>
          <TableHead>{t("colAction")}</TableHead>
          <TableHead>{t("colPage")}</TableHead>
          <TableHead>{t("colState")}</TableHead>
          <TableHead className="text-end">{t("colClicks")}</TableHead>
          <TableHead className="text-end">{t("colImpressions")}</TableHead>
          <TableHead className="text-end">{t("colPosition")}</TableHead>
          <TableHead>{t("colDoneOn")}</TableHead>
          <TableHead>
            <span className="sr-only">{t("colActions")}</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((item) => (
          <ActionRows
            key={`${item.auditId ?? item.projectId}:${item.userId}`}
            item={item}
            t={t}
            format={format}
          />
        ))}
      </TableBody>
    </Table>
  );
}
