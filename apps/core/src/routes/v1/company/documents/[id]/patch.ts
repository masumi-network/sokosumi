import { createRoute, z } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  companyDocumentSchema,
  updateCompanyDocumentRequestSchema,
} from "@/schemas/company.schema";
import { updateCompanyDocument } from "@/services/company.service";
import { companyActor } from "../../context";

const route = createRoute({
  method: "patch",
  path: "/documents/{id}",
  tags: ["Company"],
  description:
    "Change a document. Setting `dataRoomId` copies the file into that room's Documents folder; null takes the copy out again. Owner and admins.",
  request: {
    params: z.object({ id: z.uuid() }),
    body: {
      required: true,
      content: {
        "application/json": { schema: updateCompanyDocumentRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(companyDocumentSchema, "Document"),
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
    const document = await updateCompanyDocument(
      actor,
      c.req.valid("param").id,
      c.req.valid("json"),
    );
    return ok(c, companyDocumentSchema.parse(document));
  });
}
