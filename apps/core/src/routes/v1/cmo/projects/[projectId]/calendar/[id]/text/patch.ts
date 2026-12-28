import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import {
  cmoPieceTextSchema,
  cmoPieceTextUpdateSchema,
  cmoProjectParamsSchema,
  cmoUpdateIdParamsSchema,
} from "@/schemas/cmo.schema";
import { updateCmoPieceText } from "@/services/cmo-strategy.service";

const route = createRoute({
  method: "patch",
  path: "/projects/{projectId}/calendar/{id}/text",
  operationId: "updateCmoCalendarEntryTextForProject",
  tags: ["CMO"],
  description:
    "Updates the Markdown text of one non-social approved calendar piece (an article, page fix, or newsletter issue) in both the strategy plan and its stored file. Search ads are edited through Cuso so their structured headlines and keywords stay valid.",
  request: {
    params: cmoProjectParamsSchema.extend(cmoUpdateIdParamsSchema.shape),
    body: {
      required: true,
      content: { "application/json": { schema: cmoPieceTextUpdateSchema } },
    },
  },
  responses: {
    200: jsonSuccessResponse(cmoPieceTextSchema, "Updated piece text"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not found"),
    409: jsonErrorResponse("Piece cannot be edited as Markdown"),
    422: jsonErrorResponse("Empty text"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId, id } = c.req.valid("param");
    const { text } = c.req.valid("json");
    const updated = await updateCmoPieceText({
      userId,
      projectId,
      entryId: id,
      text,
    }).catch(rethrow);
    return ok(c, { text: updated });
  });
}
