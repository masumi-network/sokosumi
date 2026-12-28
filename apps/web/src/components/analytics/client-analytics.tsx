"use client";

import type { SpeedInsights as SpeedInsightsComponent } from "@vercel/speed-insights/next";
import dynamic from "next/dynamic";
import type { ComponentProps } from "react";

import { withoutMailboxQuery } from "@/lib/analytics/mailbox-search";

type BeforeSend = NonNullable<
  ComponentProps<typeof SpeedInsightsComponent>["beforeSend"]
>;

const Analytics = dynamic(
  () => import("@vercel/analytics/next").then((module) => module.Analytics),
  { ssr: false },
);

const SpeedInsights = dynamic(
  () =>
    import("@vercel/speed-insights/next").then(
      (module) => module.SpeedInsights,
    ),
  { ssr: false },
);

const cleanAddress = <T extends { url: string }>(event: T): T => ({
  ...event,
  url: withoutMailboxQuery(event.url),
});

// The Speed Insights script loads after mount, which in a background tab is
// after the tab becomes visible. Its web-vitals then treat the load as visible
// from the start and report the hidden time as FCP/LCP (tens of seconds for a
// Cmd-clicked task). Chrome records the load's first visibility state, so drop
// those loads; browsers without the entries keep reporting.
const dropBackgroundTabLoads: BeforeSend = (event) =>
  performance.getEntriesByType("visibility-state")[0]?.name === "hidden"
    ? null
    : cleanAddress(event);

export function ClientAnalytics() {
  return (
    <>
      <Analytics beforeSend={cleanAddress} />
      <SpeedInsights beforeSend={dropBackgroundTabLoads} />
    </>
  );
}
