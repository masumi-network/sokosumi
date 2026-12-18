"use client";

import type { ChatResultPreview } from "@sokosumi/core-client";
import {
  ArrowUpRight,
  BarChart3,
  BookOpen,
  CalendarDays,
  Check,
  Circle,
  ClipboardList,
  Compass,
  ExternalLink,
  Layers,
} from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";

import {
  type CmoProjectView,
  cmoProjectUrl,
} from "@/components/cmo-project-banner";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import {
  CMO_LIVE_STAGES,
  cmoLiveStage,
  cmoMonthCounts,
  cmoProductionShare,
} from "./cmo-production-utils";
import { useCmoRoomContext } from "./cmo-room-context";

type AvailableResult = Extract<ChatResultPreview, { state: "available" }>;
type RawCmoReportData = NonNullable<AvailableResult["cmoReport"]>;
type CmoReportKind = RawCmoReportData["kind"];

interface CmoReportData {
  projectId: string;
  kind: CmoReportKind;
  headline: string;
  results: string | null;
  done: string[];
  upNext: string[];
  changes: string[];
  awaitsApproval: boolean;
  revertedAt: Date | null;
}

const KIND_ICONS: Record<CmoReportKind, typeof ClipboardList> = {
  daily: CalendarDays,
  weekly: BarChart3,
  monthly: Compass,
  brand: BookOpen,
  request: ClipboardList,
  production: Layers,
};

const KIND_CMO_VIEW: Record<CmoReportKind, CmoProjectView> = {
  daily: "chat",
  weekly: "results",
  monthly: "strategy",
  brand: "brain",
  request: "chat",
  production: "calendar",
};

function inferKindFromStatus(status: string | null): CmoReportKind {
  switch (status?.toLowerCase()) {
    case "production":
      return "production";
    case "weekly":
      return "weekly";
    case "monthly":
      return "monthly";
    case "brand":
      return "brand";
    case "request":
      return "request";
    default:
      return "daily";
  }
}

