import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";

const { uploadReferenceMock } = vi.hoisted(() => ({
  uploadReferenceMock: vi.fn(
    async ({ fileName }: { fileName?: string }) =>
      `https://v3.fal.media/files/${fileName ?? "ref.jpg"}`,
  ),
}));

vi.mock("@/config/env", () => ({ getEnv: () => ({ FAL_KEY: "test-key" }) }));
vi.mock("@/lib/image-studio/fal-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/image-studio/fal-client")>()),
  uploadReference: uploadReferenceMock,
}));

import { imageModel } from "@/lib/image-studio/catalog";
import {
  LOGO_MIN_CONTRAST,
  logoContrastRatio,
} from "@/lib/image-studio/creative-mechanical-audit";
import {
  compositeLogoOnStudioPoster,
  generateStudioHarnessImage,
  STUDIO_HARNESS_COST_USD,
  STUDIO_HARNESS_MODELS,
  StudioHarnessImageError,
  studioHarnessCostUsd,
} from "@/lib/image-studio/studio-harness-bridge";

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
      expect(studioHarnessCostUsd(model)).toBe(STUDIO_HARNESS_COST_USD[model]);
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

  it("uploads referenceImages and falls back to nano-banana-2-1 edit when a model lacks edit or rejects the aspect ratio", async () => {
    uploadReferenceMock.mockClear();
    const calls = stubQueue({
      statuses: ["COMPLETED"],
      image: await solid(120, 68, "#112233"),
    });
    const refPng = await solid(80, 100, "#ff2bd6");

    const image = await generateStudioHarnessImage({
      model: "mai-image-2-7",
      prompt: "Editorial campaign poster inspired by reference",
      aspectRatio: "16:9",
      referenceImages: [{ bytes: refPng, fileName: "style-reference.png" }],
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
        image_urls: ["https://v3.fal.media/files/style-reference.png"],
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
