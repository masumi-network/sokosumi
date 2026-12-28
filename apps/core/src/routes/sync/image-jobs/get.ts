import type { Hono } from "hono";

import { assertMainnetScope } from "@/lib/db/network-scope";
import { moveLegacyStudioFolderTasks } from "@/services/image-studio-drive.service";
import { reconcileStaleJobs } from "@/services/image-studio-jobs.service";

import { handleSyncRequest } from "../handler.js";

const IMAGE_JOBS_SYNC_LOCK_KEY = "image-jobs-sync";

/** Older than this and nobody is watching the job in a browser. */
const STALE_AFTER_MS = 60_000;
const BATCH = 50;

export default function mount(app: Hono) {
  app.get("/image-jobs", async (c) => {
    return await handleSyncRequest(
      c,
      IMAGE_JOBS_SYNC_LOCK_KEY,
      async (context) => {
        const { scope } = context;
        assertMainnetScope(scope);
        const result = await reconcileStaleJobs({
          scope,
          olderThanMs: STALE_AFTER_MS,
          limit: BATCH,
          shouldContinue: context.shouldContinue,
        });
        // After the sync deadline, leave the folders to the next run.
        const folders = context.shouldContinue()
          ? await moveLegacyStudioFolderTasks(5)
          : { moved: 0, failed: 0 };
        context.log.set({ result: { ...result, folders } });
      },
      // Image Studio is Mainnet only.
      { errorDetail: "safe-fields", network: "mainnet" },
    );
  });
}
