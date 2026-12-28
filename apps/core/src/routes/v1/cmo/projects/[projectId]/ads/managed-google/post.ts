import { createRoute } from "@hono/zod-openapi";
import { jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireFirstPartyUserAuthContext } from "@/middleware/auth";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";
import {
  managedGoogleAction,
  managedGoogleState,
  manageGoogle,
} from "@/services/cmo-managed-google.service";
import { errors, rethrowAds } from "../helpers";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/ads/managed-google",
  operationId: "manageCmoGoogleAds",
  tags: ["CMO"],
  description:
    "Manage a project's Google advertiser checks, USD spending limit, link tags and prepaid ad balance.",
  request: {
    params: cmoProjectParamsSchema,
    body: {
      required: true,
      content: { "application/json": { schema: managedGoogleAction } },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      managedGoogleState,
      "Google Ads setup for this project",
    ),
    ...errors,
  },
});
export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireFirstPartyUserAuthContext(c.var.authContext);
    const { projectId } = c.req.valid("param");
    try {
      return ok(
        c,
        await manageGoogle({ userId, projectId }, c.req.valid("json")),
      );
    } catch (error) {
      rethrowAds(error);
    }
  });
}
