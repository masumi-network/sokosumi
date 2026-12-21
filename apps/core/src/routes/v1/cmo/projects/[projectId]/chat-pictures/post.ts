import { createRoute, z } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";
import { saveCmoChatPicture } from "@/services/cmo-chat-picture.service";

const bodySchema = z
  .object({
    filename: z.string().trim().min(1).max(255),
    /** The PNG, JPEG or WebP picture, base64, under 3 MB once decoded. */
    picture: z.string().min(1).max(4_200_000),
  })
  .openapi("CmoChatPictureUpload");

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/chat-pictures",
  operationId: "uploadCmoChatPictureForProject",
  tags: ["CMO"],
  description:
    "Keeps a picture a member is about to send Cuso in chat as a file of the Project. The returned url goes into the message; Cuso uses the picture for posts only once he is asked to.",
  request: {
    params: cmoProjectParamsSchema,
    body: {
      required: true,
      content: { "application/json": { schema: bodySchema } },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      z.object({ fileId: z.uuid(), name: z.string(), url: z.url() }),
      "Picture kept",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso is not hired yet"),
    422: jsonErrorResponse("Not a usable picture"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId } = c.req.valid("param");
    const { filename, picture } = c.req.valid("json");
    return ok(
      c,
      await saveCmoChatPicture({
        userId,
        projectId,
        filename,
        picture: new Uint8Array(Buffer.from(picture, "base64")),
      }).catch(rethrow),
    );
  });
}
