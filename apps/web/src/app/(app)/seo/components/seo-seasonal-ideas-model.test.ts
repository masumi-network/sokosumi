import type { ProjectSeoAction } from "@sokosumi/core-client";
import { expect, it } from "vitest";
import {
  canDraftSeoAction,
  seasonalIdeaTiming,
} from "./seo-seasonal-ideas-model";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

type Idea = NonNullable<SeoWorkspaceModel["data"]["seasonalIdeas"]>[number];
const window = (targetPeriod: string) => ({
  targetPeriod,
  historicalPeriod: `${Number(targetPeriod.slice(0, 4)) - 1}${targetPeriod.slice(4)}`,
  historicalVolume: 90,
  baselineMedian: 20,
});
const idea: Idea = {
  keyword: "sail storage",
  audience: "boat owners",
  url: "https://example.com/",
  asOf: new Date("2026-10-01T00:00:00Z"),
  country: "DE",
  language: "de",
  pageQuote: "Learn about sail storage for the winter.",
  action: "improve_existing_page",
  limitations: ["timing_uncertain"],
  event: null,
  comparison: null,
  windows: [window("2026-11"), window("2026-12")],
};
const event = {
  ...idea,
  windows: [],
  event: {
    name: "Christmas",
    scope: "Federal holiday",
    date: new Date("2026-12-25T00:00:00Z"),
  },
};

it("drops a planned month once it has ended in the selected market", () => {
  expect(
    seasonalIdeaTiming(idea, new Date("2026-11-30T22:59:00Z")),
  ).toMatchObject({ upcoming: ["2026-11", "2026-12"], passed: false });
  expect(
    seasonalIdeaTiming(idea, new Date("2026-11-30T23:00:00Z")),
  ).toMatchObject({
    upcoming: ["2026-12"],
    passedMonths: ["2026-11"],
    passed: false,
  });
  expect(
    seasonalIdeaTiming(idea, new Date("2027-01-15T00:00:00Z")),
  ).toMatchObject({ upcoming: [], passed: true });
});

it("keeps an event current until its market day has ended", () => {
  expect(
    seasonalIdeaTiming(event, new Date("2026-12-25T22:59:00Z")).passed,
  ).toBe(false);
  expect(
    seasonalIdeaTiming(event, new Date("2026-12-25T23:00:00Z")).passed,
  ).toBe(true);
  expect(
    seasonalIdeaTiming(
      { ...event, country: "US" },
      new Date("2026-12-25T23:00:00Z"),
    ).passed,
  ).toBe(false);
  expect(
    seasonalIdeaTiming(
      { ...event, country: "IN" },
      new Date("2026-12-25T18:30:00Z"),
    ).passed,
  ).toBe(true);
});

it("shows the latest year of measured months", () => {
  const observedMonths = Array.from({ length: 15 }, (_, i) => ({
    period: `20${25 + Math.floor((i + 7) / 12)}-${String(((i + 7) % 12) + 1).padStart(2, "0")}`,
    volume: i,
  }));
  const shown = seasonalIdeaTiming(
    { ...idea, observedMonths },
    new Date("2026-11-01T00:00:00Z"),
  ).observed;
  expect(shown).toHaveLength(12);
  expect(shown[0]).toEqual({ period: "2025-11", volume: 3 });
  expect(shown.at(-1)).toEqual({ period: "2026-10", volume: 14 });
});

const planned: Idea = {
  ...idea,
  windows: [
    {
      ...window("2026-11"),
      prepareFrom: "2026-10",
      startsAt: new Date("2026-10-31T23:00:00Z"),
      endsAt: new Date("2026-11-30T23:00:00Z"),
      planningSignal: {
        key: "singleSignal",
        rise: 350,
        count: 90,
        months: ["2025-11"],
        trends: [],
      },
    },
    {
      ...window("2026-12"),
      prepareFrom: "2026-11",
      startsAt: new Date("2026-11-30T23:00:00Z"),
      endsAt: new Date("2026-12-31T23:00:00Z"),
      planningSignal: {
        key: "zeroSignal",
        rise: null,
        count: 90,
        months: ["2025-12"],
        trends: [],
      },
    },
  ],
  passedAt: new Date("2026-12-31T23:00:00Z"),
  draftableUntil: new Date("2026-11-30T23:00:00Z"),
  actionId: "seasonal:" + "a".repeat(64),
};
const at = (iso: string) => new Date(iso);
const ms = (date: Date | undefined, offset: number) =>
  new Date((date?.getTime() ?? 0) + offset);

