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

  it("keeps both the initial request and Seedance fallback text-only", async () => {
    generateVideoMock
      .mockRejectedValueOnce(
        new APICallError({
          message: "Invalid prompt",
          url: "https://ai-gateway.vercel.sh",
          requestBodyValues: {},
          statusCode: 400,
        }),
      )
      .mockResolvedValueOnce({
        videos: [{ uint8Array: Buffer.from("new shot") }],
      });
    const legacy = {
      prompt: "Vertical pan",
      aspectRatio: "9:16" as const,
      reference: { data: Buffer.from("foreign"), mediaType: "video/mp4" },
    };
    const result = await generateGatewayVideoClip(legacy);
    expect(result.modelId).toBe("bytedance/seedance-2.5-flash");
    expect(generateVideoMock).toHaveBeenCalledTimes(2);
    for (const [request] of generateVideoMock.mock.calls) {
      expect(request.prompt).toBe("Vertical pan");
      expect(request).not.toHaveProperty("inputReferences");
      expect(request).not.toHaveProperty("frameImages");
      expect(request).not.toHaveProperty("reference");
    }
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
