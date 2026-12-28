"use client";

import { ChevronRight, Download } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import {
  readAdminSeoAuditStepAction,
  readAdminSeoAuditTimelineAction,
} from "@/lib/actions/admin-seo-alerts/action";
import { saveBlob } from "@/lib/files-archive";
import { cn } from "@/lib/utils";
import {
  type AuditStep,
  type AuditTimeline,
  concurrentSteps,
  stepLabels,
  waterfallModel,
} from "./seo-audit-waterfall-model";
import { downloadStep } from "./seo-step-download";

const columns =
  "grid grid-cols-[minmax(0,35%)_minmax(0,1fr)_4.25rem] items-center gap-1 sm:grid-cols-[minmax(8rem,30%)_minmax(6rem,1fr)_5rem] sm:gap-3";
const disclosure =
  "flex cursor-pointer items-center gap-2 rounded-sm py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

function Arrow({ open }: { open: boolean }) {
  return (
    <ChevronRight
      className={cn(
        "text-muted-foreground size-4 shrink-0",
        open && "rotate-90",
      )}
      aria-hidden
    />
  );
}

function useRunLabels() {
  const t = useTranslations("App.Admin.SeoAlerts.timeline");
  const format = useFormatter();
  const unit = (value: number, unit: "minute" | "second") =>
    format.number(value, {
      style: "unit",
      unit,
      unitDisplay: "narrow",
      maximumFractionDigits: 2,
    });
  const duration = (ms: number) =>
    ms >= 60_000
      ? [
          unit(Math.floor(ms / 60_000), "minute"),
          unit(Math.floor(ms / 1000) % 60, "second"),
        ].join(" ")
      : ms > 0 && ms < 1000
        ? format.number(ms, { style: "unit", unit: "millisecond" })
        : unit(ms / 1000, "second");
  const name = (row: AuditStep) => {
    const key = Object.hasOwn(stepLabels, row.step)
      ? stepLabels[row.step as keyof typeof stepLabels]
      : null;
    const label = key
      ? t(`stage.${key}`)
      : row.step
          .replaceAll("_", " ")
          .replaceAll(".", " · ")
          .replace(/([a-z])([A-Z])/g, "$1 $2");
    return row.page ? t("page", { number: row.page, label }) : label;
  };
  return { t, format, duration, name };
}

function StepDownload({ runId, index }: { runId: string; index: number }) {
  const t = useTranslations("App.Admin.SeoAlerts.timeline");
  const [pending, start] = useTransition();
  const [status, setStatus] = useState<"downloadFailed" | "partial" | null>(
    null,
  );
  function download() {
    setStatus(null);
    start(async () => {
      try {
        const snapshot = await downloadStep(async (offset) => {
          const result = await readAdminSeoAuditStepAction({
            id: runId,
            index,
            ...(offset && { offset }),
          });
          if (!result.ok) throw new Error("Snapshot unavailable");
          return result.value.json;
        });
        saveBlob(snapshot.file, `seo-audit-${runId}-step-${index + 1}.json`);
        if (snapshot.partial) setStatus("partial");
      } catch {
        setStatus("downloadFailed");
      }
    });
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={download}
      >
        <Download aria-hidden />
        {t(pending ? "downloading" : "download")}
      </Button>
      <span role="status" className="text-muted-foreground">
        {status && t(status)}
      </span>
    </div>
  );
}

