import { describe, expect, it, vi } from "vitest";

vi.mock("@/config/env", () => ({ getEnv: () => ({ FAL_KEY: "test-key" }) }));

import { imageModel } from "@/lib/image-studio/catalog";
import {
  buildFalInput,
  downloadMedia,
  falModelForKind,
  falModelForLettering,
  fetchQueueStatus,
  IDEOGRAM_REMIX_STRENGTH,
  isAllowedMediaUrl,
  MediaRefusedError,
  parseMedia,
  queueRequestModel,
  submitToQueue,
} from "@/lib/image-studio/fal-client";

/**
 * Gemini Flash's endpoints, taken from the catalog rather than written out.
 *
 * Named rather than the default: these cases lean on a model with a seed, three
 * resolutions and a two-part endpoint id, and the default (Muse) has none of
 * them.
 */
const DEFAULT_IMAGE_ENDPOINT_GENERATE =
  imageModel("gemini-flash").generateEndpoint;
const DEFAULT_IMAGE_ENDPOINT_EDIT = imageModel("gemini-flash").editEndpoint!;

describe("queueRequestModel", () => {
  it("drops a variant sub-path, because the queue's request routes ignore it", () => {
    // Verified live on 2026-09-25: polling under `/edit` answers 405, so a
    // refinement would poll forever and then settle as failed.
    expect(queueRequestModel(DEFAULT_IMAGE_ENDPOINT_EDIT)).toBe(
      DEFAULT_IMAGE_ENDPOINT_GENERATE,
    );
  });

  it("leaves a plain owner/app id alone", () => {
    expect(queueRequestModel(DEFAULT_IMAGE_ENDPOINT_GENERATE)).toBe(
      DEFAULT_IMAGE_ENDPOINT_GENERATE,
    );
  });
});

describe("buildFalInput", () => {
  it("omits image_urls for a text-to-image request", () => {
    const input = buildFalInput({
      prompt: "a cup",
      aspectRatio: "1:1",
      resolution: "1K",
      outputFormat: "png",
      seed: null,
      imageUrls: [],
    });
    // The base endpoint has no such field; sending one would be ignored.
    expect(input).not.toHaveProperty("image_urls");
    expect(input).not.toHaveProperty("seed");
  });

  it("carries references and a seed when they are given", () => {
    const input = buildFalInput(
      {
        prompt: "a cup",
        aspectRatio: "16:9",
        resolution: "2K",
        outputFormat: "jpeg",
        seed: 7,
        imageUrls: ["https://v3b.fal.media/files/a.png"],
      },
      DEFAULT_IMAGE_ENDPOINT_EDIT,
    );
    expect(input).toMatchObject({
      prompt: "a cup",
      aspect_ratio: "16:9",
      resolution: "2K",
      output_format: "jpeg",
      num_images: 1,
      seed: 7,
      image_urls: ["https://v3b.fal.media/files/a.png"],
    });
  });
});

