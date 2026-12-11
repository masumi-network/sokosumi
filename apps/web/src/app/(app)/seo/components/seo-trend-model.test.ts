import { GOOGLE_EVENTS_AS_OF } from "@sokosumi/utils";
import { describe, expect, it } from "vitest";
import {
  seoChartEvents,
  seoMarkerLayout,
  seoTrendModel,
} from "./seo-trend-model";

const days = (values: (number | null)[]) =>
  values.map((value, index) => ({
    date: `2026-10-${String(index + 10).padStart(2, "0")}`,
    value,
  }));

describe("seoTrendModel", () => {
  it("puts position 1 at the top and a worse position lower", () => {
    const model = seoTrendModel(days([1, 11]), "position");
    expect(model.ticks.map((tick) => tick.value)).toEqual([1, 5, 10, 15]);
    expect(model.ticks[0]).toEqual({ value: 1, y: 0 });
    expect(model.points[0].y).toBe(0);
    expect(model.points[1].y).toBeGreaterThan(model.points[0].y ?? 0);
    expect(model.bars).toBe(false);
  });

  it("splits a line at a missing day and keeps a lone day as a dot", () => {
    const model = seoTrendModel(days([3, 4, null, 2, null, 5, 6]), "count");
    expect(model.lines).toEqual([
      [0, 1],
      [5, 6],
    ]);
    expect(model.dots).toEqual([3]);
    expect(model.points[2].y).toBeNull();
  });

  it("joins single reads over the days between them, and breaks at a read without a value", () => {
    const reads = [
      { date: "2026-10-01", value: 4 },
      { date: "2026-10-08", value: 3 },
      { date: "2026-10-15", value: null },
      { date: "2026-10-22", value: 5 },
    ];
    const model = seoTrendModel(reads, "position", [], true);
    expect(model.lines).toEqual([[0, 1]]);
    expect(model.dots).toEqual([3]);
    // The same points as a daily series: every week apart is a gap.
    expect(seoTrendModel(reads, "position").dots).toEqual([0, 1, 3]);
  });

  it("puts a read outside the results in a band under every position, off the line", () => {
    const reads = [
      { date: "2026-10-01", value: 4 },
      { date: "2026-10-08", value: null, outside: { top: 20 } },
      { date: "2026-10-15", value: 20 },
      { date: "2026-10-22", value: null },
    ];
    const model = seoTrendModel(reads, "position", [], true);
    expect(model.points.map((point) => point.y)).toEqual([
      expect.any(Number),
      100,
      85,
      null,
    ]);
    // The worst position ends where the band starts: a mark in the band is under all of them.
    expect(model.outsideFrom).toBe(85);
    expect(model.ticks.at(-1)).toEqual({ value: 20, y: 85 });
    expect(model.lines).toEqual([]);
    expect(model.dots).toEqual([0, 2]);
    expect(model.points[1].outside).toEqual({ top: 20 });
    // Without such a read the positions keep the full height.
    expect(seoTrendModel(reads.slice(0, 1), "position").outsideFrom).toBeNull();
    // Only a position chart has the band.
    expect(seoTrendModel(reads, "count").points[1].y).toBeNull();
    // Reads outside the results alone, the count unknown too: the band stays and the axis names no position.
    const none = seoTrendModel(
      [
        { date: "2026-10-01", value: null, outside: { top: null } },
        { date: "2026-10-08", value: null, outside: { top: 20 } },
      ],
      "position",
      [],
      true,
    );
    expect(none.points.map((point) => point.y)).toEqual([100, 100]);
    expect(none.outsideFrom).toBe(85);
    expect(none.ticks).toEqual([]);
  });

  it("places days on a shared date axis that starts before and ends after its own days", () => {
    const model = seoTrendModel(
      [
        { date: "2026-10-03", value: 4 },
        { date: "2026-10-05", value: 5 },
      ],
      "position",
      [],
      true,
      [],
      { from: "2026-10-01", to: "2026-10-11" },
    );
    expect(model.points.map((point) => point.x)).toEqual([20, 40]);
    // The date labels are the axis days, not this chart's own: both charts show the same three.
    expect(model.axis).toEqual([
      { date: "2026-10-01", x: 0 },
      { date: "2026-10-06", x: 50 },
      { date: "2026-10-11", x: 100 },
    ]);
    expect(model.end).toBe("2026-10-11");
    // A change after the chart's own days, inside the axis, has its place on the plot.
    const later = seoTrendModel(
      [
        { date: "2026-10-03", value: 4 },
        { date: "2026-10-05", value: 5 },
      ],
      "position",
      [{ date: "2026-10-09", kind: "change", label: "Title" }],
      true,
      [],
      { from: "2026-10-01", to: "2026-10-11" },
    );
    expect(later.changes[0].x).toBe(80);
    // A domain inside the days never cuts them.
    const narrow = seoTrendModel(
      [
        { date: "2026-10-01", value: 4 },
        { date: "2026-10-11", value: 5 },
      ],
      "position",
      [],
      true,
      [],
      { from: "2026-10-03", to: "2026-10-05" },
    );
    expect(narrow.points.map((point) => point.x)).toEqual([0, 100]);
    expect(narrow.end).toBe("2026-10-11");
  });

  it("draws an all-zero count on the baseline without dividing by zero", () => {
    const model = seoTrendModel(days([0, 0, 0]), "count");
    expect(model.points.map((point) => point.y)).toEqual([100, 100, 100]);
    expect(model.ticks.map((tick) => tick.value)).toEqual([0, 1]);
  });

  it("uses whole-number ticks for counts and clean steps for rates", () => {
    expect(
      seoTrendModel(days([0, 4]), "count").ticks.map((tick) => tick.value),
    ).toEqual([0, 2, 4]);
    expect(
      seoTrendModel(days([0, 1]), "ratio").ticks.map((tick) => tick.value),
    ).toEqual([0, 0.5, 1]);
  });

  it("covers the highest day inside the axis", () => {
    const model = seoTrendModel(days([0, 7, 3]), "count");
    const top = model.ticks.at(-1)?.value ?? 0;
    expect(top).toBeGreaterThanOrEqual(7);
    expect(
      Math.min(...model.points.map((point) => point.y ?? 100)),
    ).toBeGreaterThanOrEqual(0);
  });

  it("treats a stored position 0 as a day without a position", () => {
    const model = seoTrendModel(days([0, 3]), "position");
    expect(model.points[0].value).toBeNull();
    expect(model.points[0].y).toBeNull();
    expect(model.dots).toEqual([1]);
  });

  it("places days by date, so a day the source left out is a gap", () => {
    const model = seoTrendModel(
      [
        { date: "2026-10-01", value: 0.1 },
        { date: "2026-10-02", value: 0.2 },
        { date: "2026-10-05", value: 0.3 },
      ],
      "ratio",
    );
    expect(model.points.map((point) => point.x)).toEqual([0, 25, 100]);
    expect(model.lines).toEqual([[0, 1]]);
    expect(model.dots).toEqual([2]);
  });

  it("centres count bars in one band per calendar day", () => {
    const model = seoTrendModel(
      [
        { date: "2026-10-01", value: 1 },
        { date: "2026-10-02", value: 2 },
        { date: "2026-10-05", value: 3 },
      ],
      "count",
    );
    expect(model.bars).toBe(true);
    expect(model.band).toBe(20);
    expect(model.points.map((point) => point.x)).toEqual([10, 30, 90]);
  });

  it("keeps rate ticks at least one tenth of a percent apart", () => {
    const ticks = seoTrendModel(days([0, 0.0012]), "ratio").ticks.map(
      (tick) => tick.value,
    );
    for (const [index, value] of ticks.slice(1).entries())
      expect(value - ticks[index]).toBeGreaterThanOrEqual(0.001 - 1e-12);
  });
});

