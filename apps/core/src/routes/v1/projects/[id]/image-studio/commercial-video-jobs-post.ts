import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import {
  type OpenAPIHonoWithAuth,
  withOrganizationSlugHeaderParameter,
} from "@/lib/hono";
import { imageStudioValidationHook } from "@/lib/image-studio/request-validation";
import { requireUserAuthContext } from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import {
  createCommercialVideoJobRequestSchema,
  imageStudioJobSchema,
  imageStudioProjectParamsSchema,
} from "@/schemas/project-image-studio.schema";
import { toJobView } from "@/services/image-studio-assets.service";
import { createCommercialVideoJob } from "@/services/image-studio-jobs.service";

const route = withOrganizationSlugHeaderParameter(
  createRoute({
    method: "post",
    path: "/{id}/image-studio/commercial-video-jobs",
    description:
      "Start a multi-shot commercial from a brief. Use up to four Project image asset IDs or the Project website for product shots. Choose 15 or 30 seconds in 9:16 or 16:9. Set maxCredits to cap the cost. Reuse the same idempotencyKey on retry. This creates a video without publishing or starting a campaign.",
    tags: ["Projects"],
    request: {
      params: imageStudioProjectParamsSchema,
      body: {
        required: true,
        content: {
          "application/json": { schema: createCommercialVideoJobRequestSchema },
        },
      },
    },
    responses: {
      201: jsonSuccessResponse(imageStudioJobSchema, "Commercial started"),
      400: jsonErrorResponse("Bad Request"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      409: jsonErrorResponse("Conflict"),
      422: jsonErrorResponse("Unprocessable Entity"),
      429: jsonErrorResponse("Too Many Requests"),
      503: jsonErrorResponse("Service Unavailable - storage unavailable"),
    },
  }),
);

export default function mount(app: Pick<OpenAPIHonoWithAuth, "openapi">): void {
  app.openapi(
    route,
    async (c) => {
      const userContext = requireUserAuthContext(c.var.authContext);
      const workspaceContext = requireWorkspaceContext(c.var.workspaceContext);
      const { id: projectId } = c.req.valid("param");
      const input = c.req.valid("json");

      const job = await createCommercialVideoJob({
        projectId,
        workspaceId: workspaceContext.workspaceId,
        userId: userContext.userId,
        ...input,
        idempotencyKey: `commercial:${input.idempotencyKey}`,
      });

      return created(
        c,
        imageStudioJobSchema.parse(toJobView({ ...job, asset: null })),
      );
    },
    imageStudioValidationHook,
  );
}
