import { createRoute, z } from "@hono/zod-openapi";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { ME_SOKO_BOT, memberSokoBot } from "@/helpers/soko-bot-resolver";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import {
  sokoBotUncertainActionSchema,
  uncertainActionsQuery,
} from "@/schemas/soko-bot-uncertain-action.schema";
import { listUncertainSokoBotActions } from "@/services/soko-bot-uncertain-action.service";

const listRoute = createRoute({
  method: "get",
  path: "/me/uncertain-actions",
  operationId: "listMySokoBotUncertainActions",
  tags: ["Soko Bots"],
  request: { query: uncertainActionsQuery },
  responses: {
    200: jsonSuccessResponse(
      z.array(sokoBotUncertainActionSchema),
      "MCP writes your Soko Bot sent that the server never confirmed and that are no longer in flight, newest first",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(listRoute, async (c) => {
    const auth = requireUserAuthContext(c.var.authContext);
    const bot = await memberSokoBot(
      auth.userId,
      requireWorkspaceContext(c.var.workspaceContext).workspaceId,
      ME_SOKO_BOT,
    );
    if (!bot) throw notFound("Soko Bot not found");
    return ok(
      c,
      z
        .array(sokoBotUncertainActionSchema)
        .parse(
          await listUncertainSokoBotActions(
            bot.id,
            c.req.valid("query").turnId,
          ),
        ),
    );
  });
}