describe("model-specific payloads", () => {
  const settings = {
    prompt: "a cup",
    aspectRatio: "16:9",
    resolution: "2K",
    outputFormat: "png",
    seed: 42,
    imageUrls: [] as string[],
  };

  it("sends only FLUX settings and selects the matching edit endpoint", () => {
    const endpoint = falModelForKind("GENERATE", "flux-2-pro");
    expect(buildFalInput(settings, endpoint)).toEqual({
      prompt: "a cup",
      image_size: { width: 2048, height: 1152 },
      output_format: "png",
      seed: 42,
    });
    const edit = falModelForKind("EDIT", "flux-2-pro");
    expect(edit).toBe("fal-ai/flux-2-pro/edit");
    expect(
      buildFalInput(
        { ...settings, imageUrls: ["https://v3.fal.media/reference.png"] },
        edit,
      ),
    ).toHaveProperty("image_urls", ["https://v3.fal.media/reference.png"]);
    expect(queueRequestModel(edit)).toBe(endpoint);
  });

  it("sends Ideogram Refine to /remix with image_url and strength, not image_urls", () => {
    const model = imageModel("ideogram-v3");
    expect(model.editEndpoint).toBe("fal-ai/ideogram/v3/remix");
    expect(model.inpaintEndpoint).toBe("fal-ai/ideogram/v3/edit");
    expect(model.maxReferences).toBe(4);
    expect(falModelForKind("EDIT", model.id)).toBe("fal-ai/ideogram/v3/remix");
    expect(
      buildFalInput(
        { ...settings, imageUrls: ["https://v3.fal.media/ad.png"] },
        falModelForKind("EDIT", model.id),
      ),
    ).toEqual({
      prompt: settings.prompt,
      image_size: { width: 2048, height: 1152 },
      num_images: 1,
      seed: 42,
      image_url: "https://v3.fal.media/ad.png",
      strength: IDEOGRAM_REMIX_STRENGTH,
    });
  });

  it("puts extra Ideogram Refine references in image_urls as style refs", () => {
    expect(
      buildFalInput(
        {
          ...settings,
          imageUrls: [
            "https://v3.fal.media/ad.png",
            "https://v3.fal.media/style.png",
          ],
        },
        falModelForKind("EDIT", "ideogram-v3"),
      ),
    ).toMatchObject({
      image_url: "https://v3.fal.media/ad.png",
      image_urls: ["https://v3.fal.media/style.png"],
      strength: IDEOGRAM_REMIX_STRENGTH,
    });
  });

  it("sends Ideogram lettering to /edit with image_url and mask_url, not image_urls", () => {
    const endpoint = falModelForLettering("ideogram-v3");
    expect(endpoint).toBe("fal-ai/ideogram/v3/edit");
    expect(
      buildFalInput(
        {
          ...settings,
          imageUrls: ["https://v3.fal.media/ad.png"],
          maskUrl: "https://v3.fal.media/headline-mask.png",
        },
        endpoint,
      ),
    ).toEqual({
      prompt: settings.prompt,
      num_images: 1,
      seed: 42,
      image_url: "https://v3.fal.media/ad.png",
      mask_url: "https://v3.fal.media/headline-mask.png",
      enable_prompt_expansion: false,
    });
  });

  it("refuses to submit Ideogram lettering without a mask", () => {
    expect(() =>
      buildFalInput(
        { ...settings, imageUrls: ["https://v3.fal.media/ad.png"] },
        falModelForLettering("ideogram-v3"),
      ),
    ).toThrow(/mask/);
  });

  it("uses Gemini Pro settings and bounds generated image count", () => {
    expect(
      buildFalInput(settings, falModelForKind("GENERATE", "gemini-pro")),
    ).toMatchObject({
      aspect_ratio: "16:9",
      resolution: "2K",
      num_images: 1,
      limit_generations: true,
    });
  });

  it("sends Recraft vector brand colors as RGB and reserves prompt space for the brief", () => {
    const brief = "An icon.\n\nBrief:\nA red fox.";
    const prompt = `${brief}\n\nFollow this project's brand.\n\n${"x".repeat(10000)}`;
    const input = buildFalInput(
      {
        ...settings,
        prompt,
        seed: null,
        brandColors: ["#aBc", "#0011ff", "invalid"],
      },
      "fal-ai/recraft/v4.1/text-to-vector",
    );
    expect(input).toEqual({
      prompt: expect.stringContaining(brief),
      image_size: { width: 2048, height: 1152 },
      colors: [
        { r: 170, g: 187, b: 204 },
        { r: 0, g: 17, b: 255 },
      ],
    });
    expect(input.prompt).toHaveLength(10000);
  });

  it("fits Recraft V3's 1000-character prompt limit without losing the branded brief", () => {
    const brief = "A red ceramic mug on a linen tablecloth.";
    const brand = `Follow this project's brand.\n\nPalette: red, cream.\n\n${"Brand context. ".repeat(100)}`;
    const input = buildFalInput(
      { ...settings, seed: null, prompt: `${brand}\n\nBrief:\n${brief}` },
      "fal-ai/recraft/v3/text-to-image",
    );
    expect(input).toEqual({
      prompt: expect.any(String),
      image_size: { width: 2048, height: 1152 },
    });
    expect(input.prompt).toHaveLength(1000);
    expect(input.prompt).toContain("Palette: red, cream.");
    expect(input.prompt).toContain(`\n\nBrief:\n${brief}`);
  });

  it("bounds long Recraft V3 briefs without splitting Unicode characters", () => {
    const brief = "🪴".repeat(1001);
    for (const prompt of [
      brief,
      `Follow this project's brand.\n\nBrand context.\n\nBrief:\n${brief}`,
    ]) {
      expect(
        buildFalInput(
          { ...settings, seed: null, prompt },
          "fal-ai/recraft/v3/text-to-image",
        ).prompt,
      ).toBe("🪴".repeat(1000));
    }
  });

  it("keeps the start of an unbranded Recraft prompt containing a Brief heading", () => {
    const prompt = `${"A scene with ceramic mugs. ".repeat(40)}\n\nBrief:\nAdd soft lighting.`;
    expect(
      buildFalInput(
        { ...settings, seed: null, prompt },
        "fal-ai/recraft/v3/text-to-image",
      ).prompt,
    ).toBe(prompt.slice(0, 1000));
  });

  it("leaves short Recraft prompts and other models' long prompts intact", () => {
    expect(
      buildFalInput(
        { ...settings, seed: null },
        "fal-ai/recraft/v3/text-to-image",
      ).prompt,
    ).toBe(settings.prompt);
    const prompt = "A long creative brief. ".repeat(100);
    expect(
      buildFalInput(
        { ...settings, prompt },
        falModelForKind("GENERATE", "gemini-pro"),
      ).prompt,
    ).toBe(prompt);
  });

  it("rejects references on a generation endpoint rather than silently dropping them", () => {
    expect(() =>
      buildFalInput(
        { ...settings, imageUrls: ["https://v3.fal.media/ref.png"] },
        DEFAULT_IMAGE_ENDPOINT_GENERATE,
      ),
    ).toThrow("edit endpoint");
    expect(() => buildFalInput(settings, DEFAULT_IMAGE_ENDPOINT_EDIT)).toThrow(
      "edit endpoint",
    );
  });
});

