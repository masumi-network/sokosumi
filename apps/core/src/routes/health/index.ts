import { Hono } from "hono";
import pTimeout from "p-timeout";

import { serviceUnavailable } from "@/helpers/error";
import { readPreprodControl } from "@/helpers/preprod-control";
import { ok } from "@/helpers/response";
import { createNetworkScope } from "@/lib/db/network-scope";
import { recordCoreWarning } from "@/lib/evlog";
import { isPreprodOn } from "@/lib/network";
import { safeErrorCode } from "@/lib/safe-error-fields";

const READINESS_TIMEOUT_MS = 2_000;
const MAX_IN_FLIGHT_PROBES = 2;
let inFlightProbes = 0;

const app = new Hono();

// Liveness only: no auth and no database call, so a probe tells "the process
// answers" apart from "Postgres is slow". Maintenance mode still answers 503.
app.get("/", (c) => ok(c, { status: "ok" as const }));

app.get("/ready", async (c) => {
  if (inFlightProbes >= MAX_IN_FLIGHT_PROBES) {
    recordCoreWarning(
      { operation: "health_readiness_failed" },
      { message: "Service is not ready" },
      { probe: "in_flight" },
    );
    throw serviceUnavailable("Service is not ready", {
      kind: "service_not_ready",
      reportToSentry: false,
    });
  }
  inFlightProbes += 1;
  let probe = "shared";
  let expired = false;
  const runProbes = (async () => {
    const mainnet = createNetworkScope("mainnet");
    await mainnet.sharedDb.syncMetadata.findFirst({ select: { key: true } });
    if (expired) return null;
    probe = "mainnet";
    await mainnet.networkDb.creditCost.findFirst({ select: { id: true } });

    if (expired) return null;
    const preprodOn = isPreprodOn();
    if (preprodOn) {
      probe = "preprod";
      await createNetworkScope("preprod").networkDb.creditCost.findFirst({
        select: { id: true },
      });
      if (expired) return null;
      probe = "preprod_control";
      const control = await readPreprodControl(mainnet.sharedDb, {
        warnOperation: "readiness_preprod_control",
      });
      if (expired) return null;
      if (control.state === "unavailable") {
        throw serviceUnavailable("Service is not ready");
      }
    }
    return {
      status: "ready" as const,
      checks: {
        shared: "ok" as const,
        mainnet: "ok" as const,
        preprod: preprodOn ? ("ok" as const) : ("off" as const),
      },
    };
  })().finally(() => {
    inFlightProbes -= 1;
  });
  try {
    return ok(
      c,
      await pTimeout(runProbes, {
        milliseconds: READINESS_TIMEOUT_MS,
        message: Object.assign(
          new Error("Readiness read did not answer within 2000 ms"),
          {
            code: "ETIMEDOUT",
          },
        ),
      }),
    );
  } catch (error) {
    expired = true;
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
