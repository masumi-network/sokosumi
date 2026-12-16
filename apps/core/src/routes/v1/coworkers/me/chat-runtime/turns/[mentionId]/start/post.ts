import { createRoute } from "@hono/zod-openapi";

import { jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { startPullTurn } from "@/services/coworker-chat-runtime.service";

import {
  requireChatRuntimeKey,
  runtimeErrorResponses,
  startResponseSchema,
  turnClaimSchema,
  turnInactiveResponse,
  turnParamsSchema,
} from "../../../schema";

const route = createRoute({
  method: "post",
  path: "/me/chat-runtime/turns/{mentionId}/start",
  description:
    "The one grant to send the prompt to the local agent. Marks the turn started and returns the prompt. Any repeat, including a retry after a lost answer, gets 409 `chat_runtime_turn_inactive`: a turn never starts twice.",
  tags: ["Coworkers"],
  request: {
    params: turnParamsSchema,
    body: { content: { "application/json": { schema: turnClaimSchema } } },
  },
  responses: {
    200: jsonSuccessResponse(startResponseSchema, "Start granted"),
    ...runtimeErrorResponses,
    409: turnInactiveResponse,
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const key = requireChatRuntimeKey(c);
    const { mentionId } = c.req.valid("param");
    const started = await startPullTurn(key, mentionId, c.req.valid("json"));
    return ok(c, startResponseSchema.parse(started));
  });
}
