"use client";

import { ChevronDown, Compass } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { seoActionsByLever, seoOtherDestinations } from "./seo-action-counts";
import { SeoActionDialog } from "./seo-agent-steps";
import { seoOverviewModel } from "./seo-overview-model";
import {
  type SeoPlanLeverKey,
  type SeoPlanLeverSummary,
  type SeoPlanMessageModel,
} from "./seo-plan-message-model";
import { SeoPlanPosture } from "./seo-plan-posture";
import { SeoPlanStepDialog } from "./seo-plan-step-dialog";
import { seoSiteUrl } from "./seo-shared";
import type { useSelectedSeoPlan } from "./use-selected-seo-plan";
import { type SeoWorkspaceModel, seoActionKey } from "./use-seo-workspace";

/**
 * The plan's reasoning on the Actions tab: the audit signals behind it and its strategic focus areas, folded
 * above the queue. The chat keeps a short summary of the plan; the detail lives here, next to the actions it
 * explains. A focus area opens the queue filtered to it. Under a focus area filter it speaks about that area only.
 */
export function SeoPlanFocusAreas({
  model,
  message,
  report,
  focus = null,
  embedded = false,
}: {
  model: SeoWorkspaceModel;
  message: SeoPlanMessageModel;
  /** The report the plan belongs to: a question about a focus area goes to its chat, in the chat sheet. */
  report: ReturnType<typeof useSelectedSeoPlan>["report"];
  /** The focus area the queue is filtered to: the block then holds that area's reasoning and nothing else. */
  focus?: SeoPlanLeverKey | null;
  /** Inside the Priority plan card, as its last row: no card of its own. */
  embedded?: boolean;
}) {
  const ui = useTranslations("App.Seo");
  const reportText = useSeoResultTranslations("App.Seo");
  const [open, setOpen] = useState(false);
  // Under a focus area filter its reasoning is open: it is the one thing the block holds.
  const [openLever, setOpenLever] = useState<string | null>(focus);
  const [inspectedActionKey, setInspectedActionKey] = useState<string | null>(
    null,
  );
  const [inspectedStepRef, setInspectedStepRef] = useState<{
    index: number;
    lever: SeoPlanLeverKey | null;
  } | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const dialogTriggerRef = useRef<HTMLElement | null>(null);
  const jumpingRef = useRef(false);

  const overview = seoOverviewModel(model.data);
  const actionsByLever = seoActionsByLever(model, message, reportText);
  const destinations = seoOtherDestinations(model, message);
  const inspectedAction = inspectedActionKey
    ? model.data.actions.find(
        (action) => seoActionKey(action) === inspectedActionKey,
      )
    : undefined;
  if (inspectedActionKey && !inspectedAction) setInspectedActionKey(null);
  const inspectedStep = inspectedStepRef
    ? message.steps.find((step) => step.index === inspectedStepRef.index)
    : undefined;
  if (inspectedStepRef && !inspectedStep) setInspectedStepRef(null);

  const activeLevers = message.levers.filter(
    (lever) => lever.status === "in_plan" && !lever.allStepsDismissed,
  );
  const focusLever = focus
    ? message.levers.find((lever) => lever.lever === focus)
    : undefined;
  // The plan did not weigh the filtered area: it has nothing to say about it.
  if (focus ? !focusLever : !message.levers.length && !message.insights.length)
    return null;
  const shownLevers = focusLever ? [focusLever] : message.levers;

  const openFocus = (lever: SeoPlanLeverKey | null) => {
    if (
      lever &&
      !actionsByLever[lever] &&
      destinations[lever]?.kind === "promotion"
    ) {
      model.showStrategy(true);
      return;
    }
    if (lever && actionsByLever[lever]) model.setShownStrategy?.("list");
    else if (
      lever &&
      destinations[lever]?.kind === "dismissed" &&
      model.requestedSection
    )
      model.requestedSection.current = "dismissed";
    void model.setFilters({
      tab: "actions",
      actions: "fixes",
      focus: lever,
      category: null,
      actionsPage: null,
    });
  };

  const planChat =
    model.data.auditId && report && report.auditPlanChatAvailable !== false
      ? {
          observationId: report.id,
          audience: report.auditPlanAudience ?? ("public" as const),
        }
      : undefined;
  const askQuestion =
    planChat && report?.auditPlanAudience !== "task"
      ? (question: string) => model.openChat(question, planChat)
      : undefined;
  const askLever = planChat
    ? (lever: SeoPlanLeverSummary) => {
        const leverName = ui(`planMessage.levers.${lever.lever}`);
        model.openChat(
          report?.auditPlanAudience === "task"
            ? ui("planMessage.discuss")
            : lever.status === "in_plan"
              ? ui("planMessage.posture.askActiveLeverDraft", {
                  lever: leverName,
                })
              : ui("planMessage.posture.askLeverDraft", { lever: leverName }),
          planChat,
        );
      }
    : undefined;

  const returnFocus = (event: Event) => {
    event.preventDefault();
    if (jumpingRef.current) {
      jumpingRef.current = false;
      return;
    }
    const trigger = dialogTriggerRef.current;
    (trigger?.isConnected ? trigger : triggerRef.current)?.focus();
  };

  return (
    <>
      <Collapsible open={open} onOpenChange={setOpen}>
        <div
          ref={rootRef}
          data-testid="seo-plan-focus-areas"
          className={
            embedded
              ? "border-border -mx-4 mt-3 -mb-4 min-w-0 border-t sm:-mx-5 sm:-mb-5"
              : cn(HOLDER_ITEM_CLASS, "min-w-0 rounded-xl")
          }
        >
          <CollapsibleTrigger asChild>
            <button
              ref={triggerRef}
              type="button"
              className={cn(
                "hover:bg-accent focus-visible:ring-ring flex w-full items-center gap-2 px-4 py-3 text-left text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset max-sm:min-h-11",
                embedded
                  ? "rounded-b-lg data-[state=open]:rounded-none sm:px-5"
                  : "rounded-xl",
              )}
            >
              <Compass
                aria-hidden
                className="text-muted-foreground size-4 shrink-0"
              />
              <span className="text-foreground shrink-0 font-medium">
                {focusLever
                  ? ui("planMessage.focusAreas.titleFor", {
                      lever: ui(`planMessage.levers.${focusLever.lever}`),
                    })
                  : ui("planMessage.focusAreas.title")}
              </span>
              {focusLever ? (
                <span
                  lang="en"
                  className="text-muted-foreground min-w-0 truncate text-xs"
                >
                  {focusLever.why}
                </span>
              ) : (
                <span className="text-muted-foreground min-w-0 truncate text-xs tabular-nums">
                  {ui("planMessage.focusAreas.summary", {
                    areas: activeLevers.length,
                  })}
                </span>
              )}
              <ChevronDown
                aria-hidden
                className={cn(
                  "text-muted-foreground ms-auto size-4 shrink-0 transition-transform duration-200 motion-reduce:transition-none",
                  open && "rotate-180",
                )}
              />
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent
            className={cn(
              "space-y-6 px-4 pb-5 [&>section:first-child]:border-t-0 [&>section:first-child]:pt-0",
              embedded && "sm:px-5",
            )}
          >
            <SeoPlanPosture
              levers={shownLevers}
              siteUrl={seoSiteUrl(model.data)}
              openLever={openLever}
              onOpenLeverChange={setOpenLever}
              destinations={destinations}
              actionsByLever={actionsByLever}
              onOpenCategoryActions={focus ? undefined : openFocus}
              onInspectAction={(action, trigger) => {
                dialogTriggerRef.current = trigger;
                jumpingRef.current = false;
                setInspectedStepRef(null);
                setInspectedActionKey(seoActionKey(action));
              }}
              onInspectStep={(step, lever, trigger) => {
                dialogTriggerRef.current = trigger;
                jumpingRef.current = false;
                setInspectedActionKey(null);
                setInspectedStepRef({ index: step.index, lever });
              }}
              onAskQuestion={askQuestion}
              onAskLever={askLever}
            />
          </CollapsibleContent>
        </div>
      </Collapsible>

      <SeoActionDialog
        action={inspectedAction}
        severity={
          inspectedAction ? overview.actionSeverity(inspectedAction) : null
        }
        model={model}
        onClose={() => setInspectedActionKey(null)}
        onCloseAutoFocus={returnFocus}
        onShowInActions={
          inspectedAction
            ? () => {
                const key = seoActionKey(inspectedAction);
                jumpingRef.current = true;
                setInspectedActionKey(null);
                model.highlightAction(key);
              }
            : undefined
        }
      />
      <SeoPlanStepDialog
        step={inspectedStep}
        model={model}
        onClose={() => setInspectedStepRef(null)}
        onCloseAutoFocus={returnFocus}
        onShowInActions={
          inspectedStepRef
            ? () => {
                const { lever } = inspectedStepRef;
                jumpingRef.current = true;
                setInspectedStepRef(null);
                openFocus(lever);
              }
            : undefined
        }
      />
    </>
  );
}
