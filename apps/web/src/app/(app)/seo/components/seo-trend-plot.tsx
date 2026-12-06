"use client";

import type { GoogleEvent } from "@sokosumi/utils";
import { type PointerEvent, useId } from "react";
import { cn } from "@/lib/utils";
import { SeoTrendUpdatePill } from "./seo-trend-legend";
import type { seoTrendModel } from "./seo-trend-model";

/** Share of a day band a bar fills; the rest is the gap between bars. */
const BAR_FILL = 0.72;

/**
 * Threshold above which an inverted position chart uses a square-root visual scale
 * so Page 1 rankings (#1-#10) remain legible instead of being crushed by a single outlier day.
 */
const SQRT_POSITION_MIN_UPPER = 40;

/** Clean human-readable rank ticks for square-root-scaled position charts. */
const SQRT_POSITION_TICKS = [1, 10, 25, 50, 100, 200] as const;

export type SeoTrendUpdateColor = "chart-1" | "chart-2" | "chart-3" | "chart-4";

const UPDATE_COLOR_ORDER: readonly SeoTrendUpdateColor[] = [
  "chart-2",
  "chart-1",
  "chart-3",
  "chart-4",
];

const KIND_PREFERRED_COLOR: Partial<
  Record<GoogleEvent["kind"], SeoTrendUpdateColor>
> = {
  "core update": "chart-2",
  "spam update": "chart-1",
  "data anomaly": "chart-4",
};

const UPDATE_FILL_CLASS: Record<SeoTrendUpdateColor, string> = {
  "chart-1": "fill-chart-1",
  "chart-2": "fill-chart-2",
  "chart-3": "fill-chart-3",
  "chart-4": "fill-chart-4",
};

const UPDATE_STROKE_CLASS: Record<SeoTrendUpdateColor, string> = {
  "chart-1": "stroke-chart-1",
  "chart-2": "stroke-chart-2",
  "chart-3": "stroke-chart-3",
  "chart-4": "stroke-chart-4",
};

export const UPDATE_SWATCH_CLASS: Record<SeoTrendUpdateColor, string> = {
  "chart-1": "bg-chart-1",
  "chart-2": "bg-chart-2",
  "chart-3": "bg-chart-3",
  "chart-4": "bg-chart-4",
};

/**
 * Assigns each visible Google update a distinct semantic chart color so two updates
 * on the same chart never share the same color.
 */
export function assignUpdateColors(
  updates: readonly { name: string; kind?: GoogleEvent["kind"] }[],
): SeoTrendUpdateColor[] {
  const used: SeoTrendUpdateColor[] = [];
  return updates.map((update, index) => {
    const preferred = update.kind ? KIND_PREFERRED_COLOR[update.kind] : null;
    if (preferred && !used.includes(preferred)) {
      used.push(preferred);
      return preferred;
    }
    const free = UPDATE_COLOR_ORDER.find((token) => !used.includes(token));
    const chosen =
      free ?? UPDATE_COLOR_ORDER[index % UPDATE_COLOR_ORDER.length];
    used.push(chosen);
    return chosen;
  });
}

type TrendModel = ReturnType<typeof seoTrendModel>;

/**
 * Computes visual Y positions for the plot. Keeps `seoTrendModel` coordinates exact,
 * while giving wide inverted position series (e.g. #1-#100 with a single #97 spike)
 * a monotonic square-root scale so Page 1 movement stays readable.
 */
/** Minimum vertical separation (in viewBox %) between adjacent interior Y-axis ticks. */
const MIN_TICK_GAP_PCT = 15;

