import "dotenv/config";

import { OpenAPIHono } from "@hono/zod-openapi";
import type { RequestIdVariables } from "hono/request-id";
import { requestId } from "hono/request-id";

import { getEnv } from "@/config/env";
import { errorHandler } from "@/helpers/error-handler";
import { bindCoreRequestContext, coreEvlogMiddleware } from "@/lib/evlog";
import { betterAuthEvlogMiddleware } from "@/lib/evlog-better-auth";
import { logMasumiPaymentRuntime } from "@/lib/masumi-payment-runtime";
import {
  previewTimingProbeEnabled,
  startMiddlewareTimingProbe,
} from "@/lib/middleware-timing-probe";
import { initSentry } from "@/lib/sentry";
import { maintenanceMiddleware } from "@/middleware/maintenance";
import { sentryMiddleware } from "@/middleware/sentry";

getEnv();
await initSentry();
logMasumiPaymentRuntime();

export function createCoreApp() {
  const app = new OpenAPIHono<{ Variables: RequestIdVariables }>();
  app.use(requestId());
  // Directly after requestId, which it reads, and before every other
  // middleware: sentryMiddleware forks the isolation scope and redacts the raw
  // request the sdk put on it. Anything registered above it captures against
  // the unredacted parent scope.
  app.use(sentryMiddleware());
  app.use(coreEvlogMiddleware());
  app.use(bindCoreRequestContext());
  if (previewTimingProbeEnabled) {
    app.use(startMiddlewareTimingProbe(getEnv().DATABASE_URL));
  }
  app.use(betterAuthEvlogMiddleware());
  app.use(maintenanceMiddleware());
  app.onError(errorHandler);
  return app;
}
