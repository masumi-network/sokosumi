"use client";

import { Check } from "lucide-react";
import type {
  LiveMonthGeneration,
  LiveMonthStage,
  MonthStatus,
} from "../lib/production";
import type { View } from "../lib/views";

const ALL_STAGES: { key: LiveMonthStage; label: string }[] = [
  { key: "planning", label: "Plan" },
  { key: "writing", label: "Write" },
  { key: "media", label: "Visuals" },
  { key: "scheduling", label: "Schedule" },
];

function stageState(
  step: LiveMonthStage,
  current: LiveMonthStage,
): "done" | "working" | "next" {
  const order: LiveMonthStage[] = [
    "planning",
    "writing",
    "media",
    "scheduling",
  ];
  const stepIdx = order.indexOf(step);
  const currentIdx = order.indexOf(current);
  if (stepIdx < currentIdx) return "done";
  if (stepIdx === currentIdx) return "working";
  return "next";
}

function StageSteps({
  stage,
  hasVisuals,
}: {
  stage: LiveMonthStage;
  hasVisuals: boolean;
}) {
  const stages = hasVisuals
    ? ALL_STAGES
    : ALL_STAGES.filter((item) => item.key !== "media");
  return (
    <ol className="live-gen-stages" aria-label="Generation stages">
      {stages.map((item) => {
        const state = stageState(item.key, stage);
        return (
          <li
            key={item.key}
            className={`live-gen-stage live-gen-stage-${state}`}
            aria-current={state === "working" ? "step" : undefined}
          >
            <span className="live-gen-step-box" aria-hidden="true">
              {state === "done" ? (
                <Check size={10} strokeWidth={3} />
              ) : state === "working" ? (
                <span className="live-gen-step-dot" />
              ) : null}
            </span>
            <span>{item.label}</span>
          </li>
        );
      })}
    </ol>
  );
}

function ProgressTrack({
  progress,
}: {
  progress: Pick<MonthStatus, "percent" | "title">;
}) {
  if (progress.percent === null) {
    return (
      <span
        className="live-gen-bar"
        role="progressbar"
        aria-label={progress.title}
      />
    );
  }
  return (
    <span
      className="uprogress"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={progress.percent}
      aria-label={progress.title}
    >
      <span style={{ width: `${progress.percent}%` }} />
    </span>
  );
}

/**
 * Live progress body (header, stage stepper, progress bar, and detail)
 * rendered inside the Launch success card.
 */
function MonthProgressContent({ progress }: { progress: LiveMonthGeneration }) {
  return (
    <div className="live-gen-body">
      <div className="live-gen-head">
        <span className="live-gen-title">
          <span className="live-gen-dot" aria-hidden="true" />
          <b>{progress.title}</b>
        </span>
        {progress.countLabel ? (
          <span className="live-gen-count num">
            {progress.countLabel}
            {progress.parkedNote ? ` (${progress.parkedNote})` : ""}
          </span>
        ) : null}
      </div>
      <StageSteps stage={progress.stage} hasVisuals={progress.hasVisuals} />
      <ProgressTrack progress={progress} />
      <p className="note live-gen-detail">{progress.detail}</p>
    </div>
  );
}

/**
 * Inline live generation status card shown on Launch success while Cuso plans
 * or makes the month.
 */
export function MonthProgressBox({
  progress,
}: {
  progress: LiveMonthGeneration;
}) {
  return (
    <div className="card live-gen-inline" role="status">
      <MonthProgressContent progress={progress} />
    </div>
  );
}

/** One line in Today's month card: what the month is doing, then why. */
export function MonthStatusLine({ status }: { status: MonthStatus }) {
  return (
    <p
      className="month-status"
      role="status"
      data-paused={status.stage === "paused" ? "" : undefined}
    >
      <span className="live-gen-dot" aria-hidden="true" />
      <span>
        <b>{status.title}</b>
        <span className="muted"> · {status.detail}</span>
      </span>
    </p>
  );
}

interface MonthProgressStripProps {
  status: LiveMonthGeneration;
  view: View;
  onOpen: (view: View) => void;
}

/**
 * The month on top of every page but Today while Core makes it, so the owner
 * sees how far it is. A stopped month stays on Today and in the chat's card:
 * the owner can do nothing about it, so it does not head every page.
 */
export function MonthProgressStrip({
  status,
  view,
  onOpen,
}: MonthProgressStripProps) {
  return (
    <div className="month-strip" role="status">
      <span className="live-gen-dot" aria-hidden="true" />
      <span className="month-strip-text">
        <b>{status.title}</b>
        {status.countLabel ? (
          <span className="muted num">
            {" "}
            · {status.countLabel}
            {status.parkedNote ? ` (${status.parkedNote})` : ""}
          </span>
        ) : null}
      </span>
      <ProgressTrack progress={status} />
      {view !== "calendar" ? (
        <button
          type="button"
          className="button button-secondary button-small"
          onClick={() => onOpen("calendar")}
        >
          See calendar
        </button>
      ) : null}
    </div>
  );
}
