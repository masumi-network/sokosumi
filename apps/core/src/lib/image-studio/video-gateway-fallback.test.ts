import { APICallError } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { generateVideoMock, videoFactoryMock, envState } = vi.hoisted(() => ({
  generateVideoMock: vi.fn(),
  videoFactoryMock: vi.fn((modelId: string) => ({ modelId })),
  envState: { AI_GATEWAY_API_KEY: "test-gateway-key" as string | undefined },
}));

vi.mock("@/config/env", () => ({
  getEnv: () => envState,
}));

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    experimental_generateVideo: generateVideoMock,
  };
});

vi.mock("@/lib/ai-gateway-purpose", () => ({
  aiGateway: () => ({
    video: videoFactoryMock,
  }),
}));

import {
  GATEWAY_VIDEO_FALLBACK_MODEL_ID,
  GatewayVideoError,
  generateGatewayVideoClip,
  isGatewayVideoFallbackAvailable,
} from "./video-gateway-fallback";

describe("video-gateway-fallback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    envState.AI_GATEWAY_API_KEY = "test-gateway-key";
  });

  it("reports availability from AI_GATEWAY_API_KEY", () => {
    expect(isGatewayVideoFallbackAvailable()).toBe(true);
    envState.AI_GATEWAY_API_KEY = undefined;
    expect(isGatewayVideoFallbackAvailable()).toBe(false);
  });

  it("generates an MP4 clip via Vercel AI Gateway and maps 4:5 to 9:16", async () => {
    const mp4 = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);
    generateVideoMock.mockResolvedValue({
      videos: [{ uint8Array: mp4, mediaType: "video/mp4" }],
      providerMetadata: { gateway: { cost: "0.7623" } },
    });

    const result = await generateGatewayVideoClip({
      prompt: "Warm editorial close-up of espresso pouring into ceramic",
      aspectRatio: "4:5",
      durationSeconds: 5,
    });

    expect(videoFactoryMock).toHaveBeenCalledWith(
      GATEWAY_VIDEO_FALLBACK_MODEL_ID,
    );
    expect(generateVideoMock).toHaveBeenCalledWith(
      expect.objectContaining({
        aspectRatio: "9:16",
        duration: 5,
        maxRetries: 0,
      }),
    );
    expect(result.bytes).toEqual(mp4);
    expect(result.costUsd).toBeCloseTo(0.7623, 5);
    expect(result.modelId).toBe(GATEWAY_VIDEO_FALLBACK_MODEL_ID);
  });

  it("keeps the reported cost without buying a second clip on empty media", async () => {
    generateVideoMock.mockResolvedValueOnce({
      videos: [],
      providerMetadata: { gateway: { cost: "0.18" } },
    });
    await expect(
      generateGatewayVideoClip({ prompt: "empty", aspectRatio: "9:16" }),
    ).rejects.toMatchObject({ mayHaveCharged: true, costUsd: 0.18 });
    expect(generateVideoMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["video/mp4", "[Video 1]"],
    ["image/jpeg", "[Image 1]"],
  ] as const)(
    "conditions a new shot with %s on Seedance only",
    async (mediaType, label) => {
      const reference = { data: Buffer.from("reference"), mediaType };
      generateVideoMock.mockResolvedValueOnce({
        videos: [{ uint8Array: Buffer.from("original shot") }],
        providerMetadata: { gateway: { cost: "0.84" } },
      });
      const result = await generateGatewayVideoClip({
        prompt: "Green tea being poured",
        aspectRatio: "9:16",
        reference,
      });
      expect(result.modelId).toBe("bytedance/seedance-2.5-flash");
      expect(result.costUsd).toBe(0.84);
      const [request] = generateVideoMock.mock.calls[0]!;
      expect(request).toMatchObject({
        inputReferences: [reference],
        duration: 5,
        resolution: "720x1280",
        generateAudio: false,
        maxRetries: 0,
      });
      expect(request.prompt).toContain(label);
      expect(request.prompt).toContain("Never reproduce");
      expect(request).not.toHaveProperty("frameImages");
    },
  );

  it("falls back to the text brief without the reference only after refusal", async () => {
    const reference = {
      data: Buffer.from("motion"),
      mediaType: "video/mp4" as const,
    };
    generateVideoMock
      .mockRejectedValueOnce(
        new APICallError({
          message: "Invalid reference",
          url: "https://ai-gateway.vercel.sh",
          requestBodyValues: {},
          statusCode: 400,
        }),
      )
      .mockResolvedValueOnce({
        videos: [{ uint8Array: Buffer.from("new clip") }],
      });
    const result = await generateGatewayVideoClip({
      prompt: "Sideways tracking",
      aspectRatio: "9:16",
      reference,
    });
    expect(result.modelId).toBe(GATEWAY_VIDEO_FALLBACK_MODEL_ID);
    const [fallback] = generateVideoMock.mock.calls[1]!;
    expect(fallback.prompt).toBe("Sideways tracking");
    expect(fallback).not.toHaveProperty("inputReferences");
    expect(generateVideoMock).toHaveBeenCalledTimes(2);
  });

  it("never returns the reference itself or pays again for an unusable result", async () => {
    const data = Buffer.from("motion");
    generateVideoMock.mockResolvedValueOnce({
      videos: [{ uint8Array: data }],
      providerMetadata: { gateway: { cost: "0.71" } },
    });
    await expect(
      generateGatewayVideoClip({
        prompt: "Slow zoom",
        aspectRatio: "9:16",
        reference: { data, mediaType: "video/mp4" },
      }),
    ).rejects.toMatchObject({ mayHaveCharged: true, costUsd: 0.71 });
    expect(generateVideoMock).toHaveBeenCalledTimes(1);
  });

  it("marks 4xx client refusals as mayHaveCharged=false and 5xx as true", async () => {
    generateVideoMock.mockRejectedValue(
      new APICallError({
        message: "Invalid prompt",
        url: "https://ai-gateway.vercel.sh",
        requestBodyValues: {},
        statusCode: 400,
      }),
    );
    await expect(
      generateGatewayVideoClip({
        prompt: "bad",
        aspectRatio: "9:16",
      }),
    ).rejects.toMatchObject({
      mayHaveCharged: false,
    });

    expect(generateVideoMock).toHaveBeenCalledTimes(2);
    generateVideoMock
      .mockClear()
      .mockRejectedValue(new Error("network timeout"));
    const caught = await generateGatewayVideoClip({
      prompt: "timeout",
      aspectRatio: "9:16",
    }).catch((err: unknown) => err);
    expect(caught).toBeInstanceOf(GatewayVideoError);
    expect(caught).toMatchObject({
      mayHaveCharged: true,
      modelId: GATEWAY_VIDEO_FALLBACK_MODEL_ID,
    });
    expect(generateVideoMock).toHaveBeenCalledTimes(1);
  });
});
