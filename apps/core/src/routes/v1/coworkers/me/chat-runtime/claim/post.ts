import { createRoute } from "@hono/zod-openapi";

import { jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { claimPullTurn } from "@/services/coworker-chat-runtime.service";

import {
  claimRequestSchema,
  claimResponseSchema,
  requireChatRuntimeKey,
  runtimeErrorResponses,
} from "../schema";

const route = createRoute({
  method: "post",
  path: "/me/chat-runtime/claim",
  description:
    "Claim the oldest waiting @mention of the key's Room for this runner, or none. Each poll also marks the runtime online. One live claim per Coworker.",
  tags: ["Coworkers"],
  request: {
    body: { content: { "application/json": { schema: claimRequestSchema } } },
  },
  responses: {
    200: jsonSuccessResponse(claimResponseSchema, "Claimed turn or none"),
    ...runtimeErrorResponses,
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const key = requireChatRuntimeKey(c);
    const { runnerId } = c.req.valid("json");
    const turn = await claimPullTurn(key, runnerId);
    return ok(c, claimResponseSchema.parse({ turn }));
  });
}
