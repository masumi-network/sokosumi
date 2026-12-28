import { beforeEach, describe, expect, it, vi } from "vitest";

const { authorize, createJob, listAssets, listJobs, getJob, getAsset } =
  vi.hoisted(() => ({
    authorize: vi.fn(),
    createJob: vi.fn(),
    listAssets: vi.fn(),
    listJobs: vi.fn(),
    getJob: vi.fn(),
    getAsset: vi.fn(),
  }));
vi.mock("./authorize", () => ({ authorizeAgentGrant: authorize }));
const { readCatalog, copyPhoto, findJob, findProject } = vi.hoisted(() => ({
  readCatalog: vi.fn(),
  copyPhoto: vi.fn(),
  findProject: vi.fn(),
  findJob: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    project: { findUniqueOrThrow: findProject },
    projectImageJob: { findUnique: findJob },
    // Only "cmo-project" has a live Cuso.
    sokoBot: {
      findFirst: async ({ where }: { where: { projectId: string } }) =>
        where.projectId === "cmo-project" ? { id: "cuso" } : null,
    },
  },
}));
vi.mock("@/services/studio-product-catalog.service", () => ({
  readStudioProductCatalog: readCatalog,
  copyRemoteStudioProductPhoto: copyPhoto,
}));
vi.mock("@/services/image-studio-jobs.service", () => ({
  createImageJob: createJob,
  DEFAULT_SETTINGS: {
    aspectRatio: "1:1",
    resolution: "1K",
    outputFormat: "png",
    seed: null,
  },
  reconcileProjectJobs: vi.fn(),
}));
vi.mock("@/services/image-studio-assets.service", () => ({
  listAssets,
  listJobs,
  getJob,
  getAsset,
}));
vi.mock("@/services/image-studio-sessions.service", () => ({
  authorizeAgentSession: vi.fn(),
}));
// The route asks for a fresh catalog before answering. That reaches Redis and the
// environment, neither of which this test is about; the committed snapshot is
// what it asserts against either way.
vi.mock("@/lib/image-studio/fal-catalog-refresh", () => ({
  ensureImageCatalogFresh: vi.fn().mockResolvedValue(undefined),
}));

import { getImageCatalog } from "@/lib/image-studio/catalog";
import { createImageJobRequestSchema } from "@/schemas/project-image-studio.schema";
import app from "./index";

beforeEach(() => {
  vi.clearAllMocks();
  authorize.mockResolvedValue({
    userId: "user",
    projectId: "project",
    workspaceId: "workspace",
    organizationId: "org",
  });
  findJob.mockResolvedValue(null);
});