function StepDetails({
  row,
  spans,
  runId,
}: {
  runId: string;
  row: ReturnType<typeof waterfallModel>["rows"][number];
  spans: AuditStep[];
}) {
  const { t, format, duration, name } = useRunLabels();
  const { step, offset } = row;
  const overlap = concurrentSteps(step, spans);
  const fields: [string, string][] = [
    [t("start"), duration(offset)],
    [t("end"), duration(offset + row.duration)],
    [t("duration"), duration(row.duration)],
    [t("step"), step.step],
  ];
  if (step.model) fields.push([t("model"), step.model]);
  if (step.provider) fields.push([t("provider"), step.provider]);
  if (step.attempt !== undefined)
    fields.push([t("attempt"), format.number(step.attempt)]);
  if (step.microUsd !== undefined)
    fields.push([
      t("cost"),
      format.number(step.microUsd / 1_000_000, {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: 6,
      }),
    ]);
  const data = (values: AuditStep["input"]) =>
    Object.entries(values ?? {}).map(([key, value]) => {
      const label = t(`data.${key as keyof NonNullable<AuditStep["input"]>}`);
      return (
        <div key={key} className="space-y-0.5">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="wrap-anywhere">
            {Array.isArray(value)
              ? value.length
                ? value.map((v) => <div key={v}>{v}</div>)
                : t("none")
              : format.number(value)}
          </dd>
        </div>
      );
    });
  const inputs = data(step.input);
  const outputs = data(step.results);
  return (
    <div className="bg-background space-y-4 rounded-md p-4 text-xs">
      {step.step === "business.renderPrices" && <p>{t("priceDescription")}</p>}
      <dl className="flex flex-wrap gap-x-6 gap-y-3">
        {fields.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="wrap-anywhere">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="grid gap-4 sm:grid-cols-2">
        <section>
          <h4 className="mb-1 font-medium">{t("input")}</h4>
          <dl className="space-y-2">
            {inputs}
            {step.inputTokens !== undefined && (
              <div>
                <dt className="text-muted-foreground">{t("tokens")}</dt>
                <dd>{format.number(step.inputTokens)}</dd>
              </div>
            )}
            {step.cacheTokens !== undefined && (
              <div>
                <dt className="text-muted-foreground">{t("cached")}</dt>
                <dd>{format.number(step.cacheTokens)}</dd>
              </div>
            )}
          </dl>
          {!inputs.length &&
            step.inputTokens === undefined &&
            step.cacheTokens === undefined && (
              <p className="text-muted-foreground">{t("missing")}</p>
            )}
        </section>
        <section>
          <h4 className="mb-1 font-medium">{t("output")}</h4>
          <dl className="space-y-2">
            {outputs}
            {step.outputTokens !== undefined && (
              <div>
                <dt className="text-muted-foreground">{t("tokens")}</dt>
                <dd>{format.number(step.outputTokens)}</dd>
              </div>
            )}
            {step.records !== undefined && (
              <div>
                <dt className="text-muted-foreground">{t("records")}</dt>
                <dd>
                  {t("counts", { records: step.records, gaps: step.gaps ?? 0 })}
                </dd>
              </div>
            )}
          </dl>
          {step.failed && <p className="text-destructive">{t("failed")}</p>}
          {!outputs.length &&
            !step.failed &&
            step.records === undefined &&
            step.outputTokens === undefined && (
              <p className="text-muted-foreground">{t("missing")}</p>
            )}
        </section>
      </div>
      {step.snapshot && (
        <StepDownload runId={runId} index={spans.indexOf(step)} />
      )}
      {overlap.length > 0 && (
        <p className="wrap-anywhere">
          <span className="font-medium">{t("parallel")}</span>{" "}
          {overlap.map(name).join(" · ")}
        </p>
      )}
    </div>
  );
}

function StepRow({
  row,
  spans,
  runId,
}: {
  runId: string;
  row: ReturnType<typeof waterfallModel>["rows"][number];
  spans: AuditStep[];
}) {
  const [open, setOpen] = useState(false);
  const { t, name, duration } = useRunLabels();
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary
        className={cn(
          disclosure,
          columns,
          "hover:bg-background min-h-10 text-xs font-normal",
        )}
      >
        <span className="flex min-w-0 items-center gap-1">
          <Arrow open={open} />
          <span className="wrap-anywhere">
            <span>{name(row.step)}</span>
            {row.step.model && (
              <span className="text-muted-foreground"> · {t("model")}</span>
            )}
            {row.step.failed && (
              <span className="text-destructive"> · {t("failed")}</span>
            )}
          </span>
        </span>
        <span className="relative block h-3" aria-hidden>
          <span
            className={cn(
              "absolute inset-y-0 min-w-0.5 rounded-xs",
              row.step.failed
                ? "bg-destructive"
                : row.step.model
                  ? "bg-foreground"
                  : "bg-primary",
            )}
            style={{
              insetInlineStart: `min(${row.left}%, calc(100% - 2px))`,
              width: `${row.width}%`,
            }}
          />
        </span>
        <span className="text-end tabular-nums">
          <span className="sr-only">
            {t("stepTiming", {
              start: duration(row.offset),
              duration: duration(row.duration),
            })}
          </span>
          <span aria-hidden>{duration(row.duration)}</span>
        </span>
      </summary>
      {open && <StepDetails runId={runId} row={row} spans={spans} />}
    </details>
  );
}

