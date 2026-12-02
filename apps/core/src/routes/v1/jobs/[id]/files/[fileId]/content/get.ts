import { createRoute, z } from "@hono/zod-openapi";
import { requireJobReadForRouteVars } from "@/helpers/access-control";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse } from "@/helpers/openapi";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import {
  CONTENT_TAG_GENERATION,
  contentDispositionFor,
  contentSecurityPolicyFor,
  openStoredFileContentStream,
} from "@/services/file-content.service";

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "get",
    path: "/{id}/files/{fileId}/content",
    tags: ["Jobs"],
    description: [
      "Stream a ready job output, checking job access on every read and honoring byte ranges.",
      "Outputs over 25 MB redirect to a short-lived signed address.",
    ].join("\n"),
    request: {
      params: z.object({ id: z.string().min(1), fileId: z.string().min(1) }),
      query: z.object({ download: z.enum(["true", "false"]).optional() }),
    },
    responses: {
      200: {
        description: "Output bytes",
        content: { "*/*": { schema: { type: "string", format: "binary" } } },
      },
      206: {
        description: "Requested byte range of the output",
        content: { "*/*": { schema: { type: "string", format: "binary" } } },
      },
      302: {
        description: "Signed address of a large file",
      },
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      416: jsonErrorResponse("Range Not Satisfiable"),
      503: jsonErrorResponse("Storage unavailable"),
    },
  }),
);
export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id, fileId } = c.req.valid("param");
    const { networkScope } = c.var;
    await requireJobReadForRouteVars(c.var, id, networkScope);
    const blob = await networkScope.networkDb.blob.findFirst({
      where: {
        id: fileId,
        event: { jobId: id },
        status: "READY",
        fileUrl: { not: null },
      },
    });
    if (!blob?.fileUrl) throw notFound("Output unavailable");
    const result = await openStoredFileContentStream({
      objectKey: blob.fileUrl,
      displayName: blob.name ?? "Output",
      mimeType: blob.mimeType,
      sizeBytes: blob.size == null ? null : Number(blob.size),
      entityTag: `${blob.id}-${blob.updatedAt.getTime()}${CONTENT_TAG_GENERATION}`,
      download: c.req.valid("query").download === "true",
      range: c.req.header("range"),
    });
    if (result.kind === "redirect") {
      c.header("cache-control", "private, no-store");
      return c.redirect(result.location, 302);
    }
    return c.body(result.stream, result.contentRange ? 206 : 200, {
      "content-type": result.contentType,
      ...(result.size == null ? {} : { "content-length": String(result.size) }),
      "accept-ranges": "bytes",
      ...(result.contentRange ? { "content-range": result.contentRange } : {}),
      "cache-control": "private, no-cache",
      etag: `"${result.entityTag}"`,
      "content-disposition": contentDispositionFor(
        result.displayName,
        result.inline,
      ),
      "x-content-type-options": "nosniff",
      "content-security-policy": contentSecurityPolicyFor(result.contentType),
    });
  });
}
