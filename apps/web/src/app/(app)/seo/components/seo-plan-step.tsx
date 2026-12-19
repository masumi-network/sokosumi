"use client";

import { Check, ChevronDown, EyeOff, RotateCcw } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { SeoCopyButton, useSeoPlanStepInstructions } from "./seo-action-copy";
import { SeoActionTaskButton } from "./seo-action-finding";
import {
  type SeoPlanMessageModel,
  seoPlanExcerpt,
  seoPlanStepReasons,
} from "./seo-plan-message-model";
import { SeoPageText, SeoPriority, SeoSeverity } from "./seo-shared";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/** The state of a step whose actions the reader has started or finished, as the Actions tab names it. */
export const STATE_KEY = {
  done: "implemented",
  started: "task_created",
} as const;
/** A label in front of the plan's own English text, in the reader's language. */
const LABEL_CLASS = "text-foreground font-medium";
/** Evidence lines that only name a record: the dialog resolves them, a plan has no room for them. */
const RECORD_LINE = /^([a-f0-9]{64}|rankingData\.page\.ranked)$/u;
/** The step shows the first evidence lines; the action's dialog has the rest. */
const EVIDENCE_LINES = 3;
/** A finger needs 44px on touch viewports while desktop keeps compact aligned 32px sm controls. */
const TOUCH_CLASS = "max-sm:min-h-11";

type SeoPlanStepItem = SeoPlanMessageModel["steps"][number];

/**
 * One numbered step of the written SEO plan as one native disclosure: the summary toggles the step, and the
 * open body holds the ranked recommendation, its verification, supporting evidence and a copy of its instructions.
 * The plan's lead already says a sentence the step repeats as its reason; the body leaves that one out.
 */
