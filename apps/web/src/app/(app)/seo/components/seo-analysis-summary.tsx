"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import {
  SEO_FULL_AUDIT_CREDITS,
  SEO_MAX_FOCUS_PAGES,
  seoFullAuditAutoPages,
} from "@sokosumi/utils";
import { ChevronDown, Globe, Info } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { type seoFocusPlan, seoFocusSite } from "./seo-focus-pages-model";
import { formLines, SEO_MAX_PAGES, type SeoDevice } from "./seo-form-model";
import { SEO_DIALOG_CONTENT_SELECTOR } from "./seo-scroll-dialog";
import { seoMarketName } from "./seo-shared";

/** More keywords than this show as a count. */
const SHOWN_KEYWORDS = 3;

export type SeoAnalysisLimits =
  | { kind: "requests"; count: number }
  | { kind: "free" };

/**
 * What the check will do, in one line: "Full audit · All 2 pages · United States · English". A value the
 * reader did not set is not said: both devices and no typed keyword are the defaults. The fields stay under
 * "Change options".
 * Correction (2026-11-30): the dialog's title names the kind, so the line starts with the pages. A check that reads
 * no search market (the free HTML check) says none: it passes no market and no devices.
 */
export function SeoAnalysisSummary({
  pages,
  scopeName,
  allPages,
  market,
  devices,
  keywords,
  className,
}: {
  pages: number;
  /** The name of a saved page group; null for all pages or a picked page, which the count says alone. */
  scopeName: string | null;
  /** Every page of the Audit: the line reads "All 2 pages", the words of the page picker. */
  allPages: boolean;
  /** The search market of a check that reads one; null where the check reads none, so the line says none. */
  market: { countryCode: string; languageCode: string } | null;
  /** The devices of a check that reads them; none where the check reads none. */
  devices: readonly SeoDevice[];
  /** The keyword field's text, or null for a check that reads no keyword. */
  keywords: string | null;
  className?: string;
}) {
  const t = useTranslations("App.Seo");
  const locale = useLocale();
  const words = keywords === null ? [] : formLines(keywords);
  const parts = [
    allPages
      ? t("allPagesCount", { count: pages })
      : [t("pages.count", { count: pages }), scopeName]
          .filter(Boolean)
          .join("\u00a0·\u00a0"),
    market
      ? seoMarketName(locale, market.countryCode, market.languageCode)
      : null,
    devices.length === 1 ? t(`analysis.${devices[0]}`) : null,
    words.length > SHOWN_KEYWORDS
      ? t("analysis.summary.keywordCount", { count: words.length })
      : words.join(", ") || null,
  ].filter((part): part is string => Boolean(part));
  return (
    <p
      className={className ?? "text-sm break-words"}
      data-testid="seo-analysis-summary"
    >
      {parts.map((part, index) => (
        // Static per render; two parts can share a text ("Desktop" as a keyword and a device).
        <span key={index}>
          {/* Glued to both sides: a line never ends or starts on the dot. */}
          {index ? (
            <span className="text-muted-foreground">{"\u00a0·\u00a0"}</span>
          ) : null}
          <span>{part}</span>
        </span>
      ))}
    </p>
  );
}

/** Clickable market & Search Console pill button that toggles the one-off full audit options drawer. */
export function SeoFullAuditOptionsButton({
  controlsId,
  open,
  onToggle,
  countryCode,
  languageCode,
  googleConnected,
  includeGoogle,
}: {
  controlsId: string;
  open: boolean;
  onToggle: () => void;
  countryCode: string;
  languageCode: string;
  googleConnected: boolean;
  includeGoogle: boolean;
}) {
  const t = useTranslations("App.Seo");
  const locale = useLocale();
  const summary = [
    seoMarketName(locale, countryCode, languageCode),
    googleConnected
      ? t(
          includeGoogle
            ? "analysis.searchConsoleOn"
            : "analysis.searchConsoleOff",
        )
      : null,
  ]
    .filter(Boolean)
    .join("\u00a0·\u00a0");
  return (
    <Button
      type="button"
      variant={open ? "secondary" : "outline"}
      size="sm"
      className={cn(
        "min-h-10 max-w-full justify-between gap-1.5 text-xs font-medium max-sm:w-full md:min-h-8",
        open && "border-foreground",
      )}
      aria-expanded={open}
      aria-controls={controlsId}
      onClick={onToggle}
    >
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <Globe
          aria-hidden="true"
          className="text-muted-foreground size-3.5 shrink-0"
        />
        <span className="sr-only">{t("analysis.options")}: </span>
        <span className="truncate">{summary}</span>
      </span>
      <ChevronDown
        aria-hidden="true"
        className={cn(
          "text-muted-foreground size-3.5 shrink-0 transition-transform duration-150 ease-out motion-reduce:transition-none",
          open && "rotate-180",
        )}
      />
    </Button>
  );
}

/** Calm muted scope footnote for the full audit dialog. */
export function SeoFullAuditScopeNote({
  oneOffFull,
  includeGoogle,
  googleConnected,
  optionsOpen,
  sendsFocus,
  selectedPageCount,
}: {
  oneOffFull: boolean;
  includeGoogle: boolean;
  googleConnected: boolean;
  optionsOpen: boolean;
  sendsFocus: boolean;
  selectedPageCount: number;
}) {
  const t = useTranslations("App.Seo");
  return (
    <div
      className={cn(
        "space-y-1",
        oneOffFull
          ? "text-muted-foreground text-xs leading-relaxed"
          : "text-sm",
      )}
    >
      <p>
        {t("analysis.publicLinkScope", { limit: SEO_MAX_PAGES })}
        {oneOffFull && includeGoogle && googleConnected && !optionsOpen
          ? ` ${t("analysis.googleShared")}`
          : null}
      </p>
      {oneOffFull && !sendsFocus ? (
        <p>
          {t("analysis.relatedPages", {
            count: SEO_MAX_PAGES,
            added: seoFullAuditAutoPages(selectedPageCount),
          })}
        </p>
      ) : null}
    </div>
  );
}

