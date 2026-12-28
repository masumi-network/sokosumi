import type { ProjectSeoSiteSpeed } from "@sokosumi/core-client";

export type SeoSiteSpeedRow = ProjectSeoSiteSpeed["rows"][number];
/** One device's measurements of a page. A row of an audit's pageSpeed has the same shape. */
export type SeoSpeedDevice = SeoSiteSpeedRow["devices"][number];

export const SEO_VITALS = ["lcp", "inp", "cls"] as const;
export type SeoVital = (typeof SEO_VITALS)[number];
export type SeoSpeedMetric = SeoVital | "fcp" | "tbt" | "si" | "ttfb";

// Legacy: reports from before seo-bot verdict (masumi-network/seo-bot#676). Remove when no shown report predates it.
/** Google's Core Web Vitals limits at the 75th percentile: milliseconds for LCP and INP, CLS has no unit. */
export const SEO_VITAL_LIMITS = {
  lcp: { good: 2500, poor: 4000 },
  inp: { good: 200, poor: 500 },
  cls: { good: 0.1, poor: 0.25 },
} as const;

export type SeoVitalStatus =
  | "good"
  | "needs_improvement"
  | "poor"
  | "too_little_data";
/** Whose values decide a verdict. Field values of the whole site or of a URL group lead too, under their own name. */
export type SeoSpeedSource = "field" | "fieldOrigin" | "fieldGroup" | "lab";
export type SeoSpeedVerdict = "pass" | "over" | "unknown";

export function isSeoVital(key: SeoSpeedMetric): key is SeoVital {
  return key in SEO_VITAL_LIMITS;
}

// Legacy: reports from before seo-bot verdict (masumi-network/seo-bot#676). Remove when no shown report predates it.
/** A value on a limit is inside it, as Google counts it. */
export function seoVitalStatus(
  metric: SeoVital,
  value: number | null | undefined,
): SeoVitalStatus {
  if (value == null) return "too_little_data";
  const { good, poor } = SEO_VITAL_LIMITS[metric];
  return value <= good ? "good" : value <= poor ? "needs_improvement" : "poor";
}

export function seoSpeedValue(
  key: SeoSpeedMetric,
  value: number,
  locale = "en-US",
) {
  if (key === "cls")
    return value.toLocaleString(locale, { maximumFractionDigits: 4 });
  if (key === "tbt" || key === "inp" || key === "ttfb")
    return value.toLocaleString(locale, { maximumFractionDigits: 1 }) + " ms";
  return (
    (value / 1000).toLocaleString(locale, { maximumFractionDigits: 2 }) + " s"
  );
}

