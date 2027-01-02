import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const {
  drawSvg,
  startGeneration,
  listVersions,
  listImageOptions,
  readGeneration,
  readBrandContext,
  listStudioProducts,
  readAdHeadline,
  saveAdHeadline,
} = vi.hoisted(() => ({
  drawSvg: vi.fn(),
  startGeneration: vi.fn(),
  listVersions: vi.fn(),
  listImageOptions: vi.fn(),
  readGeneration: vi.fn(),
  readBrandContext: vi.fn(),
  listStudioProducts: vi.fn(),
  readAdHeadline: vi.fn(),
  saveAdHeadline: vi.fn(),
}));
vi.mock("../lib/core", () => ({
  drawSvg,
  startGeneration,
  listVersions,
  listImageOptions,
  readGeneration,
  readBrandContext,
  listStudioProducts,
  readAdHeadline,
  saveAdHeadline,
}));

import adHeadline from "./ad_headline";
import check from "./check_generation";
import draw from "./draw_svg";
import generate from "./generate_image";
import options from "./list_image_options";
import products from "./list_products";
import brandContext from "./read_brand_context";
import refine from "./refine_image";

// These tools use only session identity and turn ID from the runtime context.
// eve requires `to`, `channel` and `emitData` on ToolContext. This fixture does not call them.
const ctx: Parameters<typeof generate.execute>[1] = {
  getSandbox: vi.fn(),
  getToken: vi.fn(),
  requireAuth: () => {
    throw new Error("Unexpected auth request");
  },
  to: () => {
    throw new Error("Unexpected channel send");
  },
  channel: { kind: "http", metadata: {} },
  emitData: () => {
    throw new Error("Unexpected custom data event");
  },
  abortSignal: new AbortController().signal,
  callId: "call-1",
  toolName: "generate_image",
  messages: [],
  session: {
    id: "session-1",
    turn: { id: "turn-1", sequence: 1 },
    auth: {
      initiator: null,
      current: {
        authenticator: "test",
        principalId: "user-1",
        principalType: "user",
        attributes: {
          sokosumiUserId: "user-1",
          sokosumiProjectId: "project-1",
        },
      },
    },
  },
};

const base = {
  prompt: "A calm coffee campaign",
  modelId: "gemini-pro" as const,
  aspectRatio: "1:1" as const,
  resolution: "1K" as const,
  outputFormat: "png" as const,
  seed: null,
  placementId: null,
  variant: 1,
};

