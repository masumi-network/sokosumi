import type { Hono } from "hono";

import { retryCusoInboundEmails } from "@/services/cuso-email-inbound.service";

import { handleSyncRequest } from "../handler.js";

const CUSO_EMAIL_INBOUND_SYNC_LOCK_KEY = "cuso-email-inbound-sync";

export default function mount(app: Hono) {
  app.get("/cuso-email-inbound", async (c) => {
    return await handleSyncRequest(
      c,
      CUSO_EMAIL_INBOUND_SYNC_LOCK_KEY,
      async (context) => {
        const result = await retryCusoInboundEmails({
          shouldContinue: context.shouldContinue,
        });
        context.log.set({ result });
      },
      { errorDetail: "safe-fields" },
    );
  });
}