/** The calendar day of a value the client types as a Date and Core sends as a string. Null when it is no date. */
export function seoSpeedDay(value: Date | string): string | null {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

const FIELD_SOURCE = {
  url: "field",
  origin: "fieldOrigin",
  normalized: "fieldGroup",
} as const;
// A lab test has no visitor, so it has no INP.
const LAB_VITALS = ["lcp", "cls"] as const;
const WORST_FIRST: SeoVitalStatus[] = [
  "poor",
  "needs_improvement",
  "too_little_data",
  "good",
];
/** Table row order: measured pages always lead (slowest first, then passing), followed by unmeasured pages. */
const SITE_SPEED_ROW_ORDER: readonly SeoVitalStatus[] = [
  "poor",
  "needs_improvement",
  "good",
  "too_little_data",
];

export interface SeoDeviceVerdict {
  device: SeoSpeedDevice["device"];
  /** Null: neither real visitors nor the lab test gave a Core Web Vital. */
  source: SeoSpeedSource | null;
  /** Each vital of the source with the limits that gave its status. */
  vitals: {
    metric: SeoVital;
    value: number | null;
    status: SeoVitalStatus;
    good: number;
    poor: number;
  }[];
  verdict: SeoSpeedVerdict;
  /** The vitals over their good limit, in the order LCP, INP, CLS. */
  over: SeoVital[];
  /** The status of the mark beside the verdict. */
  worst: SeoVitalStatus;
}

/** A device's verdict: the SEO bot's, which Core keeps only when it read the device as the bot did. */
export function seoDeviceVerdict(row: SeoSpeedDevice): SeoDeviceVerdict {
  const { device, verdict } = row;
  if (verdict)
    return {
      device,
      source: verdict.source,
      vitals: verdict.vitals,
      verdict: verdict.verdict,
      over: verdict.over,
      worst: verdict.worst,
    };
  return legacyDeviceVerdict(row);
}

// Legacy: reports from before seo-bot verdict (masumi-network/seo-bot#676). Remove when no shown report predates it.
/**
 * Real visitors lead when Google measured one Core Web Vital for them; the lab test is the fallback.
 * A pass needs LCP and CLS: INP may lack data, a page with few interactions has none.
 */
function legacyDeviceVerdict({
  device,
  lab,
  field,
}: SeoSpeedDevice): SeoDeviceVerdict {
  const visitors =
    field.status === "measured" &&
    SEO_VITALS.some((metric) => field.p75[metric] != null)
      ? field
      : null;
  const test =
    !visitors &&
    lab.status === "measured" &&
    LAB_VITALS.some((metric) => lab.median[metric] != null)
      ? lab.median
      : null;
  const values: Partial<Record<SeoVital, number | null>> =
    visitors?.p75 ?? test ?? {};
  const metrics = visitors ? SEO_VITALS : test ? LAB_VITALS : [];
  const vitals = metrics.map((metric) => ({
    metric,
    value: values[metric] ?? null,
    status: seoVitalStatus(metric, values[metric]),
    ...SEO_VITAL_LIMITS[metric],
  }));
  const over = vitals
    .filter(({ status }) => status === "poor" || status === "needs_improvement")
    .map(({ metric }) => metric);
  const verdict = over.length
    ? "over"
    : values.lcp != null && values.cls != null
      ? "pass"
      : "unknown";
  return {
    device,
    source: visitors ? FIELD_SOURCE[visitors.level] : test ? "lab" : null,
    vitals,
    verdict,
    over,
    worst: vitals.some(({ status }) => status === "poor")
      ? "poor"
      : verdict === "over"
        ? "needs_improvement"
        : verdict === "pass"
          ? "good"
          : "too_little_data",
  };
}

export interface SeoPageVerdict {
  verdict: SeoSpeedVerdict;
  over: SeoVital[];
  worst: SeoVitalStatus;
  /** Highest measured LCP (ms) across the deciding devices, so rows show how fast the page actually loaded. */
  worstLcp: number | null;
  /** The source of the devices that decided the verdict. Null: no device decided one. */
  source: SeoSpeedSource | "mixed" | null;
  /** A pass that does not hold for both mobile and desktop: each device that passed, once. Null for a pass of both. */
  passOn: SeoDeviceVerdict["device"][] | null;
  devices: SeoDeviceVerdict[];
}

/** The devices a pass of the whole page needs. */
const PASS_DEVICES: readonly SeoDeviceVerdict["device"][] = [
  "mobile",
  "desktop",
];

/**
 * A page's verdict: the SEO bot's when Core kept it (`given`), else the devices' verdicts combined. One device
 * over a limit puts the page over it: a good device does not hide a slow one.
 */
export function seoPageVerdict(
  rows: SeoSpeedDevice[],
  given?: SeoSpeedDevice["pageVerdict"],
): SeoPageVerdict {
  const devices = rows.map(seoDeviceVerdict);
  if (given) {
    const { trend: _trend, ...page } = given;
    return { ...page, devices };
  }
  // Legacy: reports from before seo-bot verdict (masumi-network/seo-bot#676). Remove when no shown report predates it.
  const verdict = devices.some((device) => device.verdict === "over")
    ? "over"
    : devices.some((device) => device.verdict === "pass")
      ? "pass"
      : "unknown";
  const deciding =
    verdict === "unknown"
      ? []
      : devices.filter((device) => device.verdict === verdict);
  const sources = new Set(deciding.map((device) => device.source));
  const over = new Set(deciding.flatMap((device) => device.over));
  const metricValues = (metric: SeoVital) =>
    deciding
      .map(
        (device) =>
          device.vitals.find((entry) => entry.metric === metric)?.value ?? null,
      )
      .filter((value): value is number => value != null);
  const lcps = metricValues("lcp");
  const worstLcp = lcps.length ? Math.max(...lcps) : null;
  return {
    verdict,
    over: SEO_VITALS.filter((metric) => over.has(metric)),
    worst:
      WORST_FIRST.find((status) =>
        deciding.some((device) => device.worst === status),
      ) ?? "too_little_data",
    worstLcp,
    source: sources.size > 1 ? "mixed" : (deciding[0]?.source ?? null),
    // A pass holds only for the devices that passed. A device without a verdict, or one the caller left out (the
    // site speed table shows it), is not within the limits: the pass names its devices unless both passed.
    passOn:
      verdict === "pass" &&
      !PASS_DEVICES.every((name) =>
        deciding.some((device) => device.device === name),
      )
        ? [...new Set(deciding.map((device) => device.device))]
        : null,
    devices,
  };
}

export type SeoSpeedUnmeasuredReason =
  | { kind: "template_covered"; template: string }
  | { kind: "no_visitor_data" }
  | { kind: "unknown" };

/** Explains why a site-speed row has no direct measurement, using structured Core status + shared template group. */
export function seoSpeedUnmeasuredReason(
  row: SeoSiteSpeedRow,
  measuredGroups: ReadonlySet<string> = new Set(),
): SeoSpeedUnmeasuredReason {
  if (!row.devices.length) return { kind: "unknown" };
  const allLabUncheckedAndFieldEmpty = row.devices.every(
    (device) =>
      device.lab.status === "not_checked" &&
      (device.field.status === "no_data" ||
        device.field.status === "not_checked"),
  );
  if (
    row.group &&
    measuredGroups.has(row.group) &&
    allLabUncheckedAndFieldEmpty
  ) {
    return { kind: "template_covered", template: row.group };
  }
  if (
    row.devices.some((device) => device.field.status === "no_data") &&
    row.devices.every(
      (device) =>
        (device.field.status === "no_data" ||
          device.field.status === "not_checked") &&
        (device.lab.status === "not_checked" ||
          device.lab.status === "no_data"),
    )
  ) {
    return { kind: "no_visitor_data" };
  }
  return { kind: "unknown" };
}

/** The table's rows: measured pages lead (slowest first, then passing), followed by unmeasured pages; audited before added. */
export function seoSiteSpeedRows(siteSpeed: ProjectSeoSiteSpeed) {
  const measuredGroups = new Set(
    siteSpeed.rows
      .filter(
        (row) =>
          Boolean(row.group) &&
          row.devices.some((device) => device.lab.status === "measured"),
      )
      .map((row) => row.group as string),
  );
  return siteSpeed.rows
    .map((row) => ({
      row,
      // Core keeps the bot's row verdict only while each shown device is the row's own with the bot's verdict.
      verdict: seoPageVerdict(row.devices, row.verdict),
      unmeasured: seoSpeedUnmeasuredReason(row, measuredGroups),
      trend: row.verdict ? row.verdict.trend : seoPageTrend(row.devices),
      /** Core sent earlier weeks for a device, comparable or not. */
      history: row.devices.some(
        ({ field }) => field.status === "measured" && field.history != null,
      ),
    }))
    .sort(
      (a, b) =>
        SITE_SPEED_ROW_ORDER.indexOf(a.verdict.worst) -
          SITE_SPEED_ROW_ORDER.indexOf(b.verdict.worst) ||
        Number(b.row.audited) - Number(a.row.audited) ||
        (a.verdict.worst === "too_little_data"
          ? Number(b.unmeasured.kind === "template_covered") -
            Number(a.unmeasured.kind === "template_covered")
          : (b.verdict.worstLcp ?? -1) - (a.verdict.worstLcp ?? -1)),
    );
}

export type SeoSpeedHistory = NonNullable<
  Extract<SeoSpeedDevice["field"], { status: "measured" }>["history"]
>;
export type SeoTrendDirection = "better" | "worse" | "steady";

/** Weeks with a value that a trend needs: one value is a point, not a trend. */
const SEO_TREND_MIN_POINTS = 2;
// Legacy: reports from before seo-bot trend (masumi-network/seo-bot#676). Remove when no shown report predates it.
/** A change under this share of the first value, or under the floor of its vital, is noise between two weeks. */
const SEO_TREND_STEADY_SHARE = 0.1;
const SEO_TREND_STEADY_FLOOR = { lcp: 200, inp: 25, cls: 0.02 } as const;
/** A change this much over the steady limit is float error, not a change. */
const SEO_TREND_FLOAT_SLACK = 1e-9;
/** Room over the highest value, so the line and the limit do not lie on the edge of the chart. */
const SEO_TREND_HEADROOM = 1.1;

export interface SeoTrendPoint {
  week: string;
  value: number;
}

export type SeoVitalTrend =
  | {
      chart: true;
      direction: SeoTrendDirection;
      first: SeoTrendPoint;
      last: SeoTrendPoint;
      /** Each week, oldest first, with its value or null: the text of the chart for a screen reader. */
      series: { week: string; value: number | null }[];
      /**
       * One point per week, both axes 0 to 1 with y 0 at the top. x is the week's date between the first and last week. A null y is a week without a value: the line breaks there.
       * `alone`: a value with no value in the week before and after it. It lies on no line, so the chart draws a dot.
       */
      points: { x: number; y: number | null; alone: boolean }[];
      /** The y of the good limit: always inside the chart. */
      limit: number;
    }
  | {
      chart: false;
      reason: SeoHistoryGap | "too_few";
    };

/**
 * Why a history shows no weekly chart at all. no_series: a comparable history without weeks of LCP, INP or CLS. An
 * earlier worker saved none; the current one can give weeks of FCP or TTFB only, which Core does not keep.
 * seoVitalTrend also gives no_series for one metric that Core left out of a history with weeks.
 */
export type SeoHistoryGap =
  | Exclude<SeoSpeedHistory["status"], "comparable">
  | "no_series";

export function seoHistoryGap(history: SeoSpeedHistory): SeoHistoryGap | null {
  if (history.status !== "comparable") return history.status;
  return history.weeks?.length ? null : "no_series";
}

/** The weekly values of one Core Web Vital for real visitors. A lower value is the better one for each vital. */
export function seoVitalTrend(
  metric: SeoVital,
  history: SeoSpeedHistory,
): SeoVitalTrend {
  if (history.status !== "comparable")
    return { chart: false, reason: history.status };
  // Core leaves out a metric's series when its dates do not match the weeks: that metric has no series, not too few
  // weeks (review pass 37).
  const series = history[metric];
  if (!history.weeks?.length || !series)
    return { chart: false, reason: "no_series" };
  const weeks = history.weeks;
  const values = weeks.map((_, index) => series[index] ?? null);
  const measured = weeks.flatMap((week, index) => {
    const value = values[index];
    return value == null ? [] : [{ week, value }];
  });
  const first = measured[0];
  const last = measured.at(-1);
  if (!first || !last || measured.length < SEO_TREND_MIN_POINTS)
    return { chart: false, reason: "too_few" };
  const { good } = SEO_VITAL_LIMITS[metric];
  // A missing week leaves a gap on the time axis: x comes from the week's date, not its place in the list.
  const start = Date.parse(weeks[0]);
  const span = Date.parse(weeks[weeks.length - 1]) - start;
  // The share of the highest value comes first: a product with the headroom can leave the number range.
  const top = Math.max(good, ...measured.map(({ value }) => value));
  const height = (value: number) => 1 - value / top / SEO_TREND_HEADROOM;
  const change = last.value - first.value;
  const noise = Math.max(
    first.value * SEO_TREND_STEADY_SHARE,
    SEO_TREND_STEADY_FLOOR[metric],
  );
  return {
    chart: true,
    // Legacy: reports from before seo-bot trend (masumi-network/seo-bot#676). Remove when no shown report predates it.
    direction:
      // Float subtraction puts a change equal to the floor a little over it (0.14 - 0.12).
      Math.abs(change) - noise <= SEO_TREND_FLOAT_SLACK
        ? "steady"
        : change < 0
          ? "better"
          : "worse",
    first,
    last,
    series: weeks.map((week, index) => ({ week, value: values[index] })),
    points: values.map((value, index) => ({
      x: span > 0 ? (Date.parse(weeks[index]) - start) / span : 0,
      y: value == null ? null : height(value),
      alone:
        value != null && values[index - 1] == null && values[index + 1] == null,
    })),
    limit: height(good),
  };
}

/**
 * The measurements of an audit that the site speed table does not show. The table shows a page and device
 * once; a measurement that the table does not show keeps its place in the research panel. The match is the whole
 * measurement, not its page: the table can show another read of the same page, device and tested URL (the
 * report's own read, review pass 27). Keys are sorted, so two copies of one read match in any key order.
 */
export function seoSpeedOutsideTable(
  rows: SeoSpeedDevice[] | undefined,
  table: { rows: { devices: SeoSpeedDevice[] }[] } | null | undefined,
) {
  const key = (row: SeoSpeedDevice) =>
    JSON.stringify(row, (_, value: unknown) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(
            Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)),
          )
        : value,
    );
  const shown = new Set(table?.rows.flatMap(({ devices }) => devices.map(key)));
  return rows?.filter((row) => !shown.has(key(row)));
}

