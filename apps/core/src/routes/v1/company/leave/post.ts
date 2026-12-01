import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  companyLeaveSchema,
  createCompanyLeaveRequestSchema,
} from "@/schemas/company.schema";
import { createCompanyLeave } from "@/services/company.service";
import { companyActor } from "../context";

const route = createRoute({
  method: "post",
  path: "/leave",
  tags: ["Company"],
  description:
    "Record days away for a person (`personId`, or `userId` for a member without a row yet): `from` and `to` inclusive, `kind` HOLIDAY, SICK or OTHER. No approval. A member records their own; owner and admins anyone's. Shows in the Calendar as all-day entries.",
  request: {
    body: {
      required: true,
      content: {
        "application/json": { schema: createCompanyLeaveRequestSchema },
      },
    },
  },
  responses: {
    201: jsonSuccessResponse(companyLeaveSchema, "Leave"),
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const actor = await companyActor(c);
    const leave = await createCompanyLeave(actor, c.req.valid("json"));
    return created(c, companyLeaveSchema.parse(leave));
  });
}
