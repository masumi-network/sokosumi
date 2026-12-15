import "./image-studio-two-step.fixture";

import { convertCreditsToCents } from "@sokosumi/utils";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { unprocessableEntity } from "@/helpers/error";
import {
  getImageCatalog,
  imageModel,
  setResolvedImageCatalog,
} from "@/lib/image-studio/catalog";
import { creditsPerImage } from "@/lib/image-studio/image-model";
import { validateStudioProductCutout } from "@/lib/image-studio/product-cutout";
import { expectCoreLogWhys } from "@/test/core-log";
import {
  createImageJob,
  failImageJob,
  settleWithMedia,
} from "./image-studio-jobs.service";
import {
  assets,
  COMPOSITE_BYTES,
  INPUT,
  jobs,
  mocks,
  SETTINGS,
  scope,
} from "./image-studio-two-step.fixture";

describe("optional two-step lettering", () => {
  it("defaults a headlined ad to two-step Ideogram lettering", async () => {
    await createImageJob(INPUT);
    const first = creditsPerImage(imageModel("gemini-pro"), SETTINGS);
    const second = creditsPerImage(imageModel("ideogram-v3"), SETTINGS);
    expect(jobs[0]).toMatchObject({
      lettering: "ideogram",
      model: imageModel("gemini-pro").generateEndpoint,
      letteringQuoteCents: convertCreditsToCents(second),
      chargedCents: convertCreditsToCents(first),
    });
    await settleWithMedia(scope, "job-1", "https://v3.fal.media/backdrop.png");
    expect(jobs).toHaveLength(2);
    expect(jobs[1]).toMatchObject({
      lettering: "ideogram",
      model: "fal-ai/ideogram/v3/edit",
    });
  });

  it.each(["top", "bottom"] as const)(
    "sends and records the %s Story mask chosen from the delivered backdrop",
    async (band) => {
      const width = 90,
        height = 160;
      const pixels = Buffer.alloc(width * height * 3, 200);
      for (let y = 0; y < height; y++) {
        if (y < height / 2 === (band === "top")) continue;
        for (let x = 0; x < width; x++)
          pixels.fill(
            (x + y) % 2 ? 255 : 0,
            (y * width + x) * 3,
            (y * width + x + 1) * 3,
          );
      }
      const bytes = await sharp(pixels, { raw: { width, height, channels: 3 } })
        .png()
        .toBuffer();
      mocks.download.mockResolvedValue({ bytes, contentType: "image/png" });
      await createImageJob({
        ...INPUT,
        settings: { ...SETTINGS, aspectRatio: "9:16" },
      });
      expect(mocks.submit.mock.calls[0]?.[0].input.prompt).toContain(
        "15–40% down",
      );
      await settleWithMedia(
        scope,
        "job-1",
        "https://v3.fal.media/backdrop.png",
      );
      expect(jobs[1]?.settings).toMatchObject({ headlineBand: band });
      const area = band === "top" ? "15–40%" : "60–85%";
      expect(mocks.submit.mock.calls[1]?.[0].input.prompt).toContain(
        `the ${band} headline band, 5–95% across and ${area} down`,
      );
    },
  );
  it("still buys one generation when overlay is requested explicitly", async () => {
    await createImageJob({ ...INPUT, lettering: "overlay" });
    await settleWithMedia(scope, "job-1", "https://v3.fal.media/backdrop.png");
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.lettering).toBe("overlay");
    expect(jobs[0]?.letteringQuoteCents).toBeUndefined();
    expect(mocks.submit).toHaveBeenCalledTimes(1);
  });

  it("quotes both catalog legs before submit and charges each only when delivered", async () => {
    await createImageJob({
      ...INPUT,
      lettering: "ideogram",
      batchId: "batch-1",
    });
    const first = creditsPerImage(imageModel("gemini-pro"), SETTINGS);
    const second = creditsPerImage(imageModel("ideogram-v3"), SETTINGS);
    expect(first + second).toBe(18);
    expect(jobs[0]).toMatchObject({
      model: imageModel("gemini-pro").generateEndpoint,
      chargedCents: convertCreditsToCents(first),
      letteringQuoteCents: convertCreditsToCents(second),
    });
    expect(mocks.charge).not.toHaveBeenCalled();
    expect(mocks.submit.mock.calls[0]?.[0].input.prompt).toContain(
      "leave marketing text out",
    );
    expect(mocks.submit.mock.calls[0]?.[0].input.prompt).toContain(
      "Preserve text printed on the product and its packaging",
    );

    await settleWithMedia(scope, "job-1", "https://v3.fal.media/backdrop.png");
    expect(assets[0]).not.toHaveProperty("headline");
    expect(jobs[1]).toMatchObject({
      kind: "EDIT",
      model: "fal-ai/ideogram/v3/edit",
      parentAssetId: assets[0]?.id,
      referenceAssetIds: [assets[0]?.id],
      chargedCents: convertCreditsToCents(second),
      batchSlotId: "job-1",
    });
    expect(jobs[1]).not.toHaveProperty("letteringQuoteCents");
    // Campaign exports query original batch jobs, then pick each slot's latest revision.
    expect(jobs.filter((job) => job.batchId === "batch-1")).toHaveLength(1);
    expect(jobs[1]).not.toHaveProperty("batchId");
    const payload = mocks.submit.mock.calls[1]?.[0];
    expect(payload.model).toBe("fal-ai/ideogram/v3/edit");
    expect(payload.input.image_url).toBe(
      "https://v3.fal.media/delivered-reference.png",
    );
    expect(payload.input.mask_url).toBe(
      "https://v3.fal.media/headline-mask.png",
    );
    expect(payload.input).not.toHaveProperty("image_urls");
    expect(payload.input.enable_prompt_expansion).toBe(false);
    expect(payload.input.prompt).toContain(INPUT.exportHeadline);
    expect(payload.input.prompt).toContain("#6400ff");
    expect(payload.input.prompt).toContain("Space Grotesk");
    expect(payload.input.prompt).not.toContain(
      "Studio adds the approved headline",
    );
    expect(payload.input.prompt).not.toContain("leave marketing text out");

    await settleWithMedia(scope, "job-2", "https://v3.fal.media/lettered.png");
    expect(mocks.charge.mock.calls.map(([input]) => input.cents)).toEqual([
      convertCreditsToCents(first),
      convertCreditsToCents(second),
    ]);
    expect(jobs).toHaveLength(2);
    expect(mocks.submit).toHaveBeenCalledTimes(2);
  });

  it("refuses the first paid call when the balance covers only the backdrop", async () => {
    mocks.getBalance.mockResolvedValue(convertCreditsToCents(17));
    await expect(
      createImageJob({ ...INPUT, lettering: "ideogram" }),
    ).rejects.toThrow("18");
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it("never enqueues lettering after a first-step failure", async () => {
    await createImageJob({ ...INPUT, lettering: "ideogram" });
    await failImageJob(scope, "job-1", "provider_error");
    await settleWithMedia(scope, "job-1", "https://v3.fal.media/no-result.png");
    expect(jobs).toHaveLength(1);
    expect(assets).toHaveLength(0);
    expect(mocks.submit).toHaveBeenCalledTimes(1);
    expect(mocks.charge).not.toHaveBeenCalled();
  });

  it("delivers the backdrop even if Ideogram leaves the catalog between steps", async () => {
    expectCoreLogWhys("warn", "An image generation failed before it was sent", [
      "Preparing the request for the image provider threw",
    ]);
    await createImageJob({ ...INPUT, lettering: "ideogram" });
    const catalog = getImageCatalog();
    setResolvedImageCatalog(
      catalog.models.filter((model) => model.id !== "ideogram-v3"),
      "2026-11-16T12:00:00Z",
    );
    try {
      await settleWithMedia(
        scope,
        "job-1",
        "https://v3.fal.media/backdrop.png",
      );
      expect(assets).toHaveLength(1);
      expect(jobs[0]?.status).toBe("SUCCEEDED");
      expect(jobs[1]).toMatchObject({
        model: "fal-ai/ideogram/v3/edit",
        status: "FAILED",
        failureReason: "request_not_supported",
      });
      expect(mocks.charge).toHaveBeenCalledTimes(1);
      expect(mocks.submit).toHaveBeenCalledTimes(1);
    } finally {
      setResolvedImageCatalog(
        catalog.models,
        catalog.refreshedAt ?? "2026-11-16T11:00:00Z",
      );
    }
  });

  it("keeps the delivered backdrop and its charge when lettering fails", async () => {
    await createImageJob({ ...INPUT, lettering: "ideogram" });
    await settleWithMedia(scope, "job-1", "https://v3.fal.media/backdrop.png");
    await failImageJob(scope, "job-2", "provider_error");
    expect(assets).toHaveLength(1);
    expect(jobs[1]?.status).toBe("FAILED");
    expect(jobs[0]?.lettering).toBe("ideogram");
    expect(jobs[1]?.parentAssetId).toBe(assets[0]?.id);
    expect(mocks.charge).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])(
    "resolves chat cutout eligibility %s before the single delivery charge",
    async (transparent) => {
      vi.stubGlobal(
        "fetch",
        async () =>
          new Response(new Uint8Array([7, 8, 9]), {
            headers: { "content-type": "image/png" },
          }),
      );
      if (!transparent)
        vi.mocked(validateStudioProductCutout).mockRejectedValueOnce(
          unprocessableEntity("opaque photo"),
        );
      try {
        await createImageJob({
          ...INPUT,
          exportHeadline: undefined,
          lettering: "overlay",
          product: { id: "sku", name: "Fern Tin" },
          preferProductCutout: true,
          prompt: "Place the Fern Tin on the table.",
          backdropPrompt: "Empty ivory tabletop in daylight.",
          groundedProduct: true,
          referenceFileIds: ["photo-1"],
          referenceFileActor: {
            kind: "interactive",
            userId: "user-1",
            organizationId: null,
          },
        });
        const submitted = mocks.submit.mock.calls[0]?.[0].input.prompt;
        expect(submitted).toContain(
          transparent ? "Empty ivory tabletop" : "Place the Fern Tin",
        );
        if (transparent) expect(submitted).not.toContain("Fern Tin");
        expect(jobs[0]?.kind).toBe(transparent ? "GENERATE" : "EDIT");
        expect(mocks.submit).toHaveBeenCalledTimes(1);
        await settleWithMedia(
          scope,
          "job-1",
          "https://v3.fal.media/backdrop.png",
        );
        expect(mocks.compose).toHaveBeenCalledTimes(transparent ? 1 : 0);
        if (transparent) {
          expect(jobs[0]?.productCutoutChecksum).toMatch(/^[a-f0-9]{64}$/);
          expect(assets[0]?.backdropBlobPathname).toBeTruthy();
        }
        expect(mocks.charge).toHaveBeenCalledTimes(1);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("sends required copy through reference generation, fresh and inherited", async () => {
    const actor = {
      kind: "interactive" as const,
      userId: "user-1",
      organizationId: null,
    };
    const request = {
      ...INPUT,
      exportHeadline: undefined,
      lettering: "overlay" as const,
    };
    const copy = { studioImageIntent: { requiredLines: ["Brew slowly."] } };
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(new Uint8Array([7, 8, 9]), {
          headers: { "content-type": "image/png" },
        }),
    );
    try {
      await createImageJob({
        ...request,
        ...copy,
        preferProductCutout: true,
        backdropPrompt: "Empty ivory tabletop.",
        referenceFileIds: ["photo-1"],
        referenceFileActor: actor,
        product: { id: "sku", name: "Ember Tin" },
      });
      expect(jobs[0]).toMatchObject({ kind: "EDIT" });
      expect(jobs[0]?.useProductCutout).not.toBe(true);

      await createImageJob({
        ...request,
        idempotencyKey: "cutout-parent",
        useProductCutout: true,
        referenceFileIds: ["photo-1"],
        referenceFileActor: actor,
      });
      await settleWithMedia(scope, "job-2", "https://v3.fal.media/scene.png");
      const parent = String(assets[0]?.id);
      await createImageJob({
        ...request,
        ...copy,
        idempotencyKey: "add-copy",
        parentAssetId: parent,
        referenceAssetIds: [parent],
        reuseParentCutout: true,
        referenceFileActor: actor,
      });
      expect(jobs[2]?.useProductCutout).not.toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    { requiredLines: ["Brew slowly."], lineLock: undefined },
    { requiredLines: ["every day."], lineLock: "single" as const },
    { requiredLines: ["every day.", "Made for"], lineLock: undefined },
    {
      requiredLines: ["Made for", "every day."],
      lineLock: "multiple" as const,
    },
  ])("drops inherited copy for $requiredLines", async (intent) => {
    const brief = `Change the headline to "${intent.requiredLines.join("\n")}"`;
    const actor = {
      kind: "interactive" as const,
      userId: "user-1",
      organizationId: null,
    };
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(new Uint8Array([7, 8, 9]), {
          headers: { "content-type": "image/png" },
        }),
    );
    try {
      await createImageJob({
        ...INPUT,
        lettering: "overlay",
        useProductCutout: true,
        referenceFileIds: ["photo-1"],
        referenceFileActor: actor,
      });
      await settleWithMedia(scope, "job-1", "https://v3.fal.media/scene.png");
      Object.assign(assets[0] ?? {}, {
        headline: { text: INPUT.exportHeadline },
      });
      const parent = String(assets[0]?.id);
      await createImageJob({
        ...INPUT,
        exportHeadline: undefined,
        lettering: "overlay",
        idempotencyKey: "new-copy",
        prompt: brief,
        studioQaBrief: brief,
        studioImageIntent: intent,
        parentAssetId: parent,
        referenceAssetIds: [parent],
        reuseParentCutout: true,
        reuseParentHeadlineIfAvailable: true,
        referenceFileActor: actor,
      });
      const prompt = mocks.submit.mock.calls[1]?.[0].input.prompt;
      expect(prompt).toContain(brief);
      expect(prompt).not.toContain(INPUT.exportHeadline);
      expect(jobs[1]?.useProductCutout).not.toBe(true);
      expect(prompt).not.toContain("leave marketing text out");
      expect(jobs[1]?.exportHeadline).toBeUndefined();
      await settleWithMedia(scope, "job-2", "https://v3.fal.media/new.png");
      expect(assets[1]).not.toHaveProperty("headline");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("creates a fresh cutout revision from a regular parent and reuses its clean backdrop on the next edit", async () => {
    const actor = {
      kind: "interactive" as const,
      userId: "user-1",
      organizationId: null,
    };
    const request = {
      ...INPUT,
      exportHeadline: undefined,
      lettering: "overlay" as const,
    };
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(new Uint8Array([7, 8, 9]), {
          headers: { "content-type": "image/png" },
        }),
    );
    try {
      await createImageJob(request);
      await settleWithMedia(scope, "job-1", "https://v3.fal.media/scene.png");
      const parent = String(assets[0]?.id);
      await createImageJob({
        ...request,
        idempotencyKey: "swap",
        parentAssetId: parent,
        referenceAssetIds: [parent],
        referenceFileIds: ["photo-1"],
        referenceFileActor: actor,
        product: { id: "sku", name: "Ember Tin" },
        preferProductCutout: true,
        groundedProduct: true,
        backdropPrompt: "Empty ivory countertop.",
      });
      await settleWithMedia(scope, "job-2", "https://v3.fal.media/edited.png");
      const revision = String(assets[1]?.id);
      mocks.assetFindMany.mockResolvedValueOnce([assets[1]]);
      expect(jobs[1]).toMatchObject({
        useProductCutout: true,
        parentAssetId: parent,
      });
      expect(assets[1]?.backdropBlobPathname).toBeTruthy();
      await createImageJob({
        ...request,
        idempotencyKey: "warm-setting",
        parentAssetId: revision,
        referenceAssetIds: [revision],
        reuseParentCutout: true,
        referenceFileActor: actor,
      });
      expect(jobs[2]).toMatchObject({
        useProductCutout: true,
        parentAssetId: revision,
        productCutoutChecksum: jobs[1]?.productCutoutChecksum,
        settings: expect.objectContaining({ groundedProduct: true }),
      });
      expect(mocks.readAsset).toHaveBeenLastCalledWith(
        assets[1]?.backdropBlobPathname,
        expect.any(Number),
      );
      expect(mocks.charge).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("letters the delivered composite when the original product cutout is enabled", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(new Uint8Array([7, 8, 9]), {
            headers: { "content-type": "image/png" },
          }),
      ),
    );
    try {
      await createImageJob({
        ...INPUT,
        lettering: "ideogram",
        useProductCutout: true,
        referenceFileIds: ["photo-1"],
        referenceFileActor: {
          kind: "interactive",
          userId: "user-1",
          organizationId: null,
        },
      });
      await settleWithMedia(
        scope,
        "job-1",
        "https://v3.fal.media/backdrop.png",
      );
      expect(mocks.compose).toHaveBeenCalledTimes(1);
      expect(mocks.upload).toHaveBeenCalledWith(
        expect.objectContaining({ bytes: COMPOSITE_BYTES }),
      );
      expect(jobs[1]?.useProductCutout).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(["api_key", "oauth"] as const)(
    "keeps the original product for an agent's %s cutout start (ADR 0077)",
    async (kind) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(new Uint8Array([7, 8, 9]), {
              headers: { "content-type": "image/png" },
            }),
        ),
      );
      try {
        await createImageJob({
          ...INPUT,
          lettering: "ideogram",
          useProductCutout: true,
          referenceFileIds: ["photo-1"],
          referenceFileActor: { kind, userId: "user-1", organizationId: null },
        });
        await settleWithMedia(
          scope,
          "job-1",
          "https://v3.fal.media/backdrop.png",
        );
        expect(mocks.compose).toHaveBeenCalledTimes(1);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("still refuses a Soko Bot's cutout start", async () => {
    await expect(
      createImageJob({
        ...INPUT,
        useProductCutout: true,
        referenceFileIds: ["photo-1"],
        referenceFileActor: {
          kind: "soko_bot",
          userId: "user-1",
          organizationId: null,
        },
      }),
    ).rejects.toMatchObject({ status: 422 });
  });

  it("retries lettering against the delivered product composite without inheriting a cutout pass", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(new Uint8Array([7, 8, 9]), {
            headers: { "content-type": "image/png" },
          }),
      ),
    );
    try {
      await createImageJob({
        ...INPUT,
        lettering: "ideogram",
        useProductCutout: true,
        referenceFileIds: ["photo-1"],
        referenceFileActor: {
          kind: "interactive",
          userId: "user-1",
          organizationId: null,
        },
      });
      await settleWithMedia(
        scope,
        "job-1",
        "https://v3.fal.media/backdrop.png",
      );
      await failImageJob(scope, "job-2", "provider_error");
      const backdropId = String(assets[0]?.id);
      await createImageJob({
        ...INPUT,
        modelId: "ideogram-v3",
        lettering: "ideogram",
        idempotencyKey: "fixture-lettering-retry",
        parentAssetId: backdropId,
        referenceAssetIds: [backdropId],
        reuseParentCutout: true,
        referenceFileActor: {
          kind: "interactive",
          userId: "user-1",
          organizationId: null,
        },
      });
      expect(jobs[2]?.useProductCutout).not.toBe(true);
      expect(jobs[2]?.referenceFileIds).toEqual([]);
      expect(jobs[2]?.letteringQuoteCents).toBeUndefined();
      expect(mocks.upload).toHaveBeenCalledWith(
        expect.objectContaining({ bytes: COMPOSITE_BYTES }),
      );
      expect(mocks.upload).toHaveBeenLastCalledWith(
        expect.objectContaining({ fileName: "headline-mask.png" }),
      );
      await settleWithMedia(
        scope,
        "job-3",
        "https://v3.fal.media/lettered.png",
      );
      expect(mocks.compose).toHaveBeenCalledTimes(1);
      expect(jobs).toHaveLength(3);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("persists the child before submission so provider failure cannot drop step two", async () => {
    await createImageJob({ ...INPUT, lettering: "ideogram" });
    mocks.submit.mockImplementationOnce(async () => {
      expect(assets).toHaveLength(1);
      expect(jobs[0]?.status).toBe("SUCCEEDED");
      expect(jobs[1]?.idempotencyKey).toBe("studio-lettering:job-1");
      throw new Error("process interrupted after durable enqueue");
    });
    await expect(
      settleWithMedia(scope, "job-1", "https://v3.fal.media/backdrop.png"),
    ).rejects.toThrow("process interrupted");
    expect(jobs).toHaveLength(2);
    expect(jobs[1]?.submitAttempts).toEqual({ increment: 1 });
  });
});
