"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { Check } from "lucide-react";
import { useState } from "react";
import { useInterval } from "../../hooks/effects/use-interval";

/** Done (green, check), working (dashed, dot) or not yet (hairline). */
export interface ChecklistItem {
  label: string;
  state: "done" | "working" | "next";
}

interface ChecklistProps {
  items: ChecklistItem[];
}

export function Checklist({ items }: ChecklistProps) {
  return (
    <ol className="ob-checklist">
      {items.map((item) => (
        <li key={item.label} className={item.state}>
          <span className="ob-box" aria-hidden="true">
            {item.state === "done" ? (
              <Check size={12} strokeWidth={3} />
            ) : item.state === "working" ? (
              <span className="ob-box-dot" />
            ) : null}
          </span>
          {item.label}
          <span className="ob-sr">
            {item.state === "done"
              ? ", done"
              : item.state === "working"
                ? ", in progress"
                : ", not yet"}
          </span>
        </li>
      ))}
    </ol>
  );
}

type Work = NonNullable<CmoOverview["work"]>;

/** "4 min so far": the time since the work started, ticking while it runs. */
export function useElapsed(
  since: Date | string | undefined,
  running: boolean,
): string | null {
  const [now, setNow] = useState(() => Date.now());
  useInterval(() => setNow(Date.now()), running ? 1_000 : null);
  if (!running || !since) return null;
  return elapsedLabel(
    Math.max(0, Math.round((now - new Date(since).getTime()) / 1_000)),
  );
}

/** "12s so far", "4 min so far", "2 h so far". */
export function elapsedLabel(seconds: number): string {
  if (seconds < 60) return `${seconds}s so far`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min so far`;
  return `${Math.floor(minutes / 60)} h so far`;
}

export interface WorkPhase {
  kinds: readonly string[];
  label: string;
  /**
   * True for a quick single-call phase whose completion immediately starts
   * waiting on the next phase before Core reports its first step (e.g.
   * checking accounts before writing the strategy). Multi-call phases omit
   * this so they stay "working" between sequential calls until a later phase
   * starts.
   */
  advanceWhenDone?: true;
}

export const RESEARCH_PHASES = [
  { kinds: ["read"], label: "Reading your site" },
  { kinds: ["search", "study"], label: "Comparing your competitors" },
  { kinds: ["brain"], label: "Writing your Brand Brain" },
] as const satisfies readonly WorkPhase[];

/** Before the first save lands, the writer mode (examples vs four weeks) is not yet known. */
export const INITIAL_PLANNING_PHASES = [
  { kinds: ["other"], label: "Reviewing your channels", advanceWhenDone: true },
  { kinds: ["strategy"], label: "Mapping your positioning and topics" },
  { kinds: [], label: "Writing your posts" },
  { kinds: [], label: "Checking the strategy against your brand" },
] as const satisfies readonly WorkPhase[];

export const PLANNING_PHASES = [
  { kinds: ["other"], label: "Reviewing your channels", advanceWhenDone: true },
  { kinds: ["strategy"], label: "Mapping your positioning and topics" },
  { kinds: [], label: "Planning four weeks, day by day" },
  { kinds: [], label: "Checking the strategy against your brand" },
] as const satisfies readonly WorkPhase[];

/** cmo-v22: the strategy and its example posts; the month comes after payment. */
export const EXAMPLE_PLANNING_PHASES = [
  { kinds: ["other"], label: "Reviewing your channels", advanceWhenDone: true },
  { kinds: ["strategy"], label: "Mapping your positioning and topics" },
  { kinds: [], label: "Writing example posts" },
  { kinds: [], label: "Checking the strategy against your brand" },
] as const satisfies readonly WorkPhase[];

/**
 * The work's steps as a checklist. A phase is done once a later one has
 * started, even when Cuso skipped it (no channels to check), so no step
 * stays unticked behind the active one. While running, multi-call phases stay
 * working between sequential tool calls until a later phase actually starts
 * (or a single-call phase with `advanceWhenDone` completes), so the checklist
 * never jumps backwards.
 */
export function workChecklist(
  steps: Work["steps"],
  phases: readonly WorkPhase[],
  running: boolean,
): ChecklistItem[] {
  const touched = (at: number) =>
    steps.filter((step) => phases[at]?.kinds.includes(step.kind));
  const items = phases.map((phase, index) => {
    const mine = touched(index);
    const laterStarted = phases
      .slice(index + 1)
      .some((_, offset) => touched(index + 1 + offset).length > 0);
    const doneEarly =
      index < phases.length - 1 &&
      Boolean(phase.advanceWhenDone) &&
      mine.some((step) => step.status === "done");
    const state: ChecklistItem["state"] =
      laterStarted || doneEarly
        ? "done"
        : mine.some((step) => step.status === "running")
          ? "working"
          : mine.length > 0
            ? running
              ? "working"
              : "done"
            : "next";
    return { label: phase.label, state };
  });
  // Core reports a phase's first step a moment after the work starts; until
  // then the first phase not done is the one being worked on, never "next".
  if (running && !items.some((item) => item.state === "working")) {
    const first = items.find((item) => item.state === "next");
    if (first) first.state = "working";
  }
  return items;
}

/** What Cuso is doing right now: his live step, else the working phase. */
export function workNow(
  steps: Work["steps"],
  items: ChecklistItem[],
): string | null {
  const live = steps.findLast((step) => step.status === "running");
  return (
    live?.label ?? items.find((item) => item.state === "working")?.label ?? null
  );
}

/** A section Cuso has not saved yet: a dashed outline, never a shimmer. */
export function SkeletonTile() {
  return (
    <div className="ob-skeleton" aria-hidden="true">
      <span />
      <span />
    </div>
  );
}
