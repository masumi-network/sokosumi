import type { Hono } from "hono";

import { getEnv } from "@/config/env";
import { connectedCalendarEvents } from "@/services/connected-calendar-events";

import { handleSyncRequest } from "../handler.js";

const CONNECTED_CALENDARS_SYNC_LOCK_KEY = "connected-calendars-sync";

/**
 * Syncs the stored copy of connected calendars (ADR 0096) of the accounts in
 * CONNECTED_CALENDAR_SYNC_USER_IDS (`*`, every account). Scheduled in vercel.json; while
 * CONNECTED_CALENDAR_SYNC_ENABLED is off the run answers "Sync disabled" and
 * takes no lock. The cron must run on the quarter hour: a synced connection
 * is due at the next quarter (`nextSyncAt`).
 */
export default function mount(app: Hono) {
  app.get("/connected-calendars", async (c) => {
    return await handleSyncRequest(
      c,
      CONNECTED_CALENDARS_SYNC_LOCK_KEY,
      async (context) => {
        // The time left, not a yes/no: a provider call is only started
        // with enough left to finish it (`SYNC_CALL_RESERVE_MS`).
        const result = await connectedCalendarEvents.sync({
          msRemaining: context.msRemaining,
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
