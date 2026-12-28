import type { Hono } from "hono";
import { sendCmoWelcomeEmails } from "@/services/cmo-welcome-email.service";
import {
  sendCmoSignupRecoveryEmails,
  sendCusoEmailAsks,
  sendCusoRecoveryEmails,
} from "@/services/cuso-email-asks.service";

import { handleSyncRequest } from "../handler.js";

const CUSO_EMAIL_INBOUND_SYNC_LOCK_KEY = "cuso-email-inbound-sync";

export default function mount(app: Hono) {
  app.get("/cuso-email-inbound", async (c) => {
    return await handleSyncRequest(
      c,
      CUSO_EMAIL_INBOUND_SYNC_LOCK_KEY,
      async (context) => {
        const asks = await sendCusoEmailAsks({
          shouldContinue: context.shouldContinue,
        });
        // Patrick's welcome before A: a new sign-up hears from him first.
        const welcome = await sendCmoWelcomeEmails({
          shouldContinue: context.shouldContinue,
        });
        // A next: it reads sign-ups oldest first from the start each run,
        // while the hirer pass resumes where a cut run stopped, so the
        // deadline cuts the pass that can bear it.
        const signUpRecovery = await sendCmoSignupRecoveryEmails({
          shouldContinue: context.shouldContinue,
        });
        const recovery = await sendCusoRecoveryEmails({
          shouldContinue: context.shouldContinue,
        });
        context.log.set({ asks, welcome, recovery, signUpRecovery });
      },
      { errorDetail: "safe-fields" },
    );
  });
}