export function buildVisualPlot(model: TrendModel) {
  const topTick = model.ticks.at(-1)?.value ?? 0;
  const bottomTick = model.ticks[0]?.value ?? 1;
  const useSqrtPosition =
    model.inverted &&
    model.outsideFrom === null &&
    model.ticks.length >= 2 &&
    topTick >= SQRT_POSITION_MIN_UPPER;

  if (!useSqrtPosition) {
    return {
      points: model.points,
      ticks: model.ticks,
    };
  }

  const span = Math.max(1, topTick - bottomTick);
  const mapY = (value: number) =>
    Math.sqrt(Math.max(0, value - bottomTick) / span) * 100;

  const rawTicks = SQRT_POSITION_TICKS.filter(
    (tick) => tick >= bottomTick && tick <= topTick,
  );
  const candidateTicks =
    rawTicks.at(-1) === topTick ? rawTicks : [...rawTicks, topTick];
  // Keep endpoints (#1 and topTick) and drop interior ticks that sit too close to avoid label overlap.
  const keptTicks: { value: number; y: number }[] = [];
  for (const value of candidateTicks) {
    const tickY = mapY(value);
    const isLast = value === topTick;
    if (keptTicks.length === 0 || isLast) {
      keptTicks.push({ value, y: tickY });
      continue;
    }
    const prevY = keptTicks[keptTicks.length - 1].y;
    if (tickY - prevY >= MIN_TICK_GAP_PCT && 100 - tickY >= MIN_TICK_GAP_PCT) {
      keptTicks.push({ value, y: tickY });
    }
  }

  return {
    points: model.points.map((point) => ({
      ...point,
      y: point.outside || point.value === null ? point.y : mapY(point.value),
    })),
    ticks: keptTicks,
  };
}

/** Formats a Y-axis tick cleanly (e.g. `#1`, `#10`, `#50` for integer positions instead of `1.0`). */
export function formatAxisTick(
  value: number,
  inverted: boolean,
  formatValue: (value: number) => string,
): string {
  if (inverted && Number.isInteger(value)) return `#${value}`;
  return formatValue(value);
}

interface SeoTrendPlotProps {
  model: TrendModel;
  updateColors: readonly SeoTrendUpdateColor[];
  activeUpdate: string | null;
  active: number | null;
  variant: "default" | "area";
  drawBars: boolean;
  markAreaSpikes: boolean;
  plotHeight: string;
  formatValue: (value: number) => string;
  onPointerMove: (event: PointerEvent<HTMLDivElement>) => void;
}

/**
 * Renders the Y-axis tick column and the SVG + interactive point overlay for `SeoTrendChart`.
 */
