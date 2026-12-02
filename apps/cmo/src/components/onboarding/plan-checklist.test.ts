import { expect, it } from "vitest";

import { strategy } from "../../test-fixtures/onboarding";
import { planningChecklist } from "./plan-step";

type Step = Parameters<typeof planningChecklist>[0][number];
type Strategy = NonNullable<Parameters<typeof planningChecklist>[1]>;

const step = (
  kind: Step["kind"],
  status: Step["status"],
  id: string = kind,
): Step => ({ kind, status, id, label: kind, url: null, at: new Date(0) });

const states = (items: { state: string }[]) => items.map((item) => item.state);

/** A full four-week calendar (Oct 6 -> Oct 28 = 22 days = 4 weeks). */
const fourWeekStrategy: Strategy = {
  ...strategy,
  calendar: [
    ...strategy.calendar,
    {
      id: "d",
      date: "2026-10-28",
      time: "09:00",
      channel: "linkedin",
      title: "Month wrap-up",
      format: "post",
      status: "idea",
    },
  ],
};

/** A weekly-writer strategy after only week 1 has landed. */
const weekOneOnly: Strategy = {
  ...strategy,
  calendar: strategy.calendar.slice(0, 1),
};

it("starts on reviewing brand and channels with three paced phases before the first save lands", () => {
  const initial = planningChecklist([], null, true);
  expect(initial.map((item) => item.label)).toEqual([
    "Reviewing your brand and channels",
    "Writing your strategy and example posts",
    "Final checks against your brand",
  ]);
  expect(states(initial)).toEqual(["working", "next", "next"]);

  expect(states(planningChecklist([], null, false))).toEqual([
    "next",
    "next",
    "next",
  ]);
});

it("stays on phase 1 through quick read steps and advances only when strategy writing starts", () => {
  expect(
    states(planningChecklist([step("other", "done")], null, true)),
  ).toEqual(["working", "next", "next"]);
  expect(
    states(
      planningChecklist(
        [step("other", "done", "o1"), step("other", "running", "o2")],
        null,
        true,
      ),
    ),
  ).toEqual(["working", "next", "next"]);
  expect(
    states(planningChecklist([step("strategy", "running")], null, true)),
  ).toEqual(["done", "working", "next"]);
});

it("keeps full-month writing active through partial weeks and strategy shortfalls until all four weeks land", () => {
  const coreOnly = { ...strategy, calendar: [] };
  expect(states(planningChecklist([], coreOnly, true))).toEqual([
    "done",
    "working",
    "next",
  ]);

  // Week 1 only (single entry or week-1 entries): never checks off full-month writing.
  expect(states(planningChecklist([], weekOneOnly, true))).toEqual([
    "done",
    "working",
    "next",
  ]);
  // Stopping after week 1 keeps phase 2 unticked and stops the spinner.
  expect(states(planningChecklist([], weekOneOnly, false))).toEqual([
    "done",
    "next",
    "next",
  ]);

  // Weeks 1..3 (15-day span = 3 weeks) still stay in the writing phase.
  expect(states(planningChecklist([], strategy, true))).toEqual([
    "done",
    "working",
    "next",
  ]);

  // All 4 weeks spanned, but Core still reports a cadence shortfall -> still writing.
  expect(
    states(
      planningChecklist([], fourWeekStrategy, true, {
        planned: 24,
        promised: 48,
      }),
    ),
  ).toEqual(["done", "working", "next"]);

  // All 4 weeks spanned, but Core still reports remaining calendar work (e.g. finish turn adding a video).
  expect(
    states(planningChecklist([], fourWeekStrategy, true, null, true)),
  ).toEqual(["done", "working", "next"]);

  // Client fallback when Core flag is absent also catches a four-week calendar missing a funnel-promised video.
  const missingInstagramVideo: Strategy = {
    ...fourWeekStrategy,
    channels: [
      { channel: "linkedin", cadence: "1 a week" },
      { channel: "instagram", cadence: "1 a week" },
    ],
    funnel: [
      {
        stage: "interest",
        goal: "Show proof",
        channels: ["instagram"],
        owner: "cuso",
        cusoDoes: "Weekly video",
        plays: [
          {
            channel: "instagram",
            what: "Moments, including weekly video",
          },
        ],
        metric: "Saves",
      },
    ],
    calendar: [
      ...fourWeekStrategy.calendar,
      {
        id: "ig1",
        date: "2026-10-08",
        channel: "instagram",
        format: "image",
        title: "Picture 1",
        status: "idea",
      },
    ],
  };
  expect(states(planningChecklist([], missingInstagramVideo, true))).toEqual([
    "done",
    "working",
    "next",
  ]);
  const withInstagramVideo: Strategy = {
    ...missingInstagramVideo,
    calendar: [
      ...missingInstagramVideo.calendar,
      {
        id: "ig-vid",
        date: "2026-10-15",
        channel: "linkedin",
        format: "talking_video",
        alsoOn: ["instagram"],
        title: "Weekly demo",
        status: "idea",
      },
    ],
  };
  expect(states(planningChecklist([], withInstagramVideo, true))).toEqual([
    "done",
    "done",
    "working",
  ]);

  // All 4 weeks spanned and no shortfall or remaining calendar work -> ticks phase 2 done and moves to final checks.
  expect(
    states(planningChecklist([], fourWeekStrategy, true, null, false)),
  ).toEqual(["done", "done", "working"]);

  // When the turn stops mid-way before calendar completes, phase 1 stays ticked and the active spinner stops.
  expect(states(planningChecklist([], coreOnly, false))).toEqual([
    "done",
    "next",
    "next",
  ]);
  // Once calendar coverage is complete and the turn is no longer running, final checks mark done.
  expect(states(planningChecklist([], fourWeekStrategy, false))).toEqual([
    "done",
    "done",
    "done",
  ]);
});

