import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { sharedCmoSeoChangesSchema } from "@/schemas/cmo-seo-builder.schema";
import { readSharedCmoSeoChanges } from "@/services/cmo-seo-builder.service";

const paramsSchema = z.object({
  token: z
    .string()
    .min(1)
    .max(512)
    .openapi({
      param: { name: "token", in: "path" },
      example: "eyJwIjoiLi4uIn0.signature",
    }),
});

const route = createRoute({
  method: "get",
  path: "/cmo-seo-changes/{token}",
  operationId: "getSharedCmoSeoChanges",
  description:
    "Resolves the approved SEO changes a CMO.XYZ owner shared with who builds their site, by signed token.",
  tags: ["Share"],
  security: [],
  request: { params: paramsSchema },
  responses: {
    200: jsonSuccessResponse(
      sharedCmoSeoChangesSchema,
      "Approved SEO changes for the site builder",
    ),
    404: jsonErrorResponse("Shared changes not found"),
  },
});

export default function mount(app: OpenAPIHono) {
  app.openapi(route, async (c) => {
    const { token } = c.req.valid("param");
    const shared = await readSharedCmoSeoChanges(token);
    if (!shared) {
      throw notFound("Shared changes not found");
    }
    return ok(c, sharedCmoSeoChangesSchema.parse(shared));
  });
}