export function SeoTrendPlot({
  model,
  updateColors,
  activeUpdate,
  active,
  variant,
  drawBars,
  markAreaSpikes,
  plotHeight,
  formatValue,
  onPointerMove,
}: SeoTrendPlotProps) {
  const areaGradientId = useId();
  const visual = buildVisualPlot(model);
  const focus = active === null ? null : visual.points[active];
  const barWidth = model.band * BAR_FILL;
  const tickLabels = visual.ticks.map((tick) =>
    formatAxisTick(tick.value, model.inverted, formatValue),
  );

  const path = (indices: number[]) =>
    indices
      .map((index) => {
        const point = visual.points[index];
        return `${point.x.toFixed(2)},${(point.y ?? 0).toFixed(2)}`;
      })
      .join(" ");

  const areaPolygon = (indices: number[]) => {
    const start = visual.points[indices[0]];
    const end = visual.points[indices[indices.length - 1]];
    return `${start.x.toFixed(2)},100 ${path(indices)} ${end.x.toFixed(2)},100`;
  };

  return (
    <>
      <div
        aria-hidden
        className={cn(
          "text-muted-foreground relative my-2 min-w-8 text-right text-xs tabular-nums",
          plotHeight,
        )}
      >
        {/* Hidden measurement spans size the tick column cleanly for arbitrary label widths. */}
        {visual.ticks.map((tick, index) => (
          <span
            key={tick.value}
            className="invisible block h-0 overflow-hidden whitespace-nowrap"
          >
            {tickLabels[index]}
          </span>
        ))}
        {visual.ticks.map((tick, index) => (
          <span
            key={tick.value}
            className="absolute right-0 -translate-y-1/2 whitespace-nowrap"
            style={{ top: `${tick.y}%` }}
          >
            {tickLabels[index]}
          </span>
        ))}
      </div>
      <div
        className={cn("relative my-2 touch-pan-y", plotHeight)}
        onPointerMove={onPointerMove}
        onPointerDown={onPointerMove}
      >
        <svg
          aria-hidden
          // Drawn from the first day to the last when the chart mounts.
          className="chart-wipe absolute inset-0 size-full overflow-visible"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
        >
          <defs>
            <linearGradient id={areaGradientId} x1="0" y1="0" x2="0" y2="1">
              <stop
                offset="0%"
                stopColor="var(--foreground)"
                stopOpacity="0.14"
              />
              <stop
                offset="100%"
                stopColor="var(--foreground)"
                stopOpacity="0.01"
              />
            </linearGradient>
          </defs>

          {/* Horizontal gridlines: soft dashed guides with a crisp hairline baseline. */}
          {visual.ticks
            .filter((tick) => tick.y !== model.outsideFrom)
            .map((tick) => {
              const isBottom = Math.abs(tick.y - 100) < 0.01;
              return (
                <line
                  key={tick.value}
                  className="stroke-border"
                  strokeDasharray={isBottom ? undefined : "2 4"}
                  strokeOpacity={isBottom ? 0.9 : 0.75}
                  vectorEffect="non-scaling-stroke"
                  x1={0}
                  x2={100}
                  y1={tick.y}
                  y2={tick.y}
                />
              );
            })}

          {/* Google updates: clean start-day hairline on the timeline by default; rollout span tint only when highlighted. */}
          {model.updates.map((update, index) => {
            const color = updateColors[index] ?? "chart-2";
            const fillClass = UPDATE_FILL_CLASS[color];
            const strokeClass = UPDATE_STROKE_CLASS[color];
            const highlighted = activeUpdate === update.name;
            const dimmed = Boolean(activeUpdate && !highlighted);
            return (
              <g key={`update:${update.name}`}>
                {highlighted && update.width > 0 ? (
                  <>
                    <rect
                      className={fillClass}
                      fillOpacity={0.1}
                      x={update.x}
                      width={update.width}
                      y={0}
                      height={100}
                    />
                    <line
                      className={strokeClass}
                      strokeOpacity={0.55}
                      strokeDasharray="2 3"
                      vectorEffect="non-scaling-stroke"
                      x1={update.x + update.width}
                      x2={update.x + update.width}
                      y1={0}
                      y2={100}
                    />
                  </>
                ) : null}
                <line
                  data-testid="seo-trend-update"
                  data-highlighted={highlighted ? "true" : undefined}
                  data-update-color={color}
                  className={strokeClass}
                  strokeOpacity={highlighted ? 0.85 : dimmed ? 0.2 : 0.5}
                  strokeDasharray={highlighted ? undefined : "2 3"}
                  strokeWidth={highlighted ? 1.5 : 1.25}
                  vectorEffect="non-scaling-stroke"
                  x1={update.x}
                  x2={update.x}
                  y1={0}
                  y2={100}
                />
              </g>
            );
          })}

          {variant === "area" && !model.inverted
            ? model.lines.map((run) => (
                <polygon
                  key={`area:${run[0]}`}
                  fill={`url(#${areaGradientId})`}
                  points={areaPolygon(run)}
                />
              ))
            : null}

          {drawBars
            ? visual.points.map((point, index) =>
                point.y === null ? null : point.value === 0 ? (
                  // Keep a subtle baseline mark for measured zero days without heavy dashed clutter.
                  <line
                    key={point.date}
                    data-testid="seo-trend-bar"
                    className={
                      active === index ? "stroke-foreground" : "stroke-border"
                    }
                    strokeOpacity={active === index ? 0.9 : 0.35}
                    vectorEffect="non-scaling-stroke"
                    strokeWidth={active === index ? 2 : 1}
                    x1={point.x - barWidth / 2}
                    x2={point.x + barWidth / 2}
                    y1={100}
                    y2={100}
                  />
                ) : (
                  (() => {
                    const barHeight = Math.max(1.5, 100 - point.y);
                    return (
                      <rect
                        key={point.date}
                        data-testid="seo-trend-bar"
                        className="fill-foreground"
                        fillOpacity={active === index ? 1 : 0.72}
                        rx={0.4}
                        x={point.x - barWidth / 2}
                        width={barWidth}
                        y={100 - barHeight}
                        height={barHeight}
                      />
                    );
                  })()
                ),
              )
            : null}

          {!drawBars && variant === "area"
            ? model.gapBridges.map(([fromIdx, toIdx]) => {
                const start = visual.points[fromIdx];
                const end = visual.points[toIdx];
                return (
                  <line
                    key={`gap:${start.date}:${end.date}`}
                    data-testid="seo-trend-gap"
                    className="stroke-muted-foreground"
                    strokeDasharray="3 3"
                    strokeOpacity={0.55}
                    strokeWidth={1.5}
                    vectorEffect="non-scaling-stroke"
                    x1={start.x}
                    y1={start.y ?? 0}
                    x2={end.x}
                    y2={end.y ?? 0}
                  />
                );
              })
            : null}

          {(drawBars ? [] : model.lines).map((run) => (
            <polyline
              key={`line:${run[0]}`}
              className="stroke-foreground"
              fill="none"
              points={path(run)}
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={1.75}
              vectorEffect="non-scaling-stroke"
            />
          ))}

          {model.changes.map((change) =>
            change.x === null ? null : (
              <line
                key={`change:${change.date}`}
                data-testid="seo-trend-change"
                className="stroke-border"
                vectorEffect="non-scaling-stroke"
                strokeDasharray="2 3"
                x1={change.x}
                x2={change.x}
                y1={0}
                y2={100}
              />
            ),
          )}

          {model.outsideFrom === null ? null : (
            // Under this line a mark is a read that did not find the page: it has no position.
            <line
              data-testid="seo-trend-outside-line"
              className="stroke-border"
              vectorEffect="non-scaling-stroke"
              strokeDasharray="2 3"
              x1={0}
              x2={100}
              y1={model.outsideFrom}
              y2={model.outsideFrom}
            />
          )}

          {focus && !drawBars ? (
            <line
              className="stroke-muted-foreground"
              strokeDasharray="2 3"
              strokeOpacity={0.75}
              vectorEffect="non-scaling-stroke"
              x1={focus.x}
              x2={focus.x}
              y1={0}
              y2={100}
            />
          ) : null}
        </svg>

        <SeoTrendUpdatePill
          updates={model.updates}
          updateColors={updateColors}
          activeUpdate={activeUpdate}
        />

        {/* Colored timeline marks on the baseline indicating when each Google update started. */}
        {model.updates.map((update, index) => {
          const color = updateColors[index] ?? "chart-2";
          const swatchClass = UPDATE_SWATCH_CLASS[color];
          const highlighted = activeUpdate === update.name;
          const dimmed = Boolean(activeUpdate && !highlighted);
          return (
            <span
              key={`update-mark:${update.name}`}
              aria-hidden
              data-testid="seo-trend-update-mark"
              className={cn(
                "ring-background pointer-events-none absolute bottom-0 -translate-x-1/2 translate-y-1/2 rounded-full ring-2 transition-transform duration-150 motion-reduce:transition-none",
                swatchClass,
                highlighted ? "size-2.5" : "size-2",
                dimmed && "opacity-30",
              )}
              style={{ left: `${update.x}%` }}
            />
          );
        })}

        {visual.points.map((point, index) =>
          point.outside ? (
            // Hollow, also when chosen: a read, but not a position.
            <span
              key={`outside:${point.date}`}
              aria-hidden
              data-testid="seo-trend-outside"
              className={cn(
                "bg-background pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2",
                index === active
                  ? "border-foreground"
                  : "border-muted-foreground",
              )}
              style={{ left: `${point.x}%`, top: `${point.y}%` }}
            />
          ) : null,
        )}

        {visual.points.map((point, index) =>
          !drawBars &&
          point.y !== null &&
          !point.outside &&
          (model.dots.includes(index) ||
            index === active ||
            (markAreaSpikes && (point.value ?? 0) > 0)) ? (
            <span
              key={point.date}
              aria-hidden
              data-testid="seo-trend-dot"
              className={cn(
                "pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full",
                index === active
                  ? "bg-foreground ring-background size-2.5 ring-2"
                  : model.dots.includes(index)
                    ? "bg-foreground ring-background size-1.5 ring-1"
                    : "bg-background border-foreground size-2 border-2",
              )}
              style={{ left: `${point.x}%`, top: `${point.y}%` }}
            />
          ) : null,
        )}
      </div>
    </>
  );
}
