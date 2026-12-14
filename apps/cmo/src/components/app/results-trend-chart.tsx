"use client";

import type { CmoResults } from "@sokosumi/core-client";
import { type KeyboardEvent, type PointerEvent, useState } from "react";
import { formatCompactCount, formatExactCount } from "../../lib/metrics-format";

type SeriesPoint = NonNullable<CmoResults["series"]>[number];
type BeforeAfter = NonNullable<CmoResults["beforeAfter"]>;

export type TrendMetricKey = "views" | "reactions" | "followers" | "clicks";

const METRICS: ReadonlyArray<{
  key: TrendMetricKey;
  label: string;
  unitSingular: string;
  unitPlural: string;
}> = [
  { key: "views", label: "Views", unitSingular: "view", unitPlural: "views" },
  {
    key: "reactions",
    label: "Engagement",
    unitSingular: "reaction",
    unitPlural: "reactions",
  },
  {
    key: "followers",
    label: "Followers",
    unitSingular: "follower",
    unitPlural: "followers",
  },
  {
    key: "clicks",
    label: "Clicks",
    unitSingular: "click",
    unitPlural: "clicks",
  },
];

const RANGES = [30, 90] as const;

const CHART_W = 680;
const CHART_H = 220;
const PAD_LEFT = 48;
const PAD_RIGHT = 16;
const PAD_TOP = 16;
const PAD_BOTTOM = 28;
const PLOT_W = CHART_W - PAD_LEFT - PAD_RIGHT;
const PLOT_H = CHART_H - PAD_TOP - PAD_BOTTOM;

function toUtcDateKey(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isFinite(value.getTime())
      ? value.toISOString().slice(0, 10)
      : null;
  }
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime())
    ? parsed.toISOString().slice(0, 10)
    : null;
}

