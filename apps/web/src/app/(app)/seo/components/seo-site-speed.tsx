"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { ChevronDown } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useId, useState } from "react";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { SeoDate } from "./seo-date";
import { seoFoldCount } from "./seo-list-model";
import { SeoPageListPopover } from "./seo-page-list-popover";
import { SeoSpeedDetail } from "./seo-page-speed";
import {
  SEO_STACKED_TABLE_CLASS,
  SeoPageLink,
  SeoSection,
  SeoShowMore,
  SeoTooltip,
  seoPageName,
  seoSiteUrl,
} from "./seo-shared";
import {
  seoDeviceReason,
  seoSiteSpeedRows,
  seoSpeedValue,
} from "./seo-speed-model";
import { SeoSpeedMark, seoSpeedVerdictText } from "./seo-speed-status";

const COLUMNS = ["page", "tier", "devices", "status", "source"] as const;

/** The speed of the site's main pages: one row per page, the slowest first. A row opens its measurements. */
export function SeoSiteSpeed({
  workspace,
}: {
  workspace: ProjectSeoWorkspace;
}) {
  const locale = useLocale();
  const t = useTranslations("App.Seo");
  const tooltips = useTranslations("App.Seo.tooltips");
  const format = useFormatter();
  const id = useId();
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const speed = workspace.siteSpeed;
  if (!speed) return null;
  const header = {
    lang: locale,
    title: t("siteSpeed.title"),
    description: t("siteSpeed.description"),
    actions: (
      <span className="text-muted-foreground text-xs">
        {t("pageSpeed.date")} <SeoDate day value={speed.observedAt} />
      </span>
    ),
  };
  // A newer audit names the pages it left out. An older one sends the count alone: the audited and crawled
  // pages without a row are those pages only when they are as many.
  const tested = new Set(speed.rows.map((row) => row.url));
  const untested = [
    ...new Set([
      ...workspace.pages.map((page) => page.url),
      ...(workspace.siteEvidence?.sampledPages ?? []),
    ]),
  ].filter((url) => !tested.has(url));
  const leftOut = speed.notChecked?.pages?.length
    ? speed.notChecked.pages
    : untested.length === speed.notChecked?.count
      ? untested
      : undefined;
  const unlisted = (speed.notChecked?.count ?? 0) - (leftOut?.length ?? 0);
  const notChecked = speed.notChecked?.count ? (
    <p className="text-muted-foreground px-2 pt-2 text-sm">
      {t.rich("siteSpeed.notChecked", {
        count: speed.notChecked.count,
        // "More" only reads right after a table of tested pages.
        some: speed.rows.length ? "yes" : "no",
        reason: t(`siteSpeed.gap.${speed.notChecked.reason}`),
        pages: (chunks) =>
          leftOut ? (
            <SeoPageListPopover
              title={t("siteSpeed.notCheckedTitle")}
              rows={leftOut.map((url) => ({ url }))}
              more={
                unlisted > 0
                  ? t("siteSpeed.notCheckedMore", { count: unlisted })
                  : undefined
              }
            >
              {chunks}
            </SeoPageListPopover>
          ) : (
            chunks
          ),
      })}
    </p>
  ) : null;
  // An audit that tested no page still says how many pages wait, and why.
  if (!speed.rows.length)
    return notChecked && <SeoSection {...header}>{notChecked}</SeoSection>;
  const rows = seoSiteSpeedRows(speed);
  const fold = seoFoldCount(rows.length);
  const site = seoSiteUrl(workspace);
  // A column of "No trend yet" on every row says nothing: it shows once Core sent earlier weeks for a row.
  // A Check column no row fills is an empty column under its head: it shows once a row has a tier.
  const tiered = rows.some(({ row }) => row.tier);
  const columns = [
    ...COLUMNS.filter((key) => tiered || key !== "tier"),
    ...(rows.some(({ history }) => history) ? (["trend"] as const) : []),
  ];
  const percent = (share: number) =>
    format.number(share, { style: "percent", maximumFractionDigits: 0 });
  return (
    <SeoSection {...header}>
      <div className={HOLDER_ITEM_CLASS}>
        <Table className={SEO_STACKED_TABLE_CLASS}>
          <TableHeader>
            <TableRow>
              {columns.map((key) => (
                <TableHead key={key} scope="col">
                  {t(`siteSpeed.column.${key}`)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {(all ? rows : rows.slice(0, fold)).map(
              ({ row, verdict, unmeasured, trend }, index) => {
                const isOpen = open === row.url;
                const detailId = `${id}-${index}`;
                const reason = row.check && seoDeviceReason(row.check);
                const added = row.audited
                  ? t("siteSpeed.audited")
                  : row.cause
                    ? t(`siteSpeed.cause.${row.cause}`)
                    : null;
                const statusLabel =
                  verdict.worst === "too_little_data"
                    ? unmeasured.kind === "template_covered"
                      ? t("siteSpeed.unmeasured.templateCovered", {
                          template: unmeasured.template,
                        })
                      : unmeasured.kind === "no_visitor_data"
                        ? t("siteSpeed.unmeasured.noVisitorData")
                        : seoSpeedVerdictText(t, verdict)
                    : seoSpeedVerdictText(t, verdict);
                const sourceLabel = verdict.source
                  ? t(`pageSpeed.source.${verdict.source}`)
                  : unmeasured.kind === "template_covered"
                    ? t("siteSpeed.source.sharedTemplate")
                    : unmeasured.kind === "no_visitor_data"
                      ? t("siteSpeed.source.notMeasured")
                      : null;
                const sourceTooltip =
                  verdict.source === "field" ||
                  verdict.source === "fieldOrigin" ||
                  verdict.source === "fieldGroup"
                    ? tooltips("speedSourceField")
                    : verdict.source === "lab"
                      ? tooltips("speedSourceLab")
                      : !verdict.source &&
                          unmeasured.kind === "template_covered"
                        ? tooltips("speedSourceShared")
                        : undefined;
                return [
                  <TableRow key={row.url}>
                    <TableCell className="whitespace-normal">
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        // The detail row exists only while open.
                        aria-controls={isOpen ? detailId : undefined}
                        onClick={() => setOpen(isOpen ? null : row.url)}
                        className="focus-visible:ring-ring inline-flex min-h-10 items-center gap-1.5 rounded-sm text-left font-medium focus-visible:ring-2 focus-visible:outline-none sm:min-h-8 [overflow-wrap:anywhere]"
                      >
                        {seoPageName(row.url, site, t("pages.home"))}
                        <ChevronDown
                          className={cn(
                            "size-4 shrink-0 transition-transform motion-reduce:transition-none",
                            isOpen && "rotate-180",
                          )}
                          aria-hidden
                        />
                      </button>
                    </TableCell>
                    {tiered ? (
                      <TableCell data-label={t("siteSpeed.column.tier")}>
                        {row.tier && t(`siteSpeed.tier.${row.tier}`)}
                      </TableCell>
                    ) : null}
                    <TableCell data-label={t("siteSpeed.column.devices")}>
                      {row.devices
                        .map(({ device }) => t(`breakdown.devices.${device}`))
                        .join(", ")}
                    </TableCell>
                    <TableCell
                      data-label={t("siteSpeed.column.status")}
                      className="whitespace-normal"
                    >
                      <SeoSpeedMark status={verdict.worst}>
                        <span>{statusLabel}</span>
                        {verdict.worstLcp != null ? (
                          <SeoTooltip content={tooltips("lcp")}>
                            <span className="text-muted-foreground ms-1.5 text-xs whitespace-nowrap tabular-nums">
                              {t("siteSpeed.lcpReadout", {
                                value: seoSpeedValue(
                                  "lcp",
                                  verdict.worstLcp,
                                  locale,
                                ),
                              })}
                            </span>
                          </SeoTooltip>
                        ) : null}
                      </SeoSpeedMark>
                    </TableCell>
                    <TableCell
                      data-label={t("siteSpeed.column.source")}
                      className="whitespace-normal"
                    >
                      {sourceLabel ? (
                        <SeoTooltip content={sourceTooltip}>
                          <span
                            className={
                              verdict.source
                                ? undefined
                                : "text-muted-foreground"
                            }
                          >
                            {sourceLabel}
                          </span>
                        </SeoTooltip>
                      ) : null}
                    </TableCell>
                    {columns.includes("trend") && (
                      <TableCell data-label={t("siteSpeed.column.trend")}>
                        {t(`siteSpeed.trend.${trend ?? "none"}`)}
                      </TableCell>
                    )}
                  </TableRow>,
                  isOpen && (
                    <TableRow
                      key={`${row.url} detail`}
                      id={detailId}
                      className="hover:bg-transparent"
                    >
                      <TableCell
                        colSpan={columns.length}
                        className="space-y-3 whitespace-normal"
                      >
                        <SeoPageLink url={row.url} quiet />
                        {/* Core's sentence says why the page is in the table; the label is for a row without one. */}
                        {(row.why ?? added) && (
                          <p className="text-muted-foreground max-w-prose text-xs">
                            {row.why ?? added}
                          </p>
                        )}
                        {row.check && (
                          <p className="text-muted-foreground max-w-prose text-xs">
                            {reason &&
                              t(`siteSpeed.deviceReason.${reason.basis}`, {
                                device: t(
                                  `breakdown.devices.${row.check.device}`,
                                ).toLowerCase(),
                                share: percent(reason.share ?? 0),
                              })}
                            {row.check.mix && (
                              <>
                                {" "}
                                {t("siteSpeed.mix", {
                                  phone: percent(row.check.mix.phone),
                                  desktop: percent(row.check.mix.desktop),
                                  tablet: percent(row.check.mix.tablet),
                                })}
                              </>
                            )}
                            {row.check.notChecked && (
                              <> {t(`siteSpeed.gap.${row.check.notChecked}`)}</>
                            )}
                          </p>
                        )}
                        {row.devices.length ? (
                          <SeoSpeedDetail
                            pageUrl={row.url}
                            devices={row.devices}
                          />
                        ) : (
                          // A checked tier with no device read nothing Core could show; only tier none was not checked.
                          <p>
                            {t(
                              row.tier !== "none"
                                ? "pageSpeed.noReadable"
                                : "pageSpeed.not_checked",
                            )}
                          </p>
                        )}
                      </TableCell>
                    </TableRow>
                  ),
                ];
              },
            )}
          </TableBody>
        </Table>
      </div>
      {rows.length > fold && (
        <SeoShowMore
          more={t("siteSpeed.showMore", { count: rows.length - fold })}
          expanded={all}
          onToggle={() => setAll(!all)}
        />
      )}
      {/* After the last row and its Show more: the pages without a test are what comes after the tested ones. */}
      {notChecked}
    </SeoSection>
  );
}
