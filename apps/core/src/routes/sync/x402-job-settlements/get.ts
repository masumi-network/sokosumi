import type { Hono } from "hono";

import { logCoreWarning } from "@/lib/evlog";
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
        // The monitor turns red only when nothing was refunded, so warn on
        // every incomplete pass: a capped backlog must not hide behind one
        // refund per run.
        if (incomplete) {
          logCoreWarning(context.log, {
            message:
              "An x402 Job settlement pass did not reach the oldest open Job",
            why: `Stopped on ${result.stopped} after ${result.pages} pages with ${result.open} open Jobs`,
            fix: "node_error: check the payment node. page_cap: the Failed list is longer than one pass reads; older Jobs wait and age out after 7 days.",
          });
        }
        context.reportWork({
          done: result.refunded,
          failed: result.failed + (incomplete ? 1 : 0),
        });
      },
      { network: "mainnet", errorDetail: "safe-fields" },
    );
  });
}
