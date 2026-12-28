import { createRoute } from "@hono/zod-openapi";

import { afterResponse } from "@/helpers/after-response";
import { jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { finishPullTurn } from "@/services/coworker-chat-runtime.service";

import {
  finishRequestSchema,
  finishResponseSchema,
  requireChatRuntimeKey,
  runtimeErrorResponses,
  turnInactiveResponse,
  turnParamsSchema,
} from "../../../schema";

const route = createRoute({
  method: "post",
  path: "/me/chat-runtime/turns/{mentionId}/finish",
  description:
    "Post the turn's final answer as the Coworker's reply, or end it with an error. The same answer sent again is acknowledged without a second reply; any other late write gets 409 `chat_runtime_turn_inactive`.",
  tags: ["Coworkers"],
  request: {
    params: turnParamsSchema,
    body: {
      content: { "application/json": { schema: finishRequestSchema } },
    },
  },
  responses: {
    200: jsonSuccessResponse(finishResponseSchema, "Turn finished"),
    ...runtimeErrorResponses,
    409: turnInactiveResponse,
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const key = requireChatRuntimeKey(c);
    const { mentionId } = c.req.valid("param");
    const { fence, runnerId, text, error } = c.req.valid("json");
    const { replyId, effects } = await finishPullTurn(
      key,
      mentionId,
      { fence, runnerId },
      text !== undefined ? { text } : { error: error ?? "" },
    );
    afterResponse(effects.run);
    return ok(c, finishResponseSchema.parse({ replyId }));
  });
}
