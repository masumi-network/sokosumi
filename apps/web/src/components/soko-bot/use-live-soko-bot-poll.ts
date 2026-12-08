"use client";

import { SokoBotStatus } from "@sokosumi/core-client";
import { useState } from "react";
import { z } from "zod";
import { useScopedQuery } from "@/queries/scoped-queries";

const ACTIVITY_ENDPOINT = "/api/personal-assistant/activity";
/**
 * Slower than the console's 2.5 s probe: this row is on every page, and a turn
 * that starts and ends between two asks still leaves its last activity behind.
 */
const POLL_MS = 5_000;
const PROBE_TIMEOUT_MS = 8_000;

const activityResponseSchema = z.object({
  activity: z.object({
    status: z.enum(SokoBotStatus),
    // Optional until every Core answers with it; a missing one keeps the
    // rendered time.
    lastActivityAt: z.coerce.date().nullable().optional(),
  }),
});

export type LiveSokoBotFields = Omit<
  z.infer<typeof activityResponseSchema>["activity"],
  "lastActivityAt"
> & { lastActivityAt: Date | null };

async function askActivity(): Promise<Partial<LiveSokoBotFields>> {
  // A tab that mounts hidden waits for its first visibilitychange, like the
  // interval (React Query skips it while the document is hidden).
  if (document.visibilityState !== "visible") {
    throw new Error("Soko Bot activity is not read while the tab is hidden");
  }
  const response = await fetch(ACTIVITY_ENDPOINT, {
    credentials: "same-origin",
    cache: "no-store",
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Soko Bot activity answered ${response.status}`);
  }
  const { lastActivityAt, ...rest } = activityResponseSchema.parse(
    await response.json(),
  ).activity;
  return lastActivityAt === undefined ? rest : { ...rest, lastActivityAt };
}

/**
 * Polls the sidebar Soko Bot's status and last activity every 5 s while the
 * tab is visible and again when it becomes visible. A failed ask keeps the
 * last answer; a new server-rendered `bot` object hides answers that arrived
 * before it.
 */
export function useLiveSokoBotPoll(bot: {
  id: string;
}): Partial<LiveSokoBotFields> | null {
  const activity = useScopedQuery({
    scope: bot.id,
    queryKey: ["soko-bot-activity"],
    queryFn: askActivity,
    refetchInterval: POLL_MS,
    // staleTime 0 + focus refetch is the visibilitychange ask.
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchOnReconnect: false,
    gcTime: 0,
  });

  // Discard the poll overlay when the server-rendered bot identity changes.
  const [seen, setSeen] = useState({ bot, discardUpTo: 0 });
  const discardUpTo =
    seen.bot === bot ? seen.discardUpTo : activity.dataUpdatedAt;
  if (seen.bot !== bot) {
    setSeen({ bot, discardUpTo });
  }

  return activity.data && activity.dataUpdatedAt > discardUpTo
    ? activity.data
    : null;
}
