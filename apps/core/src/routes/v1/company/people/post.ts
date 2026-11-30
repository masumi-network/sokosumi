import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  companyPersonSchema,
  createCompanyPersonRequestSchema,
} from "@/schemas/company.schema";
import { createCompanyPerson } from "@/services/company.service";
import { companyActor } from "../context";

const route = createRoute({
  method: "post",
  path: "/people",
  tags: ["Company"],
  description:
    "Add a person to the team: name, role, start date, employment type, location, their Sokosumi account (`userId`, an organization member), manager and holiday allowance. Owner and admins.",
  request: {
    body: {
      required: true,
      content: {
        "application/json": { schema: createCompanyPersonRequestSchema },
      },
    },
  },
  responses: {
    201: jsonSuccessResponse(companyPersonSchema, "Person"),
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
    const person = await createCompanyPerson(actor, c.req.valid("json"));
    return created(c, companyPersonSchema.parse(person));
  });
}
