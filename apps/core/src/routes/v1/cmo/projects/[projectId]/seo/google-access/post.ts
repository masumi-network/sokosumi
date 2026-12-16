import { createRoute, z } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";
import { cmoAuditAccessSchema } from "@/schemas/cmo-seo.schema";

const body = z.strictObject({ access: cmoAuditAccessSchema });
const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/seo/google-access",
  operationId: "setCmoGoogleAuditAccessForProject",
  tags: ["CMO"],
  description:
    "Allow or withdraw page-level Google reads for this Project's CMO audits. Only the member who connected the accounts can grant access.",
  request: {
    params: cmoProjectParamsSchema,
    body: { required: true, content: { "application/json": { schema: body } } },
  },
  responses: {
    200: jsonSuccessResponse(body, "Current approval"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso is not hired"),
    409: jsonErrorResponse(
      "The approved site or account could not be verified",
    ),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId } = c.req.valid("param");
    const { access } = c.req.valid("json");
    const { setCmoAuditAccess } = await import("@/services/cmo-audit-access");
    return ok(c, {
      access: await setCmoAuditAccess({ userId, projectId }, access).catch(
        rethrow,
      ),
    });
  });
}
