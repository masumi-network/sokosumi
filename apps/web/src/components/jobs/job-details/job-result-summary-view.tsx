"use client";

import { ChevronRight } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { ExpandableMarkdown } from "@/components/expandable-markdown";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { useLocalizedDateTime } from "@/lib/utils/datetime.client";

import type { ResultSummary, ResultSummaryField } from "./job-result-summary";

const COLLAPSED_COUNT = 5;

function toDateInput(value: string | number): string | number {
  // Unix seconds vs milliseconds.
  return typeof value === "number" && value < 1e12 ? value * 1000 : value;
}

function SummaryFields({
  fields,
  highlightTerm,
}: {
  fields: ResultSummaryField[];
  highlightTerm?: string;
}) {
  const t = useTranslations("Components.Jobs.JobDetails.Output");
  if (fields.length === 0) return null;
  return (
    <dl className="flex flex-col gap-3">
      {fields.map((field) => (
        <div key={field.key} className="flex flex-col gap-1">
          <dt className="text-muted-foreground text-sm font-medium">
            {field.label}
          </dt>
          <dd className="wrap-anywhere">
            {field.long ? (
              <ExpandableMarkdown
                content={field.value}
                className="text-foreground"
                highlightTerm={highlightTerm}
                expandLabel={t("expand")}
                collapseLabel={t("collapse")}
                fadeClassName="to-transparent"
                defaultOpen
              />
            ) : (
              field.value
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export default function JobResultSummaryView({
  summary,
  highlightTerm,
}: {
  summary: ResultSummary;
  highlightTerm?: string;
}) {
  const t = useTranslations("Components.Jobs.JobDetails.Output");
  const formatter = useFormatter();
  const { formatDateWithYear } = useLocalizedDateTime();
  const [showAll, setShowAll] = useState(false);

  const formatDate = (value: string | number) => {
    // 0 or negative is a placeholder, not a 1970 date.
    if (typeof value === "number" && value <= 0) return String(value);
    const date = new Date(toDateInput(value));
    return Number.isNaN(date.getTime())
      ? String(value)
      : formatDateWithYear(date);
  };

  return (
    <div className="flex flex-col gap-3 text-base">
      <SummaryFields fields={summary.fields} highlightTerm={highlightTerm} />
      {summary.kind === "list" ? (
        <div className="flex flex-col gap-3">
          <p className="text-muted-foreground text-sm font-medium">
            {`${summary.label} · ${formatter.number(summary.total)}`}
          </p>
          <ul className="flex flex-col gap-3">
            {(showAll
              ? summary.items
              : summary.items.slice(0, COLLAPSED_COUNT)
            ).map((item, index) => {
              const meta = [
                item.date !== null ? formatDate(item.date) : null,
                ...item.counts.map(
                  (c) => `${formatter.number(c.value)} ${c.label}`,
                ),
              ].filter(Boolean);
              return (
                <li
                  key={index}
                  className="border-border flex flex-col gap-1 rounded-md border p-3"
                >
                  {item.title ? (
                    <p className="text-foreground line-clamp-3 wrap-anywhere">
                      {item.title}
                    </p>
                  ) : null}
                  {meta.length > 0 || item.url ? (
                    <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                      {meta.length > 0 ? <span>{meta.join(" · ")}</span> : null}
                      {item.url ? (
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-foreground font-medium underline underline-offset-2"
                        >
                          {t("open")}
                        </a>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {showAll && summary.total > summary.items.length ? (
            <p className="text-muted-foreground text-xs">
              {t("listTruncated", {
                shown: summary.items.length,
                total: summary.total,
              })}
            </p>
          ) : null}
          {summary.items.length > COLLAPSED_COUNT ? (
            <div className="flex justify-center">
              <Button
                type="button"
                variant="outline"
                className="h-7 rounded-full px-3 text-xs font-semibold"
                onClick={() => setShowAll((v) => !v)}
              >
                {showAll
                  ? t("showLess")
                  : t("showAll", { count: summary.items.length })}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      <Collapsible className="group/raw">
        <CollapsibleTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            className="text-muted-foreground h-7 gap-1 px-1 text-xs"
          >
            <ChevronRight className="size-3.5 transition-transform group-data-[state=open]/raw:rotate-90" />
            {t("rawResponse")}
            <span>
              {t("rawResponseSize", {
                size: formatter.number(summary.sizeBytes / 1024, {
                  minimumFractionDigits: 1,
                  maximumFractionDigits: 1,
                }),
              })}
            </span>
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <pre className="bg-muted app-scrollbar mt-2 max-h-96 overflow-auto rounded-md p-3 font-mono text-xs">
            {summary.pretty}
          </pre>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