describe("change markers", () => {
  const days = ["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-05"].map(
    (date) => ({ date, value: 1 }),
  );

  it("puts a change on its calendar day, merges one day's changes and drops days before the chart", () => {
    const model = seoTrendModel(days, "position", [
      { date: "2026-10-03", kind: "change", label: "New title" },
      { date: "2026-10-03", kind: "verified", label: "Fix" },
      { date: "2026-10-03", kind: "audit", label: "" },
      { date: "2026-10-04", kind: "task", label: "Moved page" },
      { date: "2026-09-30", kind: "change", label: "Before the chart" },
      { date: "2026-10-07", kind: "change", label: "After the last day" },
    ]);
    expect(model.changes).toEqual([
      {
        date: "2026-10-03",
        events: [
          { kind: "change", label: "New title" },
          { kind: "verified", label: "Fix" },
          { kind: "audit", label: "" },
        ],
        // A confirmed fix outranks the change and the audit of the same day.
        kind: "verified",
        x: 50,
      },
      // A day without a measurement still has its place on the calendar.
      {
        date: "2026-10-04",
        events: [{ kind: "task", label: "Moved page" }],
        kind: "task",
        x: 75,
      },
      // Google has not reported this day yet: kept, not plotted.
      {
        date: "2026-10-07",
        events: [{ kind: "change", label: "After the last day" }],
        kind: "change",
        x: null,
      },
    ]);
  });

  it("centres a change in its day band for bars", () => {
    const model = seoTrendModel(days, "count", [
      { date: "2026-10-01", kind: "change", label: "Launch" },
    ]);
    expect(model.changes[0].x).toBe(10);
  });
});