describe("falModelForKind", () => {
  it("sends a refinement to the endpoint that accepts a reference", () => {
    expect(falModelForKind("EDIT")).toBe("meta/muse-image/edit");
    expect(falModelForKind("GENERATE")).toBe("meta/muse-image/text-to-image");
    expect(falModelForKind("EDIT", "gemini-flash")).toBe(
      DEFAULT_IMAGE_ENDPOINT_EDIT,
    );
  });
});

describe("submitToQueue outcome classification", () => {
  it("treats a 4xx as a definite refusal, which is safe to retry", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("bad prompt", { status: 422 })),
    );
    await expect(
      submitToQueue({
        model: DEFAULT_IMAGE_ENDPOINT_GENERATE,
        input: {},
        webhookUrl: null,
      }),
    ).resolves.toMatchObject({ kind: "rejected", status: 422 });
    vi.unstubAllGlobals();
  });

  it("treats a 5xx as uncertain, because it may have been enqueued", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 503 })),
    );
    await expect(
      submitToQueue({
        model: DEFAULT_IMAGE_ENDPOINT_GENERATE,
        input: {},
        webhookUrl: null,
      }),
    ).resolves.toMatchObject({ kind: "uncertain" });
    vi.unstubAllGlobals();
  });

  it("treats a transport failure as uncertain", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("socket hang up");
      }),
    );
    await expect(
      submitToQueue({
        model: DEFAULT_IMAGE_ENDPOINT_GENERATE,
        input: {},
        webhookUrl: null,
      }),
    ).resolves.toMatchObject({ kind: "uncertain", message: "socket hang up" });
    vi.unstubAllGlobals();
  });

  it("treats a 2xx with no request id as uncertain rather than queued", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({}, { status: 200 })),
    );
    await expect(
      submitToQueue({
        model: DEFAULT_IMAGE_ENDPOINT_GENERATE,
        input: {},
        webhookUrl: null,
      }),
    ).resolves.toMatchObject({ kind: "uncertain" });
    vi.unstubAllGlobals();
  });

  it("registers a webhook only when one is supplied", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: URL) => {
        calls.push(url.toString());
        return Response.json({ request_id: "r1" }, { status: 200 });
      }),
    );
    await submitToQueue({
      model: DEFAULT_IMAGE_ENDPOINT_GENERATE,
      input: {},
      webhookUrl: "https://core.example.com/webhooks/fal/image-jobs",
    });
    await submitToQueue({
      model: DEFAULT_IMAGE_ENDPOINT_GENERATE,
      input: {},
      webhookUrl: null,
    });
    expect(calls[0]).toContain("fal_webhook=");
    expect(calls[1]).not.toContain("fal_webhook=");
    vi.unstubAllGlobals();
  });
});

