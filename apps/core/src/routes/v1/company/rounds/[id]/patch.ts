import { createRoute, z } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  companyRoundSchema,
  updateCompanyRoundRequestSchema,
} from "@/schemas/company.schema";
import { updateCompanyRound } from "@/services/company.service";
import { companyActor } from "../../context";

const route = createRoute({
  method: "patch",
  path: "/rounds/{id}",
  tags: ["Company"],
  description: "Change a round's fields. Owner and admins.",
  request: {
    params: z.object({ id: z.uuid() }),
    body: {
      required: true,
      content: {
        "application/json": { schema: updateCompanyRoundRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(companyRoundSchema, "Round"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const actor = await companyActor(c);
    const round = await updateCompanyRound(
      actor,
      c.req.valid("param").id,
      c.req.valid("json"),
    );
    return ok(c, companyRoundSchema.parse(round));
  });
}
