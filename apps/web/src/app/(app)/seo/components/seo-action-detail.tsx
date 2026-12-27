"use client";

import type { ProjectSeoAction } from "@sokosumi/core-client";
import { ArrowRight, SearchCheck } from "lucide-react";
import Link from "next/link";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { type ReactNode, useId, useState } from "react";
import { taskHref } from "@/app/tasks/utils/task-href";
import { Button } from "@/components/ui/button";
import { DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { SeoCopyButton, useSeoActionInstructions } from "./seo-action-copy";
import {
  DetailPart,
  SeoActionDismiss,
  SeoActionEvidence,
  SeoActionVerify,
} from "./seo-action-evidence";
import { SeoActionTaskButton, useSeoActionFinding } from "./seo-action-finding";
import { SeoActionImpact } from "./seo-action-impact";
import { SeoBriefFollowUp, SeoBriefPagePriority } from "./seo-brief-summary";
import { seoFollowUpText } from "./seo-followup-review";
import { type SeoIssueSeverity, seoOverviewModel } from "./seo-overview-model";
import { seoActionPlanPriority } from "./seo-report-plan-model";
import { seoCheckAttentionNote } from "./seo-setup-model";
import {
  SEO_SEVERITY_MARK_CLASS,
  SeoMetaLine,
  SeoPageLink,
  SeoSource,
  SeoTooltip,
  seoPageLabel,
  seoSiteUrl,
} from "./seo-shared";
import { useSeoActionCheck } from "./use-seo-action-check";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const ACTION_KIND_TOOLTIP = {
  fix: "tooltips.actionKindFix",
  opportunity: "tooltips.actionKindOpportunity",
} as const;

const ACTION_EFFORT_TOOLTIP = {
  low: "tooltips.actionEffortLow",
  medium: "tooltips.actionEffortMedium",
  high: "tooltips.actionEffortHigh",
} as const;

const ACTION_STATUS_TOOLTIP = {
  recommended: "tooltips.actionStatusRecommended",
  task_created: "tooltips.actionStatusTaskCreated",
  implemented: "tooltips.actionStatusImplemented",
  verified: "tooltips.actionStatusVerified",
} as const;

/**
 * The tint of the severity chip and the found line follows the severity: the orange of an issue, the grey of a minor
 * one or a suggestion, as the dot of the severity label.
 */
const TINT: Record<SeoIssueSeverity | "none", { fill: string; edge: string }> =
  {
    critical: { fill: "bg-chart-2-quinary", edge: "border-chart-2" },
    major: { fill: "bg-chart-2-quinary", edge: "border-chart-2" },
    minor: { fill: "bg-chart-5-quinary", edge: "border-chart-5" },
    none: { fill: "bg-chart-5-quinary", edge: "border-chart-5" },
  };

/**
 * An action in the dialog of the Agent tab: a head with the title first, then its page and its facts; a body in
 * titled parts, the change before its reasons and the evidence; and the buttons in a bar at the foot. The details
 * show at once; a dialog has the room a row does not.
 */
export function SeoActionDetail({
  action,
  model,
  severity,
  onShowInActions,
}: {
  action: ProjectSeoAction;
  model: SeoWorkspaceModel;
  severity: SeoIssueSeverity | null;
  /** Optional jump to the Actions tab highlighting this action when opened from the Agent/Chat tab. */
  onShowInActions?: () => void;
}) {
  const t = useTranslations("App.Seo");
  const locale = useLocale();
  const format = useFormatter();
  const finding = useSeoActionFinding(action, model);
  const check = useSeoActionCheck(action, model);
  const checkNoteId = useId();
  const [busy, setBusy] = useState<"review" | "check" | null>(null);
  async function runBusy(
    kind: "review" | "check",
    task: () => Promise<unknown> | undefined,
  ) {
    setBusy(kind);
    try {
      await task();
    } finally {
      setBusy((current) => (current === kind ? null : current));
    }
  }
  // This note says where to move the waiting check on.
  const checkAttention =
    check.target.ok && check.canRequest ? check.attention : null;
  const instructions = useSeoActionInstructions(action, finding);
  const rankedKeywordsRef = "rankingData.page.ranked";
  const references = action.decision
    ? action.evidence.filter(
        (line) => line === rankedKeywordsRef || /^[a-f0-9]{64}$/u.test(line),
      )
    : [];
  const overview = seoOverviewModel(model.data);
  const problem = overview.actionProblem(action);
  // The issues the action fixes, each with its own evidence and its own Dismiss: the action stays.
  const findings = overview.actionFindings(action);
  // One finding stands open with its own evidence: the list below holds only what it does not say.
  const shownEvidence = findings.length === 1 ? findings[0]!.evidence : [];
  const observations = action.evidence.filter(
    (line) => !references.includes(line) && !shownEvidence.includes(line),
  );
  if (references.includes(rankedKeywordsRef))
    observations.push(t("actions.rankingEvidence"));
  const page = model.data.pages.find((item) => item.url === action.pageUrl);
  const followUp = model.brief?.data?.followUps?.find(
    (item) => item.pageId === page?.id,
  );
  const hasSource = model.data.observations.some(
    (item) => item.id === action.observationId && item.sourceTaskId,
  );
  const tint = TINT[severity ?? "none"];
  const effort = `${t("actions.effort")}: ${t(`actions.effortLevel.${action.effort}`)}`;
  // Dismissed is a reader's decision, not a state a check confirmed: it says so apart from the status chips.
  const dismissed = action.dismissed === true;
  // The plan's own rating of the step this action belongs to. A dismissed action is no step of the plan any more.
  const priority = dismissed ? null : seoActionPlanPriority(model.data, action);
  const kindTooltip =
    action.kind === "fix" || action.kind === "opportunity"
      ? t(ACTION_KIND_TOOLTIP[action.kind])
      : undefined;
  const statusTooltip =
    action.status === "recommended" ||
    action.status === "task_created" ||
    action.status === "implemented" ||
    action.status === "verified"
      ? t(ACTION_STATUS_TOOLTIP[action.status])
      : undefined;
  const effortTooltip =
    action.effort === "low" ||
    action.effort === "medium" ||
    action.effort === "high"
      ? t(ACTION_EFFORT_TOOLTIP[action.effort])
      : undefined;
  return (
    <>
      {/* The top padding keeps the close button clear of the title. */}
      <div className="space-y-2 border-b px-6 pt-6 pb-4">
        <DialogTitle
          lang="en"
          className="pe-8 text-lg leading-snug font-semibold break-words"
        >
          {action.title}
        </DialogTitle>
        {/* Where the action applies and where it comes from: one quiet line under the title. */}
        <SeoMetaLine
          className="text-xs"
          items={[
            [
              "page",
              <SeoPageLink
                key="page"
                quiet
                url={action.pageUrl}
                site={seoSiteUrl(model.data)}
                label={seoPageLabel(model.data, action.pageUrl)}
              />,
            ],
            [
              "source",
              // Without a result to open, the part leaves the line: no dot before nothing.
              hasSource ? (
                // With its words as children the hit area grows only down, so it never covers the page link on the
                // line above when the line wraps.
                <SeoSource
                  key="source"
                  named
                  observationId={action.observationId}
                  workspace={model.data}
                >
                  {t("timeline.viewResults")}
                </SeoSource>
              ) : null,
            ],
          ]}
        />
        {/* The severity of the issue, the plan's rating of its step, the state and the effort describe the action;
            they stand under its page, not over its title. */}
        <div lang={locale} className="flex flex-wrap items-center gap-1.5">
          {severity ? (
            <Chip
              tooltip={t(`severityHint.${severity}`)}
              tooltipLang={locale}
              className={tint.fill}
              mark={SEO_SEVERITY_MARK_CLASS[severity]}
            >
              {t("issueSeverity.label")}: {t(`issueSeverity.${severity}`)}
            </Chip>
          ) : (
            <Chip
              tooltip={kindTooltip}
              className="text-muted-foreground border"
            >
              {t(
                action.id.startsWith("gsc:query:")
                  ? "actions.querySuggestion"
                  : `actions.kind.${action.kind}`,
              )}
            </Chip>
          )}
          {priority ? (
            <Chip
              tooltip={t(`planMessage.priorityHint.${priority}`)}
              tooltipLang={locale}
              className="text-muted-foreground border"
            >
              <span lang={locale}>
                {t("planMessage.priorityName")}:{" "}
                {t(`planMessage.priority.${priority}`)}
              </span>
            </Chip>
          ) : null}
          {action.status !== "recommended" &&
          action.status !== "needs_review" ? (
            <Chip
              tooltip={statusTooltip}
              className="text-muted-foreground border"
            >
              {t(`actions.${action.status}`)}
            </Chip>
          ) : null}
          {/* What a later check of this page read, as Core read the rule the fix names. A check that was only
              requested, or that finished without reading the rule, says nothing and shows nothing. */}
          {check.result && check.resultAt ? (
            <Chip
              tooltip={t("fixCheck.help")}
              className={
                check.result === "fixed"
                  ? "bg-chart-3-quinary border-border"
                  : cn(tint.fill, tint.edge)
              }
            >
              {t(`fixCheck.${check.result}`, {
                day: format.dateTime(check.resultAt, {
                  dateStyle: "medium",
                  timeZone: "UTC",
                }),
              })}
            </Chip>
          ) : null}
          {action.effort !== "unknown" && (
            <Chip
              tooltip={effortTooltip}
              className="bg-muted text-muted-foreground"
            >
              {effort}
            </Chip>
          )}
          {dismissed && (
            <Chip
              tooltip={t("tooltips.actionStatusDismissed")}
              className="text-muted-foreground border border-dashed"
            >
              {t("actions.dismissed.chip")}
            </Chip>
          )}
        </div>
        {/* What each level means, in words: a touch and a keyboard cannot hover a caption for its hint. */}
        {severity || priority ? (
          <div className="text-muted-foreground space-y-0.5 text-xs">
            {severity ? (
              <p lang={locale}>{t(`severityHint.${severity}`)}</p>
            ) : null}
            {priority ? (
              <p lang={locale}>{t(`planMessage.priorityHint.${priority}`)}</p>
            ) : null}
          </div>
        ) : null}
      </div>
      {/* The body gives up its room first, down to a floor: on a very short screen the whole dialog scrolls, so
          the buttons at the foot stay in reach. */}
      <div className="min-h-32 space-y-6 overflow-y-auto px-6 py-5 text-sm [@media(max-height:40em)]:shrink-0 [@media(max-height:40em)]:overflow-visible">
        {action.decision ? (
          <DetailPart title={t("actions.why")}>
            <p
              lang="en"
              className={cn(
                "rounded-md border-s-4 px-4 py-3 whitespace-pre-wrap break-words",
                tint.fill,
                tint.edge,
              )}
            >
              {action.why}
            </p>
          </DetailPart>
        ) : null}
        <SeoActionEvidence
          findings={findings}
          model={model}
          className={cn(tint.fill, tint.edge)}
        />
        {!action.edit &&
        !action.decision &&
        !action.bodyDraft &&
        action.kind === "fix" ? (
          <p className="text-muted-foreground text-sm">
            {t("actions.inspectFirst")}
          </p>
        ) : null}
        {/* The impact chip already names the kind of rule; the part keeps to the reason of this action. A
            suggestion says what it is not: no error, and no promise of traffic. */}
        {action.decision ? null : (
          <DetailPart title={t("actions.why")}>
            {action.kind === "opportunity" && !severity ? (
              <p lang={locale} className="text-muted-foreground">
                {t(
                  action.id.startsWith("gsc:query:")
                    ? "actions.queryHelp"
                    : "actions.opportunitiesHelp",
                )}
              </p>
            ) : null}
            <p lang="en" className="whitespace-pre-wrap break-words">
              {action.why}
            </p>
          </DetailPart>
        )}
        {/* The change and the draft come first after the finding: they are what the owner acts on. The goal, the
            impact and the later review are its reasons and its measurements, and follow. Before and after stack, so a
            long title reads on whole lines and the two boxes start at the same edge. */}
        {action.edit ? (
          <DetailPart title={t("actions.change")}>
            <div className="space-y-3">
              {action.edit.target.trim() ? (
                <ChangeBox label={t("actions.copyTarget")}>
                  <p
                    dir="auto"
                    lang=""
                    className="text-sm whitespace-pre-wrap break-words"
                  >
                    {action.edit.target}
                  </p>
                </ChangeBox>
              ) : null}
              <ChangeBox label={t("actions.before")}>
                <pre
                  dir="auto"
                  lang={action.edit.before?.trim() ? "" : locale}
                  className="bg-muted text-muted-foreground rounded-md p-3 text-xs whitespace-pre-wrap break-words"
                >
                  {action.edit.before?.trim()
                    ? action.edit.before
                    : t("actions.noBefore")}
                </pre>
              </ChangeBox>
              <ChangeBox
                label={t("actions.after")}
                copy={
                  <SeoCopyButton
                    text={action.edit.after}
                    label={t("actions.copyFix")}
                    className="min-h-10 md:min-h-7"
                  />
                }
              >
                <pre
                  dir="auto"
                  lang=""
                  className="bg-chart-3-quinary border-border rounded-md border p-3 text-xs whitespace-pre-wrap break-words"
                >
                  {action.edit.after}
                </pre>
              </ChangeBox>
            </div>
          </DetailPart>
        ) : null}
        {action.bodyDraft ? (
          <DetailPart title={t("actions.draft")}>
            {/* A one-device draft: the other device's opening can differ. */}
            {action.bodyDraft.devices.length === 1 ? (
              <p lang={locale} className="text-muted-foreground mb-3 text-xs">
                {t("actions.draftDevice", {
                  device: action.bodyDraft.devices[0],
                })}
              </p>
            ) : null}
            {"after" in action.bodyDraft ? (
              <div className="space-y-3">
                <ChangeBox label={t("actions.draftBefore")}>
                  <pre
                    dir="auto"
                    lang=""
                    className="bg-muted text-muted-foreground rounded-md p-3 text-xs whitespace-pre-wrap break-words"
                  >
                    {action.bodyDraft.before}
                  </pre>
                </ChangeBox>
                <ChangeBox
                  label={t("actions.draftAfter")}
                  copy={
                    <SeoCopyButton
                      text={action.bodyDraft.after}
                      label={t("actions.copyDraft")}
                      className="min-h-10 md:min-h-7"
                    />
                  }
                >
                  <pre
                    dir="auto"
                    lang=""
                    className="bg-chart-3-quinary border-border rounded-md border p-3 text-xs whitespace-pre-wrap break-words"
                  >
                    {action.bodyDraft.after}
                  </pre>
                </ChangeBox>
                <p lang={locale} className="text-muted-foreground text-xs">
                  {t("actions.draftNote")}
                </p>
              </div>
            ) : (
              <p lang={locale} className="whitespace-pre-wrap break-words">
                {t("actions.draftHeldBack", {
                  reason: action.bodyDraft.heldBack,
                })}
              </p>
            )}
          </DetailPart>
        ) : null}
        {overview.hasMeasuredGoal(action) && model.data.landingPages && (
          <DetailPart title={t("actions.priorityReason")}>
            <p>
              {t("actions.measuredGoal", {
                from: model.data.landingPages.from,
                to: model.data.landingPages.to,
              })}
            </p>
          </DetailPart>
        )}
        {action.impact && <SeoActionImpact impact={action.impact} />}
        {action.followUpReview && (
          <DetailPart title={t("actions.reviewAgain")}>
            <p lang={locale}>
              {seoFollowUpText(action.followUpReview, t, format)}
            </p>
            {!("beforePeriod" in action.followUpReview) &&
              action.followUpReview.baselineObservationId !==
                action.observationId && (
                <SeoSource
                  named
                  observationId={action.followUpReview.baselineObservationId}
                  workspace={model.data}
                >
                  {t("actions.originalMeasurement")}
                </SeoSource>
              )}
            {!("beforePeriod" in action.followUpReview) && (
              <SeoSource
                named
                observationId={action.followUpReview.observationId}
                workspace={model.data}
              >
                {t("actions.laterMeasurement")}
              </SeoSource>
            )}
          </DetailPart>
        )}
        {action.decision ? (
          <>
            <DetailPart title={t("actions.alternative")}>
              <p lang="en" className="whitespace-pre-wrap break-words">
                {action.decision.alternative}
              </p>
            </DetailPart>
            <DetailPart title={t("actions.nextCheck")}>
              <p lang="en" className="whitespace-pre-wrap break-words">
                {action.decision.nextCheck}
              </p>
            </DetailPart>
          </>
        ) : null}
        {problem || !action.decision ? (
          <DetailPart title={t("actions.effect")}>
            <p lang="en" className="whitespace-pre-wrap break-words">
              {action.expectedEffect}
            </p>
            {action.impact ? null : (
              <p className="text-muted-foreground text-xs">
                {t("actions.effectNote")}
              </p>
            )}
          </DetailPart>
        ) : null}
        <SeoActionVerify
          action={action}
          target={check.target}
          canRequest={check.canRequest}
        />
        {observations.length ? (
          <DetailPart title={t("actions.evidence")}>
            <ul className="divide-y rounded-md border">
              {observations.map((line, index) => (
                <li
                  lang=""
                  dir="auto"
                  key={`${index}:${line}`}
                  className="text-muted-foreground px-3 py-2 text-xs break-words"
                >
                  {line}
                </li>
              ))}
            </ul>
          </DetailPart>
        ) : null}
        {page && <SeoBriefPagePriority model={model} pageId={page.id} />}
        {followUp ? (
          <SeoBriefFollowUp
            followUp={followUp}
            strategyCompletedAt={
              action.decision &&
              action.status === "implemented" &&
              action.taskId
                ? action.completedAt
                : undefined
            }
          />
        ) : null}
        <SeoActionDismiss action={action} model={model} />
      </div>
      {/* On a phone the buttons fill the width, the main one on top; from sm they sit at the end of one line, the
          main one last. The order in the DOM is the order on a phone, so the focus order matches what shows. */}
      {/* The region stays mounted, so a note that appears while the dialog is open is read out. Empty, it leaves the
          layout and stays in the accessibility tree. */}
      <p
        role="status"
        className="bg-senary text-muted-foreground border-t px-6 pt-4 text-sm empty:sr-only"
      >
        {checkAttention ? (
          <>
            <span id={checkNoteId}>
              {t(
                checkAttention.status === "failed"
                  ? seoCheckAttentionNote(checkAttention)
                  : "fixCheck.checkAttention",
              )}
            </span>
            {checkAttention.taskId ? (
              <>
                {" "}
                <Link
                  href={taskHref({
                    id: checkAttention.taskId,
                    identifier: null,
                    name: "",
                  })}
                  className="focus-visible:ring-ring hit-area text-foreground rounded-sm underline underline-offset-4 outline-none focus-visible:ring-2"
                >
                  {t("fixCheck.openCheckTask")}
                </Link>
              </>
            ) : null}
          </>
        ) : null}
      </p>
      <div
        className={cn(
          "bg-senary flex flex-col gap-2 border-t px-6 py-4 *:h-auto *:min-h-8 *:py-1.5 *:whitespace-normal pointer-coarse:*:min-h-11 sm:flex-row sm:flex-wrap sm:justify-end",
          checkAttention && "border-t-0 pt-3",
        )}
      >
        {onShowInActions ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onShowInActions}
          >
            {t("planMessage.posture.showInActions")}
            <ArrowRight aria-hidden className="size-3.5" />
          </Button>
        ) : null}
        {action.status !== "needs_review" &&
        action.status !== "verified" &&
        !dismissed ? (
          <SeoCopyButton
            text={instructions}
            label={t("actions.copyInstructions")}
          />
        ) : null}
        {/* A fix that is in place needs no Task: the free check of its page says whether it is. It can start
            while other checks run. */}
        {check.target.ok && check.canRequest ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            title={checkAttention ? undefined : t("fixCheck.help")}
            aria-describedby={checkAttention ? checkNoteId : undefined}
            loading={busy === "check"}
            disabled={model.pending && busy !== "check"}
            onClick={() => void runBusy("check", () => check.request())}
          >
            <SearchCheck />
            {!checkAttention && check.checking
              ? t("fixCheck.checking")
              : t("fixCheck.action")}
            <span className="text-muted-foreground text-xs" aria-hidden>
              {t("analysis.freePrice")}
            </span>
          </Button>
        ) : null}
        {action.taskId || !dismissed ? (
          <SeoActionTaskButton action={action} model={model} />
        ) : null}
        {action.followUpReview && model.data.availableActions.canEdit && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            loading={busy === "review"}
            disabled={model.pending && busy !== "review"}
            onClick={() =>
              void runBusy("review", () => model.acknowledgeReview(action))
            }
          >
            {t("actions.markReviewed")}
          </Button>
        )}
      </div>
    </>
  );
}

