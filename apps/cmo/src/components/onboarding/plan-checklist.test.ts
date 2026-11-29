import { expect, it } from "vitest";

import { strategy } from "../../test-fixtures/onboarding";
import { planningChecklist, planningRows } from "./plan-step";

type Step = Parameters<typeof planningChecklist>[0][number];

const step = (
  kind: Step["kind"],
  status: Step["status"],
  id: string = kind,
): Step => ({ kind, status, id, label: kind, url: null, at: new Date(0) });

const states = (items: { state: string }[]) => items.map((item) => item.state);

it("starts on reviewing channels before Core reports a step", () => {
  expect(states(planningChecklist([], null, true))).toEqual([
    "working",
    "next",
    "next",
    "next",
  ]);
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

it("advances to posts once the core strategy lands, then final checks once posts land", () => {
  const coreOnly = { ...strategy, calendar: [] };
  expect(states(planningChecklist([], coreOnly, true))).toEqual([
    "done",
    "done",
    "working",
    "next",
  ]);
  expect(states(planningChecklist([], strategy, true))).toEqual([
    "done",
    "done",
    "done",
    "working",
  ]);
  // When the turn stops/fails mid-way, completed phases stay ticked and the active spinner stops.
  expect(states(planningChecklist([], coreOnly, false))).toEqual([
    "done",
    "done",
    "next",
    "next",
  ]);
  expect(states(planningChecklist([], strategy, false))).toEqual([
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
  // A repair save_strategy after posts landed never steps back from final checks to posts.
  expect(
    states(
      planningChecklist([step("strategy", "running", "s3")], strategy, true),
    ),
  ).toEqual(["done", "done", "done", "working"]);
});

it("names example posts for cmo-v22 and four weeks for a full month", () => {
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
  expect(
    planningRows([], { ...examplesCore, calendar: strategy.calendar }, true)[0]
      ?.label,
  ).toBe("Checking the strategy against your brand");

  const fullMonthItems = planningChecklist(
    [],
    { ...strategy, calendar: [] },
    true,
  );
  expect(fullMonthItems[2]?.label).toBe("Planning four weeks, day by day");
});
