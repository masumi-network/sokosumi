import type { Hono } from "hono";

import { NETWORKS } from "@/lib/network";
import { syncPendingTaskPaymentClaims } from "@/services/task-payment-claim.service";

import { handleSyncRequest } from "../handler.js";

const TASK_PAYMENT_CLAIMS_SYNC_LOCK_KEY = "task-payment-claims-sync";

export default function mount(app: Hono) {
  for (const network of NETWORKS) {
    const path =
      network === "mainnet"
        ? "/task-payment-claims"
        : "/preprod/task-payment-claims";
    app.get(path, async (c) => {
      return await handleSyncRequest(
        c,
        TASK_PAYMENT_CLAIMS_SYNC_LOCK_KEY,
        async (context) => {
          const { lease } = context;
          const generation = lease.generation;
          const result = await syncPendingTaskPaymentClaims(context.scope, {
            abortSignal: context.abortSignal,
            shouldContinue: context.shouldContinue,
            // Only Preprod's lease carries the generation its tick was
            // admitted at. Each claim write takes it, as an admitted claim's
            // write, with the tick's lease: a pause passes, a raise, an
            // unreadable control or a lost lease does not.
            ...(generation !== null && {
              fence: {
                generation,
                stamp: (tx) => lease.stamp(tx, { admittedClaim: true }),
              },
            }),
          });
          context.log.set({ result });
        },
        { errorDetail: "safe-fields", network },
      );
    });
  }
}