describe("fetchQueueStatus", () => {
  it("polls the base model id for a variant endpoint", async () => {
    const seen: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        seen.push(url);
        return Response.json({ status: "IN_QUEUE", queue_position: 2 });
      }),
    );
    await expect(
      fetchQueueStatus({ model: DEFAULT_IMAGE_ENDPOINT_EDIT, requestId: "r1" }),
    ).resolves.toEqual({ kind: "in_queue", queuePosition: 2 });
    expect(seen[0]).toBe(
      `https://queue.fal.run/${DEFAULT_IMAGE_ENDPOINT_GENERATE}/requests/r1/status`,
    );
    vi.unstubAllGlobals();
  });
});

describe("parseMedia", () => {
  it("reads a cut-out's two videos, colour then alpha", () => {
    expect(
      parseMedia({
        video: [
          { url: "https://v3b.fal.media/files/a_color.mp4" },
          { url: "https://v3b.fal.media/files/a_alpha.mp4" },
        ],
      }).map((file) => file.url),
    ).toEqual([
      "https://v3b.fal.media/files/a_color.mp4",
      "https://v3b.fal.media/files/a_alpha.mp4",
    ]);
  });

  it("reads the payload shape the provider actually returns", () => {
    expect(
      parseMedia({
        images: [
          {
            url: "https://v3b.fal.media/files/a.png",
            width: 1024,
            height: 1024,
            content_type: "image/png",
          },
        ],
        description: "a cup",
      }),
    ).toEqual([
      {
        url: "https://v3b.fal.media/files/a.png",
        width: 1024,
        height: 1024,
        contentType: "image/png",
      },
    ]);
  });

  it("tolerates a payload with no dimensions, which this model sometimes sends", () => {
    expect(
      parseMedia({ images: [{ url: "https://v3b.fal.media/files/a.png" }] }),
    ).toEqual([
      {
        url: "https://v3b.fal.media/files/a.png",
        width: null,
        height: null,
        contentType: null,
      },
    ]);
  });

  it("ignores anything that is not a usable image entry", () => {
    expect(parseMedia({ images: [null, {}, { url: "" }] })).toEqual([]);
    expect(parseMedia(null)).toEqual([]);
  });
});

