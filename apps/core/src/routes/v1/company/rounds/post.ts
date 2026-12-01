import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  companyRoundSchema,
  createCompanyRoundRequestSchema,
} from "@/schemas/company.schema";
import { createCompanyRound } from "@/services/company.service";
import { companyActor } from "../context";

const route = createRoute({
  method: "post",
  path: "/rounds",
  tags: ["Company"],
  description:
    "Add a financing round: name, target, pre-money, instrument, status and close date. What investors committed comes from the Fundraising board, not from here. Owner and admins.",
  request: {
    body: {
      required: true,
      content: {
        "application/json": { schema: createCompanyRoundRequestSchema },
      },
    },
  },
  responses: {
    201: jsonSuccessResponse(companyRoundSchema, "Round"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const actor = await companyActor(c);
    const round = await createCompanyRound(actor, c.req.valid("json"));
    return created(c, companyRoundSchema.parse(round));
  });
}
