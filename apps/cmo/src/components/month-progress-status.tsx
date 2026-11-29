"use client";

import {
  CalendarDays,
  Check,
  ChevronDown,
  ChevronUp,
  MessageSquare,
} from "lucide-react";
import { useState } from "react";
import type { LiveMonthGeneration, LiveMonthStage } from "../lib/production";
import type { View } from "../lib/views";

const STAGES: { key: LiveMonthStage; label: string }[] = [
  { key: "planning", label: "Plan" },
  { key: "writing", label: "Write" },
  { key: "media", label: "Visuals" },
];

function stageState(
  step: LiveMonthStage,
  current: LiveMonthStage,
): "done" | "working" | "next" {
  const order: LiveMonthStage[] = ["planning", "writing", "media"];
  const stepIdx = order.indexOf(step);
  const currentIdx = order.indexOf(current);
  if (stepIdx < currentIdx) return "done";
  if (stepIdx === currentIdx) return "working";
  return "next";
}

function StageSteps({ stage }: { stage: LiveMonthStage }) {
  return (
    <ol className="live-gen-stages" aria-label="Generation stages">
      {STAGES.map((item) => {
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
 * Inline live generation status box shown on the Launch success page while
 * Cuso plans or makes the month.
 */
export function MonthProgressBox({
  progress,
}: {
  progress: LiveMonthGeneration;
}) {
  return (
    <div className="card live-gen-inline" role="status">
      <div className="live-gen-head">
        <span className="live-gen-title">
          <span className="live-gen-dot" aria-hidden="true" />
          <b>{progress.title}</b>
        </span>
        {progress.countLabel ? (
          <span className="ob-small muted num">{progress.countLabel}</span>
        ) : null}
      </div>
      <StageSteps stage={progress.stage} />
      <ProgressTrack progress={progress} />
      <p className="ob-small muted">{progress.detail}</p>
    </div>
  );
}

interface MonthProgressWidgetProps {
  progress: LiveMonthGeneration;
  view: View;
  onOpen: (view: View) => void;
}

/**
 * Persistent, collapsible live month-generation panel docked bottom-right
 * inside the app while initial month planning or production is running.
 * Starts expanded on arrival so ongoing work is immediately clear.
 */
export function MonthProgressWidget({
  progress,
  view,
  onOpen,
}: MonthProgressWidgetProps) {
  const [collapsed, setCollapsed] = useState(false);

  if (collapsed) {
    return (
      <div className="live-gen-wrap" data-view={view}>
        <button
          type="button"
          className="button button-secondary button-small live-gen-pill"
          aria-expanded={false}
          onClick={() => setCollapsed(false)}
        >
          <span className="live-gen-dot" aria-hidden="true" />
          <span className="num">{progress.pill}</span>
          <ChevronUp size={14} aria-hidden="true" />
        </button>
      </div>
    );
  }

  return (
    <div className="live-gen-wrap" data-view={view}>
      <aside
        className="live-gen"
        aria-label="Month generation progress"
        role="status"
      >
        <div className="live-gen-head">
          <span className="live-gen-title">
            <span className="live-gen-dot" aria-hidden="true" />
            <b>{progress.title}</b>
          </span>
          <button
            type="button"
            className="button button-secondary button-small live-gen-toggle"
            aria-label="Minimize month progress"
            aria-expanded={true}
            onClick={() => setCollapsed(true)}
          >
            <ChevronDown size={14} aria-hidden="true" />
          </button>
        </div>
        {progress.countLabel ? (
          <p className="note num live-gen-count">{progress.countLabel}</p>
        ) : null}
        <StageSteps stage={progress.stage} />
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
