import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";

import { getEnv } from "@/config/env";
import { badRequest } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { defaultValidationHook } from "@/lib/hono";
import { setCmoRecoveryEmailsByToken } from "@/services/cuso-email-asks.service";

/**
 * A recovery email's way out (docs/features/cmo-recovery-emails.md): the
 * `List-Unsubscribe` one-click POST, the CMO unsubscribe page, and its undo.
 * The signed token names the person; no session is needed.
 */
const query = z.object({ token: z.string().min(1).max(512) });
const choice = z
  .object({ enabled: z.boolean() })
  .openapi("CmoRecoveryEmailsChoice");

function setRoute(path: "/unsubscribe" | "/resubscribe") {
  const on = path === "/resubscribe";
  return createRoute({
    method: "post",
    path,
    operationId: on
      ? "resubscribeCmoRecoveryEmails"
      : "unsubscribeCmoRecoveryEmails",
    tags: ["CMO"],
    security: [],
    description: on
      ? "Turns the token's person's CMO recovery emails back on: the unsubscribe page's undo."
      : "Turns the token's person's CMO recovery emails off. Accepts RFC 8058 one-click POSTs without authentication, and is idempotent.",
    request: { query },
    responses: {
      200: jsonSuccessResponse(choice, "The person's recovery emails"),
      400: jsonErrorResponse("Invalid token"),
      422: jsonErrorResponse("No token"),
    },
  });
}

const getRoute = createRoute({
  method: "get",
  path: "/unsubscribe",
  tags: ["CMO"],
  security: [],
  description:
    "Sends a mail client that opens the List-Unsubscribe link to CMO's unsubscribe page. GET never changes anything.",
  request: { query },
  responses: {
    303: { description: "To CMO's unsubscribe page" },
    422: jsonErrorResponse("No token"),
  },
});

const app = new OpenAPIHono({ defaultHook: defaultValidationHook });

for (const path of ["/unsubscribe", "/resubscribe"] as const) {
  app.openapi(setRoute(path), async (c) => {
    const { token } = c.req.valid("query");
    const saved = await setCmoRecoveryEmailsByToken(
      token,
      path === "/resubscribe",
    );
    if (!saved) throw badRequest("Invalid unsubscribe token");
    c.header("Cache-Control", "no-store");
    return ok(c, saved);
  });
}

app.openapi(getRoute, (c) => {
  const { token } = c.req.valid("query");
  const page = new URL("/unsubscribe", getEnv().CMO_APP_BASE_URL);
  page.searchParams.set("token", token);
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  return c.redirect(page.toString(), 303);
});

export default app;