export function SeoPlanStep({
  step,
  index,
  defaultOpen,
  highlighted = false,
  lead,
  model,
  className,
}: {
  step: SeoPlanStepItem;
  /** Only the ordered Priority plan displays a step number. */
  index?: number;
  defaultOpen: boolean;
  /** Highlighted when jumped to from an action popup in the Agent/Chat tab. */
  highlighted?: boolean;
  /** The sentences the plan leads with: a reason that is one of them shows there, not here again. */
  lead: string;
  model: SeoWorkspaceModel;
  /** The row's own inset, where the step stands in a list that is not the plan's card. */
  className?: string;
}) {
  const ui = useTranslations("App.Seo");
  const report = useSeoResultTranslations("App.Seo");
  const format = useFormatter();
  const [open, setOpen] = useState(defaultOpen || highlighted);
  const [dismissing, setDismissing] = useState(false);
  const [prevHighlighted, setPrevHighlighted] = useState(highlighted);
  if (highlighted && !prevHighlighted) {
    setPrevHighlighted(true);
    setOpen(true);
  } else if (!highlighted && prevHighlighted) {
    setPrevHighlighted(false);
  }
  const reason = seoPlanExcerpt(step.why);
  const instructions = useSeoPlanStepInstructions(step);
  // A measurement can cite an older proposed fix. Keep its instructions and evidence grounded in the ranked step.
  const evidence = [
    ...new Set(step.actions.flatMap((action) => action.evidence)),
  ]
    .filter((line) => !RECORD_LINE.test(line))
    .slice(0, EVIDENCE_LINES);
  const leadSentences = new Set(
    Array.from(
      new Intl.Segmenter("en", { granularity: "sentence" }).segment(lead),
      (part) => part.segment.trim(),
    ),
  );
  const repeated = (text: string) =>
    Array.from(
      new Intl.Segmenter("en", { granularity: "sentence" }).segment(text),
      (part) => part.segment.trim(),
    ).every((sentence) => leadSentences.has(sentence));
  const { canEdit } = model.data.availableActions;
  // The reach the worker measured for the step: its pages, of the site's where it counted them, and the search figures.
  const compact = (value: number) =>
    format.number(value, { notation: "compact" });
  const scope = step.scope
    ? [
        step.scope.sitePages
          ? ui("planMessage.scope.pagesOf", {
              pages: step.scope.pages,
              sitePages: step.scope.sitePages,
            })
          : ui("planMessage.scope.pages", { pages: step.scope.pages }),
        step.scope.impressions === undefined
          ? null
          : ui("planMessage.scope.impressions", {
              count: step.scope.impressions,
              value: compact(step.scope.impressions),
            }),
        step.scope.clicks === undefined
          ? null
          : ui("planMessage.scope.clicks", {
              count: step.scope.clicks,
              value: compact(step.scope.clicks),
            }),
      ]
        .filter(Boolean)
        .join(" · ")
    : null;
  const windowDate = step.window
    ? new Date(`${step.window}-01T00:00:00Z`)
    : null;
  const windowLabel =
    windowDate && !Number.isNaN(windowDate.getTime())
      ? format.dateTime(windowDate, {
          month: "long",
          year: "numeric",
          timeZone: "UTC",
        })
      : null;
  async function toggleDismissed(trigger: HTMLButtonElement | null) {
    const scroller = trigger?.closest("main") ?? null;
    const savedTop = scroller ? scroller.scrollTop : window.scrollY;
    const row = trigger?.closest("li") ?? null;
    const siblingSummary =
      (
        row?.nextElementSibling ?? row?.previousElementSibling
      )?.querySelector<HTMLElement>("summary") ?? null;
    const section = row?.closest("section") ?? null;
    setDismissing(true);
    try {
      const ok =
        step.review.kind === "action"
          ? await model.setActionDismissed(step.review.action, !step.dismissed)
          : await model.setReviewDismissed(step.review.target, !step.dismissed);
      if (ok) {
        requestAnimationFrame(() => {
          if (scroller) {
            scroller.scrollTop = savedTop;
          } else {
            window.scrollTo({ top: savedTop, behavior: "instant" });
          }
          const active = document.activeElement;
          if (!active || active === document.body || !active.isConnected) {
            const fallbackTarget = siblingSummary?.isConnected
              ? siblingSummary
              : (section?.querySelector<HTMLElement>(
                  "[data-testid='seo-plan-dismissed'] summary, summary",
                ) ?? null);
            fallbackTarget?.focus({ preventScroll: true });
          }
        });
      }
      return ok;
    } finally {
      setDismissing(false);
    }
  }
  return (
    <li
      data-highlighted={highlighted ? "true" : undefined}
      className={cn(
        "border-border border-b",
        highlighted &&
          "bg-senary ring-ring my-1 rounded-lg px-3 ring-2 ring-inset",
        className,
      )}
    >
      <details
        className="group min-w-0"
        open={open}
        onToggle={(event) => {
          const next = event.currentTarget.open;
          setOpen(next);
          if (highlighted && !next) model.setHighlightedAction?.(null);
        }}
      >
        <summary
          className={cn(
            "hover:bg-accent focus-visible:ring-ring -mx-2 grid min-h-13 cursor-pointer list-none items-stretch gap-3 rounded-md px-2 py-3.5 transition-colors outline-none focus-visible:ring-2 [&::-webkit-details-marker]:hidden",
            index === undefined
              ? "grid-cols-[0.25rem_minmax(0,1fr)_auto]"
              : "grid-cols-[1.5rem_minmax(0,1fr)_auto]",
          )}
        >
          {index === undefined ? (
            <span
              aria-hidden
              className="bg-border rounded-full forced-colors:bg-[CanvasText]"
            />
          ) : (
            <span
              aria-hidden
              className="text-muted-foreground group-open:text-foreground pt-0.5 text-sm font-semibold tabular-nums"
            >
              {step.state === "done" ? <Check className="size-4" /> : index + 1}
            </span>
          )}
          <span className="min-w-0 space-y-1">
            <span
              role="heading"
              aria-level={4}
              lang="en"
              className="text-foreground block text-sm leading-snug font-medium break-words"
            >
              {step.action}
            </span>
            <span className="text-muted-foreground flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs empty:hidden">
              {/* The rating is the worker's own, where it gave one: an unrated step shows none. The severity of the
                  worst issue the step fixes is the check's own: it shows only on an unrated step, so a row has one mark. */}
              {step.priority ? (
                <SeoPriority priority={step.priority} labelled />
              ) : null}
              {seoPlanStepReasons(step).includes("quickFix") ? (
                <span>{ui("planMessage.stepReasons.quickFix")}</span>
              ) : null}
              {scope ? (
                <span
                  className="tabular-nums"
                  data-testid="seo-plan-step-scope"
                >
                  {scope}
                </span>
              ) : null}
              {step.kind ? (
                <span>{ui(`planMessage.kinds.${step.kind}`)}</span>
              ) : null}
              {step.severity && !step.priority ? (
                <SeoSeverity severity={step.severity} labelled />
              ) : null}
              {step.dismissed ? (
                <span>{ui("actions.dismissed.chip")}</span>
              ) : step.state === "open" ? null : (
                <span>{ui(`actions.${STATE_KEY[step.state]}`)}</span>
              )}
              {step.pageUrl ? (
                <SeoPageText url={step.pageUrl} workspace={model.data} />
              ) : null}
            </span>
          </span>
          <ChevronDown
            aria-hidden
            className="text-muted-foreground group-open:text-foreground mt-1 size-4 shrink-0 transition-transform duration-150 ease-out motion-reduce:transition-none group-open:rotate-180"
          />
        </summary>
        <div
          className={cn(
            "space-y-3 ps-0 pe-1 pt-1 pb-6 text-sm leading-relaxed break-words",
            index === undefined ? "sm:ps-4" : "sm:ps-9",
          )}
        >
          {reason.lead && !repeated(reason.lead) && (
            <p lang="en" className="text-foreground max-w-prose">
              {reason.lead}
            </p>
          )}
          {reason.rest && (
            <p lang="en" className="text-muted-foreground">
              {reason.rest}
            </p>
          )}
          {step.order ? (
            <p className="text-muted-foreground max-w-prose">
              <span className={LABEL_CLASS}>{ui("planMessage.order")}</span>{" "}
              <span lang="en">{step.order}</span>
            </p>
          ) : null}
          {step.wording ? (
            <div className="space-y-1.5">
              <p className="text-foreground text-xs font-medium">
                {ui("planMessage.wording")}
              </p>
              <blockquote
                lang="en"
                className="border-control-border text-foreground border-s-2 ps-3"
              >
                {step.wording}
              </blockquote>
            </div>
          ) : null}
          {step.queries?.length ? (
            <p lang="en">
              {report("reportPlan.queries", {
                queries: step.queries.join(", "),
              })}
            </p>
          ) : null}
          {step.ideas?.length ? (
            <div className="space-y-1.5">
              <p className="text-foreground text-xs font-medium">
                {ui("planMessage.ideas")}
              </p>
              <ul lang="en" className="list-disc space-y-1 ps-5">
                {step.ideas.map((idea, at) => (
                  <li key={at}>{idea}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {windowLabel ? (
            <p className="text-xs">
              {ui("planMessage.window", { month: windowLabel })}
            </p>
          ) : null}
          {/* The plan's own words for checking the step. */}
          {step.nextCheck ? (
            <div className="space-y-1">
              <p className="text-foreground text-xs font-medium">
                {ui("planMessage.check")}
              </p>
              <p lang="en">{step.nextCheck}</p>
            </div>
          ) : null}
          {evidence.length > 0 && (
            <div className="max-w-prose space-y-1">
              <p className="text-foreground text-xs font-medium">
                {ui("actions.evidence")}
              </p>
              <ul
                lang="en"
                className="text-muted-foreground list-disc space-y-1 ps-5 text-xs"
              >
                {evidence.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
          )}
          {!step.dismissed && step.actions.length > 1 ? (
            <ul
              role="list"
              className="border-border divide-border divide-y rounded-lg border"
            >
              {step.actions.map((action) => (
                <li
                  key={`${action.observationId}:${action.id}`}
                  className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-3 py-2"
                >
                  <span
                    lang="en"
                    className="min-w-0 flex-1 text-xs font-medium break-words"
                  >
                    {action.title}
                  </span>
                  <SeoActionTaskButton action={action} model={model} />
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {!step.dismissed && step.actions.length === 1 ? (
              <SeoActionTaskButton
                action={step.actions[0]}
                model={model}
                className={TOUCH_CLASS}
              />
            ) : null}
            <SeoCopyButton
              text={instructions}
              label={ui("actions.copyInstructions")}
              ariaLabel={ui("actions.copyInstructionsFor", {
                title: step.action,
              })}
              className={TOUCH_CLASS}
            />
            {canEdit ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className={cn(
                  "text-muted-foreground hover:text-foreground ms-auto",
                  TOUCH_CLASS,
                )}
                loading={dismissing}
                disabled={model.pending && !dismissing}
                title={step.dismissed ? undefined : ui("actions.dismissHint")}
                onClick={(event) => void toggleDismissed(event.currentTarget)}
              >
                {step.dismissed ? (
                  <RotateCcw aria-hidden className="size-3.5" />
                ) : (
                  <EyeOff aria-hidden className="size-3.5" />
                )}
                {step.dismissed
                  ? ui("actions.dismissed.restore")
                  : ui("actions.dismiss")}
              </Button>
            ) : null}
          </div>
        </div>
      </details>
    </li>
  );
}
