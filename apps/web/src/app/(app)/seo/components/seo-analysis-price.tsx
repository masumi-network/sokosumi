"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import {
  SEO_FULL_AUDIT_CREDITS,
  SEO_LIGHT_AUDIT_MIN_CREDITS,
  SEO_MARKET_MIN_CREDITS,
} from "@sokosumi/utils";
import { Info } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { type RefObject, useRef, useState } from "react";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { SeoMarket } from "./seo-analysis-market-model";
import { type seoFocusPlan, seoFocusSite } from "./seo-focus-pages-model";
import { SEO_DIALOG_CONTENT_SELECTOR } from "./seo-scroll-dialog";
import { seoMarketName } from "./seo-shared";

type FocusPlan = ReturnType<typeof seoFocusPlan>;
type PricedPage = Pick<
  ProjectSeoWorkspace["pages"][number],
  "id" | "url" | "label"
>;

/** The least one run of a cost-plus check charges, or null for a free or capped check. */
export function seoRunMinimum(check: { full: boolean; light: boolean }) {
  if (check.full) return SEO_FULL_AUDIT_CREDITS;
  return check.light ? SEO_LIGHT_AUDIT_MIN_CREDITS : null;
}

/**
 * What the reader commits to, beside the submit: the minimum, what can raise it and who pays. A schedule adds its
 * runs. Every cost-plus check has the same breakdown, with or without extra markets.
 */
export function SeoAnalysisPrice({
  schedule,
  perRun,
  focusPlan,
  pages,
  extras,
  fallbackPrice,
  requests,
  organizationCredits,
}: {
  /** The runs of a schedule, null inside it for one without an end; undefined for a check that runs once. */
  schedule?: { runs: number | null };
  /** The minimum of one run under cost-plus terms, null for a free or capped check. */
  perRun: number | null;
  focusPlan: FocusPlan | null;
  pages: readonly PricedPage[];
  extras: readonly SeoMarket[];
  /** The price of a free or capped check, as text. */
  fallbackPrice: string | null;
  /** The data requests a capped price pays for, 0 for every other check. */
  requests: number;
  organizationCredits: boolean;
}) {
  const t = useTranslations("App.Seo");
  const summaryRef = useRef<HTMLDivElement>(null);
  const audits = focusPlan?.audits.length ?? 1;
  const freeChecks = focusPlan?.pageCheckPages.length ?? 0;
  const minimum =
    perRun === null
      ? null
      : perRun * audits + extras.length * SEO_MARKET_MIN_CREDITS;
  if (!audits) return null;
  const price =
    minimum === null
      ? fallbackPrice
      : t(schedule ? "analysis.fromCreditsPerRun" : "analysis.fromCredits", {
          credits: minimum,
        });
  const runs = schedule
    ? schedule.runs === null
      ? t("monitor.untilStopped")
      : t("monitor.runsPlanned", { count: schedule.runs })
    : null;
  const summary = [
    audits > 1 ? t("analysis.fullAuditsSummary", { count: audits }) : null,
    freeChecks
      ? t("analysis.additionalChecksFree", { count: freeChecks })
      : null,
  ].filter(Boolean);
  const payer = (
    <p>
      {t(
        organizationCredits
          ? "analysis.workspaceCredits"
          : "analysis.personalCredits",
      )}
    </p>
  );
  return (
    <div ref={summaryRef} className="text-muted-foreground space-y-0.5 text-xs">
      <div aria-live="polite" className="space-y-0.5 tabular-nums">
        <p
          className="text-foreground text-sm font-semibold"
          data-testid={schedule ? "seo-schedule-commitment" : undefined}
        >
          {[runs, price].filter(Boolean).join("\u00a0· ")}
        </p>
        {minimum !== null && schedule?.runs && schedule.runs > 1 ? (
          <p>
            {t("analysis.allRunsCredits", {
              credits: minimum * schedule.runs,
              count: schedule.runs,
            })}
          </p>
        ) : null}
        {summary.length ? <p>{summary.join("\u00a0· ")}</p> : null}
      </div>
      {/* A free check has no terms and uses nobody's credits. */}
      {minimum !== null && perRun !== null ? (
        <>
          <p>{t("analysis.estimateNote")}</p>
          <div className="flex flex-wrap items-center gap-x-4">
            <CostBreakdown
              summaryRef={summaryRef}
              price={price}
              perRun={perRun}
              minimum={minimum}
              runs={schedule?.runs ?? null}
              focusPlan={focusPlan}
              pages={pages}
              extras={extras}
            />
            {payer}
          </div>
        </>
      ) : requests ? (
        <>
          <p>{t("analysis.cappedCost", { count: requests })}</p>
          {payer}
        </>
      ) : null}
    </div>
  );
}

