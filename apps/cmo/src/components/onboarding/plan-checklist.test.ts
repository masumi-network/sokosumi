import { expect, it } from "vitest";

import { strategy } from "../../test-fixtures/onboarding";
import { planningChecklist, planningRows } from "./plan-step";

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

it("starts on reviewing channels with neutral post wording before the first save lands", () => {
  const initial = planningChecklist([], null, true);
  expect(states(initial)).toEqual(["working", "next", "next", "next"]);
  expect(initial[2]?.label).toBe("Writing your posts");
  expect(initial[2]?.label).not.toContain("four weeks");

  expect(states(planningChecklist([], null, false))).toEqual([
    "next",
    "next",
    "next",
    "next",
  ]);
});

it("advances to positioning and topics once channels finish or strategy saving starts", () => {
  expect(
    states(planningChecklist([step("other", "done")], null, true)),
  ).toEqual(["done", "working", "next", "next"]);
  expect(
    states(planningChecklist([step("strategy", "running")], null, true)),
  ).toEqual(["done", "working", "next", "next"]);
});

it("keeps full-month writing active through partial weeks and strategy shortfalls until all four weeks land", () => {
  const coreOnly = { ...strategy, calendar: [] };
  expect(states(planningChecklist([], coreOnly, true))).toEqual([
    "done",
    "done",
    "working",
    "next",
  ]);

  // Week 1 only (single entry or week-1 entries): never checks off all four weeks.
  expect(states(planningChecklist([], weekOneOnly, true))).toEqual([
    "done",
    "done",
    "working",
    "next",
  ]);
  expect(planningRows([], weekOneOnly, true)[0]?.label).toBe(
    "Writing four weeks, day by day",
  );
  // Stopping after week 1 keeps phase 3 unticked and stops the spinner.
  expect(states(planningChecklist([], weekOneOnly, false))).toEqual([
    "done",
    "done",
    "next",
    "next",
  ]);

  // Weeks 1..3 (15-day span = 3 weeks) still stay in the writing phase.
  expect(states(planningChecklist([], strategy, true))).toEqual([
    "done",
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
  ).toEqual(["done", "done", "working", "next"]);
  expect(
    planningRows([], fourWeekStrategy, true, { planned: 24, promised: 48 })[0]
      ?.label,
  ).toBe("Writing four weeks, day by day");

  // All 4 weeks spanned, but Core still reports remaining calendar work (e.g. finish turn adding a video).
  expect(
    states(planningChecklist([], fourWeekStrategy, true, null, true)),
  ).toEqual(["done", "done", "working", "next"]);
  expect(planningRows([], fourWeekStrategy, true, null, true)[0]?.label).toBe(
    "Writing four weeks, day by day",
  );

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
    "done",
    "working",
    "next",
  ]);
  expect(planningRows([], missingInstagramVideo, true)[0]?.label).toBe(
    "Writing four weeks, day by day",
  );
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
    "done",
    "working",
  ]);

  // All 4 weeks spanned and no shortfall or remaining calendar work -> ticks phase 3 done and moves to final checks.
  expect(
    states(planningChecklist([], fourWeekStrategy, true, null, false)),
  ).toEqual(["done", "done", "done", "working"]);
  expect(planningRows([], fourWeekStrategy, true, null, false)[0]?.label).toBe(
    "Checking the strategy against your brand",
  );

  // When the turn stops/fails mid-way, completed phases stay ticked and the active spinner stops.
  expect(states(planningChecklist([], coreOnly, false))).toEqual([
    "done",
    "done",
    "next",
    "next",
  ]);
  expect(states(planningChecklist([], fourWeekStrategy, false))).toEqual([
    "done",
    "done",
    "done",
    "next",
  ]);
});

it("stays strictly forward-only even when later tool calls repeat an earlier kind", () => {
  // Re-checking accounts after accounts already finished never steps back to phase 0.
  expect(
    states(
      planningChecklist(
        [step("other", "done", "o1"), step("other", "running", "o2")],
        null,
        true,
      ),
    ),
  ).toEqual(["done", "working", "next", "next"]);
  // A follow-up save_strategy after core landed never steps back from posts to core.
  expect(
    states(
      planningChecklist(
        [step("strategy", "running", "s2")],
        { ...strategy, calendar: [] },
        true,
      ),
    ),
  ).toEqual(["done", "done", "working", "next"]);
  // A repair save_strategy after four weeks landed never steps back from final checks to posts.
  expect(
    states(
      planningChecklist(
        [step("strategy", "running", "s3")],
        fourWeekStrategy,
        true,
      ),
    ),
  ).toEqual(["done", "done", "done", "working"]);
});

it("names example posts for cmo-v22 and waits for the minimum example count before final checks", () => {
  const examplesCore = {
    ...strategy,
    calendar: [],
    monthWriter: { state: "examples" as const, attempts: 0 },
  };
  const exampleItems = planningChecklist([], examplesCore, true);
  expect(exampleItems.map((item) => item.label)).toEqual([
    "Reviewing your channels",
    "Mapping your positioning and topics",
    "Writing example posts",
    "Checking the strategy against your brand",
  ]);
  expect(states(exampleItems)).toEqual(["done", "done", "working", "next"]);
  expect(planningRows([], examplesCore, true)[0]?.label).toBe(
    "Writing example posts",
  );

  // Fewer than 3 saved example posts stays in "Writing example posts".
  const partialExamples = {
    ...examplesCore,
    calendar: strategy.calendar.slice(0, 1),
  };
  expect(states(planningChecklist([], partialExamples, true))).toEqual([
    "done",
    "done",
    "working",
    "next",
  ]);
  expect(planningRows([], partialExamples, true)[0]?.label).toBe(
    "Writing example posts",
  );

  // 3+ example posts advances to final checks.
  const completeExamples = { ...examplesCore, calendar: strategy.calendar };
  expect(states(planningChecklist([], completeExamples, true))).toEqual([
    "done",
    "done",
    "done",
    "working",
  ]);
  expect(planningRows([], completeExamples, true)[0]?.label).toBe(
    "Checking the strategy against your brand",
  );

  const fullMonthItems = planningChecklist(
    [],
    { ...strategy, calendar: [] },
    true,
  );
  expect(fullMonthItems[2]?.label).toBe("Planning four weeks, day by day");
});
