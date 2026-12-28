import type { Hono } from "hono";

import { recordCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { ensureGlobalTrendSeedPool } from "@/services/trend-global-pool.service";
import { pollDueTrendAccounts } from "@/services/trend-ingestion.service";
import { seedUnseededCmoTrendWatchlists } from "@/services/trend-watchlist.service";

import { handleSyncRequest } from "../handler.js";

export const TREND_RADAR_SYNC_LOCK_KEY = "trend-radar-sync";
/** Leave time to finish in-flight extraction and release the account lease cleanly. */
const TREND_POLL_HEADROOM_MS = 30_000;

/**
 * Ensures the central global platform format-setter pool is seeded, backfills
 * unseeded live CMO Trend Radar watchlists, polls due global Trend Radar
 * accounts, updates baselines and breakout scores, and runs bounded lazy
 * transcript + pattern extraction for new breakouts.
 */
export default function mount(app: Hono) {
  app.get("/trend-radar", async (c) => {
    return await handleSyncRequest(
      c,
      TREND_RADAR_SYNC_LOCK_KEY,
      async (context) => {
        const shouldContinue = () =>
          context.shouldContinue() &&
          context.msRemaining() > TREND_POLL_HEADROOM_MS;
        const globalPool = await ensureGlobalTrendSeedPool().catch((error) => {
          recordCoreWarning(
            { operation: "trend_radar_global_pool_seed" },
            {
              message: "Could not seed global Trend Radar format-setter pool",
              why: "ensureGlobalTrendSeedPool threw",
              fix: "Cron continues polling existing due accounts.",
            },
            { failure: messageSafeErrorFields(error) },
          );
          return null;
        });
        const seeded = await seedUnseededCmoTrendWatchlists({
          shouldContinue,
        });
        const result = await pollDueTrendAccounts({
          shouldContinue,
        });
        context.log.set({
          ...(globalPool ? { globalPool } : {}),
          seeded,
          result,
        });
        context.reportWork({
          done: result.polled,
          failed: result.failed + result.paused,
        });
      },
      { errorDetail: "safe-fields" },
    );
  });
}