/** A page's trend in one word: one vital that gets worse on one device outweighs the ones that get better. Null: no vital has a trend. */
export function seoPageTrend(
  devices: SeoSpeedDevice[],
): SeoTrendDirection | null {
  const directions = devices.flatMap(({ field, verdict }) => {
    if (verdict) return Object.values(verdict.trend);
    // Legacy: reports from before seo-bot verdict (masumi-network/seo-bot#676). Remove when no shown report predates it.
    const history = field.status === "measured" ? field.history : undefined;
    if (!history) return [];
    return SEO_VITALS.flatMap((metric) => {
      const trend = seoVitalTrend(metric, history);
      return trend.chart ? [trend.direction] : [];
    });
  });
  return (
    (["worse", "better", "steady"] as const).find((direction) =>
      directions.includes(direction),
    ) ?? null
  );
}

/**
 * Why a page with the short check has its one device. The text names the chosen device and does not say its read ran (a gap
 * can stop that read). The share is that device's part of the page loads, when Google gave one.
 * stopped: basis default with a gap. The worker writes it when a limit cut the read of the shares, and also when it found no shares,
 * took the default device and a limit then cut that device's read. The row cannot tell the two apart, so the text holds for both.
 * unknown: a counted basis without a share, or basis default on a device other than mobile (the worker's default).
 */
export function seoDeviceReason(check: NonNullable<SeoSiteSpeedRow["check"]>) {
  // The worker's default device is mobile: a default basis on desktop is a check the row cannot explain.
  if (check.basis === "default" && check.device !== "mobile")
    return { basis: "unknown" as const, share: null };
  if (check.basis === "default" && check.notChecked)
    return { basis: "stopped" as const, share: null };
  const share =
    check.mix?.[check.device === "mobile" ? "phone" : "desktop"] ?? null;
  const counted = check.basis === "crux-url" || check.basis === "crux-origin";
  // A reason that names a share cannot stand without one. Shares chose the device, so it is not the default device.
  return {
    basis: counted && share == null ? ("unknown" as const) : check.basis,
    share,
  };
}
