"use client";

import type {
  ProjectSeoWorkspace,
  SeoIntentMismatch,
} from "@sokosumi/core-client";
import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import { SeoDate } from "./seo-date";
import { seoIntentMismatches } from "./seo-intent-mismatches-model";
import {
  SEO_LABEL_ITEM_CLASS,
  SEO_LABEL_LINE_CLASS,
  SeoLabelDot,
} from "./seo-label-line";
import {
  SeoPageLink,
  SeoShowMore,
  seoPageLabel,
  seoPageName,
  seoSiteUrl,
} from "./seo-shared";

/** The rows that show before "Show more": the section stays short over the rest of the tab. */
const SHOWN = 3;

/**
 * Where the pages differ from what the latest full audit read as the product's intent. The names of the fields are
 * in the reader's language; the audit's own sentences are English, as every result of an audit.
 */
export function SeoIntentMismatches({
  workspace,
  className,
}: {
  workspace: ProjectSeoWorkspace;
  className?: string;
}) {
  const t = useTranslations("App.Seo.intentMismatches");
  const titleId = useId();
  const [expanded, setExpanded] = useState(false);
  const result = seoIntentMismatches(workspace);
  if (!result) return null;
  const { findings, observedAt } = result;
  const hidden = findings.length - SHOWN;

  return (
    <div className={className}>
      <section
        aria-labelledby={titleId}
        className={cn(HOLDER_ITEM_CLASS, "min-w-0")}
      >
        <div className="border-border space-y-1 border-b px-4 py-3">
          <h3 id={titleId} className="text-sm font-semibold">
            {t("title")}
          </h3>
          <p className="text-muted-foreground text-xs">
            {t.rich("note", {
              date: () => <SeoDate day value={observedAt} />,
            })}
          </p>
        </div>
        {/* A list without bullets loses its list role in Safari. */}
        <ul role="list" className="divide-border divide-y">
          {(expanded ? findings : findings.slice(0, SHOWN)).map((finding) => (
            <Finding
              key={`${finding.pageUrl}|${finding.kind}|${finding.observed}|${finding.expected}`}
              finding={finding}
              workspace={workspace}
            />
          ))}
        </ul>
        {hidden > 0 ? (
          <div className="border-border border-t pb-1">
            <SeoShowMore
              more={t("showMore", { count: hidden })}
              expanded={expanded}
              onToggle={() => setExpanded((open) => !open)}
            />
          </div>
        ) : null}
      </section>
    </div>
  );
}

function Finding({
  finding,
  workspace,
}: {
  finding: SeoIntentMismatch;
  workspace: ProjectSeoWorkspace;
}) {
  const t = useTranslations("App.Seo.intentMismatches");
  const pages = useTranslations("App.Seo.pages");
  const site = seoSiteUrl(workspace);
  const label = seoPageLabel(workspace, finding.pageUrl);
  return (
    <li>
      <details className="group text-sm">
        <summary className="focus-visible:ring-ring flex cursor-pointer list-none items-start gap-3 rounded-sm px-4 py-2.5 group-open:pb-1 focus-visible:ring-2 focus-visible:ring-inset focus-visible:outline-none [&::-webkit-details-marker]:hidden">
          <span className="min-w-0 flex-1 space-y-1">
            <span
              lang="en"
              className="line-clamp-2 font-medium break-words group-open:line-clamp-none"
            >
              {finding.observed}
            </span>
            <span
              className={cn(
                SEO_LABEL_LINE_CLASS,
                "text-muted-foreground text-xs",
              )}
            >
              <span
                className={cn(
                  SEO_LABEL_ITEM_CLASS,
                  "min-w-0 [overflow-wrap:anywhere]",
                )}
              >
                {label ?? seoPageName(finding.pageUrl, site, pages("home"))}
              </span>
              {[
                t(`kind.${finding.kind}`),
                t(`severity.${finding.severity}`),
                t(`confidence.${finding.confidence}`),
              ].map((text) => (
                <span key={text} className={SEO_LABEL_ITEM_CLASS}>
                  <SeoLabelDot />
                  {text}
                </span>
              ))}
            </span>
          </span>
          <ChevronDown
            aria-hidden
            className="text-muted-foreground mt-0.5 size-4 shrink-0 transition-transform duration-150 ease-out group-open:rotate-180 motion-reduce:transition-none"
          />
        </summary>
        <div className="space-y-3 px-4 pb-3">
          <SeoPageLink url={finding.pageUrl} site={site} label={label} quiet />
          <dl className="space-y-2">
            {(["expected", "impact", "recommendation"] as const).map(
              (field) => (
                <div key={field}>
                  <dt className="text-muted-foreground text-xs">{t(field)}</dt>
                  <dd lang="en" className="break-words">
                    {finding[field]}
                  </dd>
                </div>
              ),
            )}
          </dl>
        </div>
      </details>
    </li>
  );
}
