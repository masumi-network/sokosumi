"use client";

import { ChartColumn, Settings2, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import { seoAuditName } from "./seo-audit-name";
import { SeoConnectionButton } from "./seo-connection-button";
import type { SeoAnalyticsLine } from "./use-seo-analytics-line";
import { useSeoFocusHandoff } from "./use-seo-focus-handoff";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/**
 * The Agent tab explains missing Analytics figures before the results. A disconnected account gets
 * a warning and a connection button. A connected account gets a quieter property or sync message.
 * Keep one component across these states so a refresh preserves focus and an approval in progress.
 */
export function SeoAgentStatistics({
  model,
  line: {
    analytics,
    missingProviders,
    reconnect,
    count,
    property,
    action,
    hidden,
  },
}: {
  model: SeoWorkspaceModel;
  line: SeoAnalyticsLine;
}) {
  const t = useTranslations("App.Seo");
  const [connectError, setConnectError] = useState<string | null>(null);
  const page = model.data.pages.find((item) =>
    model.data.scope.pageIds.includes(item.id),
  );
  const { box, target, arm } = useSeoFocusHandoff(
    action,
    hidden,
    model.dialog === "statistics",
  );
  // A status that is not read yet gets the connect button, which shows its wait and its own Try again.
  const control = hidden ? null : action === "connect" ? (
    missingProviders === "search_console" ? (
      <SeoConnectionButton
        provider="search_console"
        onError={setConnectError}
        connectLabel={t("connections.connectShort")}
        compact
      />
    ) : (
      // Several sources give analytics: the reader chooses one in the dialog.
      <Button
        size="sm"
        variant="secondary"
        onClick={() => {
          arm();
          model.openStatistics(reconnect ? "ga4" : undefined);
        }}
      >
        <Settings2 />
        {t("connections.connectShort")}
      </Button>
    )
  ) : action ? (
    <Button
      size="sm"
      variant="secondary"
      onClick={() => {
        arm();
        model.openStatistics("ga4");
      }}
    >
      <Settings2 />
      {action === "manage"
        ? t("manageStatistics")
        : // A property is in use when the line names one: it changes, not chosen.
          t(
            analytics === "empty"
              ? "agent.changeProperty"
              : "agent.chooseProperty",
          )}
    </Button>
  ) : null;
  // No connection is a warning; a cause under a connected account keeps the quiet bordered line.
  const warning = analytics === "missing";
  // A warning the tab shows before its holder stands alone: a surface of its own, not a row in the holder.
  const notice = warning && !hidden;
  return (
    // Hidden, the line keeps its status node, out of sight and empty: a screen reader hears the next cause in a
    // live region it already knows, which a new node would not give.
    <div
      ref={box}
      className={cn(
        hidden
          ? "sr-only"
          : notice
            ? cn(HOLDER_ITEM_CLASS, "flex w-full items-start gap-3 p-4 text-sm")
            : "bg-background flex items-center gap-3 rounded-lg border px-3 py-2 text-sm",
        // A cause that stops the data stands out: a property to choose.
        analytics === "choose" && "border-chart-2",
      )}
      data-testid={hidden ? undefined : "seo-agent-statistics"}
    >
      <span
        aria-hidden
        className={cn(
          "flex shrink-0 items-center justify-center",
          notice
            ? // Centred on the title and its line (40px): the mark stays with them when actions wrap below.
              "bg-semantic-warning text-semantic-warning-foreground mt-1 size-8 rounded-full"
            : "text-muted-foreground",
        )}
      >
        {notice ? (
          <TriangleAlert className="size-4" />
        ) : (
          <ChartColumn className="size-4" />
        )}
      </span>
      {/* The text and the action share one wrap, so an action that drops does so on the text edge, not under
      the mark. */}
      {/* The status text is the live region the focus goes to; the action sits beside it. */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
        <div
          className={cn(
            "min-w-0 flex-1",
            notice ? "basis-32 space-y-1" : "basis-48",
          )}
        >
          {/* Before the holder's own h2, so a heading of the same level: no level is skipped or inverted. */}
          {notice ? (
            <h2 className="text-sm font-semibold break-words">
              {t(
                // An expired account is named, also when Search Console is missing: the text then names both.
                reconnect
                  ? "analysis.analytics.reconnect"
                  : missingProviders === "both"
                    ? "agent.analyticsNotice.titleBoth"
                    : missingProviders === "search_console"
                      ? "agent.analyticsNotice.titleSearch"
                      : "agent.analyticsNotice.title",
              )}
            </h2>
          ) : null}
          {/* The cause changes on its own: a screen reader hears the new one. The status node stays in place, so
          the focus can go to it; a failed connect says so beside it, in an alert of its own, in its place. */}
          <p
            ref={target}
            role="status"
            tabIndex={-1}
            className={cn(
              "break-words",
              notice && "text-muted-foreground text-xs",
              connectError && "sr-only",
            )}
          >
            {hidden || connectError
              ? null
              : notice
                ? t(
                    missingProviders === "both"
                      ? "agent.analyticsNotice.impactBoth"
                      : missingProviders === "search_console"
                        ? "agent.analyticsNotice.impactSearch"
                        : "agent.analyticsNotice.impact",
                  )
                : t("agent.statistics", {
                    analytics,
                    count,
                    site: page ? seoAuditName("", page.url) : "",
                    property,
                  })}
          </p>
          {connectError && !hidden ? (
            <p role="alert" className="text-destructive break-words">
              {connectError}
            </p>
          ) : null}
        </div>
        {control}
      </div>
    </div>
  );
}
