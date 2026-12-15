import type { Hono } from "hono";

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
        // A first: it reads sign-ups oldest first from the start each run,
        // while the hirer pass resumes where a cut run stopped, so the
        // deadline cuts the pass that can bear it.
        const signUpRecovery = await sendCmoSignupRecoveryEmails({
          shouldContinue: context.shouldContinue,
        });
        const recovery = await sendCusoRecoveryEmails({
          shouldContinue: context.shouldContinue,
        });
        context.log.set({ asks, recovery, signUpRecovery });
      },
      { errorDetail: "safe-fields" },
    );
  });
}