function formatShortDate(dateKey: string): string {
  const parsed = new Date(`${dateKey}T12:00:00Z`);
  if (!Number.isFinite(parsed.getTime())) return dateKey;
  return parsed.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

function pointValue(point: SeriesPoint, metric: TrendMetricKey): number | null {
  return point[metric];
}

function defaultMetricForSeries(series: SeriesPoint[]): TrendMetricKey {
  for (const item of METRICS) {
    if (series.some((point) => pointValue(point, item.key) !== null)) {
      return item.key;
    }
  }
  return "views";
}

function formatComparisonDelta(
  before: number | null,
  after: number | null,
): string | null {
  if (before === null || after === null) return null;
  if (before === 0) {
    return after > 0 ? "New" : "Same";
  }
  const pct = Math.round(((after - before) / before) * 100);
  if (pct === 0) return "0%";
  return pct > 0 ? `+${pct}%` : `${pct}%`;
}

function formatRate(value: number): string {
  return Number.isInteger(value) ? formatExactCount(value) : value.toFixed(1);
}

export interface ResultsTrendChartProps {
  series: SeriesPoint[];
  cmoStartedAt: Date | string | null;
  beforeAfter: BeforeAfter | null;
  rangeDays: 30 | 90;
  onRangeChange?: (days: 30 | 90) => void;
  loadingRange?: boolean;
}

/**
 * Zero-dependency accessible SVG trend chart with a crisp "Before CMO.xyz | After CMO.xyz"
 * cutoff line, flat hairline styling, keyboard/pointer scrubber, and Before vs After summary bar.
 */
export function ResultsTrendChart({
  series,
  cmoStartedAt,
  beforeAfter,
  rangeDays,
  onRangeChange,
  loadingRange = false,
}: ResultsTrendChartProps) {
  const [selectedMetric, setSelectedMetric] = useState<TrendMetricKey | null>(
    null,
  );
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const metric = selectedMetric ?? defaultMetricForSeries(series);
  const metricMeta = METRICS.find((item) => item.key === metric) ?? METRICS[0]!;
  const cutoffKey = toUtcDateKey(cmoStartedAt);

  const measuredIndices: number[] = [];
  for (let index = 0; index < series.length; index += 1) {
    if (pointValue(series[index]!, metric) !== null) {
      measuredIndices.push(index);
    }
  }

  const latestMeasuredIndex = measuredIndices.at(-1) ?? null;
  const activeIndex =
    hoverIndex !== null && hoverIndex >= 0 && hoverIndex < series.length
      ? hoverIndex
      : (latestMeasuredIndex ?? (series.length > 0 ? series.length - 1 : null));
  const activePoint =
    activeIndex !== null ? (series[activeIndex] ?? null) : null;

  const values = measuredIndices.map(
    (index) => pointValue(series[index]!, metric) as number,
  );
  const rawMax = values.length > 0 ? Math.max(...values) : 0;
  const rawMin =
    metric === "followers" && values.length > 0 ? Math.min(...values) : 0;
  const yMin =
    metric === "followers" && rawMax > rawMin
      ? Math.max(0, Math.floor(rawMin - (rawMax - rawMin) * 0.12))
      : 0;
  const yMax = rawMax > yMin ? rawMax : yMin + 10;
  const ySpan = Math.max(1, yMax - yMin);

  const xForIndex = (index: number): number => {
    if (series.length <= 1) return PAD_LEFT + PLOT_W / 2;
    return PAD_LEFT + (index / (series.length - 1)) * PLOT_W;
  };
  const yForValue = (value: number): number =>
    PAD_TOP + PLOT_H - ((value - yMin) / ySpan) * PLOT_H;

  // Cutoff index is the first date >= cutoffKey when both before and after sit inside the window.
  const firstDate = series[0]?.date ?? null;
  const lastDate = series.at(-1)?.date ?? null;
  const cutoffInsideWindow =
    cutoffKey !== null &&
    firstDate !== null &&
    lastDate !== null &&
    cutoffKey > firstDate &&
    cutoffKey <= lastDate;
  const cutoffIndex = cutoffInsideWindow
    ? series.findIndex((point) => point.date >= cutoffKey)
    : -1;
  const cutoffX = cutoffIndex >= 0 ? xForIndex(cutoffIndex) : null;

  const isAfterCutoff = (dateKey: string): boolean => {
    if (!cutoffKey) return false;
    return dateKey >= cutoffKey;
  };

  // Build flat SVG segments split cleanly across the Before/After CMO.xyz cutoff.
  const beforeSegments: string[] = [];
  const afterSegments: string[] = [];
  for (let i = 1; i < measuredIndices.length; i += 1) {
    const prevIdx = measuredIndices[i - 1]!;
    const currIdx = measuredIndices[i]!;
    const prev = series[prevIdx]!;
    const curr = series[currIdx]!;
    const prevVal = pointValue(prev, metric) as number;
    const currVal = pointValue(curr, metric) as number;
    const x1 = xForIndex(prevIdx);
    const y1 = yForValue(prevVal);
    const x2 = xForIndex(currIdx);
    const y2 = yForValue(currVal);
    const prevAfter = isAfterCutoff(prev.date);
    const currAfter = isAfterCutoff(curr.date);

    if (!prevAfter && !currAfter) {
      beforeSegments.push(`M ${x1} ${y1} L ${x2} ${y2}`);
    } else if (prevAfter && currAfter) {
      afterSegments.push(`M ${x1} ${y1} L ${x2} ${y2}`);
    } else if (cutoffX !== null && x2 !== x1) {
      const ratio = Math.max(0, Math.min(1, (cutoffX - x1) / (x2 - x1)));
      const midY = y1 + (y2 - y1) * ratio;
      beforeSegments.push(`M ${x1} ${y1} L ${cutoffX} ${midY}`);
      afterSegments.push(`M ${cutoffX} ${midY} L ${x2} ${y2}`);
    } else {
      afterSegments.push(`M ${x1} ${y1} L ${x2} ${y2}`);
    }
  }

  const yTicks = [...new Set([yMin, Math.round(yMin + ySpan / 2), yMax])];
  const activeVal = activePoint ? pointValue(activePoint, metric) : null;

  function handlePointerMove(event: PointerEvent<SVGSVGElement>) {
    if (series.length === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = ((event.clientX - rect.left) / rect.width) * CHART_W;
    const clamped = Math.max(PAD_LEFT, Math.min(PAD_LEFT + PLOT_W, relX));
    const ratio = (clamped - PAD_LEFT) / PLOT_W;
    const nearest = Math.round(ratio * Math.max(0, series.length - 1));
    setHoverIndex(nearest);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (series.length === 0) return;
    const current = activeIndex ?? series.length - 1;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      setHoverIndex(Math.max(0, current - 1));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      setHoverIndex(Math.min(series.length - 1, current + 1));
    } else if (event.key === "Home") {
      event.preventDefault();
      setHoverIndex(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setHoverIndex(series.length - 1);
    } else if (event.key === "Escape") {
      setHoverIndex(null);
    }
  }

  const baRows = beforeAfter
    ? [
        {
          label: "Posts / week",
          before: formatRate(beforeAfter.before.postsPerWeek),
          after: formatRate(beforeAfter.after.postsPerWeek),
          delta: formatComparisonDelta(
            beforeAfter.before.postsPerWeek,
            beforeAfter.after.postsPerWeek,
          ),
        },
        ...(beforeAfter.before.avgViewsPerPost !== null ||
        beforeAfter.after.avgViewsPerPost !== null
          ? [
              {
                label: "Avg views / post",
                before:
                  beforeAfter.before.avgViewsPerPost !== null
                    ? formatCompactCount(beforeAfter.before.avgViewsPerPost)
                    : "None",
                after:
                  beforeAfter.after.avgViewsPerPost !== null
                    ? formatCompactCount(beforeAfter.after.avgViewsPerPost)
                    : "None",
                delta: formatComparisonDelta(
                  beforeAfter.before.avgViewsPerPost,
                  beforeAfter.after.avgViewsPerPost,
                ),
              },
            ]
          : []),
        ...(beforeAfter.before.avgReactionsPerPost !== null ||
        beforeAfter.after.avgReactionsPerPost !== null
          ? [
              {
                label: "Avg reactions / post",
                before:
                  beforeAfter.before.avgReactionsPerPost !== null
                    ? formatCompactCount(beforeAfter.before.avgReactionsPerPost)
                    : "None",
                after:
                  beforeAfter.after.avgReactionsPerPost !== null
                    ? formatCompactCount(beforeAfter.after.avgReactionsPerPost)
                    : "None",
                delta: formatComparisonDelta(
                  beforeAfter.before.avgReactionsPerPost,
                  beforeAfter.after.avgReactionsPerPost,
                ),
              },
            ]
          : []),
        ...(beforeAfter.before.clicksPerWeek !== null ||
        beforeAfter.after.clicksPerWeek !== null
          ? [
              {
                label: "Clicks / week",
                before:
                  beforeAfter.before.clicksPerWeek !== null
                    ? formatRate(beforeAfter.before.clicksPerWeek)
                    : "None",
                after:
                  beforeAfter.after.clicksPerWeek !== null
                    ? formatRate(beforeAfter.after.clicksPerWeek)
                    : "None",
                delta: formatComparisonDelta(
                  beforeAfter.before.clicksPerWeek,
                  beforeAfter.after.clicksPerWeek,
                ),
              },
            ]
          : []),
      ]
    : [];

  return (
    <div className="trend-wrap" aria-busy={loadingRange || undefined}>
      <div className="trend-controls">
        <div className="trend-chips" role="group" aria-label="Metric">
          {METRICS.map((item) => (
            <button
              key={item.key}
              type="button"
              className="chip"
              aria-pressed={metric === item.key}
              onClick={() => {
                setSelectedMetric(item.key);
                setHoverIndex(null);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="trend-chips" role="group" aria-label="Time range">
          {RANGES.map((days) => (
            <button
              key={days}
              type="button"
              className="chip num"
              aria-pressed={rangeDays === days}
              disabled={loadingRange}
              onClick={() => {
                setHoverIndex(null);
                onRangeChange?.(days);
              }}
            >
              {days}d
            </button>
          ))}
        </div>
      </div>

      {cutoffInsideWindow ? (
        <div className="trend-cutoff-legend">
          <span className="trend-phase-before">Before CMO.xyz</span>
          <span className="trend-cutoff-sep" aria-hidden="true" />
          <span className="trend-phase-after">After CMO.xyz</span>
        </div>
      ) : null}

      {activePoint ? (
        <div className="trend-readout" aria-live="polite">
          <span className="num trend-readout-date">
            {formatShortDate(activePoint.date)}
          </span>
          <span className="num trend-readout-val">
            {activeVal !== null
              ? `${formatExactCount(activeVal)} ${activeVal === 1 ? metricMeta.unitSingular : metricMeta.unitPlural}`
              : "No data"}
          </span>
          {metric !== "followers" ? (
            <span className="note num">
              {activePoint.posts} {activePoint.posts === 1 ? "post" : "posts"}
            </span>
          ) : null}
          {cutoffKey ? (
            <span
              className={
                isAfterCutoff(activePoint.date)
                  ? "trend-phase-after"
                  : "trend-phase-before"
              }
            >
              {isAfterCutoff(activePoint.date)
                ? "After CMO.xyz"
                : "Before CMO.xyz"}
            </span>
          ) : null}
        </div>
      ) : null}

      {measuredIndices.length === 0 ? (
        <p className="note trend-empty">
          No {metricMeta.label.toLowerCase()} reported in the last {rangeDays}{" "}
          days yet.
        </p>
      ) : (
        <div
          className="trend-plot-frame"
          role="region"
          aria-label={`${metricMeta.label} over the last ${rangeDays} days. Use left and right arrow keys to inspect each day.`}
          tabIndex={0}
          onKeyDown={handleKeyDown}
        >
          <svg
            className="trend-svg"
            viewBox={`0 0 ${CHART_W} ${CHART_H}`}
            preserveAspectRatio="xMidYMid meet"
            onPointerMove={handlePointerMove}
            onPointerLeave={() => setHoverIndex(null)}
          >
            {yTicks.map((tick) => {
              const y = yForValue(tick);
              return (
                <g key={tick}>
                  <line
                    x1={PAD_LEFT}
                    y1={y}
                    x2={CHART_W - PAD_RIGHT}
                    y2={y}
                    className="trend-grid"
                  />
                  <text
                    x={PAD_LEFT - 8}
                    y={y + 4}
                    textAnchor="end"
                    className="trend-axis num"
                  >
                    {formatCompactCount(tick)}
                  </text>
                </g>
              );
            })}

            {cutoffX !== null ? (
              <line
                x1={cutoffX}
                y1={PAD_TOP}
                x2={cutoffX}
                y2={PAD_TOP + PLOT_H}
                className="trend-cutoff-line"
              />
            ) : null}

            {beforeSegments.length > 0 ? (
              <path
                d={beforeSegments.join(" ")}
                fill="none"
                className="trend-line-before"
              />
            ) : null}

            {afterSegments.length > 0 ? (
              <path
                d={afterSegments.join(" ")}
                fill="none"
                className="trend-line-after"
              />
            ) : null}

            {measuredIndices.map((index) => {
              const point = series[index]!;
              const val = pointValue(point, metric) as number;
              const cx = xForIndex(index);
              const cy = yForValue(val);
              const isLatest = index === latestMeasuredIndex;
              const isHovered = index === activeIndex;
              const after = isAfterCutoff(point.date);
              if (isLatest) {
                return (
                  <circle
                    key={point.date}
                    cx={cx}
                    cy={cy}
                    r={isHovered ? 5.5 : 4.5}
                    className="trend-dot-latest"
                  />
                );
              }
              if (measuredIndices.length <= 35 || isHovered) {
                return (
                  <circle
                    key={point.date}
                    cx={cx}
                    cy={cy}
                    r={isHovered ? 4 : 2.5}
                    className={after ? "trend-dot-after" : "trend-dot-before"}
                  />
                );
              }
              return null;
            })}

            {activeIndex !== null ? (
              <line
                x1={xForIndex(activeIndex)}
                y1={PAD_TOP}
                x2={xForIndex(activeIndex)}
                y2={PAD_TOP + PLOT_H}
                className="trend-scrub-line"
              />
            ) : null}

            {firstDate ? (
              <text
                x={PAD_LEFT}
                y={CHART_H - 6}
                textAnchor="start"
                className="trend-axis num"
              >
                {formatShortDate(firstDate)}
              </text>
            ) : null}
            {cutoffX !== null && cutoffKey ? (
              <text
                x={cutoffX}
                y={CHART_H - 6}
                textAnchor="middle"
                className="trend-axis trend-axis-cutoff num"
              >
                {formatShortDate(cutoffKey)}
              </text>
            ) : null}
            {lastDate && lastDate !== firstDate ? (
              <text
                x={CHART_W - PAD_RIGHT}
                y={CHART_H - 6}
                textAnchor="end"
                className="trend-axis num"
              >
                {formatShortDate(lastDate)}
              </text>
            ) : null}
          </svg>
        </div>
      )}

      {baRows.length > 0 && beforeAfter ? (
        <div
          className="trend-ba"
          role="region"
          aria-label="Before and after CMO.xyz summary"
        >
          <div className="trend-ba-head">
            <span className="label">Before vs after CMO.xyz</span>
            <span className="note num">
              {beforeAfter.before.days}d before vs {beforeAfter.after.days}d
              after
            </span>
          </div>
          <dl className="trend-ba-grid">
            {baRows.map((row) => (
              <div key={row.label} className="trend-ba-item">
                <dt className="note">{row.label}</dt>
                <dd className="num">
                  <span className="trend-ba-before">{row.before}</span>
                  <span className="note" aria-hidden="true">
                    {" -> "}
                  </span>
                  <span className="trend-ba-after">{row.after}</span>
                  {row.delta ? (
                    <span className="trend-ba-delta">{row.delta}</span>
                  ) : null}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}
    </div>
  );
}
