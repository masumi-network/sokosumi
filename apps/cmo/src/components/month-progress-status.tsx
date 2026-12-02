"use client";

import {
  CalendarDays,
  Check,
  ChevronDown,
  ChevronUp,
  MessageSquare,
} from "lucide-react";
import { useCallback, useRef, useState } from "react";
import type { LiveMonthGeneration, LiveMonthStage } from "../lib/production";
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

function ProgressTrack({ progress }: { progress: LiveMonthGeneration }) {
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
 * Shared live progress body (header, stage stepper, progress bar, and detail)
 * rendered inside Launch, Today, and Calendar.
 */
export function MonthProgressContent({
  progress,
}: {
  progress: LiveMonthGeneration;
}) {
  return (
    <div className="live-gen-body">
      <div className="live-gen-head">
        <span className="live-gen-title">
          <span className="live-gen-dot" aria-hidden="true" />
          <b>{progress.title}</b>
        </span>
        {progress.countLabel ? (
          <span className="live-gen-count num">{progress.countLabel}</span>
        ) : null}
      </div>
      <StageSteps stage={progress.stage} hasVisuals={progress.hasVisuals} />
      <ProgressTrack progress={progress} />
      <p className="note live-gen-detail">{progress.detail}</p>
    </div>
  );
}

/**
 * Inline live generation status card shown on Launch success and Calendar while
 * Cuso plans or makes the month.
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

interface MonthProgressWidgetProps {
  progress: LiveMonthGeneration;
  view: View;
  onOpen: (view: View) => void;
}

/**
 * Persistent, collapsible live month-generation panel docked top-right
 * inside the app while initial month planning or production is running.
 * Starts collapsed to a compact pill so it never covers page CTAs; one tap expands it.
 */
export function MonthProgressWidget({
  progress,
  view,
  onOpen,
}: MonthProgressWidgetProps) {
  const [collapsed, setCollapsed] = useState(true);
  // Restore keyboard focus to the replacement toggle after user-initiated collapse/expand.
  const restoreFocusRef = useRef(false);
  const toggleRef = useCallback((node: HTMLButtonElement | null) => {
    if (node && restoreFocusRef.current) {
      restoreFocusRef.current = false;
      node.focus({ preventScroll: true });
    }
  }, []);
  const toggle = () => {
    restoreFocusRef.current = true;
    setCollapsed((current) => !current);
  };

  if (collapsed) {
    return (
      <div className="live-gen-wrap" data-view={view}>
        <button
          ref={toggleRef}
          type="button"
          className="button button-secondary button-small live-gen-pill"
          aria-expanded={false}
          onClick={toggle}
        >
          <span className="live-gen-dot" aria-hidden="true" />
          <span className="num" aria-live="polite">
            {progress.pill}
          </span>
          <ChevronDown size={14} aria-hidden="true" />
        </button>
      </div>
    );
  }

  return (
    <div className="live-gen-wrap" data-view={view}>
      <aside className="live-gen" aria-label="Month generation progress">
        <div className="live-gen-head">
          <span className="live-gen-title" aria-live="polite">
            <span className="live-gen-dot" aria-hidden="true" />
            <b>{progress.title}</b>
          </span>
          <button
            ref={toggleRef}
            type="button"
            className="button button-secondary button-small live-gen-toggle"
            aria-label="Minimize month progress"
            aria-expanded={true}
            onClick={toggle}
          >
            <ChevronUp size={14} aria-hidden="true" />
          </button>
        </div>
        {progress.countLabel ? (
          <p className="note num live-gen-count">{progress.countLabel}</p>
        ) : null}
        <StageSteps stage={progress.stage} hasVisuals={progress.hasVisuals} />
        <ProgressTrack progress={progress} />
        <p className="note live-gen-detail">{progress.detail}</p>
        <div className="live-gen-actions">
          {view !== "calendar" ? (
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => onOpen("calendar")}
            >
              <CalendarDays size={14} aria-hidden="true" />
              Calendar
            </button>
          ) : null}
          {view !== "chat" ? (
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => onOpen("chat")}
            >
              <MessageSquare size={14} aria-hidden="true" />
              Chat
            </button>
          ) : null}
        </div>
      </aside>
    </div>
  );
}
