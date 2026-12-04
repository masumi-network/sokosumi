import "dotenv/config";

import { getEnv } from "@/config/env";
import { notFound } from "@/helpers/error";
import { errorHandler } from "@/helpers/error-handler";
import { isCmoMcpHost, resolveCmoMcpHostHeader } from "@/lib/cmo-mcp/resource";
import { withPublicScheme } from "@/lib/request-scheme";
import { createCoreApp } from "@/lib/server-app";
import syncRouter from "@/routes/sync/index";

const app = createCoreApp();

app.use("*", (c, next) => {
  if (isCmoMcpHost(resolveCmoMcpHostHeader(c.req.raw.headers))) {
    throw notFound("Not Found", { kind: "route_not_found" });
  }
  return next();
});
app.route("/sync", syncRouter);
app.notFound((c) =>
  errorHandler(notFound("Not Found", { kind: "route_not_found" }), c),
);

export function fetchSync(request: Request, bindings?: unknown) {
  return app.fetch(withPublicScheme(request, getEnv().VERCEL_ENV), bindings);
}
