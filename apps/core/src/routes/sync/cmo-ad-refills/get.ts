import type { Hono } from "hono";
import { syncAdRefills } from "@/services/cmo-ad-refill-sync.service";
import { handleSyncRequest } from "../handler.js";

export default function mount(app: Hono) {
  app.get("/cmo-ad-refills", (c) =>
    handleSyncRequest(
      c,
      "cmo-ad-refills-sync",
      async (context) => {
        const result = await syncAdRefills(context.shouldContinue);
        context.reportWork(result);
        context.log.set({ result });
      },
      { errorDetail: "safe-fields" },
    ),
  );
}
