import { expect, it } from "vitest";
import {
  seoDeviceReason,
  seoDeviceVerdict,
  seoHistoryGap,
  seoPageTrend,
  seoPageVerdict,
  seoSiteSpeedRows,
  seoSpeedOutsideTable,
  seoSpeedUnmeasuredReason,
  seoVitalStatus,
  seoVitalTrend,
} from "./seo-speed-model";
import {
  seoTestSpeedField as field,
  seoTestSpeedLab as lab,
  seoTestSpeedDevice,
} from "./seo-test-fixture";

it("counts a value on a limit as inside it", () => {
  expect(seoVitalStatus("lcp", 2500)).toBe("good");
  expect(seoVitalStatus("lcp", 2501)).toBe("needs_improvement");
  expect(seoVitalStatus("lcp", 4000)).toBe("needs_improvement");
  expect(seoVitalStatus("lcp", 4001)).toBe("poor");
  expect(seoVitalStatus("cls", 0.1)).toBe("good");
  expect(seoVitalStatus("inp", 501)).toBe("poor");
  expect(seoVitalStatus("inp", null)).toBe("too_little_data");
});

it("lets real visitors lead over a slow lab test", () => {
  const verdict = seoDeviceVerdict(
    seoTestSpeedDevice({
      field: field({ lcp: 2000, inp: 150, cls: 0.05 }, "origin"),
      lab: lab({ lcp: 7400, cls: 0 }),
    }),
  );
  expect(verdict).toMatchObject({
    source: "fieldOrigin",
    verdict: "pass",
    worst: "good",
  });
});

it("falls back to the lab test when Google measured no Core Web Vital for visitors", () => {
  const verdict = seoDeviceVerdict(
    seoTestSpeedDevice({
      field: field({ lcp: null, inp: null, cls: null }),
      lab: lab({ lcp: 4200, cls: 0.2 }),
    }),
  );
  expect(verdict).toMatchObject({
    source: "lab",
    verdict: "over",
    over: ["lcp", "cls"],
    worst: "poor",
  });
});

it("passes a page without INP data and keeps the gap in the vitals", () => {
  const verdict = seoDeviceVerdict(
    seoTestSpeedDevice({ field: field({ lcp: 2000, inp: null, cls: 0.05 }) }),
  );
  expect(verdict.verdict).toBe("pass");
  expect(verdict.vitals[1]).toEqual({
    metric: "inp",
    value: null,
    status: "too_little_data",
    good: 200,
    poor: 500,
  });
});

it("gives no verdict without LCP", () => {
  const verdict = seoDeviceVerdict(
    seoTestSpeedDevice({ field: field({ lcp: null, inp: 100, cls: 0.05 }) }),
  );
  expect(verdict).toMatchObject({
    verdict: "unknown",
    worst: "too_little_data",
  });
});

it("puts a page over the limit when one device is over it", () => {
  const page = seoPageVerdict([
    seoTestSpeedDevice({ lab: lab({ lcp: 3000, cls: 0 }) }),
    seoTestSpeedDevice({
      device: "desktop",
      field: field({ lcp: 1200, inp: 80, cls: 0 }),
    }),
  ]);
  expect(page).toMatchObject({
    verdict: "over",
    over: ["lcp"],
    worst: "needs_improvement",
    source: "lab",
  });
});

it("names the devices of a pass when another device has no verdict (review pass 20)", () => {
  const good = seoTestSpeedDevice({
    field: field({ lcp: 2000, inp: 150, cls: 0.05 }),
  });
  expect(
    seoPageVerdict([good, seoTestSpeedDevice({ device: "desktop" })]),
  ).toMatchObject({ verdict: "pass", passOn: ["mobile"] });
  expect(
    seoPageVerdict([good, { ...good, device: "desktop" }]).passOn,
  ).toBeNull();
  // Review pass 21: a caller that left out a slow device (the site speed table shows it) gets a pass of the rest only.
  expect(seoPageVerdict([{ ...good, device: "desktop" }]).passOn).toEqual([
    "desktop",
  ]);
  // Review pass 22: a device measured twice is named once.
  const desktop = { ...good, device: "desktop" as const };
  expect(seoPageVerdict([desktop, desktop]).passOn).toEqual(["desktop"]);
});