describe("seoTrendModel Google update bands", () => {
  const event = (first: string, last: string | null) => ({
    name: `${first} update`,
    kind: "core update" as const,
    first,
    last,
    touches: "rankings",
    clicks: true,
    sources: [],
  });
  // 2026-10-10 to 2026-10-14: five days.
  const five = days([1, 2, 3, 4, 5]);

  it("places a band on the day bands of a count chart, cut at the plotted days", () => {
    const model = seoTrendModel(five, "count", [], false, [
      event("2026-10-11", "2026-10-12"),
      event("2026-10-01", "2026-10-10"),
      event("2026-10-14", "2026-10-30"),
    ]);
    expect(
      model.updates.map(({ x, width }) => [x, width].map(Math.round)),
    ).toEqual([
      [20, 40],
      [0, 20],
      [80, 20],
    ]);
  });

  it("spans half a day around each point of a line chart", () => {
    const model = seoTrendModel(five, "position", [], false, [
      event("2026-10-12", "2026-10-12"),
    ]);
    expect(model.updates).toEqual([
      expect.objectContaining({ x: 37.5, width: 25 }),
    ]);
  });

  it("drops events outside the plotted days and draws a lasting change on its first day", () => {
    const model = seoTrendModel(five, "count", [], false, [
      event("2026-09-01", "2026-10-09"),
      event("2026-10-15", "2026-10-20"),
      event("2026-10-13", null),
      event("2026-10-15", null),
    ]);
    expect(model.updates).toEqual([
      expect.objectContaining({ first: "2026-10-13", x: 60, width: 20 }),
    ]);
  });

  it("runs the band of an update still rolling out to the last plotted day", () => {
    // 2026-11-08 to 2026-11-15: the November 2026 core update started on 2026-11-10, with no end on 2026-11-13.
    const november = Array.from({ length: 8 }, (_, index) => ({
      date: `2026-11-${String(8 + index).padStart(2, "0")}`,
      value: 1,
    }));
    const model = seoTrendModel(november, "count");
    expect(model.updates).toEqual([
      expect.objectContaining({
        name: "November 2026 core update",
        first: "2026-11-10",
        last: "2026-11-13",
        x: 25,
        width: 75,
      }),
    ]);
    expect(model.updatesOn("2026-11-15")).toEqual([
      "November 2026 core update",
    ]);
    expect(model.updatesOn("2026-11-09")).toEqual([]);
    expect(model.updatesAsOf).toBe("2026-11-13");
  });

  it("stops an open band at the as-of day plus the longest finished rollout of the table", () => {
    // The longest finished rollout is the March 2024 core update: 2024-03-05 to 2024-04-19, 45 days.
    // So the open November 2026 core update shades at most to 2026-11-13 plus 45 days: 2026-12-28.
    const winter = Array.from({ length: 120 }, (_, index) => ({
      date: new Date(Date.UTC(2026, 10, 8 + index)).toISOString().slice(0, 10),
      value: 1,
    }));
    const model = seoTrendModel(winter, "count");
    const [open] = model.updates;
    expect(open.name).toBe("November 2026 core update");
    // Day bands of 100 / 120 percent: 2026-11-10 is band 2, 2026-12-28 is band 50.
    expect(open.x).toBeCloseTo((2 * 100) / 120);
    expect(open.x + open.width).toBeCloseTo((51 * 100) / 120);
    expect(model.updatesOn("2026-12-28")).toEqual([
      "November 2026 core update",
    ]);
    expect(model.updatesOn("2026-12-29")).toEqual([]);
  });

  it("draws no band without points", () => {
    expect(
      seoTrendModel([], "count", [], false, [event("2026-10-11", "2026-10-12")])
        .updates,
    ).toEqual([]);
  });

  it("marks clippedStart and clippedEnd accurately and aligns startX/endX to exact plotted days", () => {
    const model = seoTrendModel(five, "position", [], false, [
      event("2026-10-01", "2026-10-11"), // started before Oct 10 -> clippedStart
      event("2026-10-11", "2026-10-13"), // fully inside -> neither clipped
      event("2026-10-13", "2026-10-20"), // ends after Oct 14 -> clippedEnd
    ]);
    expect(
      model.updates.map(({ clippedStart, clippedEnd, startX, endX }) => ({
        clippedStart,
        clippedEnd,
        startX,
        endX,
      })),
    ).toEqual([
      { clippedStart: true, clippedEnd: false, startX: 0, endX: 25 },
      { clippedStart: false, clippedEnd: false, startX: 25, endX: 75 },
      { clippedStart: false, clippedEnd: true, startX: 75, endX: 100 },
    ]);
  });
});

