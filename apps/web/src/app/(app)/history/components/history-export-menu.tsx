"use client";

import { Download } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import type { HistoryFilters } from "@/app/history/utils/history-filters";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { POPOVER_ROW_CLASS } from "@/components/ui/popover-row-classes";
import { useCoreNetwork } from "@/contexts/core-network-context";
import { PREPROD } from "@/lib/network/network-choice";
import { cn } from "@/lib/utils";
import {
  buildExportHref,
  type ExportRange,
  lastDaysRange,
  monthRange,
  namedMonthRange,
} from "../utils/history-export";

/**
 * Export the ledger as CSV for a preset, a named month or any date range.
 * Every choice is a plain link to the download route, so there is no client
 * fetch: the browser streams the file straight to disk.
 */
export function HistoryExportMenu({ filters }: { filters: HistoryFilters }) {
  const t = useTranslations("App.TransactionHistory.Export");
  const network = useCoreNetwork();
  const hrefFor = (range: ExportRange) =>
    buildExportHref(range, filters, network === PREPROD ? network : undefined);
  const titleId = useId();
  const [custom, setCustom] = useState<ExportRange>({ from: "", to: "" });
  const now = new Date();
  const presets: Array<{ label: string; range: ExportRange }> = [
    { label: t("lastMonth"), range: monthRange(now, 1) },
    { label: t("thisMonth"), range: monthRange(now, 0) },
    { label: t("last30Days"), range: lastDaysRange(now, 30) },
  ];
  const customValid =
    custom.from !== "" && custom.to !== "" && custom.from <= custom.to;

  return (
    <Popover>
      <PopoverTrigger asChild>
        {/* On a phone it is an icon, like Filters beside it, so the search
            keeps room for its placeholder; both are 40px tap targets there. */}
        <Button
          variant="outline"
          size="sm"
          className="max-sm:h-10 max-sm:min-w-10"
        >
          <Download className="size-4" aria-hidden />
          <span className="max-sm:sr-only">{t("button")}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-labelledby={titleId}
        className="flex w-72 flex-col gap-3"
      >
        <p id={titleId} className="text-sm font-medium">
          {t("title")}
        </p>
        <div className="flex flex-col gap-1">
          {presets.map((preset) => (
            <Button
              key={preset.label}
              asChild
              variant="ghost"
              size="sm"
              className={cn(POPOVER_ROW_CLASS, "justify-start")}
            >
              <a href={hrefFor(preset.range)} download>
                {preset.label}
              </a>
            </Button>
          ))}
        </div>
        <div className="border-border flex flex-col gap-2 border-t pt-3">
          <Label htmlFor="export-month">{t("month")}</Label>
          <Input
            id="export-month"
            type="month"
            onChange={(event) => {
              const range = namedMonthRange(event.target.value);
              if (range) setCustom(range);
            }}
          />
          <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1">
              <Label htmlFor="export-from">{t("from")}</Label>
              <Input
                id="export-from"
                type="date"
                value={custom.from}
                onChange={(event) =>
                  setCustom({ ...custom, from: event.target.value })
                }
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="export-to">{t("to")}</Label>
              <Input
                id="export-to"
                type="date"
                value={custom.to}
                onChange={(event) =>
                  setCustom({ ...custom, to: event.target.value })
                }
              />
            </div>
          </div>
          <Button
            asChild
            size="sm"
            className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
          >
            <a
              href={customValid ? hrefFor(custom) : undefined}
              download
              aria-disabled={!customValid}
            >
              {t("download")}
            </a>
          </Button>
        </div>
        <p className="text-muted-foreground text-xs">{t("filtersNote")}</p>
      </PopoverContent>
    </Popover>
  );
}
