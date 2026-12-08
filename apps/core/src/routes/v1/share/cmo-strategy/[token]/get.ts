import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { sharedCmoStrategySchema } from "@/schemas/cmo.schema";
import { readSharedCmoStrategy } from "@/services/cmo-strategy-share.service";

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
  path: "/cmo-strategy/{token}",
  operationId: "getSharedCmoStrategy",
  description:
    "Resolves a publicly shared CMO.XYZ marketing strategy by signed token.",
  tags: ["Share"],
  security: [],
  request: { params: paramsSchema },
  responses: {
    200: jsonSuccessResponse(
      sharedCmoStrategySchema,
      "Publicly shared CMO marketing strategy",
    ),
    404: jsonErrorResponse("Shared strategy not found"),
  },
});

export default function mount(app: OpenAPIHono) {
  app.openapi(route, async (c) => {
    const { token } = c.req.valid("param");
    const shared = await readSharedCmoStrategy(token);
    if (!shared) {
      throw notFound("Shared strategy not found");
    }
    return ok(c, sharedCmoStrategySchema.parse(shared));
  });
}