it("reads seo-bot's instants for a planned idea and switches exactly at each boundary", () => {
  const [november, december] = planned.windows;
  expect(seasonalIdeaTiming(planned, ms(november.startsAt, -1))).toMatchObject({
    upcoming: ["2026-11", "2026-12"],
    isNow: false,
    prepareFrom: "2026-10",
    passed: false,
    signal: november.planningSignal,
  });
  expect(seasonalIdeaTiming(planned, ms(november.startsAt, 0))).toMatchObject({
    isNow: true,
    prepareFrom: "2026-11",
  });
  expect(seasonalIdeaTiming(planned, ms(november.endsAt, -1))).toMatchObject({
    upcoming: ["2026-11", "2026-12"],
    passedMonths: [],
  });
  expect(seasonalIdeaTiming(planned, ms(november.endsAt, 0))).toMatchObject({
    upcoming: ["2026-12"],
    passedMonths: ["2026-11"],
    isNow: true,
    prepareFrom: "2026-12",
    signal: december.planningSignal,
  });
  expect(
    seasonalIdeaTiming(planned, ms(planned.passedAt ?? undefined, -1)).passed,
  ).toBe(false);
  expect(
    seasonalIdeaTiming(planned, ms(planned.passedAt ?? undefined, 0)),
  ).toMatchObject({ passed: true, upcoming: [], signal: null });
});

it("never passes a planned idea whose passedAt is null", () => {
  expect(
    seasonalIdeaTiming(
      { ...planned, windows: [], passedAt: null },
      at("2030-01-01T00:00:00Z"),
    ),
  ).toMatchObject({ passed: false, upcoming: [], isNow: false });
});

it("drafts a planned seasonal Action until draftableUntil, and always when it is null", () => {
  const action = {
    id: planned.actionId,
    status: "recommended",
  } as ProjectSeoAction;
  const data = (seasonalIdeas: Idea[]) =>
    ({
      availableActions: { canEdit: true },
      seasonalIdeas,
    }) as unknown as SeoWorkspaceModel["data"];
  const until = planned.draftableUntil ?? undefined;
  expect(canDraftSeoAction(data([planned]), action, ms(until, -1))).toBe(true);
  expect(canDraftSeoAction(data([planned]), action, ms(until, 0))).toBe(false);
  expect(
    canDraftSeoAction(
      data([{ ...planned, draftableUntil: null }]),
      action,
      at("2030-01-01T00:00:00Z"),
    ),
  ).toBe(true);
});

it("keeps the legacy market-clock rule for an idea from before seo-bot passedAt", () => {
  const action = {
    id: planned.actionId,
    status: "recommended",
  } as ProjectSeoAction;
  const legacy = { ...idea, actionId: planned.actionId };
  const data = {
    availableActions: { canEdit: true },
    seasonalIdeas: [legacy],
  } as unknown as SeoWorkspaceModel["data"];
  // Berlin is in December here, so the December window is due now and November has passed.
  const now = at("2026-11-30T23:30:00Z");
  expect(seasonalIdeaTiming(legacy, now)).toMatchObject({
    upcoming: ["2026-12"],
    passedMonths: ["2026-11"],
    isNow: true,
    prepareFrom: "2026-12",
    signal: { key: "singleSignal", rise: 350, months: ["2025-12"] },
  });
  expect(canDraftSeoAction(data, action, now)).toBe(true);
  expect(canDraftSeoAction(data, action, at("2026-12-31T23:30:00Z"))).toBe(
    false,
  );
});

it("counts a planned window without endsAt as neither upcoming nor passed", () => {
  const { endsAt: _endsAt, ...open } = planned.windows[0];
  const idea = {
    ...planned,
    passedAt: null,
    windows: [open, planned.windows[1]],
  };
  for (const now of [
    ms(planned.windows[0].startsAt, -1),
    ms(planned.windows[0].endsAt, 0),
  ])
    expect(seasonalIdeaTiming(idea, now)).toMatchObject({
      upcoming: ["2026-12"],
      passedMonths: [],
      signal: planned.windows[1].planningSignal,
    });
});
