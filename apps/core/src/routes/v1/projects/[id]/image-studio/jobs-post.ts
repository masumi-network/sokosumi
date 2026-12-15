import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import { resolveFileActor } from "@/lib/files/actor";
import {
  type OpenAPIHonoWithAuth,
  withOrganizationSlugHeaderParameter,
} from "@/lib/hono";
import { studioImageModelId } from "@/lib/image-studio/catalog";
import { imageStudioValidationHook } from "@/lib/image-studio/request-validation";
import { requireUserAuthContext } from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import {
  createImageJobRequestSchema,
  imageStudioJobSchema,
  imageStudioProjectParamsSchema,
} from "@/schemas/project-image-studio.schema";
import { toJobView } from "@/services/image-studio-assets.service";
import {
  createImageJob,
  DEFAULT_SETTINGS,
} from "@/services/image-studio-jobs.service";

const route = withOrganizationSlugHeaderParameter(
  createRoute({
    method: "post",
    path: "/{id}/image-studio/jobs",
    description:
      "Start an image generation. Submitting the same idempotencyKey again returns the existing job rather than buying a second image.",
    tags: ["Projects"],
    request: {
      params: imageStudioProjectParamsSchema,
      body: {
        required: true,
        content: {
          "application/json": { schema: createImageJobRequestSchema },
        },
      },
    },
    responses: {
      201: jsonSuccessResponse(
        imageStudioJobSchema,
        "Image generation started",
      ),
      400: jsonErrorResponse("Bad Request"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      409: jsonErrorResponse("CMO project is read-only"),
      422: jsonErrorResponse("Unprocessable Entity"),
      429: jsonErrorResponse("Too Many Requests"),
      // The studio refuses before reserving a row or calling fal when it has
      // no private store to keep the result in, so this is a documented
      // outcome of asking for a generation, not an incident.
      503: jsonErrorResponse("Service Unavailable - image storage unavailable"),
    },
  }),
);

export default function mount(app: Pick<OpenAPIHonoWithAuth, "openapi">): void {
  // The studio's own validation hook, so a refused request reads like the studio
  // rather than like Zod. The shared hook is untouched: every other route in Core
  // keeps the wording it has.
  app.openapi(
    route,
    async (c) => {
      const userContext = requireUserAuthContext(c.var.authContext);
      const workspaceContext = requireWorkspaceContext(c.var.workspaceContext);
      const { id: projectId } = c.req.valid("param");
      const input = c.req.valid("json");

      const job = await createImageJob({
        projectId,
        workspaceId: workspaceContext.workspaceId,
        userId: userContext.userId,
        sessionId: input.sessionId,
        prompt: input.prompt,
        composerAd: true,
        templateId: input.templateId,
        creativeDirection: input.creativeDirection,
        variationIndex: input.variationIndex,
        product: input.product,
        batchId: input.batchId,
        reuseParentBatchSlot: true,
        exportHeadline: input.exportHeadline,
        lettering: input.lettering,
        useProductCutout: input.useProductCutout,
        reuseParentCutout: true,
        reuseParentHeadlineIfAvailable: true,
        modelId:
          input.letterExistingBackdrop && input.lettering === "ideogram"
            ? "ideogram-v3"
            : studioImageModelId(),
        settings: { ...DEFAULT_SETTINGS, ...input.settings },
        referenceAssetIds: input.referenceAssetIds,
        ...(input.brandReferenceCount
          ? { brandReferenceCount: input.brandReferenceCount }
          : {}),
        referenceFileIds: input.referenceFileIds,
        referenceFileActor: resolveFileActor(
          { source: "session", ...userContext },
          { organizationId: workspaceContext.organizationId },
        ),
        parentAssetId: input.parentAssetId,
        idempotencyKey: input.idempotencyKey,
      });

      return created(
        c,
        imageStudioJobSchema.parse(toJobView({ ...job, asset: null })),
      );
    },
    imageStudioValidationHook,
  );
}
