import { createRoute, z } from "@hono/zod-openapi";
import {
  drivePathOf,
  requireOrganizationDriveFileUploadAccess,
  requireUserDriveFileUploadAccess,
} from "@/helpers/drive-file-access";
import { badRequest, payloadTooLarge } from "@/helpers/error";
import { resolveFileRequestContext } from "@/helpers/file-workspace";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import { driveFileScopeSchema } from "@/schemas/drive-file.schema";
import {
  DOCUMENT_MAX_BYTES,
  saveFileText,
} from "@/services/file-content.service";

const paramsSchema = z.object({
  id: z
    .string()
    .uuid()
    .openapi({ param: { name: "id", in: "path" } }),
});

const querySchema = z.object({
  scope: driveFileScopeSchema,
  organizationId: z.string().optional(),
});

const savedSchema = z.object({
  entityTag: z.string(),
  contentRevision: z.number().int(),
  sizeBytes: z.number().int(),
});

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "put",
    path: "/{id}/content",
    description: [
      "Replace the text of a Markdown or plain-text file.",
      "Send the `ETag` of the content you read in `If-Match`; a file that changed since answers 409.",
      `Body is the raw text, at most ${DOCUMENT_MAX_BYTES} bytes. The file keeps its id, tags and shares.`,
    ].join("\n"),
    tags: ["Drive"],
    request: {
      params: paramsSchema,
      query: querySchema,
      body: {
        required: true,
        content: { "text/plain": { schema: z.string() } },
      },
    },
    responses: {
      200: jsonSuccessResponse(savedSchema, "Saved"),
      400: jsonErrorResponse("Bad Request - If-Match missing"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      409: jsonErrorResponse("Conflict - the file changed since If-Match"),
      413: jsonErrorResponse("Payload Too Large"),
      422: jsonErrorResponse("Unprocessable Entity - not a text file"),
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { authContext } = c.var;
    const { id } = c.req.valid("param");
    const query = c.req.valid("query");
    const ifMatch = c.req.header("if-match");
    if (!ifMatch) throw badRequest("If-Match is required");

    // Bytes first, so an oversize body never reaches the database.
    const bytes = await c.req.arrayBuffer();
    if (bytes.byteLength > DOCUMENT_MAX_BYTES) {
      throw payloadTooLarge(`Maximum size is ${DOCUMENT_MAX_BYTES} bytes.`);
    }
    const text = new TextDecoder().decode(bytes);

    const context = await resolveFileRequestContext({
      authContext,
      scope: query.scope,
      organizationId: query.organizationId,
    });

    const saved = await saveFileText({
      ...context,
      resourceId: id,
      ifMatch,
      text,
      authorizeWrite: async (objectKey) => {
        if (context.scope === "user") {
          await requireUserDriveFileUploadAccess(authContext, context.ownerId);
        } else {
          await requireOrganizationDriveFileUploadAccess(
            authContext,
            context.ownerId,
            { changes: [drivePathOf(objectKey)] },
          );
        }
      },
    });
    return ok(c, saved);
  });
}
