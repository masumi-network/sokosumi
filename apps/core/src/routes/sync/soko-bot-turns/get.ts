import type { Hono } from "hono";
import { networkUsesSharedSchema } from "@/lib/db/network-scope";
import { isPreprodOn, networkKey } from "@/lib/network";
import { syncSokoBotDeliveries } from "@/services/soko-bot-delivery.service";
import { syncSokoBotEffects } from "@/services/soko-bot-effect-outbox.service";
import { startPreprodForeignDecisionSync } from "@/services/soko-bot-foreign-decision-sync.service";

import { sokoBotTurnsSyncService } from "@/services/soko-bot-turns-sync.service";

import { handleSyncRequest } from "../handler.js";

const SOKO_BOT_TURNS_SYNC_LOCK_KEY = "soko-bot-turns-sync";

export default function mount(app: Hono) {
  app.get("/soko-bot-turns", async (c) => {
    return await handleSyncRequest(
      c,
      SOKO_BOT_TURNS_SYNC_LOCK_KEY,
      async (context) => {
        const [result, deliveriesPublished, effectsPublished] =
          await Promise.all([
            sokoBotTurnsSyncService.syncActiveTurns({
              abortSignal: context.abortSignal,
              shouldContinue: context.shouldContinue,
            }),
            syncSokoBotDeliveries(context),
            syncSokoBotEffects(context),
          ]);
        context.log.set({
          result: { ...result, deliveriesPublished, effectsPublished },
        });
        if (isPreprodOn() && !networkUsesSharedSchema()) {
          startPreprodForeignDecisionSync();
        }
      },
      {
        errorDetail: "safe-fields",
        // Preprod's turns have their own step and lock: Mainnet's step and
        // its lock do not wait for them.
        next: {
          lockKey: networkKey("preprod", SOKO_BOT_TURNS_SYNC_LOCK_KEY),
          enabled: isPreprodOn,
          operation: async (context) => {
            context.log.set({
              result: await sokoBotTurnsSyncService.syncPreprodTurns({
                abortSignal: context.abortSignal,
                shouldContinue: context.shouldContinue,
              }),
            });
          },
        },
      },
    );
  });
}