const weeks = ["2026-10-04", "2026-10-11", "2026-10-18", "2026-10-25"];

it("reads a falling LCP as getting faster and breaks the line at a week without a value", () => {
  const trend = seoVitalTrend("lcp", {
    status: "comparable",
    weeks,
    lcp: [4200, null, 3900, 3000],
  });
  expect(trend).toMatchObject({
    chart: true,
    direction: "better",
    first: { week: "2026-10-04", value: 4200 },
    last: { week: "2026-10-25", value: 3000 },
  });
  if (!trend.chart) return;
  expect(trend.points.map(({ y }) => y === null)).toEqual([
    false,
    true,
    false,
    false,
  ]);
  // The first week has no neighbor with a value: the chart draws it as a dot.
  expect(trend.points.map(({ alone }) => alone)).toEqual([
    true,
    false,
    false,
    false,
  ]);
  // The slow first week is higher in the chart than the last one, and the limit is under both.
  expect(trend.points[0].y).toBeLessThan(trend.points[3].y ?? 0);
  expect(trend.limit).toBeGreaterThan(trend.points[3].y ?? 1);
  expect(trend.limit).toBeLessThan(1);
});

it("places each week on the time axis by its date, so a missing week leaves a gap on the axis", () => {
  const trend = seoVitalTrend("lcp", {
    status: "comparable",
    weeks: ["2026-10-04", "2026-10-11", "2026-10-18", "2026-11-01"],
    lcp: [4200, 3900, 3500, 3000],
  });
  if (!trend.chart) throw new Error("expected a chart");
  expect(trend.points.map(({ x }) => x)).toEqual([0, 0.25, 0.5, 1]);
});

it("reads a CLS change equal to the floor as steady, whatever the values", () => {
  // 0.14 - 0.12 is a little over 0.02 in binary floats; 0.12 - 0.10 a little under.
  for (const cls of [
    [0.12, 0.12, 0.12, 0.14],
    [0.1, 0.1, 0.1, 0.12],
  ])
    expect(
      seoVitalTrend("cls", { status: "comparable", weeks, cls }),
    ).toMatchObject({ direction: "steady" });
});

it("keeps the limit line inside the chart when every week is far under it", () => {
  const trend = seoVitalTrend("cls", {
    status: "comparable",
    weeks,
    cls: [0.01, 0.01, 0.01, 0.01],
  });
  expect(trend).toMatchObject({ chart: true, direction: "steady" });
  if (trend.chart) expect(trend.limit).toBeGreaterThan(0);
});

it("keeps each point at its height when the highest value is near the end of the number range", () => {
  const trend = seoVitalTrend("lcp", {
    status: "comparable",
    weeks: weeks.slice(0, 2),
    lcp: [100, 1.7e308],
  });
  if (!trend.chart) throw new Error("no chart");
  expect(trend.points[0]?.y).toBeCloseTo(1);
  expect(trend.points[1]?.y).toBeCloseTo(1 - 1 / 1.1);
});

