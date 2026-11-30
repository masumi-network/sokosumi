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
  line: { analytics, count, property, action, hidden },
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
    <SeoConnectionButton provider="ga4" onError={setConnectError} compact />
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
            ? cn(HOLDER_ITEM_CLASS, "flex w-full flex-col gap-3 p-4 text-sm")
            : "bg-background flex rounded-lg border text-sm",
        // A cause that stops the data stands out: a property to choose.
        analytics === "choose" && "border-chart-2",
      )}
      data-testid={hidden ? undefined : "seo-agent-statistics"}
    >
      {notice ? (
        <div className="flex items-start gap-3">
          <span
            aria-hidden
            className="bg-semantic-warning text-semantic-warning-foreground flex size-8 shrink-0 items-center justify-center rounded-full"
          >
            <TriangleAlert className="size-4" />
          </span>
          <div className="min-w-0 space-y-1">
            {/* Before the holder's own h2, so a heading of the same level: no level is skipped or inverted. */}
            <h2 className="text-sm font-semibold break-words">
              {t("agent.analyticsNotice.title")}
            </h2>
          </div>
        </div>
      ) : null}
      {/* The text and the action share one wrap, so an action that drops does so on the text edge, not under
      the mark. */}
      <div
        className={cn(
          "flex min-w-0 flex-1 gap-3",
          notice
            ? // The status text is the live region the focus goes to; the action sits beside it.
              "flex-wrap items-center gap-x-3 gap-y-2 border-t border-border pt-3"
            : "flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2",
        )}
      >
        {notice ? null : (
          <span
            aria-hidden
            className="text-muted-foreground flex shrink-0 items-center justify-center"
          >
            <ChartColumn className="size-4" />
          </span>
        )}
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
          {/* The cause changes on its own: a screen reader hears the new one. The status node stays in place, so
          the focus can go to it; a failed connect says so beside it, in an alert of its own, in its place. */}
          <p
            ref={target}
            role="status"
            tabIndex={-1}
            className={cn(
              "min-w-0 flex-1 basis-48 break-words",
              warning && "font-medium",
              connectError && "sr-only",
            )}
          >
            {hidden || connectError
              ? null
              : notice
                ? t("agent.analyticsNotice.impact")
                : t("agent.statistics", {
                    analytics,
                    count,
                    site: page ? seoAuditName("", page.url) : "",
                    property,
                  })}
          </p>
          {connectError && !hidden ? (
            <p
              role="alert"
              className="text-destructive min-w-0 flex-1 basis-48 break-words"
            >
              {connectError}
            </p>
          ) : null}
          {control}
        </div>
      </div>
    </div>
  );
}
