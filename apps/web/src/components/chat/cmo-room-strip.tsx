"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import {
  BookOpen,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronUp,
  Compass,
  ExternalLink,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";

import { cmoProjectUrl } from "@/components/cmo-project-banner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  type CmoCalendarKind,
  type CmoStrategy,
  cmoCalendarEntryKind,
  cmoChannelLabel,
  cmoMonthCounts,
  cmoPlanDateRange,
  cmoPlanDays,
  cmoProductionShare,
  isCmoStrategyApproved,
} from "./cmo-production-utils";
import { useCmoRoomContext } from "./cmo-room-context";

type ActivePanel = "strategy" | "brain" | null;

const CALENDAR_KIND_DOT_CLASS: Record<CmoCalendarKind, string> = {
  post: "bg-chart-1",
  ad: "bg-chart-2",
  article: "bg-chart-3",
  newsletter: "bg-chart-4",
};

const WEEKDAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

function joinCleanLines(lines: readonly string[]): string {
  return lines
    .map((line) => line.trim().replace(/[.;,]+$/, ""))
    .filter(Boolean)
    .join("; ");
}

/**
 * Live CMO context strip pinned below the `# Cuso` room header, mirroring
 * `apps/cmo`'s month progress strip plus expandable Strategy (with mini
 * MonthCalendar grid) and Brand Brain cards.
 */
export function CmoRoomStrip() {
  const cmoRoom = useCmoRoomContext();
  if (!cmoRoom?.overview) return null;
  return (
    <CmoRoomStripContent
      key={cmoRoom.overview.projectId}
      overview={cmoRoom.overview}
    />
  );
}

