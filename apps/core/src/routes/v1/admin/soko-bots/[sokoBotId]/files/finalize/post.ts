import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  adminSokoBotUploadFinalizeRequestSchema,
  adminSokoBotUploadFinalizeSchema,
} from "@/schemas/admin-soko-bot-post.schema";
import { finalizeAdminSokoBotUpload } from "@/services/soko-bot-admin-post.service";
import { botParams } from "../../../helpers.js";

const route = createRoute({
  method: "post",
  path: "/{sokoBotId}/files/finalize",
  operationId: "finalizeAdminSokoBotFileUpload",
  description:
    "Confirm an upload minted by `/files` landed: activates the Drive file and returns its id for a message's `fileId`.",
  tags: ["Admin"],
  request: {
    params: botParams,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: adminSokoBotUploadFinalizeRequestSchema,
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      adminSokoBotUploadFinalizeSchema,
      "Upload finalized",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const result = await finalizeAdminSokoBotUpload({
      sokoBotId: c.req.valid("param").sokoBotId,
      pathname: c.req.valid("json").pathname,
    });
    return ok(c, adminSokoBotUploadFinalizeSchema.parse(result));
  });
}