/** Footer price readout: 2-line foreground/muted summary with cost-comparison popover for one-off full audits. */
export function SeoAnalysisPrice({
  monitor,
  oneOffFull,
  focusPlan,
  pages,
  fallbackPrice,
}: {
  monitor: boolean;
  oneOffFull: boolean;
  focusPlan: ReturnType<typeof seoFocusPlan> | null;
  pages: readonly Pick<
    ProjectSeoWorkspace["pages"][number],
    "id" | "url" | "label"
  >[];
  fallbackPrice: string | null;
}) {
  const t = useTranslations("App.Seo");
  const [open, setOpen] = useState(false);
  const [container, setContainer] = useState<HTMLElement>();
  const trigger = useRef<HTMLButtonElement>(null);
  const auditsCount = focusPlan?.audits.length ?? 0;
  if (oneOffFull && focusPlan && auditsCount > 0) {
    const additionalChecksCount = focusPlan.pageCheckPages.length;
    const auditPages = focusPlan.audits.map((audit) => ({
      audit,
      page: pages.find((item) => item.id === audit.focusPageId),
    }));
    const auditUrls = auditPages.flatMap(({ page }) =>
      page ? [page.url] : [],
    );
    return (
      <div className="empty:hidden max-sm:text-center sm:me-auto">
        <div className="flex items-center gap-2 max-sm:justify-center">
          <p
            className="text-foreground text-sm font-semibold tabular-nums"
            aria-live="polite"
          >
            {t("analysis.approxCredits", { credits: focusPlan.credits })}
          </p>
          <Popover
            open={open}
            onOpenChange={(next) => {
              const dialog = trigger.current?.closest(
                SEO_DIALOG_CONTENT_SELECTOR,
              );
              setContainer(dialog instanceof HTMLElement ? dialog : undefined);
              setOpen(next);
            }}
          >
            <PopoverTrigger asChild>
              <button
                ref={trigger}
                type="button"
                className="text-muted-foreground hover:text-foreground focus-visible:text-foreground focus-visible:ring-ring focus-visible:ring-offset-background -my-2 inline-flex min-h-10 items-center gap-1 rounded-sm px-1 text-xs font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:underline md:my-0 md:min-h-8 md:px-0"
              >
                <Info aria-hidden="true" className="size-3.5 shrink-0" />
                <span>{t("analysis.costBreakdown.trigger")}</span>
              </button>
            </PopoverTrigger>
            <PopoverContent
              side="top"
              align="start"
              container={container}
              className="w-80 max-w-(--radix-popover-content-available-width) space-y-2.5 p-3.5 text-left"
            >
              <p className="text-foreground text-xs font-semibold">
                {t("analysis.costBreakdown.title")}
              </p>
              <ul className="space-y-1.5 text-xs">
                {auditPages.map(({ audit, page }) => {
                  const site = page ? seoFocusSite(page.url, auditUrls) : "";
                  return (
                    <li
                      key={audit.focusPageId}
                      className="flex items-baseline justify-between gap-2"
                    >
                      <span className="min-w-0 truncate" title={page?.url}>
                        <span className="text-foreground font-medium">
                          {site}
                        </span>
                        <span className="text-muted-foreground">
                          {"\u00a0·\u00a0"}
                          {t("analysis.costBreakdown.auditRow", {
                            pages: audit.pageIds.length,
                          })}
                        </span>
                      </span>
                      <span className="text-foreground shrink-0 font-medium tabular-nums">
                        {t("analysis.approxCredits", {
                          credits: SEO_FULL_AUDIT_CREDITS,
                        })}
                      </span>
                    </li>
                  );
                })}
                {additionalChecksCount > 0 ? (
                  <li className="flex items-baseline justify-between gap-2">
                    <span className="text-muted-foreground">
                      {t("analysis.costBreakdown.additionalRow", {
                        count: additionalChecksCount,
                      })}
                    </span>
                    <span className="text-foreground shrink-0 font-medium">
                      {t("analysis.costBreakdown.freeTag")}
                    </span>
                  </li>
                ) : null}
              </ul>
              <p className="border-border text-muted-foreground border-t pt-2 text-xs leading-relaxed">
                {t("analysis.costBreakdown.footer", {
                  credits: SEO_FULL_AUDIT_CREDITS,
                  max: SEO_MAX_FOCUS_PAGES,
                })}
              </p>
            </PopoverContent>
          </Popover>
        </div>
        <p
          className="text-muted-foreground text-xs tabular-nums"
          aria-live="polite"
        >
          {t("analysis.fullAuditsSummary", { count: auditsCount })}
          {additionalChecksCount
            ? `\u00a0·\u00a0${t("analysis.additionalChecksFree", {
                count: additionalChecksCount,
              })}`
            : ""}
        </p>
      </div>
    );
  }
  return (
    <p
      className="text-muted-foreground text-sm tabular-nums empty:hidden max-sm:text-center sm:me-auto"
      aria-live="polite"
    >
      {monitor ? null : fallbackPrice}
    </p>
  );
}
