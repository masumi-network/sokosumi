import { describe, expect, it } from "vitest";

import { ComposioApiError } from "@/clients/composio.client";
import { ComposioToolError } from "@/clients/social-post-providers/tools";

import {
  classifyPublishError,
  DAILY_QUOTA_KIND,
  isConnectionGone,
  shouldRequestReauthorization,
  YOUTUBE_DAILY_LIMIT_SUMMARY,
} from "./social-post-publish-errors";

describe("classifyPublishError", () => {
  it.each([
    [
      "Composio 429",
      new ComposioApiError(429, undefined, "publish X post failed (429)"),
      { kind: "rate_limited", transient: true },
    ],
    [
      "Composio 500",
      new ComposioApiError(500, undefined, "publish X post failed (500)"),
      { kind: "provider_unavailable", transient: true },
    ],
    [
      "Composio 502",
      new ComposioApiError(502, undefined, "publish X post failed (502)"),
      { kind: "provider_unavailable", transient: true },
    ],
    [
      "Composio timeout",
      new ComposioApiError(503, undefined, "Composio API timed out"),
      { kind: "timeout", transient: true },
    ],
    [
      "Composio 503",
      new ComposioApiError(503, undefined, "publish X post failed (503)"),
      { kind: "provider_unavailable", transient: true },
    ],
    [
      "Composio 401",
      new ComposioApiError(401, undefined, "publish X post failed (401)"),
      { kind: "unauthorized", transient: false },
    ],
    [
      "Composio 403",
      new ComposioApiError(403, undefined, "publish X post failed (403)"),
      { kind: "unauthorized", transient: false },
    ],
    [
      "Composio 400",
      new ComposioApiError(400, undefined, "publish X post failed (400)"),
      { kind: "rejected", transient: false },
    ],
    [
      "tool rate limit",
      new ComposioToolError({
        message: "X publish failed",
        providerMessage: "Too Many Requests: rate limit exceeded",
        providerStatus: 429,
      }),
      { kind: "rate_limited", transient: true },
    ],
    [
      "tool 429 status",
      new ComposioToolError({
        message: "X publish failed",
        providerMessage: "Request failed with status 429",
      }),
      { kind: "rate_limited", transient: true },
    ],
    [
      "tool 503",
      new ComposioToolError({
        message: "X publish failed",
        providerMessage: "Service unavailable (503)",
      }),
      { kind: "provider_unavailable", transient: true },
    ],
    [
      "tool temporarily",
      new ComposioToolError({
        message: "X publish failed",
        providerMessage: "The service is temporarily unavailable",
      }),
      { kind: "provider_unavailable", transient: true },
    ],
    [
      "tool timeout",
      new ComposioToolError({
        message: "X publish failed",
        providerMessage: "Upstream request timeout",
      }),
      { kind: "timeout", transient: true },
    ],
    [
      "tool rejected",
      new ComposioToolError({
        message: "X publish failed",
        providerMessage:
          "You are not allowed to create a Tweet with duplicate content.",
        providerStatus: 403,
      }),
      { kind: "rejected", transient: false },
    ],
    [
      "tool without provider message",
      new ComposioToolError({ message: "X publish returned no post id" }),
      { kind: "rejected", transient: false },
    ],
    [
      "unknown error",
      new TypeError("fetch failed"),
      { kind: "unknown", transient: true },
    ],
    ["non-error value", "boom", { kind: "unknown", transient: true }],
  ])("classifies %s", (_name, error, expected) => {
    expect(classifyPublishError(error, "x")).toMatchObject(expected);
  });

  it.each([401, 403])(
    "classifies X media-upload %s as unauthorized",
    (status) => {
      for (const message of [
        "X refused the image upload",
        "X refused the media upload",
        "X refused the media status check",
      ]) {
        expect(
          classifyPublishError(
            new ComposioToolError({ message, providerStatus: status }),
            "x",
          ),
        ).toMatchObject({ kind: "unauthorized", transient: false });
      }
    },
  );

  it.each([401, 403])(
    "recognizes X upload %s in a tool's text error",
    (status) => {
      expect(
        classifyPublishError(
          new ComposioToolError({
            message: "X refused the image upload",
            providerMessage: `${status} Client Error`,
          }),
          "x",
        ),
      ).toMatchObject({ kind: "unauthorized", transient: false });
    },
  );

  it.each([
    "The image type was rejected. Try a JPEG or PNG image.",
    "The image file is too large. Use an image under 5 MB.",
    "The image upload request has invalid parameters. Try again or use a different image.",
    "The image file is invalid or damaged. Try a different image.",
    "The image file is missing. Attach it again.",
  ])("keeps a known X image 403 rejection connected: %s", (reason) => {
    const message = `X could not upload the image (403): ${reason}`;
    for (const error of [
      new ComposioApiError(403, undefined, message),
      new ComposioToolError({
        message,
        providerMessage: reason,
        providerStatus: 403,
      }),
    ]) {
      const classified = classifyPublishError(error, "x");
      expect(classified).toEqual({
        kind: "rejected",
        transient: false,
        summary: message,
      });
      expect(shouldRequestReauthorization(error, classified)).toBe(false);
    }
  });

  it.each([
    [401, "unauthorized", false],
    [429, "rate_limited", true],
    [503, "provider_unavailable", true],
  ] as const)(
    "uses nested X image status %s instead of the HTTP wrapper",
    (providerStatus, kind, transient) => {
      const error = new ComposioApiError(
        400,
        undefined,
        `X could not upload the image (${providerStatus}): The upload service could not accept the image. Try again or use a different image.`,
        providerStatus,
      );
      const classified = classifyPublishError(error, "x");
      expect(classified).toMatchObject({ kind, transient });
      expect(shouldRequestReauthorization(error, classified)).toBe(false);
    },
  );

  it.each([
    [
      "The X connection is unauthorized or missing permission to upload images. Reconnect it and try again.",
      "unauthorized",
      false,
    ],
    [
      "X's upload rate limit was reached. Try again later.",
      "rate_limited",
      true,
    ],
    ["The image upload timed out. Try again later.", "timeout", true],
    [
      "The image upload service is temporarily unavailable. Try again later.",
      "provider_unavailable",
      true,
    ],
  ] as const)(
    "preserves a canonical X image reason behind HTTP 400: %s",
    (reason, kind, transient) => {
      expect(
        classifyPublishError(
          new ComposioApiError(
            400,
            undefined,
            `X could not upload the image (400): ${reason}`,
          ),
          "x",
        ),
      ).toMatchObject({ kind, transient });
    },
  );

  it("keeps X media-upload 400 failures out of unauthorized classification", () => {
    expect(
      classifyPublishError(
        new ComposioToolError({
          message: "upload X image failed (400)",
          providerStatus: 400,
          providerMessage: "Invalid image",
        }),
        "x",
      ),
    ).toMatchObject({ kind: "rejected", transient: false });
  });

  it("reads X's spend cap as our posting paused, in our words, and retries", () => {
    const classified = classifyPublishError(
      new ComposioToolError({
        message: "X publish failed",
        providerMessage:
          'Request failed error: `{"detail":"Your monthly spend cap has been reached.","status":403}`',
        providerStatus: 403,
      }),
      "x",
    );
    expect(classified).toEqual({
      kind: "platform_paused",
      transient: true,
      summary: "X paused our posting for now. We try again every hour.",
    });
    // Never the cap itself, which the owner cannot raise.
    expect(classified.summary).not.toMatch(/cap/i);
    expect(
      classifyPublishError(
        new ComposioApiError(
          429,
          undefined,
          "UsageCapExceeded: Usage cap exceeded",
        ),
        "x",
      ),
    ).toMatchObject({ kind: "platform_paused", transient: true });
  });

  it("keeps a non-authentication 403 rejection from another provider", () => {
    expect(
      classifyPublishError(
        new ComposioToolError({
          message: "YouTube refused the upload",
          providerMessage: "invalidVideoMetadata",
          providerStatus: 403,
        }),
        "youtube",
      ),
    ).toMatchObject({ kind: "rejected", transient: false });
  });

  it("waits out YouTube's daily upload quota instead of failing", () => {
    for (const [providerStatus, providerMessage] of [
      [
        429,
        `YouTube API did not provide upload URL. Status: 429. Response: { "error": { "code": 429, "message": "Quota exceeded for quota metric 'Video Uploads' and limit 'Video Uploads per day'" } }`,
      ],
      [403, "quotaExceeded"],
    ] as const) {
      expect(
        classifyPublishError(
          new ComposioToolError({
            message: "YouTube refused the upload",
            providerMessage,
            providerStatus,
          }),
          "youtube",
        ),
      ).toEqual({
        kind: DAILY_QUOTA_KIND,
        transient: true,
        summary: YOUTUBE_DAILY_LIMIT_SUMMARY,
      });
    }
    // Google's per-minute limit keeps the short retries.
    expect(
      classifyPublishError(
        new ComposioToolError({
          message: "YouTube rejected the post",
          providerMessage:
            "Quota exceeded for quota metric 'Queries' and limit 'Queries per minute' of service 'youtube.googleapis.com'",
          providerStatus: 429,
        }),
        "youtube",
      ),
    ).toMatchObject({ kind: "rate_limited", transient: true });
    // Another network's rate limit keeps its usual retries.
    expect(
      classifyPublishError(
        new ComposioToolError({
          message: "X refused the post",
          providerMessage: "Quota exceeded",
          providerStatus: 429,
        }),
        "x",
      ),
    ).toMatchObject({ kind: "rate_limited" });
  });

  it("recognizes missing publishing permission without a status", () => {
    expect(
      classifyPublishError(
        new ComposioToolError({
          message: "X refused the post",
          providerMessage: "Missing permission to publish",
        }),
        "x",
      ),
    ).toMatchObject({ kind: "unauthorized", transient: false });
  });

  it("summarizes a tool error with the provider status and message", () => {
    const result = classifyPublishError(
      new ComposioToolError({
        message: "X publish failed",
        providerMessage: "Duplicate content",
        providerStatus: 403,
      }),
      "x",
    );

    expect(result.summary).toBe("X rejected the post (403): Duplicate content");
  });

  it("puts Composio's error text after the failed step", () => {
    const result = classifyPublishError(
      new ComposioApiError(
        400,
        undefined,
        "publish X post failed (400)",
        null,
        "Tool arguments are invalid",
      ),
      "x",
    );

    expect(result).toEqual({
      kind: "rejected",
      transient: false,
      summary: "publish X post failed (400): Tool arguments are invalid",
    });
  });

  it("summarizes a Composio API error by its message", () => {
    const result = classifyPublishError(
      new ComposioApiError(429, undefined, "publish X post failed (429)"),
      "x",
    );

    expect(result.summary).toBe("publish X post failed (429)");
  });

  it("keeps the summary short and free of newlines", () => {
    const result = classifyPublishError(
      new ComposioToolError({
        message: "X publish failed",
        providerMessage: `line one\n${"x".repeat(400)}`,
      }),
      "x",
    );

    expect(result.summary).not.toContain("\n");
    expect(result.summary.length).toBeLessThanOrEqual(300);
  });

  it("falls back to a generic summary for unknown errors", () => {
    expect(classifyPublishError(new Error(""), "x").summary).toBe(
      "Unexpected error while publishing",
    );
    expect(classifyPublishError(null, "x").summary).toBe(
      "Unexpected error while publishing",
    );
  });
});

