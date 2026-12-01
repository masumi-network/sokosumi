import type { Hono } from "hono";

import { pollDueTrendAccounts } from "@/services/trend-ingestion.service";

import { handleSyncRequest } from "../handler.js";

export const TREND_RADAR_SYNC_LOCK_KEY = "trend-radar-sync";
/** Leave time to finish in-flight extraction and release the account lease cleanly. */
const TREND_POLL_HEADROOM_MS = 30_000;

/**
 * Polls due global Trend Radar accounts, updates baselines and breakout scores,
 * and runs bounded lazy transcript + pattern extraction for new breakouts.
 */
export default function mount(app: Hono) {
  app.get("/trend-radar", async (c) => {
    return await handleSyncRequest(
      c,
      TREND_RADAR_SYNC_LOCK_KEY,
      async (context) => {
        const result = await pollDueTrendAccounts({
          shouldContinue: () =>
            context.shouldContinue() &&
            context.msRemaining() > TREND_POLL_HEADROOM_MS,
        });
        context.log.set({ result });
        context.reportWork({
          done: result.polled,
          failed: result.failed + result.paused,
        });
      },
      { errorDetail: "safe-fields" },
    );
  });
}