export function CmoRoomStripContent({ overview }: { overview: CmoOverview }) {
  const t = useTranslations("Components.ChatResults.cmoStrip");
  const format = useFormatter();
  const [panel, setPanel] = useState<ActivePanel>(null);

  const approved = isCmoStrategyApproved(overview);
  const { production } = overview;
  const counts = cmoMonthCounts(overview);
  const share = cmoProductionShare(production);

  const isPlanning = production.state === "planning";
  const isMaking =
    production.state === "running" || production.state === "starting";
  const isStopped =
    production.state === "stuck" || production.state === "blocked";
  const isPaused = approved && !overview.subscriptionActive;
  const isOutOfCredits = approved && overview.billing.availableCredits <= 0;
  const needsApproval = Boolean(overview.strategy && !approved);
  const needsChannel = approved && overview.channels.length === 0;

  const statusTone =
    isPaused || isOutOfCredits || isStopped || needsApproval || needsChannel
      ? "warning"
      : production.state === "ready"
        ? "success"
        : "active";

  const statusText = isPaused
    ? t("statusPaused")
    : isOutOfCredits
      ? t("statusOutOfCredits")
      : needsApproval
        ? t("statusWaitingApproval")
        : needsChannel
          ? t("statusConnectChannel")
          : isPlanning
            ? t("statusPlanning")
            : isMaking
              ? t("statusMaking")
              : isStopped
                ? t("statusStopped")
                : production.state === "ready"
                  ? t("statusReady")
                  : t("statusActive");

  const showProgress =
    approved &&
    !isPaused &&
    !isOutOfCredits &&
    (isPlanning ||
      isMaking ||
      isStopped ||
      (production.state === "ready" && counts.total > 0));

  const togglePanel = (next: Exclude<ActivePanel, null>) => {
    setPanel((current) => (current === next ? null : next));
  };

  return (
    <div
      data-testid="cmo-room-strip"
      className="bg-card-background shrink-0 border-b px-4 py-2"
    >
      <div className="mx-auto flex w-full max-w-4xl flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div
          role="status"
          className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5"
        >
          <span className="inline-flex items-center gap-2 text-xs font-medium">
            <span
              aria-hidden
              className={cn(
                "size-2 shrink-0 rounded-full",
                statusTone === "success"
                  ? "bg-semantic-success"
                  : statusTone === "warning"
                    ? "bg-semantic-warning"
                    : "bg-primary",
              )}
            />
            <span className="text-foreground">{statusText}</span>
          </span>

          {showProgress && !isPlanning && counts.total > 0 ? (
            <span className="text-muted-foreground text-xs tabular-nums">
              {t("readyCount", {
                ready: format.number(counts.ready),
                total: format.number(counts.total),
              })}
            </span>
          ) : null}

          {showProgress ? (
            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={isPlanning ? undefined : share}
              aria-label={t("progressLabel")}
              className="bg-muted h-1.5 w-24 overflow-hidden rounded-full sm:w-32"
            >
              <div
                className="bg-primary size-full origin-left rounded-full transition-transform duration-300 motion-reduce:transition-none"
                style={{
                  transform: `scaleX(${(isPlanning ? 20 : share) / 100})`,
                }}
              />
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {overview.strategy ? (
            <Button
              type="button"
              variant={panel === "strategy" ? "secondary" : "ghost"}
              size="sm"
              aria-expanded={panel === "strategy"}
              className="h-7 gap-1.5 px-2.5 text-xs"
              onClick={() => togglePanel("strategy")}
            >
              <Compass aria-hidden className="size-3.5" />
              {t("strategyButton")}
              {panel === "strategy" ? (
                <ChevronUp aria-hidden className="size-3" />
              ) : (
                <ChevronDown aria-hidden className="size-3" />
              )}
            </Button>
          ) : null}

          {overview.brandBrain ? (
            <Button
              type="button"
              variant={panel === "brain" ? "secondary" : "ghost"}
              size="sm"
              aria-expanded={panel === "brain"}
              className="h-7 gap-1.5 px-2.5 text-xs"
              onClick={() => togglePanel("brain")}
            >
              <BookOpen aria-hidden className="size-3.5" />
              {t("brandBrainButton")}
              {panel === "brain" ? (
                <ChevronUp aria-hidden className="size-3" />
              ) : (
                <ChevronDown aria-hidden className="size-3" />
              )}
            </Button>
          ) : null}

          <Button
            asChild
            variant="outline"
            size="sm"
            className="h-7 gap-1 px-2.5 text-xs"
          >
            <a
              href={cmoProjectUrl(
                overview.projectId,
                needsApproval
                  ? "strategy"
                  : needsChannel
                    ? "channels"
                    : "calendar",
              )}
              target="_blank"
              rel="noopener noreferrer"
            >
              <CalendarDays aria-hidden className="size-3.5" />
              {needsApproval
                ? t("reviewStrategyInCmo")
                : needsChannel
                  ? t("connectChannelInCmo")
                  : t("openCmo")}
              <ExternalLink aria-hidden className="size-3" />
            </a>
          </Button>
        </div>
      </div>

      {panel === "strategy" && overview.strategy ? (
        <div className="mx-auto mt-2.5 w-full max-w-4xl">
          <CmoStrategyPanel overview={overview} strategy={overview.strategy} />
        </div>
      ) : null}

      {panel === "brain" && overview.brandBrain ? (
        <div className="mx-auto mt-2.5 w-full max-w-4xl">
          <CmoBrandBrainPanel
            projectId={overview.projectId}
            brandBrain={overview.brandBrain}
          />
        </div>
      ) : null}
    </div>
  );
}

function CmoStrategyPanel({
  overview,
  strategy,
}: {
  overview: CmoOverview;
  strategy: CmoStrategy;
}) {
  const t = useTranslations("Components.ChatResults.cmoStrip");
  const format = useFormatter();
  const approved = isCmoStrategyApproved(overview);
  const range = cmoPlanDateRange(strategy.calendar);
  const days = cmoPlanDays(strategy.calendar);

  return (
    <section
      data-testid="cmo-room-strategy-panel"
      className="bg-background max-h-96 space-y-3.5 overflow-y-auto rounded-xl border p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Compass
            aria-hidden
            className="text-muted-foreground size-4 shrink-0"
          />
          <span className="text-foreground text-sm font-semibold">
            {t("strategyTitle")}
          </span>
          {range ? (
            <span className="text-muted-foreground text-xs">
              {t("dateRange", {
                start: format.dateTime(range.start, {
                  month: "short",
                  day: "numeric",
                  timeZone: "UTC",
                }),
                end: format.dateTime(range.end, {
                  month: "short",
                  day: "numeric",
                  timeZone: "UTC",
                }),
              })}
            </span>
          ) : null}
          <Badge variant={approved ? "secondary" : "outline"}>
            {approved ? (
              <span className="inline-flex items-center gap-1">
                <Check aria-hidden className="size-3" />
                {t("approved")}
              </span>
            ) : (
              t("waitingApproval")
            )}
          </Badge>
        </div>

        <a
          href={cmoProjectUrl(overview.projectId, "strategy")}
          target="_blank"
          rel="noopener noreferrer"
          className="text-foreground focus-visible:ring-ring inline-flex items-center gap-1 rounded-sm text-xs font-medium outline-none hover:underline focus-visible:ring-2"
        >
          {t("openFullStrategy")}
          <ExternalLink aria-hidden className="size-3.5" />
        </a>
      </div>

      <dl className="grid gap-2 text-xs sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-x-4 sm:gap-y-2">
        {strategy.goals.length > 0 ? (
          <>
            <dt className="text-muted-foreground font-medium">
              {t("goalLabel")}
            </dt>
            <dd className="text-foreground wrap-break-word">
              {strategy.goals.join(" · ")}
            </dd>
          </>
        ) : null}
        {strategy.audience ? (
          <>
            <dt className="text-muted-foreground font-medium">
              {t("audienceLabel")}
            </dt>
            <dd className="text-foreground wrap-break-word">
              {strategy.audience}
            </dd>
          </>
        ) : null}
        {strategy.positioning ? (
          <>
            <dt className="text-muted-foreground font-medium">
              {t("positioningLabel")}
            </dt>
            <dd className="text-foreground wrap-break-word">
              {strategy.positioning}
            </dd>
          </>
        ) : null}
        {strategy.channels.length > 0 ? (
          <>
            <dt className="text-muted-foreground font-medium">
              {t("channelsLabel")}
            </dt>
            <dd className="flex flex-wrap gap-1.5">
              {strategy.channels.map((channel) => (
                <Badge key={channel.channel} variant="secondary">
                  {cmoChannelLabel(channel.channel)}
                </Badge>
              ))}
            </dd>
          </>
        ) : null}
      </dl>

      {days.length > 0 ? (
        <div className="space-y-2">
          <p className="text-muted-foreground text-xs font-medium">
            {t("calendarLabel")}
          </p>
          <div className="grid grid-cols-7 gap-1">
            {WEEKDAY_KEYS.map((day) => (
              <span
                key={day}
                className="text-muted-foreground text-center text-2xs font-medium"
              >
                {t(`weekdays.${day}`)}
              </span>
            ))}
            {days.map((date) => {
              const entries = strategy.calendar.filter(
                (entry) => entry.date === date,
              );
              return (
                <div
                  key={date}
                  className={cn(
                    "flex min-h-6 flex-wrap items-center gap-0.5 rounded-sm border p-1",
                    entries.length > 0 ? "bg-background" : "bg-card-background",
                  )}
                >
                  {entries.slice(0, 6).map((entry) => (
                    <span
                      key={entry.id}
                      title={entry.title}
                      className={cn(
                        "size-1.5 rounded-full",
                        CALENDAR_KIND_DOT_CLASS[cmoCalendarEntryKind(entry)],
                      )}
                    />
                  ))}
                </div>
              );
            })}
          </div>
          <div className="text-muted-foreground flex flex-wrap items-center gap-3 text-2xs">
            {(["post", "ad", "article", "newsletter"] as const).map((kind) => (
              <span key={kind} className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden
                  className={cn(
                    "size-2 rounded-full",
                    CALENDAR_KIND_DOT_CLASS[kind],
                  )}
                />
                {t(`calendarKinds.${kind}`)}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {strategy.previews && strategy.previews.length > 0 ? (
        <div className="space-y-2">
          <p className="text-muted-foreground text-xs font-medium">
            {t("examplesLabel")}
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            {strategy.previews.map((preview) => (
              <div
                key={`${preview.kind}-${preview.title}`}
                className="bg-card-background space-y-1 rounded-lg border p-3"
              >
                <Badge variant="muted">
                  {t(`previewKinds.${preview.kind}`)}
                </Badge>
                <p className="text-foreground text-xs font-semibold wrap-break-word">
                  {preview.title}
                </p>
                <p className="text-muted-foreground line-clamp-3 text-xs wrap-break-word">
                  {preview.body}
                </p>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function CmoBrandBrainPanel({
  projectId,
  brandBrain,
}: {
  projectId: string;
  brandBrain: NonNullable<CmoOverview["brandBrain"]>;
}) {
  const t = useTranslations("Components.ChatResults.cmoStrip");
  const audience = joinCleanLines(brandBrain.audience);
  const competitors = joinCleanLines(
    brandBrain.competitors.map((item) => item.name),
  );

  return (
    <section
      data-testid="cmo-room-brand-brain-panel"
      className="bg-background max-h-96 space-y-3 overflow-y-auto rounded-xl border p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2.5">
        <div className="flex items-center gap-2">
          <BookOpen
            aria-hidden
            className="text-muted-foreground size-4 shrink-0"
          />
          <span className="text-foreground text-sm font-semibold">
            {t("brandBrainTitle")}
          </span>
          <Badge variant="secondary">{t("saved")}</Badge>
        </div>
        <a
          href={cmoProjectUrl(projectId, "brain")}
          target="_blank"
          rel="noopener noreferrer"
          className="text-foreground focus-visible:ring-ring inline-flex items-center gap-1 rounded-sm text-xs font-medium outline-none hover:underline focus-visible:ring-2"
        >
          {t("openBrandBrain")}
          <ExternalLink aria-hidden className="size-3.5" />
        </a>
      </div>

      <dl className="grid gap-2 text-xs sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-x-4 sm:gap-y-2">
        <dt className="text-muted-foreground font-medium">
          {t("businessLabel")}
        </dt>
        <dd className="text-foreground wrap-break-word">
          {brandBrain.summary}
        </dd>

        <dt className="text-muted-foreground font-medium">{t("voiceLabel")}</dt>
        <dd className="text-foreground wrap-break-word">
          {brandBrain.voice.tone}
        </dd>

        <dt className="text-muted-foreground font-medium">
          {t("audienceLabel")}
        </dt>
        <dd className="text-foreground wrap-break-word">
          {audience || t("notFoundYet")}
        </dd>

        <dt className="text-muted-foreground font-medium">
          {t("competitorsLabel")}
        </dt>
        <dd className="text-foreground wrap-break-word">
          {competitors || t("notFoundYet")}
        </dd>
      </dl>

      <p className="text-muted-foreground border-t pt-2 text-xs">
        {t("brandBrainFooter")}
      </p>
    </section>
  );
}
