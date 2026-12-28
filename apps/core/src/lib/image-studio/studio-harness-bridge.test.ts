import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { uploadReferenceMock, env, generateImage } = vi.hoisted(() => ({
  uploadReferenceMock: vi.fn(),
  env: { FAL_KEY: "test-key", AI_GATEWAY_API_KEY: "" },
  generateImage: vi.fn(),
}));

vi.mock("@/config/env", () => ({ getEnv: () => env }));
vi.mock("ai", async (original) => ({
  ...(await original<typeof import("ai")>()),
  generateImage,
}));
vi.mock("@/lib/ai-gateway-purpose", () => ({
  aiGateway: () => ({ image: (model: string) => model }),
  aiGatewayApiKey: () => env.AI_GATEWAY_API_KEY,
}));
vi.mock("@/lib/image-studio/fal-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/image-studio/fal-client")>()),
  uploadReference: uploadReferenceMock,
}));

import * as catalog from "@/lib/image-studio/catalog";
import {
  LOGO_MIN_CONTRAST,
  logoContrastRatio,
} from "@/lib/image-studio/creative-mechanical-audit";
import {
  availableStudioHarnessModels,
  compositeLogoOnStudioPoster,
  generateBudgetedStudioImage,
  generateStudioHarnessImage,
  STUDIO_HARNESS_COST_USD,
  STUDIO_HARNESS_MODELS,
  StudioHarnessImageError,
  studioHarnessCostUsd,
  studioUsesStylePixels,
} from "@/lib/image-studio/studio-harness-bridge";
import { CreativeBudgetLedger } from "@/services/cmo-creative-harness.service";

const { imageModel } = catalog;

async function solid(
  width: number,
  height: number,
  fill: string,
): Promise<Buffer> {
  return await sharp({
    create: { width, height, channels: 3, background: fill },
  })
    .png()
    .toBuffer();
}