describe("media URL allow-list", () => {
  it("accepts the provider's media hosts over https", () => {
    expect(isAllowedMediaUrl("https://v3b.fal.media/files/a.png")).toBe(true);
    expect(isAllowedMediaUrl("https://rest.fal.ai/x")).toBe(true);
  });

  it("refuses anything else", () => {
    // The URL comes from a provider payload, so it is input. Without this an
    // attacker-shaped payload could have Core fetch an internal address and
    // write the response into blob storage.
    expect(isAllowedMediaUrl("http://v3b.fal.media/a.png")).toBe(false);
    expect(isAllowedMediaUrl("https://169.254.169.254/latest/meta-data")).toBe(
      false,
    );
    expect(isAllowedMediaUrl("https://fal.media.evil.test/a.png")).toBe(false);
    expect(isAllowedMediaUrl("file:///etc/passwd")).toBe(false);
    expect(isAllowedMediaUrl("not a url")).toBe(false);
  });
});

describe("downloadMedia", () => {
  it("refuses a URL outside the allow-list before making any request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      downloadMedia("https://internal.test/a.png", 1024),
    ).rejects.toThrow(/allowed provider host/);
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("re-checks every redirect hop", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://169.254.169.254/latest/meta-data" },
          }),
      ),
    );
    // A permitted host must not be able to bounce us somewhere else.
    await expect(
      downloadMedia("https://v3b.fal.media/files/a.png", 1024),
    ).rejects.toThrow(/allowed provider host/);
    vi.unstubAllGlobals();
  });

  it("stops a redirect loop without resetting the download timeout", async () => {
    const signals = new Set<AbortSignal | null | undefined>();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        signals.add(init.signal);
        return new Response(null, {
          status: 302,
          headers: { location: "https://v3b.fal.media/files/loop.png" },
        });
      }),
    );
    await expect(
      downloadMedia("https://v3b.fal.media/files/a.png", 1024),
    ).rejects.toThrow(/too many redirects/);
    expect([...signals]).toEqual([expect.any(AbortSignal)]);
    vi.unstubAllGlobals();
  });

  it("stops reading once the limit is passed, without trusting content-length", async () => {
    let produced = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        produced += 1;
        controller.enqueue(new Uint8Array(64));
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(body, {
            status: 200,
            // Understates the real size on purpose.
            headers: { "content-length": "8", "content-type": "image/png" },
          }),
      ),
    );

    await expect(
      downloadMedia("https://v3b.fal.media/files/a.png", 128),
    ).rejects.toThrow(/larger than 128 bytes/);
    // Enforced as bytes arrive: a lying header cannot make Core buffer an
    // unbounded response first and check afterwards.
    expect(produced).toBeLessThan(10);
    vi.unstubAllGlobals();
  });

  it("refuses a declared size over the limit as a verdict, not an outage", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(new Uint8Array(8), {
            status: 200,
            headers: { "content-length": "4096", "content-type": "image/png" },
          }),
      ),
    );

    const refused = await downloadMedia(
      "https://v3b.fal.media/files/a.png",
      128,
    ).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(MediaRefusedError);
    expect((refused as MediaRefusedError).declaredBytes).toBe(4096);
    vi.unstubAllGlobals();
  });

  it.each([
    ["an empty answer", () => new Response(null, { status: 204 })],
    [
      "a redirect without a location",
      () => new Response(null, { status: 302 }),
    ],
  ])("keeps %s retryable", async (_name, answer) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answer()),
    );

    const failed = await downloadMedia(
      "https://v3b.fal.media/files/a.png",
      128,
    ).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(Error);
    expect(failed).not.toBeInstanceOf(MediaRefusedError);
    vi.unstubAllGlobals();
  });

  it("keeps a failed HTTP status retryable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 503 })),
    );

    const failed = await downloadMedia(
      "https://v3b.fal.media/files/a.png",
      128,
    ).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(Error);
    expect(failed).not.toBeInstanceOf(MediaRefusedError);
    vi.unstubAllGlobals();
  });

  it("returns the bytes when they fit", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(new Uint8Array([1, 2, 3]), {
            status: 200,
            headers: { "content-type": "image/png" },
          }),
      ),
    );
    await expect(
      downloadMedia("https://v3b.fal.media/files/a.png", 1024),
    ).resolves.toMatchObject({ contentType: "image/png" });
    vi.unstubAllGlobals();
  });
});
