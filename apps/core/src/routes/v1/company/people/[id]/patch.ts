import { createRoute, z } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  companyPersonDetailSchema,
  updateCompanyPersonRequestSchema,
} from "@/schemas/company.schema";
import { updateCompanyPerson } from "@/services/company.service";
import { companyActor } from "../../context";

const route = createRoute({
  method: "patch",
  path: "/people/{id}",
  tags: ["Company"],
  description:
    "Change a person. Owner and admins change every field; a member changes the contact and personal details of their own row. `compensation` is the owner's alone.",
  request: {
    params: z.object({ id: z.uuid() }),
    body: {
      required: true,
      content: {
        "application/json": { schema: updateCompanyPersonRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(companyPersonDetailSchema, "Person"),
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
    const person = await updateCompanyPerson(
      actor,
      c.req.valid("param").id,
      c.req.valid("json"),
    );
    return ok(c, companyPersonDetailSchema.parse(person));
  });
}
