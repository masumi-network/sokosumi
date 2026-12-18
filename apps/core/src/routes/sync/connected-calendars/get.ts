import type { Hono } from "hono";

import { getEnv } from "@/config/env";
import { connectedCalendarEvents } from "@/services/connected-calendar-events";

import { handleSyncRequest } from "../handler.js";

const CONNECTED_CALENDARS_SYNC_LOCK_KEY = "connected-calendars-sync";
/** `maxDuration` of api/sync.mjs in vercel.json: Vercel stops the run there. */
const FUNCTION_LIMIT_MS = 800_000;
/** Left before that for the last writes, the lock's release and the logs. */
const FUNCTION_RESERVE_MS = 30_000;

/**
 * Syncs the stored copy of connected calendars (ADR 0096) of the accounts in
 * CONNECTED_CALENDAR_SYNC_USER_IDS (`*`, every account). Scheduled in vercel.json; while
 * CONNECTED_CALENDAR_SYNC_ENABLED is off the run answers "Sync disabled" and
 * takes no lock. The cron must run on the quarter hour: a synced connection
 * is due at the next quarter (`nextSyncAt`).
 */
export default function mount(app: Hono) {
  app.get("/connected-calendars", async (c) => {
    // LOCK_TIMEOUT sets the sync budget and may exceed the function's limit.
    const functionEndsAt = Date.now() + FUNCTION_LIMIT_MS - FUNCTION_RESERVE_MS;
    return await handleSyncRequest(
      c,
      CONNECTED_CALENDARS_SYNC_LOCK_KEY,
      async (context) => {
        // The time left, not a yes/no: a provider call is only started
        // with enough left to finish it (`SYNC_CALL_RESERVE_MS`).
        const result = await connectedCalendarEvents.sync({
          msRemaining: () =>
            Math.max(
              0,
              Math.min(context.msRemaining(), functionEndsAt - Date.now()),
            ),
        });
        context.log.set({ result });
        if (result.enabled)
          context.reportWork({ done: result.synced, failed: result.failed });
      },
      {
        errorDetail: "safe-fields",
        enabled: () => getEnv().CONNECTED_CALENDAR_SYNC_ENABLED,
      },
    );
  });
}