/** A fact over the action's title. All chips share one height, so the line does not step. */
function Chip({
  tooltip,
  tooltipLang,
  className,
  mark,
  children,
}: {
  tooltip?: string;
  tooltipLang?: string;
  className?: string;
  /** The colour class of a dot before the words, as the impact label has. */
  mark?: string;
  children: ReactNode;
}) {
  const chip = (
    <span
      className={cn(
        "inline-flex min-h-6 max-w-full items-center gap-1.5 rounded-xl px-2.5 py-0.5 text-xs font-medium",
        className,
      )}
    >
      {mark ? (
        <span
          aria-hidden
          className={cn("size-1.5 shrink-0 rounded-full", mark)}
        />
      ) : null}
      <span className="min-w-0 whitespace-normal wrap-anywhere">
        {children}
      </span>
    </span>
  );
  return tooltip ? (
    <SeoTooltip content={tooltip} lang={tooltipLang}>
      {chip}
    </SeoTooltip>
  ) : (
    chip
  );
}

/** One side of the change: its label row has the height of the copy button, with or without one. */
function ChangeBox({
  label,
  copy,
  children,
}: {
  label: string;
  copy?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex min-h-7 flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground text-xs font-medium">{label}</p>
        {copy}
      </div>
      {children}
    </div>
  );
}
