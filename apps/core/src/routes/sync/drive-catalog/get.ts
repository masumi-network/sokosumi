import type { Hono } from "hono";

import { runDriveCatalogChecks } from "@/services/drive-catalog-check.service";

import { handleSyncRequest } from "../handler.js";

const DRIVE_CATALOG_SYNC_LOCK_KEY = "drive-catalog-sync";

/** Adopts Drive stores and proves their rows match Blob, for Recents. */
export default function mount(app: Hono) {
  app.get("/drive-catalog", async (c) => {
    return await handleSyncRequest(
      c,
      DRIVE_CATALOG_SYNC_LOCK_KEY,
      async (context) => {
        const result = await runDriveCatalogChecks({
          shouldContinue: context.shouldContinue,
        });
        context.log.set({ result });
      },
      { errorDetail: "safe-fields" },
    );
  });
}
