import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import {
  cmoProjectParamsSchema,
  cmoVideoSettingsResponseSchema,
  cmoVideoSettingsUpdateSchema,
} from "@/schemas/cmo.schema";
import { setCmoVideoSettings } from "@/services/cmo-presenter.service";

const route = createRoute({
  method: "put",
  path: "/projects/{projectId}/video-settings",
  operationId: "setCmoVideoSettingsForProject",
  tags: ["CMO"],
  description:
    "Updates owner preferences for Cuso's talking and short videos: background music, hook B-roll clips, default stock presenter, and default voice.",
  request: {
    params: cmoProjectParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: cmoVideoSettingsUpdateSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      cmoVideoSettingsResponseSchema,
      "Video settings saved",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso is not hired yet"),
    422: jsonErrorResponse("Invalid presenter or voice"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId } = c.req.valid("param");
    const settings = c.req.valid("json");
    const saved = await setCmoVideoSettings({
      userId,
      projectId,
      settings,
    }).catch(rethrow);
    return ok(c, cmoVideoSettingsResponseSchema.parse(saved));
  });
}
