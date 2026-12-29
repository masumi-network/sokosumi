import { createMiddleware } from "hono/factory";

import { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireInteractiveAdminAuthContext } from "@/middleware/auth";

import contractsRouter from "./contracts/index.js";

const requireEnterpriseAdmin = createMiddleware(async (c, next) => {
  requireInteractiveAdminAuthContext(c.var.authContext);
  await next();
});

const app = new OpenAPIHonoWithAuth({ mainnetOnly: true });

app.use("*", requireEnterpriseAdmin);
app.route("/contracts", contractsRouter);

export default app;
