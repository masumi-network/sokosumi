"use client";

import { ChartColumn, Settings2, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { seoAuditName } from "./seo-audit-name";
import { SeoConnectionButton } from "./seo-connection-button";
import type { SeoAnalyticsLine } from "./use-seo-analytics-line";
import { useSeoFocusHandoff } from "./use-seo-focus-handoff";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/**
 * The Google statistics of the Agent tab as one slim line at its top. It shows only while no Analytics data is
 * saved, and says why: the sync runs by itself, so "not synced yet" was never the reason. A missing connection is
 * the one cause that stops every visit figure, so it is a warning: the yellow rail and mark of a notice, with its
 * connect action beside the text.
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
  return (
    // Hidden, the line keeps its status node, out of sight and empty: a screen reader hears the next cause in a
    // live region it already knows, which a new node would not give.
    <div
      ref={box}
      className={cn(
        hidden
          ? "sr-only"
          : warning
            ? // The rail is a fill, like the Needs you rows: the warning yellow is never an edge or text.
              "bg-muted flex w-full items-stretch rounded-lg text-sm"
            : "bg-background flex rounded-lg border text-sm",
        // A cause that stops the data stands out: a property to choose.
        analytics === "choose" && "border-chart-2",
      )}
      data-testid={hidden ? undefined : "seo-agent-statistics"}
    >
      {warning && !hidden ? (
        <span
          aria-hidden
          className="bg-semantic-warning w-0.5 shrink-0 rounded-s-lg"
        />
      ) : null}
      {/* The text and the action share one wrap, so an action that drops does so on the text edge, not under
      the mark. */}
      <div
        className={cn(
          "flex min-w-0 flex-1 gap-3",
          warning
            ? "items-start px-3 py-2 sm:items-center"
            : "flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2",
        )}
      >
        <span
          aria-hidden
          className={cn(
            "flex shrink-0 items-center justify-center",
            // The disc is a line taller than the text: its middle sits on the first line.
            warning
              ? "bg-semantic-warning text-semantic-warning-foreground -mt-0.5 size-6 rounded-full sm:mt-0"
              : "text-muted-foreground",
          )}
        >
          {warning ? (
            <TriangleAlert className="size-4" />
          ) : (
            <ChartColumn className="size-4" />
          )}
        </span>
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
