"use client";

import { ArrowRight, EyeOff, RotateCcw } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { SeoCopyButton, useSeoPlanStepInstructions } from "./seo-action-copy";
import {
  type SeoPlanMessageModel,
  seoPlanExcerpt,
} from "./seo-plan-message-model";
import {
  SeoMetaLine,
  SeoPageLink,
  SeoPriority,
  seoPageLabel,
  seoSiteUrl,
} from "./seo-shared";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

type SeoPlanStepItem = SeoPlanMessageModel["steps"][number];

/**
 * Details dialog for priority plan steps that do not map to a single saved rule action
 * (such as Content, Internal links, Authority, and Measurement steps), aligned with SeoActionDialog.
 */
export function SeoPlanStepDialog({
  step,
  model,
  onClose,
  onCloseAutoFocus,
  onShowInActions,
}: {
  step: SeoPlanStepItem | undefined;
  model: SeoWorkspaceModel;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  /** Opens the Actions tab filtered to this step's focus area. */
  onShowInActions?: () => void;
}) {
  return (
    <Dialog
      open={Boolean(step)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {step ? (
        <DialogContent
          className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-y-auto overscroll-contain p-0 outline-none sm:max-w-xl"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement | null)?.focus();
          }}
          onCloseAutoFocus={onCloseAutoFocus}
          aria-describedby={undefined}
        >
          <SeoPlanStepDetail
            step={step}
            model={model}
            onClose={onClose}
            onShowInActions={onShowInActions}
          />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

function SeoPlanStepDetail({
  step,
  model,
  onClose,
  onShowInActions,
}: {
  step: SeoPlanStepItem;
  model: SeoWorkspaceModel;
  onClose: () => void;
  onShowInActions?: () => void;
}) {
  const ui = useTranslations("App.Seo");
  const report = useSeoResultTranslations("App.Seo");
  const format = useFormatter();
  const [dismissing, setDismissing] = useState(false);
  const instructions = useSeoPlanStepInstructions(step);
  const reason = seoPlanExcerpt(step.why);
  const { canEdit } = model.data.availableActions;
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

  async function toggleDismissed() {
    setDismissing(true);
    try {
      const ok =
        step.review.kind === "action"
          ? await model.setActionDismissed(step.review.action, !step.dismissed)
          : await model.setReviewDismissed(step.review.target, !step.dismissed);
      if (ok) onClose();
    } finally {
      setDismissing(false);
    }
  }

  return (
    <>
      <div className="space-y-2 border-b px-6 pt-6 pb-4">
        <DialogTitle
          lang="en"
          className="pe-8 text-lg leading-snug font-semibold break-words"
        >
          {step.action}
        </DialogTitle>
        <SeoMetaLine
          className="text-xs"
          items={[
            [
              "page",
              step.pageUrl ? (
                <SeoPageLink
                  key="page"
                  quiet
                  url={step.pageUrl}
                  site={seoSiteUrl(model.data)}
                  label={seoPageLabel(model.data, step.pageUrl)}
                />
              ) : null,
            ],
            [
              "kind",
              step.kind ? (
                <span key="kind">{ui(`planMessage.kinds.${step.kind}`)}</span>
              ) : null,
            ],
            [
              "priority",
              step.priority ? (
                <SeoPriority key="priority" priority={step.priority} labelled />
              ) : null,
            ],
            [
              "scope",
              scope ? (
                <span key="scope" className="tabular-nums">
                  {scope}
                </span>
              ) : null,
            ],
          ]}
        />
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-6 py-5 text-sm leading-relaxed break-words">
        {reason.lead ? (
          <p lang="en" className="text-foreground max-w-prose">
            {reason.lead}
          </p>
        ) : null}
        {reason.rest ? (
          <p lang="en" className="text-muted-foreground max-w-prose">
            {reason.rest}
          </p>
        ) : null}
        {step.order ? (
          <p className="text-muted-foreground max-w-prose">
            <span className="text-foreground font-medium">
              {ui("planMessage.order")}
            </span>{" "}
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
          <p lang="en" className="text-muted-foreground">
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
          <p className="text-muted-foreground text-xs">
            {ui("planMessage.window", { month: windowLabel })}
          </p>
        ) : null}
        {step.nextCheck ? (
          <div className="space-y-1">
            <p className="text-foreground text-xs font-medium">
              {ui("planMessage.check")}
            </p>
            <p lang="en" className="text-muted-foreground max-w-prose">
              {step.nextCheck}
            </p>
          </div>
        ) : null}
      </div>

      <div className="bg-senary border-border flex flex-col-reverse flex-wrap items-stretch gap-2 border-t px-6 py-4 sm:flex-row sm:items-center">
        <SeoCopyButton
          text={instructions}
          label={ui("actions.copyInstructions")}
          ariaLabel={ui("actions.copyInstructionsFor", {
            title: step.action,
          })}
          className="max-sm:min-h-11"
        />
        {onShowInActions ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="max-sm:min-h-11"
            onClick={onShowInActions}
          >
            {ui("planMessage.posture.showInActions")}
            <ArrowRight aria-hidden className="size-3.5" />
          </Button>
        ) : null}
        {canEdit ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="text-muted-foreground hover:text-foreground max-sm:min-h-11 sm:ms-auto"
            loading={dismissing}
            disabled={model.pending && !dismissing}
            title={step.dismissed ? undefined : ui("actions.dismissHint")}
            onClick={() => void toggleDismissed()}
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
    </>
  );
}
