import type { Hono } from "hono";

import { syncX402JobSettlements } from "@/services/x402-job-settlement.service";

import { handleSyncRequest } from "../handler.js";

const X402_JOB_SETTLEMENTS_SYNC_LOCK_KEY = "x402-job-settlements-sync";

/** Mainnet only: x402 payments exist there only. */
export default function mount(app: Hono) {
  app.get("/x402-job-settlements", async (c) => {
    return await handleSyncRequest(
      c,
      X402_JOB_SETTLEMENTS_SYNC_LOCK_KEY,
      async (context) => {
        const result = await syncX402JobSettlements({
          scope: context.scope,
          shouldContinue: context.shouldContinue,
        });
        context.log.set({ result });
        // A pass that could not reach the oldest open Job counts as failed
        // work, so a node outage or a backlog shows on the run monitor.
        const incomplete =
          result.stopped === "node_error" || result.stopped === "page_cap";
        context.reportWork({
          done: result.refunded,
          failed: result.failed + (incomplete ? 1 : 0),
        });
      },
      { network: "mainnet", errorDetail: "safe-fields" },
    );
  });
}