describe("agent catalog and generation HTTP contract", () => {
  const productId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
  const sourceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const fileId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const selectedProduct = {
    id: productId,
    name: "Clay mug",
    description: "Glazed stoneware",
    price: "EUR 19",
  };

  function swapProduct(catalogProductId = productId, route = "edit") {
    return app.request("/generations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        route,
        experimentArm: "router:opus-5.5",
        prompt: "Switch the product and keep the layout",
        modelId: "ideogram-v3",
        idempotencyKey: "valid-key",
        parentAssetId: sourceId,
        referenceAssetIds: [sourceId],
        catalogProductId,
        useProductCutout: true,
        groundedProduct: true,
      }),
    });
  }

  it("sends only selected references from the granted project's brand kit", async () => {
    const request = (ids: string[]) =>
      app.request("/generations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          prompt: "Use our mascot",
          idempotencyKey: "mascot-test",
          brandAssetIds: ids,
        }),
      });
    const project = { studioBrandAssets: [{ id: fileId, name: "mascot.png" }] };
    findProject.mockResolvedValue(project);
    createJob.mockResolvedValueOnce({ id: "job", status: "QUEUED" });
    expect((await request([fileId])).status).toBe(200);
    expect(findProject).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "project", workspaceId: "workspace" },
      }),
    );
    expect(createJob).toHaveBeenCalledWith(
      expect.objectContaining({
        brandReferenceCount: 1,
        referenceFileIds: [fileId],
        referenceFileActor: {
          kind: "interactive",
          userId: "user",
          organizationId: "org",
        },
      }),
    );
    expect((await request([sourceId])).status).toBe(404);
    expect(createJob).toHaveBeenCalledTimes(1);
  });

  it("refuses a generation in a CMO Project in the agent's own shape", async () => {
    authorize.mockResolvedValueOnce({
      userId: "user",
      projectId: "cmo-project",
      workspaceId: "workspace",
      organizationId: "org",
    });

    const response = await swapProduct();

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      ok: false,
      error: "cmo_project_read_only",
    });
    expect(createJob).not.toHaveBeenCalled();
  });

  it("resolves a saved replacement product and its uploaded photo in the granted project", async () => {
    readCatalog.mockResolvedValueOnce({
      products: [
        { ...selectedProduct, photo: { id: fileId, name: "mug.png" } },
      ],
    });
    createJob.mockResolvedValueOnce({ id: "new-job", status: "QUEUED" });

    const response = await swapProduct();

    expect(response.status).toBe(200);
    expect(readCatalog).toHaveBeenCalledWith("project");
    expect(createJob).toHaveBeenCalledWith(
      expect.objectContaining({
        route: "edit",
        experimentArm: "router:opus-5.5",
        product: { id: productId, name: "Clay mug" },
        preferProductCutout: true,
        groundedProduct: true,
        parentAssetId: sourceId,
        referenceAssetIds: [sourceId],
        referenceFileIds: [fileId],
        reuseParentPhotoIfAvailable: false,
        reuseParentHeadlineIfAvailable: false,
        referenceFileActor: {
          kind: "interactive",
          userId: "user",
          organizationId: "org",
        },
        prompt:
          "Switch the product and keep the layout\n\nFeature one product: Clay mug.\nGlazed stoneware\nApproved price: EUR 19.",
      }),
    );
    expect(copyPhoto).not.toHaveBeenCalled();
  });

  it("rejects an unknown route before reserving a job", async () => {
    const response = await app.request("/generations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "A product photo",
        route: "other",
        idempotencyKey: "valid-key",
      }),
    });
    expect(response.status).toBe(400);
    expect(createJob).not.toHaveBeenCalled();
  });

  it("allows a regular edit to reuse the original product photo", async () => {
    createJob.mockResolvedValueOnce({ id: "new-job", status: "QUEUED" });

    const response = await app.request("/generations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "Change the headline",
        modelId: "ideogram-v3",
        idempotencyKey: "valid-key",
        parentAssetId: sourceId,
        referenceAssetIds: [sourceId],
      }),
    });

    expect(response.status).toBe(200);
    expect(readCatalog).not.toHaveBeenCalled();
    expect(createJob).toHaveBeenCalledWith(
      expect.objectContaining({
        parentAssetId: sourceId,
        referenceAssetIds: [sourceId],
        reuseParentPhotoIfAvailable: true,
        reuseParentHeadlineIfAvailable: true,
        referenceFileActor: {
          kind: "interactive",
          userId: "user",
          organizationId: "org",
        },
      }),
    );
  });

  it("copies a saved storefront photo before attaching it as a reference", async () => {
    const imageUrl = "https://shop.example.com/mug.png";
    readCatalog.mockResolvedValueOnce({
      products: [{ ...selectedProduct, imageUrl }],
    });
    copyPhoto.mockResolvedValueOnce({ id: fileId, name: "Clay mug" });
    createJob.mockResolvedValueOnce({ id: "new-job", status: "QUEUED" });

    expect((await swapProduct()).status).toBe(200);
    expect(copyPhoto).toHaveBeenCalledWith({
      imageUrl,
      name: "Clay mug",
      workspaceId: "workspace",
      organizationId: "org",
      userId: "user",
    });
    expect(createJob).toHaveBeenCalledWith(
      expect.objectContaining({
        referenceFileIds: [fileId],
      }),
    );
  });

  it("uses the catalog brief without importing a remote photo for make_realistic", async () => {
    readCatalog.mockResolvedValueOnce({
      products: [
        { ...selectedProduct, imageUrl: "https://example.test/mug.png" },
      ],
    });
    createJob.mockResolvedValueOnce({ id: "job", status: "QUEUED" });
    expect((await swapProduct(productId, "make_realistic")).status).toBe(200);
    expect(copyPhoto).not.toHaveBeenCalled();
    expect(createJob).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: expect.stringContaining("Glazed stoneware"),
      }),
    );
  });

  it("reports the render's progress on a replay of the original tool call", async () => {
    findJob
      .mockResolvedValueOnce({
        id: "layout-job",
        kind: "GENERATE",
        status: "SUCCEEDED",
        settings: { route: "make_realistic" },
      })
      .mockResolvedValueOnce({ id: "render" });
    getJob.mockResolvedValueOnce({ id: "render", status: "RUNNING" });
    const response = await swapProduct(productId, "make_realistic");
    expect(await response.json()).toMatchObject({
      job: { id: "layout-job", status: "RUNNING" },
    });
    expect(createJob).not.toHaveBeenCalled();
  });

  it("refuses a missing product before queueing any work", async () => {
    readCatalog.mockResolvedValueOnce({ products: [] });
    const response = await swapProduct();
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: "product_not_found" });
    expect(createJob).not.toHaveBeenCalled();
    expect(copyPhoto).not.toHaveBeenCalled();
  });

  it("replays an existing product job without preparing the current photo or buying again", async () => {
    findJob.mockResolvedValueOnce({ id: "prior-job", status: "QUEUED" });
    const response = await swapProduct();
    expect(await response.json()).toMatchObject({ job: { id: "prior-job" } });
    expect(findJob).toHaveBeenCalledWith({
      where: {
        projectId_idempotencyKey: {
          projectId: "project",
          idempotencyKey: "valid-key",
        },
      },
    });
    expect(readCatalog).not.toHaveBeenCalled();
    expect(copyPhoto).not.toHaveBeenCalled();
    expect(createJob).not.toHaveBeenCalled();
  });

  it("includes the vector model only in the authorized agent catalog", async () => {
    const response = await app.request("/options");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      catalog: {
        ...JSON.parse(JSON.stringify(getImageCatalog("agent"))),
        placements: expect.objectContaining({
          story: "9:16",
          feed: "4:5",
          square: "1:1",
          landscape: "16:9",
        }),
      },
    });
    const vector = expect.objectContaining({
      id: "recraft-v4-1-text-to-vector",
    });
    expect(getImageCatalog("agent").models).toContainEqual(vector);
    expect(getImageCatalog().models).not.toContainEqual(vector);
    expect(authorize).toHaveBeenCalledOnce();
    expect(createJob).not.toHaveBeenCalled();
  });

  it.each(["vector", "make_realistic"])(
    "accepts %s only through the agent route",
    async (route) => {
      const input = {
        route,
        modelId: "recraft-v4-1-text-to-vector",
        prompt: "A fox icon",
        idempotencyKey: "vector-job",
      };
      // Public create no longer takes modelId; the browser never chooses Recraft.
      const publicParse = createImageJobRequestSchema.safeParse(input);
      expect(publicParse.success).toBe(true);
      expect(publicParse.data).not.toHaveProperty("modelId");
      expect(publicParse.data).not.toHaveProperty("route");
      expect(getImageCatalog().models.map((model) => model.id)).not.toContain(
        "recraft-v4-1-text-to-vector",
      );
      createJob.mockResolvedValueOnce({ id: "job-id", status: "QUEUED" });
      const response = await app.request("/generations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      expect(response.status).toBe(200);
      expect(createJob).toHaveBeenCalledWith(expect.objectContaining(input));
    },
  );

  it("does not expose the catalog through the agent surface without authorization", async () => {
    authorize.mockResolvedValue(new Response(null, { status: 401 }));
    expect((await app.request("/options")).status).toBe(401);
  });

  it("accepts a Muse product draft through the generation route", async () => {
    createJob.mockResolvedValueOnce({ id: "job", status: "QUEUED" });
    const input = {
      modelId: "muse-image",
      route: "photo_ad",
      prompt: "A draft product hero",
      idempotencyKey: "draft-product-image",
    };
    const response = await app.request("/generations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    expect(response.status).toBe(200);
    expect(createJob).toHaveBeenCalledWith(expect.objectContaining(input));
  });

  it("forwards all user settings and returns the persisted model metadata", async () => {
    const settings = {
      aspectRatio: "2:3",
      resolution: "2K",
      outputFormat: "jpeg",
      seed: 7,
    };
    createJob.mockResolvedValue({
      id: "job",
      status: "QUEUED",
      model: "fal-ai/ideogram/v3",
      settings,
    });
    const response = await app.request("/generations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "A cup",
        modelId: "ideogram-v3",
        ...settings,
        idempotencyKey: "valid-key",
      }),
    });
    expect(response.status).toBe(200);
    expect(createJob).toHaveBeenCalledWith(
      expect.objectContaining({
        modelId: "ideogram-v3",
        settings,
        projectId: "project",
        userId: "user",
      }),
    );
    expect(await response.json()).toMatchObject({
      job: { model: "fal-ai/ideogram/v3", settings },
    });
  });

  it.each([
    { modelId: "flux-2-pro" },
    { modelId: "fal-ai/arbitrary" },
    { resolution: 2000 },
    { aspectRatio: false },
  ])(
    "rejects unsupported IDs and malformed settings before creating jobs",
    async (invalid) => {
      const response = await app.request("/generations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          prompt: "A cup",
          idempotencyKey: "valid-key",
          ...invalid,
        }),
      });
      expect(response.status).toBe(400);
      expect(createJob).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["RUNNING", null],
    ["SUCCEEDED", "final"],
    ["FAILED", "layout"],
  ])(
    "checks the automatic render from its first job when %s",
    async (status, expectedAsset) => {
      getJob
        .mockResolvedValueOnce({
          id: "first",
          kind: "GENERATE",
          status: "SUCCEEDED",
          settings: { route: "make_realistic" },
          assetId: "layout",
        })
        .mockResolvedValueOnce({
          id: "child",
          kind: "EDIT",
          settings: { route: "make_realistic" },
          parentAssetId: "layout",
          status,
          assetId: status === "SUCCEEDED" ? "final" : null,
        });
      findJob.mockResolvedValue({ id: "child", parentAssetId: "layout" });
      getAsset.mockResolvedValue({ id: expectedAsset });
      const response = await app.request("/generations/first");
      expect(await response.json()).toMatchObject({
        job: { id: "child", status },
        version: expectedAsset ? { id: expectedAsset } : null,
      });
      if (expectedAsset)
        expect(getAsset).toHaveBeenCalledWith(
          expect.objectContaining({ assetId: expectedAsset }),
        );
      else expect(getAsset).not.toHaveBeenCalled();
    },
  );

  it("returns the restored layout when polling a failed render by its own ID", async () => {
    getJob.mockResolvedValueOnce({
      id: "child",
      kind: "EDIT",
      status: "FAILED",
      settings: { route: "make_realistic" },
      parentAssetId: "layout",
      assetId: null,
    });
    getAsset.mockResolvedValueOnce({ id: "layout" });
    const response = await app.request("/generations/child");
    expect(await response.json()).toMatchObject({
      job: { id: "child", status: "FAILED" },
      version: { id: "layout" },
    });
  });

  it("includes model metadata for completed jobs and their versions", async () => {
    const settings = { aspectRatio: "1:1" };
    getJob.mockResolvedValue({
      id: "job",
      status: "SUCCEEDED",
      model: "fal-ai/ideogram/v3",
      settings,
      assetId: "asset",
      error: null,
      retryMayDuplicateCharge: false,
    });
    getAsset.mockResolvedValue({
      id: "asset",
      version: 1,
      rootId: "asset",
      model: "fal-ai/ideogram/v3",
      settings,
    });
    const response = await app.request("/generations/job");
    expect(await response.json()).toMatchObject({
      job: { model: "fal-ai/ideogram/v3", settings },
      version: { model: "fal-ai/ideogram/v3", settings },
    });
  });

  it("returns version model/settings so refinements can preserve them", async () => {
    const settings = { aspectRatio: "9:16" };
    listAssets.mockResolvedValue({
      assets: [
        {
          id: "asset",
          rootId: "asset",
          parentId: null,
          version: 1,
          prompt: "A cup",
          model: "fal-ai/gemini-3-pro-image-preview",
          settings,
          width: 768,
          height: 1376,
          createdAt: new Date(),
        },
      ],
    });
    listJobs.mockResolvedValue([]);
    const response = await app.request("/versions");
    expect(await response.json()).toMatchObject({
      versions: [{ model: "fal-ai/gemini-3-pro-image-preview", settings }],
    });
  });
});