function Waterfall({
  runId,
  timeline,
}: {
  runId: string;
  timeline: AuditTimeline;
}) {
  const { t, duration } = useRunLabels();
  const { elapsed, rows } = waterfallModel(timeline);
  return (
    <section aria-label={t("title")} className="space-y-2 text-xs">
      <div className="text-muted-foreground flex flex-wrap items-center gap-x-5 gap-y-1">
        <span>{t("range", { duration: duration(elapsed) })}</span>
        <span className="flex items-center gap-2">
          <span className="bg-primary h-2 w-4 rounded-xs" />
          {t("step")}
        </span>
        <span className="flex items-center gap-2">
          <span className="bg-foreground h-2 w-4 rounded-xs" />
          {t("model")}
        </span>
        <span className="flex items-center gap-2">
          <span className="bg-destructive h-2 w-4 rounded-xs" />
          {t("failed")}
        </span>
      </div>
      <div
        className="max-h-128 overflow-auto rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
        role="region"
        aria-label={t("steps")}
        tabIndex={0}
      >
        <div className="min-w-0">
          <div
            className={cn(
              columns,
              "text-muted-foreground bg-muted sticky top-0 z-10 border-b py-2 font-medium",
            )}
          >
            <span>{t("step")}</span>
            <div className="flex justify-between tabular-nums">
              {[0, 0.5, 1].map((n) => (
                <span
                  key={n}
                  className={n === 0.5 ? "hidden sm:inline" : undefined}
                >
                  {duration(elapsed * n)}
                </span>
              ))}
            </div>
            <span className="text-end">{t("duration")}</span>
          </div>
          {rows.map((row, index) => (
            <StepRow
              runId={runId}
              key={`${row.step.startMs}-${row.step.step}-${index}`}
              row={row}
              spans={timeline.spans}
            />
          ))}
        </div>
      </div>
      {timeline.omitted > 0 && (
        <p>{t("omitted", { count: timeline.omitted })}</p>
      )}
    </section>
  );
}

// Billing can list many audits. Mount rows only for a timeline the admin opened.
export function SeoAuditWaterfall({
  runId,
  title,
}: {
  runId: string;
  title: string;
}) {
  const [open, setOpen] = useState(false);
  const [timeline, setTimeline] = useState<AuditTimeline | null>(null);
  const [pending, start] = useTransition();
  const t = useTranslations("App.Admin.SeoAlerts.timeline");
  const load = () =>
    start(async () => {
      try {
        const result = await readAdminSeoAuditTimelineAction({ id: runId });
        if (result.ok) setTimeline(result.value);
      } catch {
        // Keep costs accessible after a network failure. The admin can retry just this run.
        setTimeline(null);
      }
    });
  return (
    <details
      onToggle={(event) => {
        const show = event.currentTarget.open;
        setOpen(show);
        if (show && !timeline && !pending) load();
      }}
    >
      <summary className={cn(disclosure, "w-fit")}>
        <Arrow open={open} />
        {title}
      </summary>
      {open &&
        (timeline ? (
          <Waterfall runId={runId} timeline={timeline} />
        ) : pending ? (
          <p role="status" className="text-muted-foreground text-xs">
            {t("loading")}
          </p>
        ) : (
          <div role="alert" className="flex items-center gap-2 pt-1 text-xs">
            <span className="text-destructive">{t("loadFailed")}</span>
            <Button type="button" variant="outline" size="sm" onClick={load}>
              {t("retryAction")}
            </Button>
          </div>
        ))}
    </details>
  );
}
