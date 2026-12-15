import type { Hono } from "hono";

import { getEnv } from "@/config/env";
import { connectedCalendarEvents } from "@/services/connected-calendar-events";

import { handleSyncRequest } from "../handler.js";

const CONNECTED_CALENDARS_SYNC_LOCK_KEY = "connected-calendars-sync";

/**
 * Syncs the stored copy of connected calendars (ADR 0096). Not in
 * vercel.json's crons until CONNECTED_CALENDAR_SYNC_ENABLED goes on; while it
 * is off the run answers "Sync disabled". The cron must run on the quarter
 * hour: a synced connection is due at the next quarter (`nextSyncAt`).
 */
export default function mount(app: Hono) {
  app.get("/connected-calendars", async (c) => {
    return await handleSyncRequest(
      c,
      CONNECTED_CALENDARS_SYNC_LOCK_KEY,
      async (context) => {
        const result = await connectedCalendarEvents.sync({
          shouldContinue: context.shouldContinue,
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