describe("image generation tools", () => {
  afterEach(() => vi.unstubAllEnvs());

  beforeEach(() => {
    vi.stubEnv("STUDIO_AGENT_ROUTER_TRIAL", "off");
    vi.clearAllMocks();
    startGeneration.mockResolvedValue({
      job: {
        id: "job-1",
        status: "QUEUED",
        note: "Queued",
        model: "fal-ai/flux-2-pro",
        settings: {},
      },
    });
  });

  it("sends a bounded drawing with a per-variant replay key and returns only the job summary", async () => {
    const schema = draw.inputSchema as z.ZodType<
      Parameters<typeof draw.execute>[0]
    >;
    const args = { svg: '<svg width="2" height="2"></svg>', prompt: "Square" };
    const input = schema.parse(args);
    expect(input).toEqual({ ...args, variant: 1, aspectRatio: "1:1" });
    for (const invalid of [
      { variant: 4 },
      { svg: "" },
      { aspectRatio: "2:1" },
    ]) {
      expect(schema.safeParse({ ...args, ...invalid }).success).toBe(false);
    }
    drawSvg.mockResolvedValue({
      id: "job",
      model: "studio-draw-svg",
      status: "SUCCEEDED",
      settings: {},
      svg: args.svg,
    });
    expect(await draw.execute(input, ctx)).toEqual({
      jobId: "job",
      model: "studio-draw-svg",
      status: "SUCCEEDED",
      settings: {},
      note: "The PNG is ready.",
    });
    expect(drawSvg).toHaveBeenCalledWith(
      { userId: "user-1", projectId: "project-1" },
      expect.objectContaining({
        ...args,
        aspectRatio: "1:1",
        experimentArm: "router:sonnet-5",
        idempotencyKey: expect.stringMatching(/^eve:/),
      }),
    );
    await draw.execute({ ...input, variant: 2 }, ctx);
    expect(drawSvg.mock.calls[0]?.[1].idempotencyKey).not.toEqual(
      drawSvg.mock.calls[1]?.[1].idempotencyKey,
    );
    drawSvg.mockRejectedValueOnce(
      new Error("An SVG may not contain event handlers"),
    );
    await expect(draw.execute(input, ctx)).rejects.toThrow(
      "An SVG may not contain event handlers",
    );
  });

  it("reads and saves an approved headline without starting a generation", async () => {
    const assetId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
    const identity = { userId: "user-1", projectId: "project-1" };
    const headline = { text: "Brew at your own pace.", revision: 4 };
    const options = {
      headline: { text: null, revision: 3 },
      approvedLines: [headline.text],
    };
    readAdHeadline.mockResolvedValueOnce(options);
    saveAdHeadline.mockResolvedValueOnce(headline);
    expect(await adHeadline.execute({ action: "read", assetId }, ctx)).toEqual(
      options,
    );
    expect(readAdHeadline).toHaveBeenCalledExactlyOnceWith(identity, assetId);
    await expect(
      adHeadline.execute({ action: "save", assetId, text: headline.text }, ctx),
    ).rejects.toThrow(/revision/);
    expect(saveAdHeadline).not.toHaveBeenCalled();
    expect(
      await adHeadline.execute(
        {
          action: "save",
          assetId,
          expectedRevision: 3,
          text: headline.text,
        },
        ctx,
      ),
    ).toEqual({ assetId, headline });
    expect(saveAdHeadline).toHaveBeenCalledExactlyOnceWith(identity, assetId, {
      expectedRevision: 3,
      text: headline.text,
    });
    expect(startGeneration).not.toHaveBeenCalled();
  });

  it.each([
    ["Make one square 1K PNG for Vela.", "1K"],
    ["Create a square 1K product ad.", "1K"],
    ["A 1K paid social ad.", "1K"],
    ["1K", "1K"],
    ["Use 1K instead of 2K.", "1K"],
    ["Celebrate 1K followers in a square ad.", "2K"],
    ["Render the headline “First 1K” on our ad.", "2K"],
    ["Use the placement minimum, not 1K.", "2K"],
  ])(
    "resolves the planner's 2K selection against %s",
    async (content, resolution) => {
      await generate.execute(
        { ...base, resolution: "2K" },
        { ...ctx, messages: [{ role: "user", content }] },
      );
      expect(startGeneration).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ resolution }),
      );
    },
  );

  it("routes integrated lettering on referenced mascot artwork to Gemini", async () => {
    const input = {
      ...base,
      prompt: "Keep our mascot and integrate the headline",
      modelId: "ideogram-v3" as const,
      route: "text_heavy" as const,
    };
    await generate.execute(
      { ...input, brandAssetIds: ["c843f54c-d935-4692-8b64-259caed68523"] },
      ctx,
    );
    expect(startGeneration).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ modelId: "gemini-pro", route: "photo_ad" }),
    );
    await refine.execute({ ...input, sourceVersionId: "previous" }, ctx);
    expect(startGeneration).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ modelId: "gemini-pro", route: "edit" }),
    );
    await generate.execute(input, ctx);
    expect(startGeneration).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ modelId: "ideogram-v3", route: "text_heavy" }),
    );
  });

  it.each([
    "Use Ideogram v3 for my headline",
    "Use Ideogram3 for my headline",
    "ideogramv3 please",
    "Try Ideo-gram",
  ])("never replaces a model named as %s, for either tool", async (wording) => {
    const input = {
      ...base,
      prompt: "Keep our mascot and integrate the headline",
      modelId: "ideogram-v3" as const,
      route: "text_heavy" as const,
    };
    const named = {
      ...ctx,
      messages: [
        { role: "user" as const, content: wording },
        { role: "user" as const, content: "Now make it warmer" },
      ],
    };
    await generate.execute(
      { ...input, brandAssetIds: ["c843f54c-d935-4692-8b64-259caed68523"] },
      named,
    );
    await refine.execute({ ...input, sourceVersionId: "previous" }, named);
    expect(startGeneration.mock.calls.map((call) => call[1])).toEqual([
      expect.objectContaining({ modelId: "ideogram-v3", route: "text_heavy" }),
      expect.objectContaining({ modelId: "ideogram-v3", route: "text_heavy" }),
    ]);
  });

  it("forwards chosen model, placement, output format and seed to Core without changing scope", async () => {
    const input = {
      ...base,
      modelId: "ideogram-v3" as const,
      route: "text_heavy" as const,
      placementId: "pinterest-pin" as const,
      outputFormat: "jpeg" as const,
      seed: 17,
      useProductCutout: true,
      groundedProduct: true,
      backdropPrompt: "Empty ivory tabletop.",
    };
    const result = await generate.execute(input, ctx);
    expect(startGeneration).toHaveBeenCalledWith(
      { userId: "user-1", projectId: "project-1" },
      expect.objectContaining({
        modelId: "ideogram-v3",
        placementId: "pinterest-pin" as const,
        route: "text_heavy",
        experimentArm: "router:sonnet-5",
        outputFormat: "jpeg",
        seed: 17,
        useProductCutout: true,
        groundedProduct: true,
        backdropPrompt: "Empty ivory tabletop.",
        parentAssetId: null,
        referenceAssetIds: [],
      }),
    );
    expect(result).toMatchObject({
      jobId: "job-1",
      model: "fal-ai/flux-2-pro",
    });
  });

  it("sends a placement without inventing an explicit shape", async () => {
    const schema = generate.inputSchema as z.ZodType<
      Parameters<typeof generate.execute>[0]
    >;
    const input = schema.parse({ prompt: "Coffee", placementId: "story" });
    await generate.execute(input, ctx);
    expect(startGeneration.mock.calls.at(-1)?.[1]).toMatchObject({
      placementId: "story",
      aspectRatio: undefined,
    });
    expect(
      schema.safeParse({ prompt: "Coffee", placementId: "guess" }).success,
    ).toBe(false);
  });

  it("starts make_realistic with one Core request", async () => {
    await generate.execute({ ...base, route: "make_realistic" }, ctx);
    expect(startGeneration).toHaveBeenCalledExactlyOnceWith(
      { userId: "user-1", projectId: "project-1" },
      expect.objectContaining({
        route: "make_realistic",
        experimentArm: "router:sonnet-5",
      }),
    );
  });

  it("deduplicates replay but separates model comparisons and explicitly requested variants", async () => {
    await generate.execute(base, ctx);
    await generate.execute(base, ctx);
    await generate.execute({ ...base, modelId: "ideogram-v3" }, ctx);
    await generate.execute({ ...base, variant: 2 }, ctx);
    const keys = startGeneration.mock.calls.map(
      (call) => call[1].idempotencyKey,
    );
    expect(keys[0]).toBe(keys[1]);
    expect(new Set(keys).size).toBe(3);
  });

  it("keeps refinement lineage and references while switching model", async () => {
    const sourceVersionId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
    vi.stubEnv("STUDIO_AGENT_ROUTER_TRIAL", "opus");
    await refine.execute(
      {
        ...base,
        sourceVersionId,
        modelId: "gemini-pro",
        placementId: "x-square",
        route: "edit",
      },
      { ...ctx, session: { ...ctx.session, id: "session-2" } },
    );
    expect(startGeneration).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        parentAssetId: sourceVersionId,
        referenceAssetIds: [sourceVersionId],
        experimentArm: "router:opus-5.5",
        modelId: "gemini-pro",
        placementId: "x-square",
        route: "edit",
      }),
    );
  });

  it("inherits each omitted parent dimension and fails before billing if unavailable", async () => {
    const sourceVersionId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
    const schema = refine.inputSchema as z.ZodType<
      Parameters<typeof refine.execute>[0]
    >;
    const input = schema.parse({ prompt: "Warmer lighting", sourceVersionId });
    expect(input.aspectRatio).toBeUndefined();
    expect(input.resolution).toBeUndefined();
    listVersions.mockResolvedValue({
      versions: [
        {
          id: sourceVersionId,
          settings: { aspectRatio: "4:5", resolution: "2K" },
        },
      ],
    });
    for (const [changes, expected] of [
      [
        { useProductCutout: false },
        { useProductCutout: false, aspectRatio: "4:5", resolution: "2K" },
      ],
      [{ aspectRatio: "16:9" }, { aspectRatio: "16:9", resolution: "2K" }],
      [{ resolution: "1K" }, { aspectRatio: "4:5", resolution: "1K" }],
    ] as const) {
      await refine.execute({ ...input, ...changes }, ctx);
      expect(startGeneration).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining(expected),
      );
    }
    listVersions.mockResolvedValue({ versions: [] });
    await expect(refine.execute(input, ctx)).rejects.toThrow(
      "Cannot inherit canvas settings",
    );
    expect(startGeneration).toHaveBeenCalledTimes(3);
  });

  it("exposes only curated image choices and defaults to Gemini Pro", () => {
    for (const tool of [generate, refine]) {
      const schema = tool.inputSchema;
      if (!(schema instanceof z.ZodObject))
        throw new Error("Expected Zod schema");
      const sourceVersionId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
      const input = { prompt: "A coffee cup icon", sourceVersionId };
      expect(schema.parse(input).modelId).toBe("gemini-pro");
      expect(
        schema.safeParse({ ...input, modelId: "recraft-v4-1-text-to-vector" })
          .success,
      ).toBe(tool === generate);
      for (const modelId of ["gemini-pro", "ideogram-v3"]) {
        expect(schema.safeParse({ ...input, modelId }).success).toBe(true);
      }
      expect(
        schema.safeParse({ ...input, modelId: "muse-image" }).success,
      ).toBe(tool === generate);
      for (const modelId of ["gemini-flash", "flux-2-pro"]) {
        expect(schema.safeParse({ ...input, modelId }).success).toBe(false);
      }
    }
  });

  it("returns only the curated catalog with no paid generation", async () => {
    const catalog = {
      defaultModelId: "muse-image",
      models: [
        { id: "muse-image" },
        { id: "gemini-pro" },
        { id: "ideogram-v3" },
        { id: "flux-2-pro" },
      ],
      placements: [],
    };
    listImageOptions.mockResolvedValue({ catalog });
    expect(await options.execute({}, ctx)).toEqual({
      catalog: {
        ...catalog,
        defaultModelId: "gemini-pro",
        models: [
          { id: "muse-image" },
          { id: "gemini-pro" },
          { id: "ideogram-v3" },
        ],
      },
    });
    expect(startGeneration).not.toHaveBeenCalled();
  });

  it("looks up the project's products and passes the chosen replacement on an edit", async () => {
    const productId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
    const sourceVersionId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const catalog = {
      products: [{ id: productId, name: "Clay mug", hasPhoto: true }],
    };
    const identity = { userId: "user-1", projectId: "project-1" };
    listStudioProducts.mockResolvedValueOnce(catalog);
    expect(await products.execute({}, ctx)).toEqual(catalog);
    expect(listStudioProducts).toHaveBeenCalledExactlyOnceWith(identity);
    expect(startGeneration).not.toHaveBeenCalled();

    await refine.execute(
      { ...base, sourceVersionId, catalogProductId: productId },
      ctx,
    );
    expect(startGeneration).toHaveBeenCalledWith(
      identity,
      expect.objectContaining({
        catalogProductId: productId,
        parentAssetId: sourceVersionId,
        referenceAssetIds: [sourceVersionId],
      }),
    );
  });

  it("returns generation provenance and stops on an uncertain provider submission", async () => {
    const settings = { ...base, placementId: "x-square" };
    readGeneration.mockResolvedValue({
      job: {
        id: "job-1",
        status: "SUBMISSION_UNCERTAIN",
        model: "fal-ai/flux-2-pro",
        settings,
        error: null,
        retryMayDuplicateCharge: true,
      },
      version: null,
    });
    const result = await check.execute({ jobId: "job-1" }, ctx);
    expect(result).toMatchObject({
      model: "fal-ai/flux-2-pro",
      settings,
      status: "SUBMISSION_UNCERTAIN",
    });
    expect(result).toHaveProperty(
      "guidance",
      expect.stringContaining("Do not start another generation"),
    );
    expect(startGeneration).not.toHaveBeenCalled();
  });

  it("stops after a vector conversion failure", async () => {
    readGeneration.mockResolvedValue({
      job: { status: "FAILED", failureReason: "invalid_vector_image" },
      version: null,
    });
    expect(await check.execute({ jobId: "job-1" }, ctx)).toMatchObject({
      status: "FAILED",
      guidance: expect.stringContaining("Do not start another generation"),
    });
    expect(startGeneration).not.toHaveBeenCalled();
  });

  it("propagates a refused job without retrying", async () => {
    startGeneration.mockRejectedValue(new Error("Project busy"));
    await expect(generate.execute(base, ctx)).rejects.toThrow("Project busy");
    expect(startGeneration).toHaveBeenCalledTimes(1);
  });
});

