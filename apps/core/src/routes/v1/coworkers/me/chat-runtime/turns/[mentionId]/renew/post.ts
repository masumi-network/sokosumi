import { createRoute } from "@hono/zod-openapi";

import { jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { renewPullTurn } from "@/services/coworker-chat-runtime.service";

import {
  leaseSchema,
  requireChatRuntimeKey,
  runtimeErrorResponses,
  turnClaimSchema,
  turnInactiveResponse,
  turnParamsSchema,
} from "../../../schema";

const route = createRoute({
  method: "post",
  path: "/me/chat-runtime/turns/{mentionId}/renew",
  description:
    "Extend a live claim. 409 `chat_runtime_turn_inactive` when the turn ended, was taken over or ran out of time: the runtime stops it.",
  tags: ["Coworkers"],
  request: {
    params: turnParamsSchema,
    body: { content: { "application/json": { schema: turnClaimSchema } } },
  },
  responses: {
    200: jsonSuccessResponse(leaseSchema, "Renewed lease"),
    ...runtimeErrorResponses,
    409: turnInactiveResponse,
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const key = requireChatRuntimeKey(c);
    const { mentionId } = c.req.valid("param");
    const lease = await renewPullTurn(key, mentionId, c.req.valid("json"));
    return ok(c, leaseSchema.parse(lease));
  });
}
