import { createRoute } from "@hono/zod-openapi";

import { jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { describeChatRuntime } from "@/services/coworker-chat-runtime.service";

import {
  requireChatRuntimeKey,
  runtimeErrorResponses,
  scopeResponseSchema,
} from "./schema";

const route = createRoute({
  method: "get",
  path: "/me/chat-runtime",
  description:
    "The Coworker, Room and Network a chat runtime key serves, once Core has checked that the Coworker may still answer there. `sokosumi runtime key-import` checks it before storing the key.",
  tags: ["Coworkers"],
  responses: {
    200: jsonSuccessResponse(scopeResponseSchema, "Chat runtime scope"),
    ...runtimeErrorResponses,
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const key = requireChatRuntimeKey(c);
    return ok(c, scopeResponseSchema.parse(await describeChatRuntime(key)));
  });
}