it("stays strictly forward-only even when later tool calls repeat an earlier kind", () => {
  // Re-checking accounts after strategy writing started never steps back to phase 0.
  expect(
    states(
      planningChecklist(
        [
          step("other", "done", "o1"),
          step("strategy", "running", "s1"),
          step("other", "running", "o2"),
        ],
        null,
        true,
      ),
    ),
  ).toEqual(["done", "working", "next"]);
  // A follow-up save_strategy while calendar is still incomplete stays on phase 2.
  expect(
    states(
      planningChecklist(
        [step("strategy", "running", "s2")],
        { ...strategy, calendar: [] },
        true,
      ),
    ),
  ).toEqual(["done", "working", "next"]);
  // A repair save_strategy after four weeks landed never steps back from final checks to writing.
  expect(
    states(
      planningChecklist(
        [step("strategy", "running", "s3")],
        fourWeekStrategy,
        true,
      ),
    ),
  ).toEqual(["done", "done", "working"]);
});

it("names example posts for cmo-v22 and waits for the minimum example count before final checks", () => {
  const examplesCore = {
    ...strategy,
    calendar: [],
    monthWriter: { state: "examples" as const, attempts: 0 },
  };
  const exampleItems = planningChecklist([], examplesCore, true);
  expect(exampleItems.map((item) => item.label)).toEqual([
    "Reviewing your brand and channels",
    "Writing your strategy and example posts",
    "Final checks against your brand",
  ]);
  expect(states(exampleItems)).toEqual(["done", "working", "next"]);

  // Fewer than 3 saved example posts stays in "Writing your strategy and example posts".
  const partialExamples = {
    ...examplesCore,
    calendar: strategy.calendar.slice(0, 1),
  };
  expect(states(planningChecklist([], partialExamples, true))).toEqual([
    "done",
    "working",
    "next",
  ]);

  // 3+ example posts advances to final checks while running, and done once finished.
  const completeExamples = { ...examplesCore, calendar: strategy.calendar };
  expect(states(planningChecklist([], completeExamples, true))).toEqual([
    "done",
    "done",
    "working",
  ]);
  expect(states(planningChecklist([], completeExamples, false))).toEqual([
    "done",
    "done",
    "done",
  ]);

  const fullMonthItems = planningChecklist(
    [],
    { ...strategy, calendar: [] },
    true,
  );
  expect(fullMonthItems[1]?.label).toBe("Writing your four-week strategy");
});