describe("a connected account that is gone", () => {
  const gone = {
    kind: "connection_gone",
    transient: false,
    summary:
      "X needs reconnecting in Channels. This post goes out after you reconnect.",
  };

  it.each([
    [
      "the production message",
      new ComposioApiError(
        400,
        undefined,
        "upload X video or GIF failed (400)",
        null,
        "No active connection found for toolkit(s) 'twitter' in this session.",
      ),
    ],
    [
      "a connected account that was not found",
      new ComposioApiError(
        404,
        undefined,
        "create X post session failed (404)",
        null,
        "Connected account ca_123 not found",
      ),
    ],
    [
      "Composio's error code",
      new ComposioApiError(
        400,
        undefined,
        "create X post session failed (400)",
        null,
        "ConnectedAccountNotFound",
      ),
    ],
    [
      "a connected account that is not active",
      new ComposioApiError(
        400,
        undefined,
        "publish X post failed (400)",
        null,
        "Connected account is not active",
      ),
    ],
    [
      "an expired connected account",
      new ComposioApiError(
        400,
        undefined,
        "create X post session failed (400)",
        null,
        "Connected account is not active (status: EXPIRED). Bearer [redacted]",
      ),
    ],
    [
      "a disabled connected account reported by the tool",
      new ComposioToolError({
        message: "X publish failed",
        providerMessage: "Connected account is disabled",
      }),
    ],
  ])("%s asks for a reconnect", (_name, error) => {
    const classified = classifyPublishError(error, "x");
    expect(classified).toEqual(gone);
    expect(isConnectionGone(error)).toBe(true);
    expect(shouldRequestReauthorization(error, classified)).toBe(true);
  });

  it("names the network in the owner's words", () => {
    expect(
      classifyPublishError(
        new ComposioApiError(
          400,
          undefined,
          "publish LinkedIn post failed (400)",
          null,
          "No active connection found for toolkit(s) 'linkedin' in this session.",
        ),
        "linkedin",
      ).summary,
    ).toBe(
      "LinkedIn needs reconnecting in Channels. This post goes out after you reconnect.",
    );
  });

  it.each([
    [
      "an unrelated 400",
      new ComposioApiError(
        400,
        undefined,
        "publish X post failed (400)",
        null,
        "Tweet text is too long",
      ),
    ],
    [
      "a missing media file",
      new ComposioApiError(
        400,
        undefined,
        "upload X video or GIF failed (400)",
        null,
        "Media not found",
      ),
    ],
    [
      "a provider rejection",
      new ComposioToolError({
        message: "X publish failed",
        providerMessage: "Unprocessable entity",
        providerStatus: 422,
      }),
    ],
  ])("%s stays a rejection", (_name, error) => {
    const classified = classifyPublishError(error, "x");
    expect(classified).toMatchObject({ kind: "rejected", transient: false });
    expect(isConnectionGone(error)).toBe(false);
    expect(shouldRequestReauthorization(error, classified)).toBe(false);
  });

  it("is not read from an error that is not Composio's", () => {
    expect(isConnectionGone(new Error("No active connection found"))).toBe(
      false,
    );
  });
});

describe("shouldRequestReauthorization", () => {
  it.each([
    [
      "provider 401",
      new ComposioToolError({
        message: "LinkedIn publish failed",
        providerMessage: "Invalid access token",
        providerStatus: 401,
      }),
      true,
    ],
    [
      "provider token expired",
      new ComposioToolError({
        message: "X publish failed",
        providerMessage: "The token expired",
      }),
      true,
    ],
    [
      "provider rejection",
      new ComposioToolError({
        message: "X publish failed",
        providerMessage: "Unprocessable entity",
        providerStatus: 422,
      }),
      false,
    ],
    [
      "Composio 401",
      new ComposioApiError(401, undefined, "publish X post failed (401)"),
      false,
    ],
    [
      "Composio 403",
      new ComposioApiError(403, undefined, "publish X post failed (403)"),
      false,
    ],
  ])("%s -> %s", (_name, error, expected) => {
    expect(
      shouldRequestReauthorization(error, classifyPublishError(error, "x")),
    ).toBe(expected);
  });
});