describe("non-billed agent behavior contract", () => {
  it("instructs generate-first defaults, intent boundaries, bounded explicit batches and uncertain-submission stop", () => {
    const instructions = readFileSync(
      new URL("../instructions.md", import.meta.url),
      "utf8",
    );
    for (const rule of [
      "generate first with sensible defaults",
      "then suggest improvements",
      "Default to one image",
      "Photos, ads and product scenes: use `generate_image` with `gemini-pro`",
      "Reserve `text_heavy` and `ideogram-v3` for typography-first",
      "Never use either vector path for posters, ads or photos",
      "recraft-v4-1-text-to-vector",
      "use `generate_image` with route `make_realistic`",
      "Do not call `refine_image` or a second `generate_image` for the Gemini step",
      "Edits to an existing image: use `refine_image`",
      "preserve them unless the person asks for a change",
      "State the chosen route in one short line before or with generation",
      "The ad flow letters an approved headline with Ideogram v3",
      "Never start a second paid job on your own, including for lettering",
      "greetings, critique/review-only",
      "capped at three jobs per turn",
      "submission was not confirmed, **stop**",
      "Use the placement ID in the generation tool",
    ]) {
      expect(instructions.replace(/\s+/g, " ")).toContain(rule);
    }
  });
});

it("reads brand context with only the session identity", async () => {
  const reference = { fonts: ["Inter"] };
  readBrandContext.mockResolvedValueOnce(reference);
  expect(await brandContext.execute({}, ctx)).toEqual(reference);
  expect(readBrandContext).toHaveBeenCalledWith({
    userId: "user-1",
    projectId: "project-1",
  });
});
