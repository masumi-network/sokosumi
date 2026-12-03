import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { type OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import { connectionsSchema } from "@/schemas/connection.schema";
import { listConnections } from "@/services/connections.service";

const listConnectionsRoute = createRoute({
  method: "get",
  path: "/",
  operationId: "listConnections",
  tags: ["Connections"],
  responses: {
    200: jsonSuccessResponse(
      connectionsSchema,
      "Everything the caller can connect, with status and where each is used",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(listConnectionsRoute, async (c) => {
    const auth = requireUserAuthContext(c.var.authContext);
    const workspace = requireWorkspaceContext(c.var.workspaceContext);
    return ok(
      c,
      connectionsSchema.parse(
        await listConnections(auth.userId, workspace.workspaceId),
      ),
    );
  });
}
