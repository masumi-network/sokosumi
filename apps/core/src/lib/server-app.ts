import "dotenv/config";

import { OpenAPIHono } from "@hono/zod-openapi";
import type { RequestIdVariables } from "hono/request-id";
import { requestId } from "hono/request-id";

import { getEnv } from "@/config/env";
import { errorHandler } from "@/helpers/error-handler";
import { bindCoreRequestContext, coreEvlogMiddleware } from "@/lib/evlog";
import { betterAuthEvlogMiddleware } from "@/lib/evlog-better-auth";
import { logMasumiPaymentRuntime } from "@/lib/masumi-payment-runtime";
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
  // Keep the 503 inside request logging and redaction, but outside Better
  // Auth logging: its finally block can read, refresh or delete a session.
  app.use(maintenanceMiddleware());
  app.use(betterAuthEvlogMiddleware());
  app.onError(errorHandler);
  return app;
}