describe("seoChartEvents", () => {
  // 2026-02-01 to 2026-04-30: the impressions logging error and the job listing error fall in it.
  const spring = Array.from({ length: 89 }, (_, index) => ({
    date: new Date(Date.UTC(2026, 1, 1 + index)).toISOString().slice(0, 10),
    value: 1,
  }));
  const shaded = (source: string, key: string) =>
    seoTrendModel(
      spring,
      "count",
      [],
      false,
      seoChartEvents({ source, key }),
    ).updates.map((update) => update.name);
  const updates = [
    "Serving was experiencing an issue (15 minutes)",
    "March 2026 spam update",
    "March 2026 core update",
  ];

  it("keeps an anomaly that did not touch clicks off a clicks chart and off Analytics", () => {
    expect(shaded("search_console", "clicks")).toEqual(updates);
    expect(shaded("ga4", "sessions")).toEqual(updates);
    expect(shaded("search_console", "impressions")).toEqual([
      ...updates,
      "Impressions logging error",
    ]);
  });

  it("keeps a Search Console data anomaly off the positions of the paid SERP checks", () => {
    expect(shaded("search_console", "position")).toEqual([
      ...updates,
      "Impressions logging error",
    ]);
    expect(shaded("serp", "position")).toEqual(updates);
  });
});

describe("seoTrendModel updatesAsOf", () => {
  it("names the end of the update table only beside a band or past that end", () => {
    const old = [{ date: "2026-01-02", value: 1 }];
    expect(seoTrendModel(old, "count", [], false, []).updatesAsOf).toBeNull();
    const late = [
      {
        date: `${Number(GOOGLE_EVENTS_AS_OF.slice(0, 4)) + 1}-01-01`,
        value: 1,
      },
    ];
    expect(seoTrendModel(late, "count", [], false, []).updatesAsOf).toMatch(
      /^\d{4}-\d{2}-\d{2}$/,
    );
  });
});

describe("seoMarkerLayout", () => {
  const icon = 14;
  const step = 16;
  const count = (days: number) => Math.max(icon, String(days).length * 8 + 4);

  // Eight marked days in a row stacked their icons at one place on a phone (fix round 2); 90 days on a 10px plot
  // overflowed it, and on a 0px plot drew 90 icons at one spot (fix round 3).
  it("keeps markers apart and inside the row, near their days, and places every day once", () => {
    for (const width of [0, 10, 14, 20, 120, 265, 330, 700, 1200])
      for (const days of [1, 2, 8, 30, 90])
        for (const start of [0, 50, 97]) {
          const xs = Array.from(
            { length: days },
            (_, day) => start + (day * (100 - start)) / 90,
          );
          const slots = seoMarkerLayout(xs, width, icon, step, count);
          if (width < icon) {
            expect(slots).toEqual([]);
            continue;
          }
          if (!slots.length) {
            // Only a count wider than the row is left out.
            expect(count(days)).toBeGreaterThan(width);
            continue;
          }
          expect(slots[0].from).toBe(0);
          expect(slots.at(-1)?.to).toBe(days - 1);
          for (const [index, slot] of slots.entries()) {
            expect(slot.left).toBeGreaterThanOrEqual(0);
            expect(slot.left + slot.width).toBeLessThanOrEqual(width + 1e-9);
            if (slot.to === slot.from) {
              expect(slot.width).toBe(icon);
              const day = (xs[slot.from] / 100) * width;
              expect(Math.abs(slot.left + icon / 2 - day)).toBeLessThanOrEqual(
                step + 1e-9,
              );
            } else expect(slot.width).toBe(count(slot.to - slot.from + 1));
            const before = slots[index - 1];
            if (!before) continue;
            expect(slot.from).toBe(before.to + 1);
            expect(
              slot.left - (before.left + before.width),
            ).toBeGreaterThanOrEqual(step - icon - 1e-9);
          }
        }
  });

  // Two near days that fit side by side became one "2" (fix round 3).
  it("draws two near days as two icons where they fit", () => {
    const slots = seoMarkerLayout([50, 51], 330, icon, step, count);
    expect(slots.map(({ from, to }) => [from, to])).toEqual([
      [0, 0],
      [1, 1],
    ]);
  });
});
