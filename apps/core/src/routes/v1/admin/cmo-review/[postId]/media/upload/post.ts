import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  adminCmoReviewMediaUploadRequestSchema,
  adminCmoReviewMediaUploadResponseSchema,
  adminCmoReviewPostParamsSchema,
} from "@/schemas/admin-cmo-review.schema";
import { createAdminCmoReviewMediaUpload } from "@/services/cmo-admin-review-media.service";

const route = createRoute({
  method: "post",
  path: "/{postId}/media/upload",
  operationId: "createAdminCmoReviewMediaUpload",
  description: [
    "Mint a direct Blob upload for a replacement image or video into the post's Project Drive folder Content Studio (admin only).",
    "The file type and size are checked against the post's network and format first.",
    "PUT the bytes to `upload.uploadUrl` with `upload.headers`, then call `POST /{postId}/media` with `pathname`.",
    "`upload` is null when a file of that name is already in the folder: use its `pathname` as it is.",
  ].join("\n"),
  tags: ["Admin"],
  request: {
    params: adminCmoReviewPostParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: adminCmoReviewMediaUploadRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      adminCmoReviewMediaUploadResponseSchema,
      "Upload session",
    ),
    400: jsonErrorResponse("Bad Request - the network does not take this file"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found - social post not found"),
    409: jsonErrorResponse(
      "Conflict - the post takes no new media, or its format takes another kind",
    ),
    413: jsonErrorResponse("Payload Too Large"),
    422: jsonErrorResponse("Unprocessable Entity - validation failed"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const data = await createAdminCmoReviewMediaUpload({
      postId: c.req.valid("param").postId,
      ...c.req.valid("json"),
    });
    return ok(c, adminCmoReviewMediaUploadResponseSchema.parse(data));
  });
}
