"use client";

import type {
  OmiDailySummary,
  OmiOverview,
  OmiSnippet,
} from "@sokosumi/core-client";
import {
  AlertCircle,
  AudioLines,
  Calendar,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  FileText,
  RefreshCw,
  Square,
  Webhook,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
  HOLDER_ITEM_HOVER_CLASS,
} from "@/components/ui/holder-surface";
import { useOmiAutoSync } from "@/hooks/effects/use-omi-auto-sync";
import { useClipboard } from "@/hooks/use-clipboard";
import {
  refreshOmiDailySummaryAction,
  syncOmiAction,
} from "@/lib/actions/omi/action";
import { cn } from "@/lib/utils";

interface OmiViewProps {
  overview: OmiOverview;
  webhookEndpointUrl: string;
}

function parseLocalDateAnchor(date: string): Date {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year ?? 2026, (month ?? 1) - 1, day ?? 1, 12, 0, 0));
}

function formatDurationLabel(seconds: number): string {
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  if (minutes < 60) {
    return remainder > 0 ? `${minutes}m ${remainder}s` : `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

export function OmiView({ overview, webhookEndpointUrl }: OmiViewProps) {
  const t = useTranslations("App.Omi");
  const format = useFormatter();
  const router = useRouter();
  const { copied, copy } = useClipboard({
    copySuccessMessage: t("webhookSetup.copied"),
    copyErrorMessage: t("webhookSetup.copyFailed"),
  });

  const [showWebhookSetup, setShowWebhookSetup] = useState(false);
  const [dailySummary, setDailySummary] = useState<OmiDailySummary | null>(
    overview.dailySummary,
  );
  const [checkedActionItems, setCheckedActionItems] = useState<
    Record<string, boolean>
  >({});
  const [expandedTranscripts, setExpandedTranscripts] = useState<
    Record<string, boolean>
  >({});
  const [isSyncing, startSyncTransition] = useTransition();
  const [isRefreshingSummary, startRefreshTransition] = useTransition();

  const lastSyncedAtMs = overview.lastSyncedAt
    ? overview.lastSyncedAt.getTime()
    : null;

  useOmiAutoSync({
    enabled: overview.apiSyncConfigured,
    lastSyncedAtMs,
    onSyncComplete: (changed) => {
      if (changed) {
        // Background route handler synced new Omi data outside a Server Action,
        // so refresh the Server Component payload to show the new snippets.
        router.refresh();
      }
    },
  });

  const activeDailySummary =
    dailySummary && dailySummary.date === overview.selectedDate
      ? dailySummary
      : overview.dailySummary;

  const todayDate = overview.days[0]?.date ?? overview.selectedDate;

  function handleSync() {
    startSyncTransition(async () => {
      const result = await syncOmiAction();
      if (!result.ok) {
        toast.error(result.error.message || t("toasts.syncFailed"));
        return;
      }
      if (result.value.warning) {
        toast.warning(result.value.warning);
        return;
      }
      if (result.value.imported > 0 || result.value.summarized > 0) {
        toast.success(
          t("toasts.syncImported", {
            imported: result.value.imported,
            summarized: result.value.summarized,
          }),
        );
      } else {
        toast.success(t("toasts.syncUpToDate"));
      }
    });
  }

  function handleRefreshSummary() {
    startRefreshTransition(async () => {
      const result = await refreshOmiDailySummaryAction(overview.selectedDate);
      if (!result.ok) {
        toast.error(result.error.message || t("toasts.summaryFailed"));
        return;
      }
      setDailySummary(result.value);
      toast.success(t("toasts.summaryRefreshed"));
    });
  }

  function handleCopyWebhook() {
    void copy(webhookEndpointUrl);
  }

  function handleToggleActionItem(key: string) {
    setCheckedActionItems((previous) => ({
      ...previous,
      [key]: !previous[key],
    }));
  }

  function handleToggleTranscript(snippetId: string) {
    setExpandedTranscripts((previous) => ({
      ...previous,
      [snippetId]: !previous[snippetId],
    }));
  }

  function sourceLabel(source: OmiSnippet["source"]): string {
    switch (source) {
      case "audio_webhook":
        return t("sources.audioWebhook");
      case "transcript_webhook":
        return t("sources.transcriptWebhook");
      case "memory_webhook":
        return t("sources.memoryWebhook");
      case "api_sync":
        return t("sources.apiSync");
    }
  }

  function formatDayPillLabel(date: string): string {
    if (date === todayDate) {
      return t("today");
    }
    return format.dateTime(parseLocalDateAnchor(date), {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
  }

  function formatCostUsd(costUsd: number): string {
    return format.number(costUsd, {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 4,
      maximumFractionDigits: 4,
    });
  }

  return (
    <div className="w-full pb-8" data-testid="omi-page">
      <PageHeader
        title={t("title")}
        meta={<Badge variant="muted">{t("betaBadge")}</Badge>}
        actions={
          <>
            {" "}
            <Button
              type="button"
              variant="outline"
              aria-expanded={showWebhookSetup}
              onClick={() => setShowWebhookSetup((open) => !open)}
            >
              <Webhook className="size-4 shrink-0" />
              {t("webhookSetup.toggle")}
            </Button>
            <Button
              type="button"
              variant="primary"
              loading={isSyncing}
              disabled={!overview.apiSyncConfigured}
              onClick={handleSync}
            >
              <RefreshCw className="size-4 shrink-0" />
              {t("actions.syncNow")}
            </Button>
          </>
        }
      />
      <div className="space-y-6">
        <p className="text-muted-foreground text-sm">{t("subtitle")}</p>

        {showWebhookSetup ? (
          <section
            className={cn(HOLDER_CLASS, "space-y-2")}
            aria-label={t("webhookSetup.title")}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-muted-foreground text-xs font-medium">
                {t("webhookSetup.title")}
              </h2>
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge
                  variant={overview.webhookConfigured ? "muted" : "outline"}
                >
                  {overview.webhookConfigured
                    ? t("webhookSetup.webhookReady")
                    : t("webhookSetup.webhookMissing")}
                </Badge>
                <Badge
                  variant={overview.apiSyncConfigured ? "muted" : "outline"}
                >
                  {overview.apiSyncConfigured
                    ? t("webhookSetup.apiSyncReady")
                    : t("webhookSetup.apiSyncMissing")}
                </Badge>
              </div>
            </div>

            <div className={cn(HOLDER_ITEM_CLASS, "space-y-3 p-4")}>
              <p className="text-muted-foreground text-sm">
                {t("webhookSetup.description")}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <code className="bg-muted text-foreground min-w-0 flex-1 overflow-x-auto rounded-md px-3 py-2 text-xs">
                  {webhookEndpointUrl}
                </code>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleCopyWebhook}
                >
                  {copied ? (
                    <Check className="size-4 shrink-0" />
                  ) : (
                    <Copy className="size-4 shrink-0" />
                  )}
                  {copied ? t("webhookSetup.copied") : t("webhookSetup.copy")}
                </Button>
              </div>
              <p className="text-muted-foreground text-xs">
                {t("webhookSetup.modesNote")}
              </p>
            </div>
          </section>
        ) : null}

        <section
          className={cn(HOLDER_CLASS, "space-y-2")}
          aria-label={t("days.label")}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Calendar className="text-muted-foreground size-3.5 shrink-0" />
              <h2 className="text-muted-foreground text-xs font-medium">
                {t("days.label")}
              </h2>
            </div>
            {overview.lastSyncedAt ? (
              <span className="text-muted-foreground text-xs">
                {t("lastSynced", {
                  time: format.dateTime(overview.lastSyncedAt, "dateTime", {
                    timeZone: overview.timezone,
                  }),
                })}
              </span>
            ) : null}
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1">
            {overview.days.map((day) => {
              const isSelected = day.date === overview.selectedDate;
              return (
                <Link
                  key={day.date}
                  href={`/omi?date=${day.date}`}
                  aria-current={isSelected ? "date" : undefined}
                  className={cn(
                    HOLDER_ITEM_CLASS,
                    HOLDER_ITEM_HOVER_CLASS,
                    "flex shrink-0 items-center gap-2 px-3 py-2 text-sm",
                    isSelected && "bg-quinary border-input font-medium",
                  )}
                >
                  <span>{formatDayPillLabel(day.date)}</span>
                  <Badge variant="muted" className="text-2xs">
                    {day.snippetCount}
                  </Badge>
                </Link>
              );
            })}
          </div>
        </section>

        <section
          className={cn(HOLDER_CLASS, "space-y-2")}
          aria-labelledby="omi-daily-summary-heading"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2
              id="omi-daily-summary-heading"
              className="text-muted-foreground text-xs font-medium"
            >
              {t("dailySummary.title")}
            </h2>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-muted-foreground text-xs">
                {t("stats.summaryMeta", {
                  count: overview.stats.daySnippets,
                  cost: formatCostUsd(overview.stats.dayCostUsd),
                })}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                loading={isRefreshingSummary}
                disabled={overview.snippets.length === 0}
                onClick={handleRefreshSummary}
              >
                <RefreshCw className="size-3.5 shrink-0" />
                {t("actions.refreshSummary")}
              </Button>
            </div>
          </div>

          <div className={cn(HOLDER_ITEM_CLASS, "p-5")}>
            {activeDailySummary ? (
              <div className="space-y-5">
                <div className="space-y-2">
                  <h3 className="text-lg font-semibold tracking-tight">
                    {activeDailySummary.headline}
                  </h3>
                  <p className="text-foreground max-w-prose text-sm leading-relaxed">
                    {activeDailySummary.summary}
                  </p>
                </div>

                {activeDailySummary.highlights.length > 0 ||
                activeDailySummary.actionItems.length > 0 ? (
                  <div className="grid grid-cols-1 gap-4 border-t border-border pt-4 md:grid-cols-2">
                    {activeDailySummary.highlights.length > 0 ? (
                      <div className="space-y-2">
                        <h4 className="text-muted-foreground text-xs font-medium">
                          {t("dailySummary.highlights")}
                        </h4>
                        <ul className="space-y-1.5 text-sm">
                          {activeDailySummary.highlights.map((highlight) => (
                            <li
                              key={highlight}
                              className="flex items-start gap-2"
                            >
                              <span
                                aria-hidden
                                className="bg-muted-foreground mt-2 size-1.5 shrink-0 rounded-full"
                              />
                              <span>{highlight}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}

                    {activeDailySummary.actionItems.length > 0 ? (
                      <div className="space-y-2">
                        <h4 className="text-muted-foreground text-xs font-medium">
                          {t("dailySummary.actionItems")}
                        </h4>
                        <ul className="space-y-1.5 text-sm">
                          {activeDailySummary.actionItems.map((item) => {
                            const key = `${activeDailySummary.date}:${item}`;
                            const checked = checkedActionItems[key] === true;
                            return (
                              <li key={key}>
                                <button
                                  type="button"
                                  aria-pressed={checked}
                                  onClick={() => handleToggleActionItem(key)}
                                  className="hover:bg-accent flex w-full items-start gap-2 rounded-md px-2 py-1 text-left transition-colors"
                                >
                                  {checked ? (
                                    <CheckSquare className="text-muted-foreground mt-0.5 size-4 shrink-0" />
                                  ) : (
                                    <Square className="text-muted-foreground mt-0.5 size-4 shrink-0" />
                                  )}
                                  <span
                                    className={cn(
                                      checked &&
                                        "text-muted-foreground line-through",
                                    )}
                                  >
                                    {item}
                                  </span>
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : overview.snippets.length > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1">
                  <p className="text-sm font-medium">
                    {t("dailySummary.pendingTitle")}
                  </p>
                  <p className="text-muted-foreground text-sm">
                    {t("dailySummary.pendingDescription")}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  loading={isRefreshingSummary}
                  onClick={handleRefreshSummary}
                >
                  <RefreshCw className="size-4 shrink-0" />
                  {t("actions.generateSummary")}
                </Button>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center space-y-3 py-8 text-center">
                <AudioLines className="text-muted-foreground size-8" />
                <div className="max-w-md space-y-1">
                  <p className="text-sm font-medium">{t("empty.title")}</p>
                  <p className="text-muted-foreground text-sm">
                    {t("empty.description")}
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setShowWebhookSetup(true)}
                  >
                    <Webhook className="size-4 shrink-0" />
                    {t("webhookSetup.toggle")}
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    loading={isSyncing}
                    disabled={!overview.apiSyncConfigured}
                    onClick={handleSync}
                  >
                    <RefreshCw className="size-4 shrink-0" />
                    {t("actions.syncNow")}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </section>

        <section
          className={cn(HOLDER_CLASS, "space-y-2")}
          aria-labelledby="omi-snippets-heading"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2
                id="omi-snippets-heading"
                className="text-muted-foreground text-xs font-medium"
              >
                {t("snippets.title")}
              </h2>
              <Badge variant="muted" className="text-2xs">
                {overview.snippets.length}
              </Badge>
            </div>
            {overview.stats.dayDurationSeconds > 0 ? (
              <span className="text-muted-foreground flex items-center gap-1 text-xs">
                <Clock className="size-3.5 shrink-0" />
                {formatDurationLabel(overview.stats.dayDurationSeconds)}
              </span>
            ) : null}
          </div>

          {overview.snippets.length === 0 ? (
            <div className={cn(HOLDER_ITEM_CLASS, "p-6 text-center")}>
              <p className="text-muted-foreground text-sm">
                {t("snippets.empty")}
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {overview.snippets.map((snippet) => {
                const isExpanded = expandedTranscripts[snippet.id] === true;
                return (
                  <article
                    key={snippet.id}
                    className={cn(HOLDER_ITEM_CLASS, "space-y-3 p-4")}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <time
                          dateTime={snippet.recordedAt.toISOString()}
                          className="text-muted-foreground text-xs font-medium"
                        >
                          {format.dateTime(snippet.recordedAt, "time", {
                            timeZone: overview.timezone,
                          })}
                        </time>
                        <Badge variant="muted" className="text-2xs">
                          {sourceLabel(snippet.source)}
                        </Badge>
                        {snippet.category ? (
                          <Badge variant="outline" className="text-2xs">
                            {snippet.category}
                          </Badge>
                        ) : null}
                        {snippet.durationSeconds ? (
                          <span className="text-muted-foreground text-xs">
                            {formatDurationLabel(snippet.durationSeconds)}
                          </span>
                        ) : null}
                      </div>

                      <div className="flex items-center gap-2">
                        {snippet.status === "pending" ? (
                          <Badge variant="outline" className="text-2xs">
                            {t("status.pending")}
                          </Badge>
                        ) : null}
                        {snippet.status === "failed" ? (
                          <Badge variant="destructive" className="text-2xs">
                            {t("status.failed")}
                          </Badge>
                        ) : null}
                      </div>
                    </div>

                    <div className="space-y-1">
                      {snippet.title ? (
                        <h3 className="text-sm font-medium">{snippet.title}</h3>
                      ) : null}
                      {snippet.summary ? (
                        <p className="text-muted-foreground max-w-prose text-sm leading-relaxed">
                          {snippet.summary}
                        </p>
                      ) : null}
                    </div>

                    {snippet.keyPoints.length > 0 ? (
                      <ul className="space-y-1 text-xs">
                        {snippet.keyPoints.map((point) => (
                          <li
                            key={point}
                            className="text-foreground flex items-start gap-2"
                          >
                            <span
                              aria-hidden
                              className="bg-muted-foreground mt-1.5 size-1 shrink-0 rounded-full"
                            />
                            <span>{point}</span>
                          </li>
                        ))}
                      </ul>
                    ) : null}

                    {snippet.actionItems.length > 0 ? (
                      <div className="space-y-1 border-t border-border pt-2">
                        <p className="text-muted-foreground text-2xs font-medium">
                          {t("snippets.actionItems")}
                        </p>
                        <ul className="space-y-1 text-xs">
                          {snippet.actionItems.map((item) => (
                            <li key={item} className="flex items-start gap-1.5">
                              <CheckSquare className="text-muted-foreground mt-0.5 size-3.5 shrink-0" />
                              <span>{item}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}

                    {snippet.error ? (
                      <div className="text-destructive flex items-center gap-1.5 text-xs">
                        <AlertCircle className="size-3.5 shrink-0" />
                        <span>{snippet.error}</span>
                      </div>
                    ) : null}

                    {snippet.transcript ? (
                      <div className="border-t border-border pt-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-expanded={isExpanded}
                          onClick={() => handleToggleTranscript(snippet.id)}
                          className="h-8 px-2 text-xs"
                        >
                          <FileText className="size-3.5 shrink-0" />
                          {isExpanded
                            ? t("snippets.hideTranscript")
                            : t("snippets.showTranscript")}
                          {isExpanded ? (
                            <ChevronUp className="size-3.5 shrink-0" />
                          ) : (
                            <ChevronDown className="size-3.5 shrink-0" />
                          )}
                        </Button>

                        {isExpanded ? (
                          <pre className="bg-muted text-foreground mt-2 overflow-x-auto rounded-md p-3 font-sans text-xs leading-relaxed whitespace-pre-wrap">
                            {snippet.transcript}
                          </pre>
                        ) : null}
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
