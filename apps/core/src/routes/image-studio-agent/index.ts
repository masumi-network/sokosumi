import { productBrief, studioPlacementRatios } from "@sokosumi/utils";
import { type Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { getImageCatalog } from "@/lib/image-studio/catalog";
import { ensureImageCatalogFresh } from "@/lib/image-studio/fal-catalog-refresh";
import {
  describeImageStudioRefusal,
  IMAGE_PROMPT_MAX_LENGTH,
} from "@/lib/image-studio/request-validation";
import { requireMainnetOnlyFeature } from "@/middleware/mainnet-only-feature";
import { NETWORK_HEADER } from "@/middleware/network-scope";
import { readImageStudioRoute } from "@/schemas/image-studio-route.schema";
import { createAgentImageJobSchema } from "@/schemas/project-image-studio.schema";
import { studioBrandAssetsSchema } from "@/schemas/studio-brand-kit.schema";
import { isCmoProject } from "@/services/cmo-cuso.service";
import {
  getAsset,
  getJob,
  listAssets,
  listJobs,
} from "@/services/image-studio-assets.service";
import {
  createImageJob,
  DEFAULT_SETTINGS,
  reconcileProjectJobs,
} from "@/services/image-studio-jobs.service";
import { authorizeAgentSession } from "@/services/image-studio-sessions.service";
import {
  copyRemoteStudioProductPhoto,
  readStudioProductCatalog,
} from "@/services/studio-product-catalog.service";

import { type AgentGrantContext, authorizeAgentGrant } from "./authorize";

/**
 * The surface the image-studio agent calls.
 *
 * The agent runs outside Core, so it presents a grant naming the acting user
 * and project. A grant is an identity claim and nothing more: every handler
 * below re-derives that user's *current* access to that project from the
 * database, so a grant minted before a membership was revoked stops working
 * immediately.
 *
 * Deliberately small. The agent can describe what exists, start a generation,
 * and read job state — it cannot delete and cannot read image bytes. The
 * bytes have one authorized route which requires a browser session.
 */

const app = new Hono();

async function authorize(c: Context): Promise<AgentGrantContext | Response> {
  const context = await authorizeAgentGrant(c.req.raw);
  if (context instanceof Response) return context;
  if (c.req.header(NETWORK_HEADER) === "preprod") {
    requireMainnetOnlyFeature(c);
  }
  return context;
}

/**
 * Confirm the grant's user still has access to the grant's project.
 *
 * `authorize` above has already re-read that access from the database, so
 * reaching the handler at all is the answer.
 */
app.post("/access", async (c) => {
  const context = await authorize(c);
  if (context instanceof Response) return context;
  return c.json({ ok: true });
});

app.post("/sessions/:eveSessionId/authorize", async (c) => {
  const context = await authorize(c);
  if (context instanceof Response) return context;

  const eveSessionId = c.req.param("eveSessionId");
  if (!eveSessionId) return c.json({ ok: false, error: "invalid_input" }, 400);

  const session = await authorizeAgentSession({
    eveSessionId,
    projectId: context.projectId,
    userId: context.userId,
  });
  return c.json({ ok: true, sessionId: session.id });
});

app.get("/options", async (c) => {
  const context = await authorize(c);
  if (context instanceof Response) return context;
  await ensureImageCatalogFresh();
  return c.json({
    ok: true,
    catalog: { ...getImageCatalog("agent"), placements: studioPlacementRatios },
  });
});

app.get("/versions", async (c) => {
  const context = await authorize(c);
  if (context instanceof Response) return context;

  await reconcileProjectJobs(createNetworkScope("mainnet"), context.projectId);
  const [assetPage, jobs] = await Promise.all([
    listAssets({ ...context, limit: 40 }),
    listJobs({ ...context, limit: 20 }),
  ]);

  return c.json({
    ok: true,
    // No URLs. The agent describes versions; it never hands out a way to read
    // the bytes, and neither the model nor a tool result should carry one.
    versions: assetPage.assets.map((asset) => ({
      id: asset.id,
      version: asset.version,
      lineageId: asset.rootId,
      parentId: asset.parentId,
      prompt: asset.prompt,
      model: asset.model,
      settings: asset.settings,
      width: asset.width,
      height: asset.height,
      createdAt: asset.createdAt.toISOString(),
    })),
    activeJobs: jobs
      .filter((job) => job.assetId === null && job.settledAt === null)
      .map((job) => ({
        id: job.id,
        status: job.status,
        model: job.model,
        settings: job.settings,
        prompt: job.prompt,
      })),
  });
});

async function automaticRender(
  context: AgentGrantContext,
  job: { id: string; kind: string; status: string; settings: unknown },
) {
  if (
    job.kind !== "GENERATE" ||
    job.status !== "SUCCEEDED" ||
    readImageStudioRoute(job.settings) !== "make_realistic"
  )
    return null;
  const child = await prisma.projectImageJob.findUnique({
    where: {
      projectId_idempotencyKey: {
        projectId: context.projectId,
        idempotencyKey: `studio-realistic:${job.id}`,
      },
    },
    select: { id: true },
  });
  return child ? getJob({ ...context, jobId: child.id }) : null;
}

app.post("/generations", async (c) => {
  const context = await authorize(c);
  if (context instanceof Response) return context;
  // A CMO Project's Studio is CMO's (ADR 0066); Cuso's own media go through
  // Core's services, not this surface.
  if (await isCmoProject(context.projectId)) {
    return c.json({ ok: false, error: "cmo_project_read_only" }, 409);
  }

  // The same schema the session-authenticated route uses. Hand-rolled `typeof`
  // checks let a non-UUID reference reach Prisma as a 500, and let an
  // unsupported aspect ratio be written, counted against the hourly spend cap,
  // and only then refused by fal.
  const raw = (await c.req.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (!raw) return c.json({ ok: false, error: "invalid_input" }, 400);

  const parsed = createAgentImageJobSchema.safeParse({
    ...raw,
    settings: {
      aspectRatio: raw.aspectRatio,
      resolution: raw.resolution,
      outputFormat: raw.outputFormat,
      seed: raw.seed,
    },
  });
  if (!parsed.success) {
    // The studio's own wording, not Zod's. This one lands in a tool result the
    // model reads back to a person, so "Too big: expected string to have <=4000
    // characters" would be repeated to them verbatim.
    const refusal = describeImageStudioRefusal(parsed.error);
    return c.json(
      { ok: false, error: refusal.kind, detail: refusal.message },
      400,
    );
  }
  const input = parsed.data;
  const brandAssetIds = [...new Set(input.brandAssetIds)];
  const replay =
    input.catalogProductId || brandAssetIds.length
      ? await prisma.projectImageJob.findUnique({
          where: {
            projectId_idempotencyKey: {
              projectId: context.projectId,
              idempotencyKey: input.idempotencyKey,
            },
          },
        })
      : null;

  if (brandAssetIds.length && !replay) {
    const project = await prisma.project.findUniqueOrThrow({
      where: { id: context.projectId, workspaceId: context.workspaceId },
      select: { studioBrandAssets: true },
    });
    const assets = studioBrandAssetsSchema.parse(
      project.studioBrandAssets ?? [],
    );
    if (!brandAssetIds.every((id) => assets.some((asset) => asset.id === id)))
      return c.json({ ok: false, error: "brand_asset_not_found" }, 404);
  }

  let prompt = input.prompt;
  let product: { id: string; name: string } | undefined;
  let photoId: string | undefined;
  if (input.catalogProductId && !replay) {
    const catalog = await readStudioProductCatalog(context.projectId);
    const selected = catalog.products.find(
      ({ id }) => id === input.catalogProductId,
    );
    if (!selected)
      return c.json({ ok: false, error: "product_not_found" }, 404);
    product = { id: selected.id, name: selected.name };
    prompt = [prompt, productBrief(selected)].join("\n\n");
    if (prompt.length > IMAGE_PROMPT_MAX_LENGTH) {
      return c.json({ ok: false, error: "product_brief_too_long" }, 422);
    }
    photoId = selected.photo?.id;
    if (input.route !== "make_realistic" && !photoId && selected.imageUrl) {
      try {
        const photo = await copyRemoteStudioProductPhoto({
          name: selected.name,
          imageUrl: selected.imageUrl,
          workspaceId: context.workspaceId,
          organizationId: context.organizationId,
          userId: context.userId,
        });
        photoId = photo.id;
      } catch (error) {
        if (!(error instanceof HTTPException) || error.status !== 422)
          throw error;
        return c.json({ ok: false, error: "product_photo_unavailable" }, 422);
      }
    }
  }

  const referenceFileIds = [
    ...brandAssetIds.filter((id) => id !== photoId),
    ...(photoId ? [photoId] : []),
  ];
  const job =
    replay ??
    (await createImageJob({
      projectId: context.projectId,
      workspaceId: context.workspaceId,
      userId: context.userId,
      sessionId: input.sessionId,
      prompt,
      studioImageIntent: input.intent,
      studioPlacementId: input.placementId ?? undefined,
      studioQaBrief:
        typeof raw.qaBrief === "string" && raw.qaBrief.trim()
          ? raw.qaBrief.slice(0, 8000)
          : input.prompt,
      ...(product ? { product } : {}),
      modelId: input.modelId,
      route: input.route,
      experimentArm: input.experimentArm,
      settings: { ...DEFAULT_SETTINGS, ...input.settings },
      referenceAssetIds: input.referenceAssetIds,
      ...(brandAssetIds.length
        ? { brandReferenceCount: referenceFileIds.length - (photoId ? 1 : 0) }
        : {}),
      ...(referenceFileIds.length ? { referenceFileIds } : {}),
      referenceFileActor: {
        kind: "interactive",
        userId: context.userId,
        organizationId: context.organizationId,
      },
      reuseParentPhotoIfAvailable: !input.catalogProductId,
      preferProductCutout: Boolean(
        input.useProductCutout && photoId && !brandAssetIds.length,
      ),
      groundedProduct: input.groundedProduct,
      backdropPrompt:
        input.backdropPrompt ??
        (!input.useProductCutout
          ? input.prompt
          : input.parentAssetId
            ? "Preserve the supplied empty setting, lighting and camera."
            : "Photograph an empty, softly lit neutral studio setting."),
      reuseParentCutout:
        !input.catalogProductId && input.useProductCutout !== false,
      reuseParentBatchSlot: true,
      reuseParentHeadlineIfAvailable: !input.catalogProductId,
      parentAssetId: input.parentAssetId,
      idempotencyKey: input.idempotencyKey,
    }));

  const current = (await automaticRender(context, job)) ?? job;
  return c.json({
    ok: true,
    job: {
      id: job.id,
      status: current.status,
      model: current.model,
      settings: current.settings,
      // Said plainly so the model has no excuse to promise otherwise.
      note:
        current.status === "SUBMISSION_UNCERTAIN"
          ? "The provider did not confirm this request. Do not resubmit it; tell the person and let them decide."
          : current !== job
            ? "Check the generation for its render status and available image."
            : "Queued. Generation takes time; it is not instant.",
    },
  });
});

app.get("/generations/:jobId", async (c) => {
  const context = await authorize(c);
  if (context instanceof Response) return context;

  const jobId = c.req.param("jobId");
  await reconcileProjectJobs(createNetworkScope("mainnet"), context.projectId);
  // By id, not by scanning a page: a busy project pushed older jobs out of the
  // window, and the agent then told the person their generation was gone.
  let job = await getJob({ ...context, jobId });
  if (!job) return c.json({ ok: false, error: "not_found" }, 404);

  job = (await automaticRender(context, job)) ?? job;
  const failedRender =
    job.kind === "EDIT" &&
    readImageStudioRoute(job.settings) === "make_realistic" &&
    (job.status === "FAILED" ||
      job.status === "CANCELED" ||
      job.status === "ORPHANED");
  const assetId = failedRender ? job.parentAssetId : job.assetId;
  const asset = assetId ? await getAsset({ ...context, assetId }) : null;

  return c.json({
    ok: true,
    job: {
      id: job.id,
      status: job.status,
      model: job.model,
      settings: job.settings,
      error: job.error,
      failureReason: job.failureReason,
      retryMayDuplicateCharge: job.retryMayDuplicateCharge,
    },
    version: asset
      ? {
          id: asset.id,
          version: asset.version,
          lineageId: asset.rootId,
          model: asset.model,
          settings: asset.settings,
        }
      : null,
  });
});

export default app;