it("keeps for the research panel the measurements that the speed table does not show", () => {
  const on = (pageUrl: string, device: "mobile" | "desktop") =>
    seoTestSpeedDevice({ pageUrl, testedUrl: pageUrl, device });
  const audit = [
    on("https://example.com/", "mobile"),
    on("https://example.com/", "desktop"),
    on("https://example.com/blog", "mobile"),
  ];
  // A reduced row shows one device; the blog page is not in the table.
  const table = { rows: [{ devices: [audit[0]!] }] };
  expect(seoSpeedOutsideTable(audit, table)).toEqual(audit.slice(1));
  expect(seoSpeedOutsideTable(audit, null)).toEqual(audit);
  expect(seoSpeedOutsideTable(undefined, table)).toBeUndefined();
  // The table shows the page's own read; the audit read went through a redirect and tested another URL.
  const redirected = seoTestSpeedDevice({
    pageUrl: "https://example.com/a",
    testedUrl: "https://example.com/b",
    device: "mobile",
  });
  const own = seoTestSpeedDevice({
    pageUrl: "https://example.com/a",
    testedUrl: "https://example.com/a",
    device: "mobile",
  });
  expect(
    seoSpeedOutsideTable([redirected], { rows: [{ devices: [own] }] }),
  ).toEqual([redirected]);
  // Review pass 27: the table shows the report's own read of an audited page with no redirect; the audit's
  // measured lab read of that page has the same page, device and tested URL, and stays.
  const audited = seoTestSpeedDevice({
    pageUrl: "https://example.com/pricing",
    testedUrl: "https://example.com/pricing",
    lab: {
      status: "measured",
      median: { lcp: 1800, cls: 0.02, fcp: null, tbt: null, si: null },
      runs: 1,
      ok: 1,
      lighthouse: null,
      pageSpeed: {
        scores: { performance: 91 },
        insights: [
          {
            id: "unused-javascript",
            title: "Unused JavaScript",
            detail: "108 KiB could be saved.",
            action: "Check the bundle.",
          },
        ],
      },
    },
  });
  const report = { ...audited, lab: { status: "quota" as const } };
  expect(
    seoSpeedOutsideTable([audited], { rows: [{ devices: [report] }] }),
  ).toEqual([audited]);
  // A copy of the shown read in another key order, nested objects and objects in arrays too, is the
  // same read: it is hidden.
  const reversed = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(reversed)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value)
              .reverse()
              .map(([k, v]) => [k, reversed(v)]),
          )
        : value;
  const copy = reversed(audited) as typeof audited;
  expect(
    seoSpeedOutsideTable([audited], { rows: [{ devices: [copy] }] }),
  ).toEqual([]);
});

it("calls a small change steady and a slower INP worse", () => {
  const history = {
    status: "comparable" as const,
    weeks,
    lcp: [2000, 2100, 2050, 2150],
    inp: [180, 200, 240, 260],
  };
  expect(seoVitalTrend("lcp", history)).toMatchObject({ direction: "steady" });
  expect(seoVitalTrend("inp", history)).toMatchObject({ direction: "worse" });
  expect(
    seoPageTrend([seoTestSpeedDevice({ field: { ...field(), history } })]),
  ).toBe("worse");
});

it("gives a reason and no chart for one week or for weeks that cannot be compared", () => {
  expect(
    seoVitalTrend("lcp", {
      status: "comparable",
      weeks,
      lcp: [null, null, null, 2400],
    }),
  ).toEqual({ chart: false, reason: "too_few" });
  // Review pass 32: an audit saved before the worker wrote weeks has a comparable history without them; it has no
  // series, not too few weeks.
  for (const old of [
    { status: "comparable" as const },
    { status: "comparable" as const, weeks: [] },
  ]) {
    expect(seoHistoryGap(old)).toBe("no_series");
    expect(seoVitalTrend("lcp", old)).toEqual({
      chart: false,
      reason: "no_series",
    });
  }
  expect(
    seoHistoryGap({ status: "comparable", weeks, lcp: [1, 2, 3, 4] }),
  ).toBeNull();
  // Review pass 37: a history that kept the weeks but not this metric's series has no series for it.
  expect(
    seoVitalTrend("inp", { status: "comparable", weeks, lcp: [1, 2, 3, 4] }),
  ).toEqual({ chart: false, reason: "no_series" });
  expect(seoVitalTrend("lcp", { status: "incompatible_population" })).toEqual({
    chart: false,
    reason: "incompatible_population",
  });
});

