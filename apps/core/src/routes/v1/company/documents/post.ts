import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  companyDocumentSchema,
  createCompanyDocumentRequestSchema,
} from "@/schemas/company.schema";
import { createCompanyDocument } from "@/services/company.service";
import { companyActor } from "../context";

const route = createRoute({
  method: "post",
  path: "/documents",
  tags: ["Company"],
  description:
    "Add a document of the raise: a file in Files (`fileId`) or a link (`url`), with a kind. `dataRoomId` shares a file: a copy goes into that room's Documents folder. Owner and admins.",
  request: {
    body: {
      required: true,
      content: {
        "application/json": { schema: createCompanyDocumentRequestSchema },
      },
    },
  },
  responses: {
    201: jsonSuccessResponse(companyDocumentSchema, "Document"),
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
    const document = await createCompanyDocument(actor, c.req.valid("json"));
    return created(c, companyDocumentSchema.parse(document));
  });
}
