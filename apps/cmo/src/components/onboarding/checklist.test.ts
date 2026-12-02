import { describe, expect, it } from "vitest";

import {
  EXAMPLE_PLANNING_PHASES,
  elapsedLabel,
  INITIAL_PLANNING_PHASES,
  PLANNING_PHASES,
  RESEARCH_PHASES,
  type WorkPhase,
  workChecklist,
} from "./checklist";

type Step = Parameters<typeof workChecklist>[0][number];

const step = (kind: Step["kind"], status: Step["status"]): Step =>
  ({ kind, status, id: kind, label: kind, url: null, at: new Date(0) }) as Step;

const states = (
  steps: Step[],
  running: boolean,
  phases: readonly WorkPhase[] = PLANNING_PHASES,
) => workChecklist(steps, phases, running).map((item) => item.state);

describe("workChecklist", () => {
  it("shows the first phase working as soon as the work runs, before Core reports a step", () => {
    expect(states([], true)).toEqual(["working", "next", "next"]);
  });

  it("keeps reviewing brand and channels working until strategy writing starts", () => {
    expect(states([step("other", "done")], true)).toEqual([
      "working",
      "next",
      "next",
    ]);
    expect(
      states([step("other", "done")], true, EXAMPLE_PLANNING_PHASES),
    ).toEqual(["working", "next", "next"]);
    expect(
      states([step("other", "done")], true, INITIAL_PLANNING_PHASES),
    ).toEqual(["working", "next", "next"]);
  });

  it("keeps the planning first phase done once strategy writing starts even if other steps run later", () => {
    expect(
      states(
        [
          step("other", "done"),
          step("strategy", "running"),
          step("other", "running"),
        ],
        true,
      ),
    ).toEqual(["done", "working", "next"]);
  });

  it("keeps everything next while nothing runs", () => {
    expect(states([], false)).toEqual(["next", "next", "next"]);
  });

  it("follows a running step when Core reports one", () => {
    expect(states([step("strategy", "running")], true)).toEqual([
      "done",
      "working",
      "next",
    ]);
  });

  it("defines three paced phases for initial, full-month, and example-only strategy waits", () => {
    expect(INITIAL_PLANNING_PHASES.map((phase) => phase.label)).toEqual([
      "Reviewing your brand and channels",
      "Writing your strategy and example posts",
      "Final checks against your brand",
    ]);
    expect(PLANNING_PHASES.map((phase) => phase.label)).toEqual([
      "Reviewing your brand and channels",
      "Writing your four-week strategy",
      "Final checks against your brand",
    ]);
    expect(EXAMPLE_PLANNING_PHASES.map((phase) => phase.label)).toEqual([
      "Reviewing your brand and channels",
      "Writing your strategy and example posts",
      "Final checks against your brand",
    ]);
  });

  it("keeps Comparing your competitors working during pauses between sequential competitor calls", () => {
    const betweenCalls = [step("read", "done"), step("search", "done")];
    const nextSearch = [...betweenCalls, step("search", "running")];
    const nextStudy = [...betweenCalls, step("study", "running")];

    expect(states(betweenCalls, true, RESEARCH_PHASES)).toEqual([
      "done",
      "working",
      "next",
    ]);
    expect(states(nextSearch, true, RESEARCH_PHASES)).toEqual([
      "done",
      "working",
      "next",
    ]);
    expect(states(nextStudy, true, RESEARCH_PHASES)).toEqual([
      "done",
      "working",
      "next",
    ]);
  });

  it("keeps Reading your site working between sequential own-site fetches", () => {
    const betweenReads = [step("read", "done")];
    const secondRead = [...betweenReads, step("read", "running")];

    expect(states(betweenReads, true, RESEARCH_PHASES)).toEqual([
      "working",
      "next",
      "next",
    ]);
    expect(states(secondRead, true, RESEARCH_PHASES)).toEqual([
      "working",
      "next",
      "next",
    ]);
  });

  it("keeps earlier research phases done once Brand Brain writing starts even if earlier tools run later", () => {
    const writingRunning = [
      step("read", "done"),
      step("search", "done"),
      step("brain", "running"),
    ];
    const writingPaused = [
      step("read", "done"),
      step("search", "done"),
      step("brain", "done"),
    ];
    const laterReadAndSearch = [
      ...writingPaused,
      step("read", "running"),
      step("search", "running"),
    ];

    expect(states(writingRunning, true, RESEARCH_PHASES)).toEqual([
      "done",
      "done",
      "working",
    ]);
    expect(states(writingPaused, true, RESEARCH_PHASES)).toEqual([
      "done",
      "done",
      "working",
    ]);
    expect(states(laterReadAndSearch, true, RESEARCH_PHASES)).toEqual([
      "done",
      "done",
      "working",
    ]);
  });
});

describe("elapsedLabel", () => {
  it("counts seconds, then minutes, then hours", () => {
    expect(elapsedLabel(12)).toBe("12s so far");
    expect(elapsedLabel(4 * 60 + 5)).toBe("4 min so far");
    expect(elapsedLabel(2 * 3600 + 120)).toBe("2 h so far");
  });
});