/** A wordmark-like logo: three bars of ink on a transparent ground. */
async function logo(ink: string): Promise<Buffer> {
  return await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="80"><rect x="0" y="10" width="60" height="60" fill="${ink}"/><rect x="80" y="10" width="100" height="60" fill="${ink}"/><rect x="200" y="10" width="100" height="60" fill="${ink}"/></svg>`,
    ),
  )
    .png()
    .toBuffer();
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

interface QueueScript {
  submit?: () => Response;
  statuses?: string[];
  image?: Buffer;
}

/** Plays fal's queue: submit, status reads in order, result, download. */
function stubQueue(script: QueueScript) {
  const calls: Array<{ method: string; url: string; body?: unknown }> = [];
  const statuses = [...(script.statuses ?? ["COMPLETED"])];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (target: string | URL, init?: RequestInit) => {
      const url = String(target);
      const method = init?.method ?? "GET";
      calls.push({
        method,
        url,
        ...(typeof init?.body === "string"
          ? { body: JSON.parse(init.body) }
          : {}),
      });
      if (url.startsWith("https://v3.fal.media/")) {
        return new Response(new Uint8Array(script.image!), {
          headers: { "content-type": "image/png" },
        });
      }
      if (method === "POST") {
        return script.submit?.() ?? json({ request_id: "req-1" });
      }
      if (method === "PUT") return new Response(null, { status: 202 });
      if (url.endsWith("/status")) {
        return json({ status: statuses.shift() ?? "IN_PROGRESS" });
      }
      return json({
        images: [{ url: "https://v3.fal.media/files/poster.png" }],
      });
    }),
  );
  return calls;
}

describe("studio-harness-bridge", () => {
  beforeEach(() => {
    env.FAL_KEY = "test-key";
    env.AI_GATEWAY_API_KEY = "";
    generateImage.mockReset();
    uploadReferenceMock
      .mockReset()
      .mockImplementation(
        async ({ fileName }: { fileName?: string }) =>
          `https://v3.fal.media/files/${fileName ?? "ref.jpg"}`,
      );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("holds each model at no less than the catalog lists", () => {
    expect(STUDIO_HARNESS_COST_USD).toEqual({
      "mai-image-2-7": 0.05,
      "gpt-image-2-6-flare": 0.1,
      "recraft-v4-1-pro": 0.21,
      "ideogram-v3": 0.06,
      "nano-banana-2-1": 0.08,
      "seedream-5-pro": 0.0675,
      "gemini-pro": 0.15,
      "flux-3-1-image": 0.14,
    });
    for (const model of STUDIO_HARNESS_MODELS) {
      expect(studioHarnessCostUsd(model)).toBeGreaterThanOrEqual(
        STUDIO_HARNESS_COST_USD[model],
      );
      try {
        const { price } = imageModel(model);
        expect(studioHarnessCostUsd(model)).toBeGreaterThanOrEqual(
          price.perImageUsd?.["1K"] ?? price.unitPriceUsd,
        );
      } catch {
        // Gateway-only models (e.g. flux-3-1-image) are priced directly in STUDIO_HARNESS_COST_USD.
      }
    }
  });

  it("only offers models reachable through the configured provider and frame", () => {
    expect(availableStudioHarnessModels()).not.toContain("flux-3-1-image");
    expect(availableStudioHarnessModels("9:16")).not.toContain("mai-image-2-7");
    expect(availableStudioHarnessModels()).toContain("recraft-v4-1-pro");
    env.FAL_KEY = "";
    expect(availableStudioHarnessModels()).toEqual([]);
    env.AI_GATEWAY_API_KEY = "gateway";
    expect(availableStudioHarnessModels()).toEqual([
      "mai-image-2-7",
      "gpt-image-2-6-flare",
      "recraft-v4-1-pro",
      "flux-3-1-image",
    ]);
  });

  it.each([
    ["recraft-v4-1-pro", "recraft-v4-1-pro-text-to-image"],
    ["gpt-image-2-6-flare", "gpt-image-2-6"],
  ] as const)(
    "uses the same fal row for %s routing and pricing",
    async (model, id) => {
      const png = await solid(80, 100, "#336699");
      const calls = stubQueue({ image: png });
      const row = imageModel(id);
      const ledger = new CreativeBudgetLedger(0.25);
      const image = await generateBudgetedStudioImage(
        ledger,
        1,
        generateStudioHarnessImage,
        {
          model,
          prompt: "A bakery at dawn",
          aspectRatio: "4:5",
          referenceImages: [{ purpose: "style", bytes: png }],
        },
      );
      expect(calls[0]?.url).toBe(
        `https://queue.fal.run/${row.generateEndpoint}`,
      );
      expect(image).toMatchObject({ model, costUsd: 0.21 });
      expect(ledger.charges()).toMatchObject([
        { kind: `studio/${model}`, holdUsd: 0.21, settledUsd: 0.21 },
      ]);
      expect(uploadReferenceMock).not.toHaveBeenCalled();
    },
  );

  it("uses text generation for a refreshed Gemini row without an editor", async () => {
    const row = imageModel("gemini-pro");
    vi.spyOn(catalog, "imageModel").mockImplementation((id) =>
      id === row.id ? { ...row, editEndpoint: null } : imageModel(id),
    );
    env.AI_GATEWAY_API_KEY = "gateway";
    const png = await solid(80, 100, "#336699");
    const calls = stubQueue({ image: png });
    expect(studioUsesStylePixels("gemini-pro")).toBe(false);
    const image = await generateStudioHarnessImage({
      model: "gemini-pro",
      prompt: "Soft light, muted palette",
      aspectRatio: "4:5",
      referenceImages: [{ purpose: "style", bytes: png }],
    });
    expect(image.model).toBe("gemini-pro");
    expect(calls[0]?.url).toBe(`https://queue.fal.run/${row.generateEndpoint}`);
    expect(uploadReferenceMock).not.toHaveBeenCalled();
    expect(generateImage).not.toHaveBeenCalled();
  });

  it("settles a failed product edit against the resolved Nano editor", async () => {
    const calls = stubQueue({ image: Buffer.from("invalid png") });
    const ledger = new CreativeBudgetLedger(0.25);
    await expect(
      generateBudgetedStudioImage(ledger, 1, generateStudioHarnessImage, {
        model: "recraft-v4-1-pro",
        prompt: "Product at dawn",
        aspectRatio: "4:5",
        referenceImages: [{ purpose: "subject", bytes: await logo("#fff") }],
      }),
    ).rejects.toMatchObject({
      model: "nano-banana-2-1",
      costUsd: 0.08,
      mayHaveCharged: true,
    });
    expect(calls[0]?.url).toContain(
      imageModel("nano-banana-2-1").editEndpoint!,
    );
    expect(ledger.charges()).toMatchObject([
      { kind: "studio/nano-banana-2-1", holdUsd: 0.21, settledUsd: 0.08 },
    ]);
  });

  it("uses the reported Gateway cost when decoding fails after a fal refusal", async () => {
    env.AI_GATEWAY_API_KEY = "gateway";
    stubQueue({ submit: () => new Response("unavailable", { status: 422 }) });
    generateImage.mockResolvedValue({
      image: { uint8Array: Buffer.from("invalid png") },
      providerMetadata: { gateway: { cost: "0.041" } },
    });
    await expect(
      generateStudioHarnessImage({
        model: "ideogram-v3",
        prompt: "Product at dawn",
        aspectRatio: "4:5",
      }),
    ).rejects.toMatchObject({ model: "mai-image-2-7", costUsd: 0.041 });
  });

  it("submits to the model's generate endpoint, polls until completed and returns the PNG", async () => {
    const calls = stubQueue({
      statuses: ["IN_QUEUE", "IN_PROGRESS", "COMPLETED"],
      image: await solid(64, 80, "#336699"),
    });

    const image = await generateStudioHarnessImage({
      model: "nano-banana-2-1",
      prompt: "A bakery at dawn",
      aspectRatio: "4:5",
      pollIntervalMs: 1,
    });

    const endpoint = imageModel("nano-banana-2-1").generateEndpoint;
    expect(calls[0]).toMatchObject({
      method: "POST",
      url: `https://queue.fal.run/${endpoint}`,
      body: { prompt: "A bakery at dawn", aspect_ratio: "4:5", num_images: 1 },
    });
    expect(calls.filter((call) => call.url.endsWith("/status"))).toHaveLength(
      3,
    );
    expect(image).toMatchObject({
      width: 64,
      height: 80,
      costUsd: 0.08,
      model: "nano-banana-2-1",
    });
    expect((await sharp(image.png).metadata()).format).toBe("png");
  });

  it("reports a refusal before queueing as free", async () => {
    stubQueue({ submit: () => new Response("bad prompt", { status: 422 }) });
    const error = await generateStudioHarnessImage({
      model: "ideogram-v3",
      prompt: "x",
      aspectRatio: "1:1",
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(StudioHarnessImageError);
    expect((error as StudioHarnessImageError).mayHaveCharged).toBe(false);
    expect(error).toMatchObject({ costUsd: 0, model: "ideogram-v3" });
    expect((error as Error).message).toContain("bad prompt");
  });

  it("cancels the request and stops when the caller aborts", async () => {
    const calls = stubQueue({ statuses: [] });
    const controller = new AbortController();
    const pending = generateStudioHarnessImage({
      model: "seedream-5-pro",
      prompt: "x",
      aspectRatio: "1:1",
      abortSignal: controller.signal,
    });
    await vi.waitFor(() =>
      expect(calls.some((call) => call.url.endsWith("/status"))).toBe(true),
    );
    controller.abort();
    const error = await pending.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(StudioHarnessImageError);
    expect((error as StudioHarnessImageError).mayHaveCharged).toBe(true);
    expect(calls.at(-1)).toMatchObject({ method: "PUT" });
    expect(calls.at(-1)?.url).toMatch(/\/requests\/req-1\/cancel$/);
  });

  it("cancels the request when the wait runs out", async () => {
    const calls = stubQueue({ statuses: [] });
    await expect(
      generateStudioHarnessImage({
        model: "ideogram-v3",
        prompt: "x",
        aspectRatio: "1:1",
        timeoutMs: 5,
        pollIntervalMs: 2,
      }),
    ).rejects.toThrow("timed out");
    expect(calls.at(-1)?.method).toBe("PUT");
  });

  it.each([
    ["mai-image-2-7", "microsoft/mai-image-2.7"],
    ["gpt-image-2-6-flare", "openai/gpt-image-2.6-flare"],
    ["recraft-v4-1-pro", "recraft/recraft-v4.1-pro"],
    ["flux-3-1-image", "bfl/flux-3.1-image"],
  ] as const)(
    "keeps %s on Gateway for style alone even with fal configured",
    async (model, id) => {
      env.AI_GATEWAY_API_KEY = "gateway";
      const calls = stubQueue({});
      const png = await solid(80, 100, "#336699");
      generateImage.mockResolvedValue({ image: { uint8Array: png } });
      const image = await generateStudioHarnessImage({
        model,
        prompt: "A night market in soft twilight",
        aspectRatio: "16:9",
        referenceImages: [
          { purpose: "style", bytes: png, fileName: "style-reference.png" },
        ],
      });
      expect(image.model).toBe(model);
      expect(generateImage).toHaveBeenCalledWith(
        expect.objectContaining({ model: id }),
      );
      expect(uploadReferenceMock).not.toHaveBeenCalled();
      expect(calls).toHaveLength(0);
    },
  );

  it.each([
    ["4:5", "1024x1280"],
    ["1:1", "1024x1024"],
    ["16:9", "1824x1024"],
    ["9:16", "1024x1824"],
  ])(
    "asks GPT Image for %s as %s, so nothing is cut off",
    async (aspectRatio, size) => {
      env.AI_GATEWAY_API_KEY = "gateway";
      generateImage.mockResolvedValue({
        image: { uint8Array: await solid(80, 100, "#336699") },
      });
      await generateStudioHarnessImage({
        model: "gpt-image-2-6-flare",
        prompt: "x",
        aspectRatio,
      });
      expect(generateImage).toHaveBeenLastCalledWith(
        expect.objectContaining({ size }),
      );
    },
  );

  it("uses the requested Nano Banana editor for a style reference", async () => {
    env.AI_GATEWAY_API_KEY = "gateway";
    const png = await solid(80, 100, "#336699");
    const calls = stubQueue({ image: png });
    const image = await generateStudioHarnessImage({
      model: "nano-banana-2-1",
      prompt: "A bakery at dusk",
      aspectRatio: "4:5",
      referenceImages: [
        { purpose: "style", bytes: png, fileName: "style-reference.png" },
      ],
    });
    expect(calls[0]?.url).toBe(
      `https://queue.fal.run/${imageModel("nano-banana-2-1").editEndpoint}`,
    );
    expect(uploadReferenceMock).toHaveBeenCalledOnce();
    expect(image.model).toBe("nano-banana-2-1");
  });

  it("uploads an actual product and reports the fallback editor when the requested edit rejects its aspect ratio", async () => {
    env.AI_GATEWAY_API_KEY = "gateway";
    const calls = stubQueue({
      statuses: ["COMPLETED"],
      image: await solid(120, 68, "#112233"),
    });
    const refPng = await solid(80, 100, "#ff2bd6");

    const image = await generateStudioHarnessImage({
      model: "mai-image-2-7",
      prompt: "Editorial campaign poster inspired by reference",
      aspectRatio: "16:9",
      referenceImages: [{ bytes: refPng, fileName: "product.png" }],
      pollIntervalMs: 1,
    });

    expect(uploadReferenceMock).toHaveBeenCalledTimes(1);
    const editEndpoint = imageModel("nano-banana-2-1").editEndpoint;
    expect(calls[0]).toMatchObject({
      method: "POST",
      url: `https://queue.fal.run/${editEndpoint}`,
      body: {
        prompt: "Editorial campaign poster inspired by reference",
        aspect_ratio: "16:9",
        image_urls: ["https://v3.fal.media/files/product.png"],
      },
    });
    expect(image).toMatchObject({
      model: "nano-banana-2-1",
      costUsd: 0.08,
    });
  });

  describe("compositeLogoOnStudioPoster", () => {
    const WIDTH = 400;
    const HEIGHT = 500;

    it("covers the poster to the exact artboard and leaves it alone without a logo", async () => {
      const { png, logoRect } = await compositeLogoOnStudioPoster({
        posterPng: await solid(1024, 1024, "#224466"),
        width: WIDTH,
        height: HEIGHT,
      });
      const meta = await sharp(png).metadata();
      expect([meta.width, meta.height]).toEqual([WIDTH, HEIGHT]);
      expect(logoRect).toBeNull();
    });

    it("picks the light logo on a dark poster and the dark logo on a light one", async () => {
      const light = await logo("#ffffff");
      const dark = await logo("#111111");
      for (const [fill, expected] of [
        ["#101418", [255, 255, 255]],
        ["#f3f1ea", [17, 17, 17]],
      ] as const) {
        const { png, logoRect } = await compositeLogoOnStudioPoster({
          posterPng: await solid(WIDTH, HEIGHT, fill),
          width: WIDTH,
          height: HEIGHT,
          logoLight: light,
          logoDark: dark,
        });
        expect(logoRect).not.toBeNull();
        expect(await logoContrastRatio(png, logoRect!)).toBeGreaterThanOrEqual(
          LOGO_MIN_CONTRAST,
        );
        const { data } = await sharp(png)
          .extract({
            left: logoRect!.x + 2,
            top: Math.round(logoRect!.y + logoRect!.height / 2),
            width: 1,
            height: 1,
          })
          .raw()
          .toBuffer({ resolveWithObject: true });
        expect([...data.subarray(0, 3)]).toEqual(expected);
      }
    });

    it("sets the logo in the calmest corner", async () => {
      // Busy stripes everywhere but the top right corner.
      const stripes = Array.from(
        { length: 50 },
        (_, row) =>
          `<rect y="${row * 10}" width="${WIDTH}" height="5" fill="#ffffff"/>`,
      ).join("");
      const poster = await sharp(
        Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}"><rect width="100%" height="100%" fill="#101010"/>${stripes}<rect x="${WIDTH / 2}" width="${WIDTH / 2}" height="120" fill="#101010"/></svg>`,
        ),
      )
        .png()
        .toBuffer();
      const { logoRect } = await compositeLogoOnStudioPoster({
        posterPng: poster,
        width: WIDTH,
        height: HEIGHT,
        logoLight: await logo("#ffffff"),
      });
      expect(logoRect!.y).toBeLessThan(HEIGHT / 2);
      expect(logoRect!.x).toBeGreaterThan(WIDTH / 2);
    });

    it("puts a pill behind the only logo when it would not stand off the poster", async () => {
      const { png, logoRect } = await compositeLogoOnStudioPoster({
        posterPng: await solid(WIDTH, HEIGHT, "#1a1a1a"),
        width: WIDTH,
        height: HEIGHT,
        logoFallback: await logo("#222222"),
      });
      expect(await logoContrastRatio(png, logoRect!)).toBeGreaterThanOrEqual(
        LOGO_MIN_CONTRAST,
      );
      // The pill is lighter than the poster just outside the logo box.
      const { data } = await sharp(png)
        .extract({
          left: logoRect!.x - 3,
          top: logoRect!.y + 3,
          width: 1,
          height: 1,
        })
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect(data[0]).toBeGreaterThan(200);
    });

    it("keeps a pill cleanly inside 9:16 bounds for a tall square logo", async () => {
      const squareLogo = await sharp(
        Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect x="20" y="20" width="160" height="160" fill="#222222"/></svg>`,
        ),
      )
        .png()
        .toBuffer();
      const { png, logoRect } = await compositeLogoOnStudioPoster({
        posterPng: await solid(1080, 1920, "#1a1a1a"),
        width: 1080,
        height: 1920,
        logoFallback: squareLogo,
      });
      const meta = await sharp(png).metadata();
      expect(meta.width).toBe(1080);
      expect(meta.height).toBe(1920);
      expect(await logoContrastRatio(png, logoRect!)).toBeGreaterThanOrEqual(
        LOGO_MIN_CONTRAST,
      );
    });
  });
});
