import { Hono } from "hono";

import { serviceUnavailable } from "@/helpers/error";
import { readPreprodControl } from "@/helpers/preprod-control";
import { ok } from "@/helpers/response";
import { createNetworkScope } from "@/lib/db/network-scope";
import { recordCoreWarning } from "@/lib/evlog";
import { isPreprodOn } from "@/lib/network";
import { safeErrorCode } from "@/lib/safe-error-fields";

const app = new Hono();

// Liveness only: no auth and no database call, so a probe tells "the process
// answers" apart from "Postgres is slow". Maintenance mode still answers 503.
app.get("/", (c) => ok(c, { status: "ok" as const }));

app.get("/ready", async (c) => {
  let probe = "shared";
  try {
    const mainnet = createNetworkScope("mainnet");
    await mainnet.sharedDb.syncMetadata.findFirst({ select: { key: true } });
    probe = "mainnet";
    await mainnet.networkDb.creditCost.findFirst({ select: { id: true } });

    let preprod:
      | { enabled: false }
      | { enabled: true; state: "open" | "paused" } = { enabled: false };
    if (isPreprodOn()) {
      probe = "preprod";
      await createNetworkScope("preprod").networkDb.creditCost.findFirst({
        select: { id: true },
      });
      probe = "preprod_control";
      const control = await readPreprodControl(mainnet.sharedDb, {
        warnOperation: "readiness_preprod_control",
      });
      if (control.state === "unavailable") {
        throw serviceUnavailable("Service is not ready");
      }
      preprod = { enabled: true, state: control.state };
    }
    return ok(c, {
      status: "ready" as const,
      checks: {
        shared: "ok" as const,
        mainnet: "ok" as const,
        preprod: preprod.enabled ? ("ok" as const) : ("off" as const),
      },
      preprod,
    });
  } catch (error) {
    const code = safeErrorCode(error);
    recordCoreWarning(
      { operation: "health_readiness_failed" },
      { message: "Service is not ready" },
      { probe, ...(code ? { code } : {}) },
    );
    throw serviceUnavailable("Service is not ready", {
      kind: "service_not_ready",
      reportToSentry: false,
    });
  }
});

export default app;