function projectIdFromSourceHref(sourceHref: string): string | null {
  const match = /^\/projects\/([^/?#]+)/.exec(sourceHref);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

/**
 * Fallback normalization so historical snapshots recorded before Core added
 * `cmoReport` still render with the structured CMO report layout.
 */
function resolveReportData(result: AvailableResult): CmoReportData {
  if (result.cmoReport) {
    return {
      projectId: result.cmoReport.projectId,
      kind: result.cmoReport.kind,
      headline: result.cmoReport.headline,
      results: result.cmoReport.results ?? null,
      done: result.cmoReport.done ?? [],
      upNext: result.cmoReport.upNext ?? [],
      changes: result.cmoReport.changes ?? [],
      awaitsApproval: result.cmoReport.awaitsApproval ?? false,
      revertedAt: result.cmoReport.revertedAt
        ? new Date(result.cmoReport.revertedAt)
        : null,
    };
  }
  const details = result.details ?? [];
  const kind = inferKindFromStatus(result.status);
  const awaitsApproval = result.status === "Waits for your approval";
  const revertedAt =
    result.status === "Reverted" ? new Date(result.capturedAt) : null;
  return {
    projectId: projectIdFromSourceHref(result.sourceHref) ?? "",
    kind,
    headline: result.title,
    results: result.summary ?? null,
    done: details
      .filter((detail) => detail.label === "Done")
      .map((detail) => detail.value),
    upNext: details
      .filter(
        (detail) =>
          detail.label === "Up next" ||
          detail.label === "Proposed" ||
          detail.label === "Not yet",
      )
      .map((detail) => detail.value),
    changes: details
      .filter((detail) => detail.label === "Changed")
      .map((detail) => detail.value),
    awaitsApproval,
    revertedAt,
  };
}

/**
 * Rich CMO report visualization matching `apps/cmo` chat:
 * - `production`: live month progress bar, stage stepper, word/picture counts, and calendar link
 * - `request`: compact checklist note with completed and upcoming items
 * - `daily` / `weekly` / `monthly` / `brand`: structured UpdateCard with results, changes, done, and up next
 */
export function CmoReportPreviewCard({ result }: { result: AvailableResult }) {
  const t = useTranslations("Components.ChatResults.cmoReport");
  const format = useFormatter();
  const cmoRoom = useCmoRoomContext();
  const report = resolveReportData(result);
  const projectId = report.projectId || cmoRoom?.projectId || null;
  const cmoView = KIND_CMO_VIEW[report.kind];
  const cmoHref = projectId ? cmoProjectUrl(projectId, cmoView) : null;

  if (report.kind === "production") {
    return (
      <ProductionReportCard result={result} report={report} cmoHref={cmoHref} />
    );
  }

  if (report.kind === "request") {
    return (
      <RequestReportCard result={result} report={report} cmoHref={cmoHref} />
    );
  }

  const Icon = KIND_ICONS[report.kind];
  const isReverted = Boolean(report.revertedAt);
  const showsResults = report.kind === "weekly" || report.kind === "monthly";

  return (
    <article
      data-testid="cmo-report-card"
      data-cmo-report-kind={report.kind}
      className="bg-background w-full min-w-0 max-w-xl rounded-xl border"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Icon aria-hidden className="text-muted-foreground size-4 shrink-0" />
          <span className="text-foreground text-xs font-semibold">
            {t(`titles.${report.kind}`)}
          </span>
          {isReverted ? (
            <Badge variant="muted">{t("reverted")}</Badge>
          ) : report.awaitsApproval ? (
            <Badge variant="outline">{t("awaitsApproval")}</Badge>
          ) : null}
        </div>
        <time
          dateTime={new Date(result.capturedAt).toISOString()}
          className="text-muted-foreground text-xs tabular-nums"
        >
          {format.dateTime(new Date(result.capturedAt), "dateTime")}
        </time>
      </div>

      <div className="space-y-3.5 p-4">
        <p className="text-foreground text-sm font-medium wrap-break-word">
          {report.headline}
        </p>

        {showsResults ? (
          <div className="bg-card-background space-y-1 rounded-lg px-3 py-2.5">
            <p className="text-muted-foreground text-xs font-medium">
              {t("resultsLabel")}
            </p>
            <p className="text-foreground text-sm whitespace-pre-wrap wrap-break-word">
              {report.results || t("noResultsYet")}
            </p>
          </div>
        ) : null}

        {report.done.length > 0 ? (
          <div className="space-y-1.5">
            <p className="text-muted-foreground text-xs font-medium">
              {report.kind === "daily" ? t("doneToday") : t("done")}
            </p>
            <ChecklistItems items={report.done} completed />
          </div>
        ) : null}

        {report.upNext.length > 0 ? (
          <div className="space-y-1.5">
            <p className="text-muted-foreground text-xs font-medium">
              {report.awaitsApproval ? t("proposed") : t("upNext")}
            </p>
            <ChecklistItems items={report.upNext} completed={false} />
          </div>
        ) : null}

        {report.changes.length > 0 ? (
          <div className="space-y-1.5">
            <p className="text-muted-foreground text-xs font-medium">
              {t(`changeLabels.${report.kind}`)}
            </p>
            <ul className="space-y-1.5">
              {report.changes.map((change, index) => (
                <li
                  key={`${change}-${index}`}
                  className="flex items-start gap-2 text-sm"
                >
                  <Badge
                    variant={isReverted ? "muted" : "secondary"}
                    className="mt-0.5 shrink-0"
                  >
                    {isReverted ? t("reverted") : t("changed")}
                  </Badge>
                  <span
                    className={cn(
                      "min-w-0 wrap-break-word",
                      isReverted
                        ? "text-muted-foreground line-through"
                        : "text-foreground",
                    )}
                  >
                    {change}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>

      <div className="text-muted-foreground flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2.5 text-xs">
        <span>{isReverted ? t("revertedNote") : t("replyToChange")}</span>
        <div className="ml-auto flex flex-wrap items-center gap-3">
          {cmoHref ? (
            <a
              href={cmoHref}
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground focus-visible:ring-ring inline-flex items-center gap-1 rounded-sm font-medium outline-none hover:underline focus-visible:ring-2"
            >
              {t(`openCmo.${report.kind}`)}
              <ExternalLink aria-hidden className="size-3.5" />
            </a>
          ) : null}
          <Link
            href={result.sourceHref}
            data-testid="result-preview-source"
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex items-center gap-1 rounded-sm outline-none hover:underline focus-visible:ring-2"
          >
            {t("openProject")}
            <ArrowUpRight aria-hidden className="size-3.5" />
          </Link>
        </div>
      </div>
    </article>
  );
}

function RequestReportCard({
  result,
  report,
  cmoHref,
}: {
  result: AvailableResult;
  report: CmoReportData;
  cmoHref: string | null;
}) {
  const t = useTranslations("Components.ChatResults.cmoReport");
  const isReverted = Boolean(report.revertedAt);

  return (
    <article
      data-testid="cmo-report-card"
      data-cmo-report-kind="request"
      className="bg-background w-full min-w-0 max-w-xl space-y-3 rounded-xl border p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="text-foreground text-sm font-semibold wrap-break-word">
          {report.headline}
        </p>
        {isReverted ? (
          <Badge variant="muted">{t("reverted")}</Badge>
        ) : report.awaitsApproval ? (
          <Badge variant="outline">{t("awaitsApproval")}</Badge>
        ) : null}
      </div>

      {report.done.length > 0 || report.upNext.length > 0 ? (
        <div className="space-y-1.5">
          <ChecklistItems items={report.done} completed />
          <ChecklistItems items={report.upNext} completed={false} />
        </div>
      ) : null}

      {report.changes.length > 0 ? (
        <ul className="space-y-1.5">
          {report.changes.map((change, index) => (
            <li
              key={`${change}-${index}`}
              className="flex items-start gap-2 text-sm"
            >
              <Badge
                variant={isReverted ? "muted" : "secondary"}
                className="mt-0.5 shrink-0"
              >
                {isReverted ? t("reverted") : t("changed")}
              </Badge>
              <span
                className={cn(
                  "min-w-0 wrap-break-word",
                  isReverted
                    ? "text-muted-foreground line-through"
                    : "text-foreground",
                )}
              >
                {change}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="text-muted-foreground flex flex-wrap items-center justify-end gap-3 border-t pt-2.5 text-xs">
        {cmoHref ? (
          <a
            href={cmoHref}
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground focus-visible:ring-ring inline-flex items-center gap-1 rounded-sm font-medium outline-none hover:underline focus-visible:ring-2"
          >
            {report.awaitsApproval
              ? t("openCmo.monthly")
              : t("openCmo.request")}
            <ExternalLink aria-hidden className="size-3.5" />
          </a>
        ) : null}
        <Link
          href={result.sourceHref}
          data-testid="result-preview-source"
          className="text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex items-center gap-1 rounded-sm outline-none hover:underline focus-visible:ring-2"
        >
          {t("openProject")}
          <ArrowUpRight aria-hidden className="size-3.5" />
        </Link>
      </div>
    </article>
  );
}

function ProductionReportCard({
  result,
  report,
  cmoHref,
}: {
  result: AvailableResult;
  report: CmoReportData;
  cmoHref: string | null;
}) {
  const t = useTranslations("Components.ChatResults.cmoReport");
  const format = useFormatter();
  const cmoRoom = useCmoRoomContext();
  const overview =
    cmoRoom?.overview &&
    (!report.projectId || cmoRoom.overview.projectId === report.projectId)
      ? cmoRoom.overview
      : null;

  const production = overview?.production ?? null;
  const counts = overview ? cmoMonthCounts(overview) : null;
  const share = production ? cmoProductionShare(production) : null;
  const liveStage = production ? cmoLiveStage(production) : null;

  const stateTitle = !production
    ? t("titles.production")
    : production.state === "ready"
      ? t("production.readyTitle")
      : production.state === "planning"
        ? t("production.planningTitle")
        : production.state === "stuck"
          ? t("production.stuckTitle")
          : production.state === "blocked"
            ? production.ready > 0 || production.written > 0
              ? t("production.blockedResumeTitle")
              : t("production.blockedStartTitle")
            : production.state === "starting" && production.written === 0
              ? t("production.startingTitle")
              : t("production.makingTitle");

  const statusDotClass =
    production?.state === "ready"
      ? "bg-semantic-success"
      : production?.state === "stuck" || production?.state === "blocked"
        ? "bg-semantic-warning"
        : "bg-primary";

  const withoutPictures = production?.withoutPicture.length ?? 0;

  return (
    <article
      data-testid="cmo-report-card"
      data-cmo-report-kind="production"
      className="bg-background w-full min-w-0 max-w-xl space-y-3 rounded-xl border p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden
            className={cn("size-2 shrink-0 rounded-full", statusDotClass)}
          />
          <p className="text-foreground text-sm font-semibold wrap-break-word">
            {stateTitle}
          </p>
        </div>
        {counts && counts.total > 0 && production?.state !== "planning" ? (
          <span className="text-muted-foreground text-xs font-medium tabular-nums">
            {t("production.readyCount", {
              ready: format.number(counts.ready),
              total: format.number(counts.total),
            })}
          </span>
        ) : (
          <time
            dateTime={new Date(result.capturedAt).toISOString()}
            className="text-muted-foreground text-xs tabular-nums"
          >
            {format.dateTime(new Date(result.capturedAt), "dateTime")}
          </time>
        )}
      </div>

      {liveStage ? (
        <ol
          aria-label={t("production.stagesLabel")}
          className="flex flex-wrap items-center gap-2"
        >
          {CMO_LIVE_STAGES.filter(
            (stage) => stage !== "media" || (production?.needPictures ?? 0) > 0,
          ).map((stage) => {
            const currentIdx = CMO_LIVE_STAGES.indexOf(liveStage);
            const stageIdx = CMO_LIVE_STAGES.indexOf(stage);
            const state =
              stageIdx < currentIdx
                ? "done"
                : stageIdx === currentIdx
                  ? "working"
                  : "next";
            return (
              <li
                key={stage}
                aria-current={state === "working" ? "step" : undefined}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs",
                  state === "done"
                    ? "bg-muted text-foreground"
                    : state === "working"
                      ? "bg-card-background text-foreground border font-medium"
                      : "text-muted-foreground",
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    "inline-flex size-3.5 items-center justify-center rounded-full",
                    state === "done"
                      ? "bg-semantic-success text-semantic-success-foreground"
                      : state === "working"
                        ? "bg-primary text-primary-foreground"
                        : "border-border border",
                  )}
                >
                  {state === "done" ? <Check className="size-2.5" /> : null}
                </span>
                <span>{t(`production.stages.${stage}`)}</span>
              </li>
            );
          })}
        </ol>
      ) : null}

      {share !== null ? (
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={share}
          aria-label={t("production.progressLabel")}
          className="bg-muted h-2 w-full overflow-hidden rounded-full"
        >
          <div
            className="bg-primary size-full origin-left rounded-full transition-transform duration-300 motion-reduce:transition-none"
            style={{ transform: `scaleX(${share / 100})` }}
          />
        </div>
      ) : null}

      <div className="space-y-1.5">
        <p className="text-foreground text-sm wrap-break-word">
          {report.headline}
        </p>
        {production &&
        production.total > 0 &&
        production.state !== "planning" ? (
          <p className="text-muted-foreground text-xs tabular-nums">
            {production.needPictures > 0
              ? t("production.stepsWithPictures", {
                  written: format.number(
                    Math.min(
                      counts?.total ?? production.total,
                      production.written +
                        Math.max(
                          0,
                          (counts?.total ?? production.total) -
                            production.total,
                        ),
                    ),
                  ),
                  total: format.number(
                    Math.max(
                      counts?.total ?? production.total,
                      production.total,
                    ),
                  ),
                  pictured: format.number(production.pictured),
                  needPictures: format.number(production.needPictures),
                })
              : t("production.stepsWordsOnly", {
                  written: format.number(
                    Math.min(
                      counts?.total ?? production.total,
                      production.written +
                        Math.max(
                          0,
                          (counts?.total ?? production.total) -
                            production.total,
                        ),
                    ),
                  ),
                  total: format.number(
                    Math.max(
                      counts?.total ?? production.total,
                      production.total,
                    ),
                  ),
                })}
          </p>
        ) : null}
        {withoutPictures > 0 ? (
          <p className="text-muted-foreground text-xs">
            {t("production.withoutPictures", { count: withoutPictures })}
          </p>
        ) : null}
      </div>

      {report.done.length > 0 || report.upNext.length > 0 ? (
        <div className="space-y-1.5">
          <ChecklistItems items={report.done} completed />
          <ChecklistItems items={report.upNext} completed={false} />
        </div>
      ) : null}

      <div className="text-muted-foreground flex flex-wrap items-center justify-between gap-2 border-t pt-2.5 text-xs">
        <time
          dateTime={new Date(result.capturedAt).toISOString()}
          className="tabular-nums"
        >
          {format.dateTime(new Date(result.capturedAt), "dateTime")}
        </time>
        <div className="ml-auto flex flex-wrap items-center gap-3">
          {cmoHref ? (
            <a
              href={cmoHref}
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground focus-visible:ring-ring inline-flex items-center gap-1 rounded-sm font-medium outline-none hover:underline focus-visible:ring-2"
            >
              <CalendarDays aria-hidden className="size-3.5" />
              {t("openCmo.production")}
              <ExternalLink aria-hidden className="size-3" />
            </a>
          ) : null}
          <Link
            href={result.sourceHref}
            data-testid="result-preview-source"
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex items-center gap-1 rounded-sm outline-none hover:underline focus-visible:ring-2"
          >
            {t("openProject")}
            <ArrowUpRight aria-hidden className="size-3.5" />
          </Link>
        </div>
      </div>
    </article>
  );
}

function ChecklistItems({
  items,
  completed,
}: {
  items: readonly string[];
  completed: boolean;
}) {
  if (items.length === 0) return null;
  return (
    <ul className="space-y-1.5">
      {items.map((item, index) => (
        <li key={`${item}-${index}`} className="flex items-start gap-2 text-sm">
          {completed ? (
            <span
              aria-hidden
              className="bg-semantic-success text-semantic-success-foreground mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full"
            >
              <Check className="size-2.5" />
            </span>
          ) : (
            <Circle
              aria-hidden
              className="text-muted-foreground mt-1 size-3.5 shrink-0"
            />
          )}
          <span className="text-foreground min-w-0 wrap-break-word">
            {item}
          </span>
        </li>
      ))}
    </ul>
  );
}
