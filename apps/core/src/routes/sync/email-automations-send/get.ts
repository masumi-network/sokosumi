import type { Hono } from "hono";

import { sendDueEmailAutomations } from "@/services/email-automations-send.service";

import { handleSyncRequest } from "../handler.js";

export default function mount(app: Hono) {
  app.get("/email-automations-send", async (c) => {
    return handleSyncRequest(
      c,
      "email-automations-send-sync",
      async (context) => {
        await sendDueEmailAutomations({
          shouldContinue: context.shouldContinue,
        });
      },
      { errorDetail: "safe-fields" },
    );
  });
}
