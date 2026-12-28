import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { adminSokoBotUploadRequestSchema } from "@/schemas/admin-soko-bot-post.schema";
import { driveFileUploadSessionSchema } from "@/schemas/drive-file.schema";
import { createAdminSokoBotUpload } from "@/services/soko-bot-admin-post.service";
import { botParams } from "../../helpers.js";

const route = createRoute({
  method: "post",
  path: "/{sokoBotId}/files",
  operationId: "createAdminSokoBotFileUpload",
  description: [
    "Mint a direct Blob upload into the Soko Bot's Drive folder Content Studio, where its Studio files live.",
    "PUT the bytes to `uploadUrl` with `headers`, then call `/files/finalize` with `pathname` for the file id.",
    "409 when a file with that name is already there.",
  ].join("\n"),
  tags: ["Admin"],
  request: {
    params: botParams,
    body: {
      required: true,
      content: {
        "application/json": { schema: adminSokoBotUploadRequestSchema },
      },
    },
  },
  responses: {
    201: jsonSuccessResponse(driveFileUploadSessionSchema, "Upload session"),
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Conflict"),
    413: jsonErrorResponse("Payload Too Large"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const session = await createAdminSokoBotUpload({
      sokoBotId: c.req.valid("param").sokoBotId,
      ...c.req.valid("json"),
    });
    return created(c, driveFileUploadSessionSchema.parse(session));
  });
}
