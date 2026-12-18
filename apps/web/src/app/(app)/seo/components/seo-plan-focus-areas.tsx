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
import { SeoActionDialog } from "./seo-agent-steps";
import { currentDiscoveryResult } from "./seo-audit-discovery";
import { seoOverviewModel } from "./seo-overview-model";
import { SeoPlanInsights } from "./seo-plan-brief";
import {
  type SeoPlanLeverKey,
  type SeoPlanLeverSummary,
  type SeoPlanMessageModel,
  seoActionLever,
  seoEvidenceLever,
  seoStepLeverMap,
} from "./seo-plan-message-model";
import { SeoPlanPosture } from "./seo-plan-posture";
import { SeoPlanStepDialog } from "./seo-plan-step-dialog";
import { seoSiteUrl } from "./seo-shared";
import { seoWorklistEvidence } from "./seo-worklist-evidence";
import type { useSelectedSeoPlan } from "./use-selected-seo-plan";
import { type SeoWorkspaceModel, seoActionKey } from "./use-seo-workspace";

/**
 * The plan's reasoning on the Actions tab: the audit signals behind it and its strategic focus areas, folded
 * above the queue. The chat keeps a short summary of the plan; the detail lives here, next to the actions it
 * explains. A focus area opens the queue filtered to it.
 */
export function SeoPlanFocusAreas({
  model,
  message,
  report,
}: {
  model: SeoWorkspaceModel;
  message: SeoPlanMessageModel;
  /** The report the plan belongs to: a question about a focus area goes to its chat, in the chat sheet. */
  report: ReturnType<typeof useSelectedSeoPlan>["report"];
}) {
  const ui = useTranslations("App.Seo");
  const reportText = useSeoResultTranslations("App.Seo");
  const [open, setOpen] = useState(false);
  const [openLever, setOpenLever] = useState<string | null>(null);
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
  const stepLeverByActionKey = seoStepLeverMap(message);
  const searchResult = currentDiscoveryResult(
    model.data,
    Boolean(model.filters.pageId || model.filters.scopeId),
  );
  const worklistEvidence = seoWorklistEvidence(
    model.data,
    searchResult,
    overview.actions,
    reportText,
    model.reviewDismissals,
  );
  const moreActionsByLever: Partial<Record<SeoPlanLeverKey, number>> = {};
  for (const action of overview.actions) {
    if (
      action.status === "implemented" ||
      action.status === "verified" ||
      message.linkedActionKeys.has(seoActionKey(action))
    ) {
      continue;
    }
    const lever = seoActionLever(
      action,
      model.data.findings,
      stepLeverByActionKey,
    );
    moreActionsByLever[lever] = (moreActionsByLever[lever] ?? 0) + 1;
  }
  for (const item of worklistEvidence) {
    const lever = seoEvidenceLever(item);
    moreActionsByLever[lever] = (moreActionsByLever[lever] ?? 0) + 1;
  }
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
  if (!message.levers.length && !message.insights.length) return null;

  const openFocus = (lever: SeoPlanLeverKey | null) => {
    void model.setFilters({
      tab: "actions",
      focus: lever,
      category: null,
      actionsPage: null,
    });
  };

  const selectSignalLever = (lever: SeoPlanLeverKey) => {
    setOpenLever(lever);
    requestAnimationFrame(() => {
      const target = rootRef.current?.querySelector(
        `[data-testid="seo-plan-lever-detail-${lever}"]`,
      );
      if (target instanceof HTMLElement) {
        target.scrollIntoView({ behavior: "smooth", block: "nearest" });
        target.focus({ preventScroll: true });
      }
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
          className={cn(HOLDER_ITEM_CLASS, "min-w-0 rounded-xl")}
        >
          <CollapsibleTrigger asChild>
            <button
              ref={triggerRef}
              type="button"
              className="hover:bg-accent focus-visible:ring-ring flex w-full items-center gap-2 rounded-xl px-4 py-3 text-left text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset max-sm:min-h-11"
            >
              <Compass
                aria-hidden
                className="text-muted-foreground size-4 shrink-0"
              />
              <span className="text-foreground font-medium">
                {ui("planMessage.focusAreas.title")}
              </span>
              <span className="text-muted-foreground min-w-0 truncate text-xs tabular-nums">
                {ui("planMessage.focusAreas.summary", {
                  areas: activeLevers.length,
                  signals: message.insights.length,
                })}
              </span>
              <ChevronDown
                aria-hidden
                className={cn(
                  "text-muted-foreground ms-auto size-4 shrink-0 transition-transform duration-200 motion-reduce:transition-none",
                  open && "rotate-180",
                )}
              />
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-6 px-4 pb-5 [&>section:first-child]:border-t-0 [&>section:first-child]:pt-0">
            <SeoPlanInsights
              insights={message.insights}
              levers={message.levers}
              onSelectLever={selectSignalLever}
            />
            <SeoPlanPosture
              levers={message.levers}
              siteUrl={seoSiteUrl(model.data)}
              openLever={openLever}
              onOpenLeverChange={setOpenLever}
              moreActionsByLever={moreActionsByLever}
              onOpenCategoryActions={openFocus}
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