it("names no share of page loads when Google gave no device mix", () => {
  const check = {
    device: "mobile" as const,
    basis: "crux-url" as const,
    notChecked: null,
  };
  // Review pass 18: the shares chose the device, so the reason does not call it the default device.
  expect(seoDeviceReason({ ...check, mix: null })?.basis).toBe("unknown");
  expect(
    seoDeviceReason({
      ...check,
      mix: {
        level: "url",
        phone: 0.72,
        desktop: 0.25,
        tablet: 0.03,
        period: null,
      },
    }),
  ).toEqual({ basis: "crux-url", share: 0.72 });
  // Review pass 16: a default device with a gap. A limit cut the read of the shares, or the device's read after
  // no shares: the reason does not say the device was checked.
  expect(
    seoDeviceReason({
      ...check,
      basis: "default",
      mix: null,
      notChecked: "quota",
    }),
  ).toEqual({ basis: "stopped", share: null });
  expect(
    seoDeviceReason({ ...check, basis: "default", mix: null })?.basis,
  ).toBe("default");
  // Review pass 19: the worker's default device is mobile, so a default desktop check has no reason to name.
  expect(
    seoDeviceReason({
      ...check,
      device: "desktop",
      basis: "default",
      mix: null,
    })?.basis,
  ).toBe("unknown");
});

it("sorts measured pages before unmeasured pages, keeps the slowest load, and detects template-covered rows", () => {
  expect(
    seoPageVerdict([seoTestSpeedDevice({ lab: lab({ lcp: 950, cls: 0.01 }) })]),
  ).toMatchObject({ verdict: "pass", worstLcp: 950 });

  const rows = seoSiteSpeedRows({
    dropped: 0,
    observationId: "obs_1",
    observedAt: new Date("2026-12-06T00:00:00Z"),
    rows: [
      {
        url: "https://example.com/features/b",
        audited: false,
        group: "/features/*",
        devices: [
          seoTestSpeedDevice({
            field: { status: "no_data" },
            lab: { status: "not_checked" },
          }),
        ],
      },
      {
        url: "https://example.com/glossary",
        audited: false,
        group: "/glossary",
        devices: [
          seoTestSpeedDevice({
            field: { status: "no_data" },
            lab: { status: "not_checked" },
          }),
        ],
      },
      {
        url: "https://example.com/features/a",
        audited: true,
        group: "/features/*",
        devices: [seoTestSpeedDevice({ lab: lab({ lcp: 1700, cls: 0 }) })],
      },
      {
        url: "https://example.com/slow",
        audited: false,
        devices: [seoTestSpeedDevice({ lab: lab({ lcp: 4500, cls: 0 }) })],
      },
    ],
  });
  expect(rows.map((entry) => entry.row.url)).toEqual([
    "https://example.com/slow",
    "https://example.com/features/a",
    "https://example.com/features/b",
    "https://example.com/glossary",
  ]);
  expect(rows[2].unmeasured).toEqual({
    kind: "template_covered",
    template: "/features/*",
  });
  expect(rows[3].unmeasured).toEqual({ kind: "no_visitor_data" });
  expect(
    seoSpeedUnmeasuredReason(rows[2].row, new Set(["/features/*"])),
  ).toEqual({
    kind: "template_covered",
    template: "/features/*",
  });
  expect(
    seoSpeedUnmeasuredReason(
      {
        url: "https://example.com/timeout",
        audited: false,
        devices: [
          seoTestSpeedDevice({
            field: { status: "no_data" },
            lab: { status: "deadline" },
          }),
        ],
      },
      new Set(["/features/*"]),
    ),
  ).toEqual({ kind: "unknown" });
  expect(
    seoSpeedUnmeasuredReason(
      {
        url: "https://example.com/quota",
        audited: false,
        devices: [
          seoTestSpeedDevice({
            field: { status: "no_data" },
            lab: { status: "quota" },
          }),
        ],
      },
      new Set(),
    ),
  ).toEqual({ kind: "unknown" });
  expect(
    seoSpeedUnmeasuredReason(
      {
        url: "https://example.com/partial",
        audited: false,
        devices: [
          seoTestSpeedDevice({
            field: { status: "no_data" },
            lab: {
              status: "measured",
              median: { lcp: 1200, cls: null, fcp: null, tbt: null, si: null },
              runs: 1,
              ok: 1,
              lighthouse: null,
            },
          }),
        ],
      },
      new Set(),
    ),
  ).toEqual({ kind: "unknown" });
  expect(
    seoSpeedUnmeasuredReason(
      {
        url: "https://example.com/blog/post",
        audited: false,
        group: "/blog/*",
        devices: [
          seoTestSpeedDevice({
            device: "mobile",
            field: { status: "no_data" },
            lab: { status: "deadline" },
          }),
          seoTestSpeedDevice({
            device: "desktop",
            field: { status: "quota" },
            lab: { status: "not_checked" },
          }),
        ],
      },
      new Set(["/blog/*"]),
    ),
  ).toEqual({ kind: "unknown" });
});

