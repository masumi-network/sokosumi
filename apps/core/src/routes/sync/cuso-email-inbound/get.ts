import type { Hono } from "hono";

import { sendCusoEmailAsks } from "@/services/cuso-email-asks.service";
import { askPendingBusinessChoices } from "@/services/cuso-email-fixed-reply.service";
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
        const questions = await askPendingBusinessChoices({
          shouldContinue: context.shouldContinue,
        });
        // Cuso's "Needs you" asks for members who opted in (SOKD-706).
        const asks = await sendCusoEmailAsks({
          shouldContinue: context.shouldContinue,
        });
        context.log.set({ result, questions, asks });
      },
      { errorDetail: "safe-fields" },
    );
  });
}