function CostBreakdown({
  summaryRef,
  price,
  perRun,
  minimum,
  runs,
  focusPlan,
  pages,
  extras,
}: {
  summaryRef: RefObject<HTMLDivElement | null>;
  price: string | null;
  perRun: number;
  minimum: number;
  runs: number | null;
  focusPlan: FocusPlan | null;
  pages: readonly PricedPage[];
  extras: readonly SeoMarket[];
}) {
  const t = useTranslations("App.Seo.analysis");
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [container, setContainer] = useState<HTMLElement>();
  const trigger = useRef<HTMLButtonElement>(null);
  const auditPages = (focusPlan?.audits ?? []).map((audit) => ({
    audit,
    page: pages.find((item) => item.id === audit.focusPageId),
  }));
  const auditUrls = auditPages.flatMap(({ page }) => (page ? [page.url] : []));
  const freeChecks = focusPlan?.pageCheckPages.length ?? 0;
  const from = (credits: number) => t("fromCredits", { credits });
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        const dialog = trigger.current?.closest(SEO_DIALOG_CONTENT_SELECTOR);
        setContainer(dialog instanceof HTMLElement ? dialog : undefined);
        setOpen(next);
      }}
    >
      <PopoverAnchor virtualRef={summaryRef} />
      <PopoverTrigger asChild>
        <button
          ref={trigger}
          type="button"
          className="hover:text-foreground focus-visible:text-foreground focus-visible:ring-ring focus-visible:ring-offset-background -my-1 inline-flex min-h-8 items-center gap-1 rounded-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:underline pointer-coarse:-my-2 pointer-coarse:min-h-11"
        >
          <Info aria-hidden="true" className="size-3.5 shrink-0" />
          {t("costBreakdown.title")}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        sideOffset={24}
        align="start"
        container={container}
        collisionBoundary={container}
        collisionPadding={8}
        aria-label={t("costBreakdown.title")}
        className="w-80 max-w-(--radix-popover-content-available-width) max-h-(--radix-popover-content-available-height) overflow-y-auto overscroll-contain space-y-2.5 p-3 sm:p-3.5 text-left text-xs"
      >
        <p className="text-foreground font-semibold">
          {t("costBreakdown.title")} · {price}
        </p>
        <ul className="space-y-1.5">
          {auditPages.length ? (
            auditPages.map(({ audit, page }) => (
              <CostRow key={audit.focusPageId} price={from(perRun)}>
                <span className="text-foreground font-medium">
                  {page ? seoFocusSite(page.url, auditUrls) : ""}
                </span>
                {"\u00a0· "}
                {t("costBreakdown.auditRow", { pages: audit.pageIds.length })}
              </CostRow>
            ))
          ) : (
            <CostRow price={from(perRun)}>{t("costBreakdown.runRow")}</CostRow>
          )}
          {extras.map(({ countryCode, languageCode }) => (
            <CostRow
              key={countryCode + languageCode}
              price={from(SEO_MARKET_MIN_CREDITS)}
            >
              {t("costBreakdown.marketRow", {
                market: seoMarketName(locale, countryCode, languageCode),
              })}
            </CostRow>
          ))}
          {freeChecks > 0 ? (
            <CostRow price={t("costBreakdown.freeTag")}>
              {t("costBreakdown.additionalRow", { count: freeChecks })}
            </CostRow>
          ) : null}
          {runs && runs > 1 ? (
            <CostRow price={from(minimum * runs)}>
              {t("costBreakdown.allRunsRow", { count: runs })}
            </CostRow>
          ) : null}
        </ul>
        <div className="border-border text-muted-foreground space-y-1.5 border-t pt-2 leading-relaxed">
          <p>{t("costBreakdown.formula")}</p>
          {extras.length ? (
            <p>
              {t("costBreakdown.conditional", {
                credits: minimum,
                market: SEO_MARKET_MIN_CREDITS,
              })}
            </p>
          ) : null}
          {focusPlan ? <p>{t("costBreakdown.included")}</p> : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function CostRow({
  price,
  children,
}: {
  price: string;
  children: React.ReactNode;
}) {
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
      <span className="text-muted-foreground min-w-0 wrap-anywhere">
        {children}
      </span>
      <span className="text-foreground shrink-0 font-medium tabular-nums">
        {price}
      </span>
    </li>
  );
}
