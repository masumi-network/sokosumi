import type { Hono } from "hono";

import { getEnv } from "@/config/env";
import { advanceLaunchFilms } from "@/services/image-studio-jobs.service";

import { handleSyncRequest } from "../handler.js";

const LAUNCH_FILMS_SYNC_LOCK_KEY = "launch-films-sync";

/**
 * Directs and pre-renders the launch films of weekly commercials whose shots
 * are still being made. Each run resumes every film from its checkpoint and
 * stops at the sync deadline.
 */
export default function mount(app: Hono) {
  app.get("/launch-films", async (c) => {
    return await handleSyncRequest(
      c,
      LAUNCH_FILMS_SYNC_LOCK_KEY,
      async (context) => {
        const result = await advanceLaunchFilms({
          msRemaining: context.msRemaining,
          shouldContinue: context.shouldContinue,
        });
        context.log.set({ result });
        context.reportWork({
          done: result.advanced,
          failed: result.failed,
        });
      },
      // Image Studio is Mainnet only. Switched off, a tick takes no lock and
      // reads nothing: films under way are cut the ordinary way at settlement.
      {
        errorDetail: "safe-fields",
        network: "mainnet",
        enabled: () => getEnv().CMO_LAUNCH_FILM === "on",
      },
    );
  });
}