/** A device verdict of the SEO bot that the legacy rules would not reach, so a test sees which one Web used. */
const botVerdict = {
  verdict: "over" as const,
  source: "lab" as const,
  vitals: [
    {
      metric: "lcp" as const,
      value: 1000,
      status: "poor" as const,
      good: 500,
      poor: 900,
    },
  ],
  over: ["lcp" as const],
  worst: "poor" as const,
  trend: { lcp: "worse" as const },
};

it("shows the SEO bot's device verdict, and the legacy rules for a report from before it", () => {
  const row = seoTestSpeedDevice({
    field: field({ lcp: 2000, inp: 150, cls: 0.05 }),
  });
  expect(seoDeviceVerdict(row)).toMatchObject({
    verdict: "pass",
    source: "field",
  });
  expect(seoDeviceVerdict({ ...row, verdict: botVerdict })).toEqual({
    device: "mobile",
    verdict: "over",
    source: "lab",
    vitals: botVerdict.vitals,
    over: ["lcp"],
    worst: "poor",
  });
});

it("shows the SEO bot's page verdict only when the caller gives it", () => {
  const row = seoTestSpeedDevice({
    field: field({ lcp: 2000, inp: 150, cls: 0.05 }),
  });
  const given = {
    verdict: "over" as const,
    over: ["inp" as const],
    worst: "poor" as const,
    worstLcp: 2000,
    source: "mixed" as const,
    passOn: null,
    trend: "worse" as const,
  };
  expect(seoPageVerdict([row], given)).toMatchObject({
    verdict: "over",
    over: ["inp"],
    source: "mixed",
  });
  expect(seoPageVerdict([row], given)).not.toHaveProperty("trend");
  expect(seoPageVerdict([row])).toMatchObject({
    verdict: "pass",
    source: "field",
  });
});

it("reads the trend of a device from the SEO bot, and from its history in a report from before it", () => {
  const plain = seoTestSpeedDevice({ field: field({ lcp: 2000 }) });
  expect(seoPageTrend([plain])).toBeNull();
  expect(seoPageTrend([{ ...plain, verdict: botVerdict }])).toBe("worse");
  expect(
    seoPageTrend([{ ...plain, verdict: { ...botVerdict, trend: {} } }]),
  ).toBeNull();
});

it("shows a site row's verdict and trend from the SEO bot when Core kept it", () => {
  const device = seoTestSpeedDevice({
    field: field({ lcp: 2000, inp: 150, cls: 0.05 }),
  });
  type SiteRow = Parameters<typeof seoSiteSpeedRows>[0]["rows"][number];
  const base: SiteRow = {
    url: "https://example.com/",
    audited: false,
    group: "/",
    devices: [device],
  };
  const read = (row: SiteRow) =>
    seoSiteSpeedRows({
      dropped: 0,
      observationId: "obs_1",
      observedAt: new Date("2026-12-06T00:00:00Z"),
      rows: [row],
    })[0];
  expect(read(base)).toMatchObject({
    verdict: { verdict: "pass" },
    trend: null,
  });
  expect(
    read({
      ...base,
      verdict: {
        verdict: "over",
        over: ["lcp"],
        worst: "poor",
        worstLcp: 2000,
        source: "field",
        passOn: null,
        trend: "better",
      },
    }),
  ).toMatchObject({ verdict: { verdict: "over" }, trend: "better" });
});
