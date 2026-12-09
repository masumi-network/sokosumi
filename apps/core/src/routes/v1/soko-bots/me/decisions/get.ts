import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import { sokoBotWaitingDecisionsSchema } from "@/schemas/soko-bot-pending-decision.schema";
import { listWaitingSokoBotDecisions } from "@/services/soko-bot-waiting-decisions.service";

const listWaitingDecisionsRoute = createRoute({
  method: "get",
  path: "/me/decisions",
  operationId: "listMySokoBotDecisions",
  tags: ["Soko Bots"],
  description:
    "Soko Bot decisions waiting on you in this workspace: your own bot's, and the ones you asked a shared bot for. Newest first, up to 20.",
  responses: {
    200: jsonSuccessResponse(
      sokoBotWaitingDecisionsSchema,
      "Soko Bot decisions waiting on you",
    ),
    401: jsonErrorResponse("Unauthorized"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(listWaitingDecisionsRoute, async (c) => {
    const auth = requireUserAuthContext(c.var.authContext);
    const workspace = requireWorkspaceContext(c.var.workspaceContext);
    const waiting = await listWaitingSokoBotDecisions(
      auth.userId,
      workspace.workspaceId,
    );
    return ok(c, sokoBotWaitingDecisionsSchema.parse(waiting));
  });
}
