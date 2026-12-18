import { OpenAPIHono } from "@hono/zod-openapi";

import { defaultValidationHook } from "@/lib/hono";

import composioRouter from "./composio.js";
import omiRouter from "./omi.js";
import polarRouter from "./polar.js";
import inboundRouter from "./resend/inbound.js";
import newsletterRouter from "./resend/newsletter.js";
import uploadedRouter from "./tasks/files/uploaded.js";

/**
 * Inbound webhooks (signature-verified, no user/coworker session auth).
 */
const app = new OpenAPIHono({
  defaultHook: defaultValidationHook,
});

app.route("/tasks/files", uploadedRouter);
app.route("/resend", newsletterRouter);
app.route("/resend", inboundRouter);
app.route("/", composioRouter);
app.route("/", omiRouter);
app.route("/", polarRouter);

export default app;
