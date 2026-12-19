import { createRoute } from "@hono/zod-openapi";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { ME_SOKO_BOT, memberSokoBot } from "@/helpers/soko-bot-resolver";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import {
  actionIdParams,
  resolvedSokoBotUncertainActionSchema,
  resolveSokoBotUncertainActionRequestSchema,
} from "@/schemas/soko-bot-uncertain-action.schema";
import { resolveUncertainSokoBotAction } from "@/services/soko-bot-uncertain-action.service";

const resolveRoute = createRoute({
  method: "post",
  path: "/me/uncertain-actions/{actionId}",
  operationId: "resolveMySokoBotUncertainAction",
  tags: ["Soko Bots"],
  description:
    "Say whether an MCP write your Soko Bot sent ran on the server. RAN keeps it done, so the bot does not send it again; DID_NOT_RUN lets the bot send it again.",
  request: {
    params: actionIdParams,
    body: {
      content: {
        "application/json": {
          schema: resolveSokoBotUncertainActionRequestSchema,
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      resolvedSokoBotUncertainActionSchema,
      "The settled action",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Settled concurrently; read the list again"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(resolveRoute, async (c) => {
    const auth = requireUserAuthContext(c.var.authContext);
    const bot = await memberSokoBot(
      auth.userId,
      requireWorkspaceContext(c.var.workspaceContext).workspaceId,
      ME_SOKO_BOT,
    );
    if (!bot) throw notFound("Soko Bot not found");
    const resolved = await resolveUncertainSokoBotAction(
      bot.id,
      c.req.valid("param").actionId,
      c.req.valid("json").outcome,
    );
    if (!resolved) throw notFound("No open uncertain action with that id");
    return ok(c, resolvedSokoBotUncertainActionSchema.parse(resolved));
  });
}
