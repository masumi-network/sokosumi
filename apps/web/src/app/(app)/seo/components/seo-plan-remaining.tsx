"use client";

import { ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import {
  SEO_LABEL_ITEM_CLASS,
  SEO_LABEL_LINE_CLASS,
  SeoLabelDot,
} from "./seo-label-line";
import type { SeoPlanMessageModel } from "./seo-plan-message-model";
import {
  SEO_ROW_ARROW_CLASS,
  SEO_ROW_BUTTON_CLASS,
  SEO_ROW_LIST_CLASS,
  SeoActionName,
  SeoFoldSummary,
  SeoSeverity,
} from "./seo-shared";
import { type SeoWorkspaceModel, seoActionKey } from "./use-seo-workspace";

/** A fold under the plan's steps, in the weight of the body text. */
const FOLD_CLASS =
  "text-muted-foreground hover:text-foreground -ms-1.5 inline-flex min-h-11 items-center gap-1.5 rounded-md px-1.5 text-xs font-medium";
/** A long list scrolls inside its frame, so the ways forward under it stay on the page. */
const SCROLL_CLASS = "max-h-80 overflow-y-auto";

/**
 * The waiting recommendations of the selected check that no step of the plan names, in place under the plan:
 * a count in its fold, and one row per action that opens the action on the Actions tab. Every row is in the
 * list, none is cut off: where it is long, the list scrolls.
 */
export function SeoPlanRemaining({
  message,
  model,
}: {
  message: SeoPlanMessageModel;
  model: SeoWorkspaceModel;
}) {
  const ui = useTranslations("App.Seo");
  const result = useSeoResultTranslations("App.Seo");
  const { remaining } = message;
  if (!remaining.length) return null;
  const label = ui("planMessage.remaining", { count: remaining.length });
  return (
    <details
      className="border-border border-b"
      data-testid="seo-plan-remaining"
    >
      <SeoFoldSummary className={FOLD_CLASS}>{label}</SeoFoldSummary>
      <ul
        role="list"
        aria-label={label}
        className={cn(
          SEO_ROW_LIST_CLASS,
          "my-2 [--stagger-step:10ms]",
          SCROLL_CLASS,
        )}
      >
        {remaining.map(({ action, severity }) => {
          // The severity of the issue, or the kind of a suggestion, and the effort describe the title in one
          // quiet line. No step of the plan names these, so the plan rated none of them: the line says that
          // the level is the issue's severity.
          const labels = [
            severity ? (
              <SeoSeverity severity={severity} labelled />
            ) : (
              <span>{result(`actions.kind.${action.kind}`)}</span>
            ),
            action.effort !== "unknown" ? (
              <span>{`${result("actions.effort")}: ${result(`priority.${action.effort}`)}`}</span>
            ) : null,
          ].filter(Boolean);
          return (
            <li key={seoActionKey(action)}>
              <button
                type="button"
                data-action-key={seoActionKey(action)}
                className={cn(SEO_ROW_BUTTON_CLASS, "px-3 py-2")}
                onClick={() => model.showAction(seoActionKey(action))}
              >
                <span className="min-w-0 flex-1 gap-3 self-center sm:flex sm:items-center">
                  <SeoActionName
                    title={action.title}
                    pageUrl={action.pageUrl}
                    workspace={model.data}
                  />
                  <span
                    lang="en"
                    className={cn(
                      SEO_LABEL_LINE_CLASS,
                      "text-muted-foreground gap-y-1 text-xs max-sm:mt-1",
                    )}
                  >
                    {labels.map((label, at) => (
                      <span key={at} className={SEO_LABEL_ITEM_CLASS}>
                        {at > 0 ? <SeoLabelDot /> : null}
                        {label}
                      </span>
                    ))}
                  </span>
                </span>
                <ChevronRight className={SEO_ROW_ARROW_CLASS} />
              </button>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
