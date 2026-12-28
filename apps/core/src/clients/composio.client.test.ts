import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectedSocialIdentity } from "@/clients/composio.client";
import {
  PROJECT_SOCIAL_PROVIDERS,
  type ProjectSocialProvider,
} from "@/config/social-providers";
import {
  type SocialAccountPick,
  socialAccountChoiceId,
} from "@/helpers/social-account-choice";
import { coreLogEvents, expectCoreLogWhys } from "@/test/core-log";

const { getEnvMock, liveLoggerMock, logSetMock, ssrfSafeFetchMock } =
  vi.hoisted(() => {
    const logSetMock = vi.fn();
    return {
      getEnvMock: vi.fn(),
      liveLoggerMock: vi.fn((): { set: typeof logSetMock } | null => ({
        set: logSetMock,
      })),
      logSetMock,
      ssrfSafeFetchMock: vi.fn(),
    };
  });

// The real recorders keep their events at the drain seam.
vi.mock("@/lib/evlog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/evlog")>()),
  tryUseLiveLogger: liveLoggerMock,
}));
vi.mock("@sokosumi/net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/net")>()),
  ssrfSafeFetch: ssrfSafeFetchMock,
}));

vi.mock("@/config/env", () => ({ getEnv: getEnvMock }));

const input = {
  authConfigId: "ac_x",
  callbackUrl: "https://app.sokosumi.com/composio/callback",
  connectorUserId: "sokosumi:user:user_123",
  executorUserId: "sokosumi:project-executor:project_123",
};

describe("X image upload failures", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    getEnvMock.mockReturnValue({ COMPOSIO_API_KEY: "test-composio-key" });
  });

  it.each([
    [
      { error: { message: "Unsupported media type: image/webp" } },
      "The image type was rejected. Try a JPEG or PNG image.",
    ],
    [
      { error: { detail: [{ msg: "File size exceeds the upload limit" }] } },
      "The image file is too large. Use an image under 5 MB.",
    ],
    [
      { errors: [{ message: "Invalid image data" }] },
      "The image file is invalid or damaged. Try a different image.",
    ],
    [
      {
        detail: [
          {
            loc: ["body", "file", "mimetype"],
            msg: "Input should be 'image/jpeg' or 'image/png'",
            input: "private-rejected-value",
          },
        ],
      },
      "The image type was rejected. Try a JPEG or PNG image.",
    ],
    [
      { detail: [{ loc: ["body", "file"], msg: "Field required" }] },
      "The image file is missing. Attach it again.",
    ],
  ])("preserves a safe upload explanation from %j", async (body, reason) => {
    const { projectComposioResponse } = await import("./composio.client");
    const { classifyPublishError } = await import(
      "@/helpers/social-post-publish-errors"
    );
    const failure = await projectComposioResponse(
      Response.json(body, { status: 400 }),
      "upload X image",
    ).catch((error: unknown) => error);
    const message = `X could not upload the image (400): ${reason}`;
    expect(failure).toMatchObject({
      message,
      httpStatus: 400,
      body: undefined,
    });
    expect(classifyPublishError(failure, "x")).toEqual({
      kind: "rejected",
      transient: false,
      summary: message,
    });
    expect(logSetMock).toHaveBeenCalledWith({
      composio: expect.objectContaining({ reason }),
    });
    expect(JSON.stringify(logSetMock.mock.calls)).not.toContain(
      "private-rejected-value",
    );
  });

  it("keeps Composio's answer when the X connection is gone, so the post waits for a reconnect", async () => {
    const { projectComposioResponse } = await import("./composio.client");
    const { classifyPublishError } = await import(
      "@/helpers/social-post-publish-errors"
    );
    const failure = await projectComposioResponse(
      Response.json(
        {
          error: {
            message:
              "No active connection found for toolkit(s) 'twitter' in this session.",
          },
        },
        { status: 400 },
      ),
      "upload X image",
    ).catch((error: unknown) => error);

    expect(failure).toMatchObject({
      message: "upload X image failed (400)",
      httpStatus: 400,
    });
    expect(classifyPublishError(failure, "x")).toEqual({
      kind: "connection_gone",
      transient: false,
      summary:
        "X needs reconnecting in Channels. This post goes out after you reconnect.",
    });
  });

  it.each([
    { error: { message: "Unrecognized failure: secret-response" } },
    { error: { message: "Image dimensions too large" } },
    {
      request: { message: "Unsupported image type: secret-request" },
      error: { input: "File size too large: secret-input" },
    },
    "Unsupported media type: secret-plain-response",
  ])(
    "uses an honest fallback for unsafe or unknown details: %j",
    async (body) => {
      const { projectComposioResponse } = await import("./composio.client");
      const response =
        typeof body === "string"
          ? new Response(body, { status: 400 })
          : Response.json(body, { status: 400 });
      await expect(
        projectComposioResponse(response, "upload X image"),
      ).rejects.toMatchObject({
        message:
          "X could not upload the image (400): The upload service could not accept the image. Try again or use a different image.",
        body: undefined,
      });
      expect(JSON.stringify(logSetMock.mock.calls)).not.toContain("secret-");
    },
  );

  it.each([
    (problem: Record<string, unknown>) => problem,
    (problem: Record<string, unknown>) => JSON.stringify(problem),
    (problem: Record<string, unknown>) => ({
      data: { error: JSON.stringify({ response: problem }) },
    }),
    (problem: Record<string, unknown>) => ({ errors: [problem] }),
  ])("preserves only allowlisted X problem diagnostics", async (wrap) => {
    const { projectComposioResponse } = await import("./composio.client");
    const body = wrap({
      type: "https://api.x.com/2/problems/invalid-request",
      title: "Invalid Request",
      status: 400,
      detail: "One or more parameters to your request was invalid.",
      errors: [
        {
          message: "media contains private-error-value",
          parameters: { media: "private-parameter-value" },
        },
      ],
      request: { title: "private-request-value" },
    });
    const failure = await projectComposioResponse(
      Response.json(body, { status: 400 }),
      "upload X image",
    ).catch((error: unknown) => error);
    expect(failure).toMatchObject({
      message:
        "X could not upload the image (400, invalid-request): The image upload request has invalid parameters. Try again or use a different image.",
      httpStatus: 400,
      body: undefined,
    });
    expect(logSetMock).toHaveBeenCalledWith({
      composio: expect.objectContaining({
        providerStatus: 400,
        problem: { type: "invalid-request", title: "Invalid Request" },
        reason:
          "The image upload request has invalid parameters. Try again or use a different image.",
      }),
    });
    const retained = JSON.stringify([failure, logSetMock.mock.calls]);
    expect(retained).not.toContain("private-");
    expect(retained).not.toContain("One or more parameters");
    expect(retained).not.toContain("https://api.x.com");
  });

  it("drops free-form problem titles, types, statuses and validation values", async () => {
    const { composioXImageUploadFailure, projectComposioResponse } =
      await import("./composio.client");
    const body = {
      error: {
        title: "private-title",
        type: "https://api.x.com/2/problems/private-type",
        status: "400 private-status",
        detail: "private-detail",
        errors: [{ input: "private-input", parameters: "private-parameters" }],
      },
    };
    expect(composioXImageUploadFailure(body)).toEqual({
      reason:
        "The upload service could not accept the image. Try again or use a different image.",
      message:
        "X could not upload the image: The upload service could not accept the image. Try again or use a different image.",
      status: null,
    });
    const failure = await projectComposioResponse(
      Response.json(body, { status: 400 }),
      "upload X image",
    ).catch((error: unknown) => error);
    expect(JSON.stringify([failure, logSetMock.mock.calls])).not.toContain(
      "private-",
    );
  });

  it.each([
    [401, "unauthorized"],
    [429, "rate limit"],
    [408, "timed out"],
    [504, "timed out"],
  ])(
    "uses nested provider status %s for its safe reason",
    async (status, reason) => {
      const { composioXImageUploadFailure } = await import("./composio.client");
      const failure = composioXImageUploadFailure(
        {
          status: 400,
          data: JSON.stringify({ error: { response: { status } } }),
        },
        400,
      );
      expect(failure?.status).toBe(status);
      expect(failure?.reason).toContain(reason);
    },
  );

  it.each([401, 429, 503])(
    "retains provider status %s separately from an HTTP 400 wrapper",
    async (providerStatus) => {
      const { projectComposioResponse } = await import("./composio.client");
      const failure = await projectComposioResponse(
        Response.json(
          {
            error: {
              response: JSON.stringify({
                status: providerStatus,
                request: { token: "private-request-token" },
              }),
            },
          },
          { status: 400 },
        ),
        "upload X image",
      ).catch((error: unknown) => error);
      expect(failure).toMatchObject({
        httpStatus: 400,
        providerStatus,
        body: undefined,
        message: expect.stringContaining(`(${providerStatus})`),
      });
      expect(logSetMock).toHaveBeenCalledWith({
        composio: expect.objectContaining({
          upstreamStatus: 400,
          providerStatus,
        }),
      });
      expect(JSON.stringify([failure, logSetMock.mock.calls])).not.toContain(
        "private-request-token",
      );
    },
  );

  it("does not label a 403 parameter rejection as unauthorized", async () => {
    const { composioXImageUploadFailure } = await import("./composio.client");
    expect(
      composioXImageUploadFailure({
        status: 403,
        type: "https://api.x.com/2/problems/invalid-request",
        title: "Invalid Request",
      })?.reason,
    ).toBe(
      "The image upload request has invalid parameters. Try again or use a different image.",
    );
  });

  it("never retains secrets echoed inside a recognized provider message", async () => {
    const { projectComposioResponse } = await import("./composio.client");
    const secrets = ["short-secret", "bare-private-value", "alice@example.com"];
    const failure = await projectComposioResponse(
      Response.json(
        {
          error: {
            message: `Invalid MIME type; SOKOSUMI_API_KEY=${secrets[0]} Basic ${secrets[1]} ${secrets[2]}`,
            credentials: secrets,
          },
        },
        { status: 400 },
      ),
      "upload X image",
    ).catch((error: unknown) => error);
    expect(failure).toMatchObject({
      message:
        "X could not upload the image (400): The image type was rejected. Try a JPEG or PNG image.",
      body: undefined,
    });
    for (const secret of secrets) {
      expect(JSON.stringify(logSetMock.mock.calls)).not.toContain(secret);
      expect(String(failure)).not.toContain(secret);
    }
  });

  it.each([
    { error: { message: "Unsupported media type", status: 400 } },
    { data: { error: { message: "Unsupported media type", status: 400 } } },
    {
      data: {
        successful: false,
        error: { detail: [{ msg: "Unsupported media type" }], status: 400 },
      },
    },
  ])("also explains HTTP-200 failed upload envelopes: %j", async (body) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(body)));
    const { executeComposioTool } = await import(
      "@/clients/social-post-providers/tools"
    );
    const { classifyPublishError } = await import(
      "@/helpers/social-post-publish-errors"
    );
    const failure = await executeComposioTool({
      sessionId: "session-for-unit-test",
      toolSlug: "TWITTER_UPLOAD_MEDIA",
      arguments: {},
      context: "upload X image",
      refused: "X refused the image upload",
    }).catch((error: unknown) => error);
    expect(failure).toMatchObject({
      name: "ComposioToolError",
      providerStatus: 400,
    });
    expect(classifyPublishError(failure, "x")).toEqual({
      kind: "rejected",
      transient: false,
      summary:
        "X could not upload the image (400): The image type was rejected. Try a JPEG or PNG image.",
    });
    expect(logSetMock).toHaveBeenCalledWith({
      composio: expect.objectContaining({
        failure: "tool_error",
        reason: "The image type was rejected. Try a JPEG or PNG image.",
      }),
    });
  });

  it.each([
    [401, "Invalid access token while uploading media", "unauthorized", false],
    [403, "Missing permission to upload media", "unauthorized", false],
    [429, "Too many requests", "rate_limited", true],
    [null, "Upload timed out", "timeout", true],
    [503, "Service temporarily unavailable", "provider_unavailable", true],
    [
      null,
      "401 Client Error: invalid media credentials",
      "unauthorized",
      false,
    ],
    [null, "Missing permission for media_type", "unauthorized", false],
    [null, "missing_scope", "unauthorized", false],
    [null, "Rate limit exceeded for invalid media", "rate_limited", true],
    [null, "Missing image after the upload timed out", "timeout", true],
  ])(
    "preserves upload retry and reconnect classification for %s",
    async (status, message, kind, transient) => {
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValue(Response.json({ error: { message, status } })),
      );
      const { executeComposioTool } = await import(
        "@/clients/social-post-providers/tools"
      );
      const { classifyPublishError, shouldRequestReauthorization } =
        await import("@/helpers/social-post-publish-errors");
      const failure = await executeComposioTool({
        sessionId: "session-for-unit-test",
        toolSlug: "TWITTER_UPLOAD_MEDIA",
        arguments: {},
        context: "upload X image",
        refused: "X refused the image upload",
      }).catch((error: unknown) => error);
      const classification = classifyPublishError(failure, "x");
      expect(classification).toMatchObject({ kind, transient });
      expect(shouldRequestReauthorization(failure, classification)).toBe(
        kind === "unauthorized",
      );
    },
  );

  it("uses the safe fallback for an unsuccessful tool result without details", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ data: { successful: false } })),
    );
    const { executeComposioTool } = await import(
      "@/clients/social-post-providers/tools"
    );
    await expect(
      executeComposioTool({
        sessionId: "session-for-unit-test",
        toolSlug: "TWITTER_UPLOAD_MEDIA",
        arguments: {},
        context: "upload X image",
        refused: "X refused the image upload",
      }),
    ).rejects.toMatchObject({
      message:
        "X could not upload the image: The upload service could not accept the image. Try again or use a different image.",
    });
  });

  it("reads the explanation of a failed tool without an error field", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          data: { successful: false, message: "Unsupported image format" },
        }),
      ),
    );
    const { executeComposioTool } = await import(
      "@/clients/social-post-providers/tools"
    );
    await expect(
      executeComposioTool({
        sessionId: "session-for-unit-test",
        toolSlug: "TWITTER_UPLOAD_MEDIA",
        arguments: {},
        context: "upload X image",
        refused: "X refused the image upload",
      }),
    ).rejects.toMatchObject({
      message:
        "X could not upload the image: The image type was rejected. Try a JPEG or PNG image.",
    });
  });
});

describe("projectComposioResponse", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it("keeps Composio's sanitized error text for lastError and out of the log", async () => {
    const { projectComposioResponse } = await import("./composio.client");
    const { classifyPublishError } = await import(
      "@/helpers/social-post-publish-errors"
    );
    const failure = await projectComposioResponse(
      Response.json(
        {
          error: {
            message:
              "The media upload session expired. Bearer private-bearer-token",
          },
        },
        { status: 400 },
      ),
      "publish X post",
    ).catch((error: unknown) => error);
    expect(failure).toMatchObject({
      httpStatus: 400,
      message: "publish X post failed (400)",
      providerMessage: "The media upload session expired. Bearer [redacted]",
    });
    expect(classifyPublishError(failure, "x")).toEqual({
      kind: "rejected",
      transient: false,
      summary:
        "publish X post failed (400): The media upload session expired. Bearer [redacted]",
    });
    expect(logSetMock).toHaveBeenCalledWith({
      composio: {
        operation: "publish X post",
        failure: "http_error",
        upstreamStatus: 400,
        fields: [],
        reasons: ["expired"],
      },
    });
    expect(JSON.stringify(logSetMock.mock.calls)).not.toContain("Connected");
  });

  it("logs the failure on its own event once the request's event has emitted", async () => {
    liveLoggerMock.mockReturnValueOnce(null);
    const { projectComposioResponse } = await import("./composio.client");
    await expect(
      projectComposioResponse(
        Response.json(
          { error: { message: "Tool not found" } },
          { status: 400 },
        ),
        "publish X post",
      ),
    ).rejects.toMatchObject({
      httpStatus: 400,
      providerMessage: "Tool not found",
    });
    expect(logSetMock).not.toHaveBeenCalled();
    expect(coreLogEvents()).toEqual([
      expect.objectContaining({
        operation: "composio",
        composio: {
          operation: "publish X post",
          failure: "http_error",
          upstreamStatus: 400,
          fields: [],
          reasons: ["not_found"],
        },
      }),
    ]);
  });
});

describe("initiateComposioConnection", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    getEnvMock.mockReturnValue({
      COMPOSIO_API_BASE_URL: "https://backend.composio.dev",
      COMPOSIO_API_KEY: "test-composio-key",
    });
  });

  it("creates a connector-owned shared link with only the project executor in its ACL", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        connected_account_id: "ca_shared",
        redirect_url: "https://connect.composio.dev/shared-link",
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { initiateComposioConnection } = await import("./composio.client");
    await initiateComposioConnection({
      ...input,
      authConfigId: "ac_instagram",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      new URL("https://backend.composio.dev/api/v3.1/connected_accounts/link"),
      expect.objectContaining({ method: "POST" }),
    );
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).toEqual({
      auth_config_id: "ac_instagram",
      user_id: input.connectorUserId,
      callback_url: input.callbackUrl,
      experimental: {
        account_type: "SHARED",
        acl_config_for_shared: { allowed_user_ids: [input.executorUserId] },
      },
    });
  });

  it("creates a restricted identity session using the REST toolkit allowlist", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(async (request: URL, init: RequestInit) => {
        const url = request.toString();
        if (url.endsWith("/session")) {
          const body = JSON.parse(String(init.body));
          // REST requires an enable/disable object; the SDK array shorthand is invalid.
          if (Array.isArray(body.toolkits)) {
            return Response.json(
              { error: "Invalid toolkits" },
              { status: 400 },
            );
          }
          expect(body).toEqual({
            user_id: input.executorUserId,
            toolkits: { enable: ["twitter"] },
            connected_accounts: { twitter: ["ca_123"] },
            manage_connections: {
              enable: false,
              enable_connection_removal: false,
            },
            tools: { twitter: { enable: ["TWITTER_USER_LOOKUP_ME"] } },
            workbench: { enable: false, enable_proxy_execution: false },
            search: { enable: false },
            execute: { enable_multi_execute: false },
          });
          return Response.json({ session_id: "trs_123" }, { status: 201 });
        }
        if (url.endsWith("/trs_123/execute")) {
          expect(JSON.parse(String(init.body))).toEqual({
            tool_slug: "TWITTER_USER_LOOKUP_ME",
            arguments: {
              user_fields: ["name", "profile_image_url", "subscription_type"],
            },
          });
          return Response.json({
            data: { data: { id: "x_123", username: "alice" } },
            error: null,
          });
        }
        expect(url).toBe(
          "https://backend.composio.dev/api/v3.1/tool_router/session/trs_123",
        );
        expect(init.method).toBe("DELETE");
        return Response.json({});
      });
    vi.stubGlobal("fetch", fetchMock);
    const { getConnectedSocialIdentity } = await import("./composio.client");
    await expect(
      getConnectedSocialIdentity({
        provider: "x",
        connectedAccountId: "ca_123",
        executorUserId: input.executorUserId,
      }),
    ).resolves.toMatchObject({ id: "x_123", handle: "alice" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("logs safe rejection labels without retaining provider secrets", async () => {
    const secrets = [
      "test-composio-key",
      "private-session-token",
      "alice@example.com",
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              message: `Auth config not found: '${secrets[0]}' ${secrets[1]} ${secrets[2]}`,
              credentials: secrets,
            },
            request: {
              callback_url: `https://example.com/?token=${secrets[1]}`,
            },
          }),
          { status: 400 },
        ),
      ),
    );
    const { initiateComposioConnection } = await import("./composio.client");
    await expect(initiateComposioConnection(input)).rejects.toMatchObject({
      httpStatus: 400,
      body: undefined,
    });
    expect(logSetMock).toHaveBeenCalledWith({
      composio: {
        operation: "initiate Project social connection",
        failure: "http_error",
        upstreamStatus: 400,
        fields: ["auth_config_id"],
        reasons: ["not_found"],
      },
    });
    for (const secret of secrets)
      expect(JSON.stringify(logSetMock.mock.calls)).not.toContain(secret);
  });

  it("records validation field names but not rejected values", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            detail: [
              {
                loc: ["body", "callback_url"],
                msg: "Invalid value",
                input: "https://private.example/token",
              },
            ],
          }),
          { status: 422 },
        ),
      ),
    );
    const { initiateComposioConnection } = await import("./composio.client");
    await expect(initiateComposioConnection(input)).rejects.toMatchObject({
      httpStatus: 422,
    });
    expect(logSetMock).toHaveBeenCalledWith({
      composio: {
        operation: "initiate Project social connection",
        failure: "http_error",
        upstreamStatus: 422,
        fields: ["callback_url"],
        reasons: ["invalid"],
      },
    });
    expect(JSON.stringify(logSetMock.mock.calls)).not.toContain(
      "private.example",
    );
  });

  it("does not log arbitrary text from non-JSON failures", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response("secret-provider-response", { status: 400 }),
        ),
    );
    const { initiateComposioConnection } = await import("./composio.client");
    await expect(initiateComposioConnection(input)).rejects.toMatchObject({
      httpStatus: 400,
    });
    expect(logSetMock).toHaveBeenCalledWith({
      composio: {
        operation: "initiate Project social connection",
        failure: "http_error",
        upstreamStatus: 400,
        fields: [],
        reasons: [],
      },
    });
  });

  it("identifies missing configuration by presence only", async () => {
    getEnvMock.mockReturnValue({
      COMPOSIO_X_AUTH_CONFIG_ID: "private-config-id",
    });
    const { initiateComposioConnection } = await import("./composio.client");
    await expect(initiateComposioConnection(input)).rejects.toThrow(
      "COMPOSIO_API_KEY is not configured",
    );
    expect(logSetMock).toHaveBeenCalledWith({
      composio: {
        failure: "missing_configuration",
        apiKeyConfigured: false,
        authConfigsConfigured: {
          x: true,
          tiktok: false,
          instagram: false,
          linkedin: false,
          facebook: false,
          youtube: false,
          google_ads: false,
          meta_ads: false,
        },
      },
    });
  });

  it.each([
    "https://backend.composio.dev/link-token",
    "https://connect.composio.dev/link-token",
  ])("accepts a hosted HTTPS redirect URL: %s", async (redirectUrl) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            connected_account_id: "ca_123",
            redirect_url: redirectUrl,
          }),
        ),
      ),
    );
    const { initiateComposioConnection } = await import("./composio.client");

    await expect(initiateComposioConnection(input)).resolves.toEqual({
      connectionId: "ca_123",
      redirectUrl,
    });
  });

  it.each([
    "http://connect.composio.dev/link-token",
    "https://unexpected.example/link-token",
    "javascript:alert(1)",
  ])("rejects an unsafe redirect URL: %s", async (redirectUrl) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            connected_account_id: "ca_123",
            redirect_url: redirectUrl,
          }),
        ),
      ),
    );
    const { ComposioApiError, initiateComposioConnection } = await import(
      "./composio.client"
    );

    await expect(initiateComposioConnection(input)).rejects.toMatchObject({
      constructor: ComposioApiError,
      httpStatus: 503,
    });
  });

  it("maps an upstream timeout to service unavailable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new DOMException("timed out", "TimeoutError")),
    );
    const { ComposioApiError, initiateComposioConnection } = await import(
      "./composio.client"
    );

    await expect(initiateComposioConnection(input)).rejects.toMatchObject({
      constructor: ComposioApiError,
      httpStatus: 503,
    });
  });
  it.each([200, 404])(
    "permanently deletes unfinished accounts idempotently (%s)",
    async (status) => {
      const fetchMock = vi
        .fn()
        .mockResolvedValue(new Response("{}", { status }));
      vi.stubGlobal("fetch", fetchMock);
      const { deleteProjectSocialConnectionIntent } = await import(
        "./composio.client"
      );
      await deleteProjectSocialConnectionIntent({
        connectedAccountId: "ca_123",
      });
      expect(fetchMock).toHaveBeenCalledWith(
        new URL(
          "https://backend.composio.dev/api/v3.1/connected_accounts/ca_123?revoke_on_delete=true",
        ),
        expect.objectContaining({ method: "DELETE" }),
      );
    },
  );

  it.each(["REVOKED", "ACTIVE"])(
    "verifies account status after a revoke conflict (%s)",
    async (status) => {
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValueOnce(new Response("{}", { status: 409 }))
          .mockResolvedValueOnce(
            new Response(
              JSON.stringify({
                id: "ca_123",
                status,
                toolkit: { slug: "twitter" },
                auth_config: { id: "ac_x" },
              }),
            ),
          ),
      );
      const { revokeComposioConnectedAccount } = await import(
        "./composio.client"
      );
      const result = revokeComposioConnectedAccount({
        connectedAccountId: "ca_123",
      });
      if (status === "REVOKED") await expect(result).resolves.toBeUndefined();
      else await expect(result).rejects.toMatchObject({ httpStatus: 409 });
    },
  );
});

describe("getConnectedSocialIdentity", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    getEnvMock.mockReturnValue({ COMPOSIO_API_KEY: "test-composio-key" });
  });

  const identities: {
    provider: ProjectSocialProvider;
    slug: string;
    args: Record<string, unknown>;
    payload: Record<string, unknown>;
    identity: ConnectedSocialIdentity;
  }[] = [
    {
      provider: "x",
      slug: "TWITTER_USER_LOOKUP_ME",
      args: { user_fields: ["name", "profile_image_url", "subscription_type"] },
      payload: {
        data: {
          id: "x_123",
          username: "alice",
          name: "Alice Doe",
          subscription_type: "Premium",
          profile_image_url:
            "https://pbs.twimg.com/profile_images/1/a_normal.jpg",
        },
      },
      identity: {
        id: "x_123",
        handle: "alice",
        displayName: "Alice Doe",
        avatarUrl: "https://pbs.twimg.com/profile_images/1/a_400x400.jpg",
        subscriptionType: "Premium",
      },
    },
    {
      provider: "tiktok",
      slug: "TIKTOK_GET_USER_STATS",
      args: { fields: ["open_id", "display_name", "avatar_url"] },
      payload: {
        data: {
          user: {
            open_id: "tt_123",
            display_name: "Alice",
            avatar_url: "https://p16.tiktokcdn.com/a.jpeg",
          },
        },
        error: { code: "ok", message: "", log_id: "private-log-id" },
      },
      identity: {
        id: "tt_123",
        handle: "Alice",
        displayName: "Alice",
        avatarUrl: "https://p16.tiktokcdn.com/a.jpeg",
        subscriptionType: null,
      },
    },
    {
      provider: "instagram",
      slug: "INSTAGRAM_GET_USER_INFO",
      args: {
        ig_user_id: "me",
        fields: "id,username,name,profile_picture_url",
      },
      payload: {
        id: "17841400000000000",
        username: "alice",
        name: "Alice Doe",
        profile_picture_url: "https://scontent.cdninstagram.com/a.jpg",
      },
      identity: {
        id: "17841400000000000",
        handle: "alice",
        displayName: "Alice Doe",
        avatarUrl: "https://scontent.cdninstagram.com/a.jpg",
        subscriptionType: null,
      },
    },
    {
      provider: "linkedin",
      slug: "LINKEDIN_GET_MY_INFO",
      args: {},
      payload: {
        response_dict: {
          author_id: "urn:li:person:alice",
          given_name: "Alice",
          family_name: "Doe",
          picture: "https://media.licdn.com/a.jpg",
        },
      },
      identity: {
        id: "alice",
        handle: null,
        displayName: "Alice Doe",
        avatarUrl: "https://media.licdn.com/a.jpg",
        subscriptionType: null,
      },
    },
    {
      provider: "facebook",
      slug: "FACEBOOK_LIST_MANAGED_PAGES",
      args: { fields: "id,name,picture", limit: 25 },
      payload: {
        data: [
          {
            id: "page_123",
            name: "Alice Studio",
            picture: { data: { url: "https://scontent.xx.fbcdn.net/a.jpg" } },
          },
        ],
      },
      identity: {
        id: "page_123",
        handle: "Alice Studio",
        displayName: "Alice Studio",
        avatarUrl: "https://scontent.xx.fbcdn.net/a.jpg",
        subscriptionType: null,
      },
    },
    {
      provider: "youtube",
      slug: "YOUTUBE_LIST_CHANNELS",
      args: { mine: true, part: "id,snippet", maxResults: 2 },
      payload: {
        items: [
          {
            id: "UC_123",
            snippet: {
              customUrl: "@alice",
              title: "Alice Channel",
              thumbnails: { medium: { url: "https://yt3.ggpht.com/a.jpg" } },
            },
          },
        ],
      },
      identity: {
        id: "UC_123",
        handle: "@alice",
        displayName: "Alice Channel",
        avatarUrl: "https://yt3.ggpht.com/a.jpg",
        subscriptionType: null,
      },
    },
  ];

  function stubIdentity(payload: unknown) {
    // Session, identity tool, session delete. LinkedIn also asks userinfo for
    // a photo before the delete, so it takes the fourth answer.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ session_id: "sess_identity" }))
      .mockResolvedValueOnce(Response.json(payload))
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it.each(identities)(
    "looks up $provider through only its authenticated account and identity tool",
    async ({ provider, slug, args, payload, identity }) => {
      const fetchMock = stubIdentity({
        data: { data: payload, successful: true },
        error: null,
      });
      const { getConnectedSocialIdentity } = await import("./composio.client");
      await expect(
        getConnectedSocialIdentity({
          provider,
          connectedAccountId: "ca_selected",
          executorUserId: input.executorUserId,
        }),
      ).resolves.toEqual(identity);

      const toolkit = PROJECT_SOCIAL_PROVIDERS[provider].toolkitSlug;
      expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).toEqual({
        user_id: input.executorUserId,
        toolkits: { enable: [toolkit] },
        connected_accounts: { [toolkit]: ["ca_selected"] },
        manage_connections: { enable: false, enable_connection_removal: false },
        tools: {
          [toolkit]: {
            enable:
              provider === "linkedin" ? [slug, "LINKEDIN_WHO_AM_I"] : [slug],
          },
        },
        workbench: { enable: false, enable_proxy_execution: false },
        search: { enable: false },
        execute: { enable_multi_execute: false },
      });
      expect(JSON.parse(String(fetchMock.mock.calls[1][1].body))).toEqual({
        tool_slug: slug,
        arguments: args,
      });
      expect(fetchMock.mock.calls[2][1].method).toBe("DELETE");
      expect(fetchMock).toHaveBeenCalledTimes(3);
    },
  );

  it.each(identities)(
    "rejects a refused $provider lookup even if an identity is present",
    async ({ provider, payload }) => {
      const fetchMock = stubIdentity({
        data: { data: payload, successful: false },
        error: null,
      });
      const { getConnectedSocialIdentity } = await import("./composio.client");
      await expect(
        getConnectedSocialIdentity({
          provider,
          connectedAccountId: "ca_selected",
          executorUserId: input.executorUserId,
        }),
      ).rejects.toMatchObject({ name: "ComposioApiError", body: undefined });
      expect(fetchMock.mock.calls[2][1].method).toBe("DELETE");
    },
  );

  it.each([
    { provider: "x", payload: { id: 123, username: "alice" } },
    { provider: "tiktok", payload: { user: { open_id: " " } } },
    { provider: "instagram", payload: { user_id: "17841400000000000" } },
    {
      provider: "linkedin",
      payload: { name: "Alice", email: "alice@example.com" },
    },
    { provider: "facebook", payload: { data: [] } },
    {
      provider: "facebook",
      payload: {
        data: [
          { id: "page_one", name: "One" },
          { id: "page_two", name: "Two" },
        ],
      },
    },
    {
      provider: "facebook",
      payload: { data: [{ id: "", name: "Alice" }] },
    },
    { provider: "youtube", payload: { items: [] } },
    {
      provider: "youtube",
      payload: {
        kind: "youtube#channelListResponse",
        pageInfo: { totalResults: 0 },
      },
    },
    {
      provider: "youtube",
      payload: { items: [{ id: "UC_one" }, { id: "UC_two" }] },
    },
    {
      provider: "youtube",
      payload: { items: [{ id: "UC_one" }], nextPageToken: "more" },
    },
    { provider: "youtube", payload: { items: [{ id: 123 }] } },
  ] satisfies { provider: ProjectSocialProvider; payload: unknown }[])(
    "rejects malformed or ambiguous $provider identities: $payload",
    async ({ provider, payload }) => {
      const fetchMock = stubIdentity({ data: { data: payload } });
      const { getConnectedSocialIdentity } = await import("./composio.client");
      const yt = payload as {
        items?: unknown[];
        kind?: string;
        nextPageToken?: string;
      };
      const isYoutubeChannelChoiceError =
        provider === "youtube" &&
        ((Array.isArray(yt.items) && yt.items.length !== 1) ||
          (Array.isArray(yt.items) &&
            yt.items.length === 1 &&
            Boolean(yt.nextPageToken)) ||
          (!Array.isArray(yt.items) &&
            yt.kind === "youtube#channelListResponse"));
      await expect(
        getConnectedSocialIdentity({
          provider,
          connectedAccountId: "ca_selected",
          executorUserId: input.executorUserId,
        }),
      ).rejects.toMatchObject(
        provider === "facebook"
          ? {
              name: "ComposioIdentityError",
              kind: "social_facebook_page_required",
            }
          : isYoutubeChannelChoiceError
            ? {
                name: "ComposioIdentityError",
                kind: "social_youtube_channel_required",
              }
            : { name: "ComposioApiError" },
      );
      expect(fetchMock).toHaveBeenCalledTimes(3);
    },
  );

  it("unwraps response_data when YOUTUBE_LIST_CHANNELS returns a nested payload", async () => {
    const fetchMock = stubIdentity({
      data: {
        data: {
          response_data: {
            items: [
              {
                id: "UC_nested",
                snippet: {
                  customUrl: "@nmkr",
                  title: "NMKR",
                  thumbnails: {
                    medium: { url: "https://yt3.ggpht.com/nmkr.jpg" },
                  },
                },
              },
            ],
          },
        },
      },
    });
    const { getConnectedSocialIdentity } = await import("./composio.client");
    await expect(
      getConnectedSocialIdentity({
        provider: "youtube",
        connectedAccountId: "ca_selected",
        executorUserId: input.executorUserId,
      }),
    ).resolves.toEqual({
      id: "UC_nested",
      handle: "@nmkr",
      displayName: "NMKR",
      avatarUrl: "https://yt3.ggpht.com/nmkr.jpg",
      subscriptionType: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("logs sanitized failure diagnostics when YOUTUBE_LIST_CHANNELS fails with a provider error", async () => {
    const secrets = [
      "ya29.a0AfB_bySecretTokenValue",
      "private-bearer-token",
      "private-access-token",
      "alice@example.com",
      "https://www.googleapis.com/youtube/v3/channels?key=secret-key",
    ];
    stubIdentity({
      successful: false,
      error: null,
      data: {
        successful: false,
        error: {
          code: 403,
          message: `YouTube Data API v3 rejected ${secrets[3]} Bearer ${secrets[1]} access_token=${secrets[2]} ${secrets[0]} at ${secrets[4]} ${"x".repeat(400)}`,
          errors: [
            {
              domain: "usageLimits",
              reason: "accessNotConfigured",
              message: "YouTube Data API v3 has not been used",
            },
          ],
        },
      },
    });
    const { getConnectedSocialIdentity } = await import("./composio.client");
    const failure = await getConnectedSocialIdentity({
      provider: "youtube",
      connectedAccountId: "ca_selected",
      executorUserId: input.executorUserId,
    }).catch((error: unknown) => error);

    expect(failure).toMatchObject({
      name: "ComposioApiError",
      httpStatus: 403,
      providerStatus: 403,
      message: "YouTube identity lookup failed",
      body: undefined,
    });
    expect(logSetMock).toHaveBeenCalledWith({
      composio: expect.objectContaining({
        operation: "look up Project YouTube identity",
        failure: "tool_error",
        upstreamStatus: 200,
      }),
    });
    const socialIdentityCall = logSetMock.mock.calls.find(
      ([entry]) =>
        typeof entry === "object" &&
        entry !== null &&
        "socialIdentity" in entry,
    );
    expect(socialIdentityCall?.[0]).toEqual({
      socialIdentity: expect.objectContaining({
        provider: "youtube",
        hasPayload: false,
        hasItems: false,
        itemCount: null,
        hasNextPageToken: false,
        payloadKeys: [],
        successful: false,
        providerStatus: 403,
        providerReason: "accessNotConfigured",
        resultKeys: ["successful", "error", "data"],
      }),
    });
    const loggedMessage = (
      socialIdentityCall?.[0] as {
        socialIdentity: { providerMessage: string | null };
      }
    ).socialIdentity.providerMessage;
    expect(loggedMessage).toContain("YouTube Data API v3 rejected");
    expect(loggedMessage).toContain("[redacted-email]");
    expect(loggedMessage).toContain("Bearer [redacted]");
    expect(loggedMessage).toContain("access_token=[redacted]");
    expect(loggedMessage).toContain("[redacted-token]");
    expect(loggedMessage).toContain("[redacted-url]");
    expect(loggedMessage?.length).toBeLessThanOrEqual(300);

    const retained = JSON.stringify([failure, logSetMock.mock.calls]);
    for (const secret of secrets) {
      expect(retained).not.toContain(secret);
    }
  });

  it.each([
    {
      label: "structured youtubeSignupRequired",
      envelope: {
        successful: false,
        data: {
          successful: false,
          error: {
            code: 401,
            message: "Unauthorized",
            errors: [
              {
                domain: "youtube.header",
                reason: "youtubeSignupRequired",
                message: "Unauthorized",
              },
            ],
          },
        },
      },
      expectedReason: "youtubeSignupRequired",
      expectedStatus: 401,
    },
    {
      label: "stringified channelNotFound",
      envelope: {
        successful: false,
        error: JSON.stringify({
          error: {
            code: 404,
            message: "The channel was not found.",
            errors: [
              {
                domain: "youtube.channel",
                reason: "channelNotFound",
              },
            ],
          },
        }),
        data: {},
      },
      expectedReason: "channelNotFound",
      expectedStatus: 404,
    },
  ])(
    "maps YouTube $label tool errors to SOCIAL_YOUTUBE_CHANNEL_REQUIRED",
    async ({ envelope, expectedReason, expectedStatus }) => {
      stubIdentity(envelope);
      const { getConnectedSocialIdentity } = await import("./composio.client");
      await expect(
        getConnectedSocialIdentity({
          provider: "youtube",
          connectedAccountId: "ca_selected",
          executorUserId: input.executorUserId,
        }),
      ).rejects.toMatchObject({
        name: "ComposioIdentityError",
        kind: "social_youtube_channel_required",
        message:
          "This Google sign-in has no YouTube channel of its own. Sign in again and pick the channel's Brand Account on Google's screen.",
      });
      expect(logSetMock).toHaveBeenCalledWith({
        socialIdentity: expect.objectContaining({
          provider: "youtube",
          hasPayload: false,
          successful: false,
          providerStatus: expectedStatus,
          providerReason: expectedReason,
        }),
      });
    },
  );

  it("gives a YouTube quota error its own kind", async () => {
    stubIdentity({
      successful: false,
      data: {
        successful: false,
        error: { code: 403, errors: [{ reason: "quotaExceeded" }] },
      },
    });
    const { getConnectedSocialIdentity } = await import("./composio.client");
    await expect(
      getConnectedSocialIdentity({
        provider: "youtube",
        connectedAccountId: "ca_selected",
        executorUserId: input.executorUserId,
      }),
    ).rejects.toMatchObject({
      name: "ComposioIdentityError",
      kind: "social_youtube_quota_exceeded",
    });
  });

  describe("a Facebook login that manages several Pages", () => {
    const pages = {
      data: [
        { id: "page_one", name: "One" },
        { id: "page_two", name: "Two" },
      ],
    };
    const choiceOf = (pageId: string) =>
      socialAccountChoiceId("ca_selected", pageId);
    const lookUp = async (pick: SocialAccountPick) => {
      stubIdentity({ data: { data: pages } });
      const { getConnectedSocialIdentity } = await import("./composio.client");
      return getConnectedSocialIdentity({
        provider: "facebook",
        connectedAccountId: "ca_selected",
        executorUserId: input.executorUserId,
        pick,
      });
    };

    it("offers the Pages to pick from, named by ids of this sign-in", async () => {
      await expect(lookUp({ offerChoice: true })).rejects.toMatchObject({
        name: "SocialAccountChoiceRequiredError",
        choices: [
          { id: choiceOf("page_one"), name: "One", handle: null, kind: "page" },
          { id: choiceOf("page_two"), name: "Two", handle: null, kind: "page" },
        ],
      });
    });

    it("connects the picked Page", async () => {
      await expect(
        lookUp({ choiceId: choiceOf("page_two"), offerChoice: true }),
      ).resolves.toMatchObject({ id: "page_two", handle: "Two" });
    });

    it("keeps the Page a reconnect holds without asking", async () => {
      await expect(
        lookUp({ externalAccountId: "page_one", offerChoice: true }),
      ).resolves.toMatchObject({ id: "page_one" });
    });

    it("refuses a pick the login does not manage", async () => {
      await expect(
        lookUp({ choiceId: choiceOf("page_three"), offerChoice: true }),
      ).rejects.toMatchObject({ kind: "social_facebook_page_required" });
    });
  });

  it.each([
    null,
    [],
    "invalid-json",
    { data: { id: "x_123" }, error: "access_token=private-token" },
    {
      data: {
        error: { message: "Bearer private-token" },
        data: { id: "x_123" },
      },
    },
  ])(
    "rejects invalid or failed envelopes without retaining payload: %j",
    async (payload) => {
      stubIdentity(payload);
      const { getConnectedSocialIdentity } = await import("./composio.client");
      await expect(
        getConnectedSocialIdentity({
          provider: "x",
          connectedAccountId: "ca_selected",
          executorUserId: input.executorUserId,
        }),
      ).rejects.toMatchObject({
        name: "ComposioApiError",
        message: "X identity lookup failed",
        body: undefined,
      });
      const logged = JSON.stringify(logSetMock.mock.calls);
      expect(logged).not.toContain("private-token");
      expect(logged).not.toContain("x_123");
    },
  );

  it.each(["Basic", "Premium", "PremiumPlus", "None", null, undefined, 123])(
    "reads X subscription_type %s as a string or null",
    async (subscriptionType) => {
      stubIdentity({
        data: { id: "x_123", subscription_type: subscriptionType },
      });
      const { getConnectedSocialIdentity } = await import("./composio.client");
      await expect(
        getConnectedSocialIdentity({
          provider: "x",
          connectedAccountId: "ca_selected",
          executorUserId: input.executorUserId,
        }),
      ).resolves.toMatchObject({
        subscriptionType:
          typeof subscriptionType === "string" ? subscriptionType : null,
      });
    },
  );

  it("rejects TikTok provider errors despite a returned user", async () => {
    stubIdentity({
      data: {
        data: { user: { open_id: "tt_123" } },
        error: {
          code: "scope_not_authorized",
          message: "private-provider-message",
        },
      },
    });
    const { getConnectedSocialIdentity } = await import("./composio.client");
    await expect(
      getConnectedSocialIdentity({
        provider: "tiktok",
        connectedAccountId: "ca_selected",
        executorUserId: input.executorUserId,
      }),
    ).rejects.toMatchObject({ name: "ComposioApiError", body: undefined });
  });

  it.each([
    {
      provider: "tiktok",
      payload: { user: { open_id: "tt_123" } },
      id: "tt_123",
    },
    {
      provider: "linkedin",
      payload: { sub: "li_123", name: "Alice" },
      id: "li_123",
      handle: "Alice",
    },
    {
      provider: "linkedin",
      payload: { id: "li_123", vanityName: "alice" },
      id: "li_123",
      handle: "alice",
    },
    {
      provider: "youtube",
      payload: { items: [{ id: "UC_123", snippet: { title: "Alice" } }] },
      id: "UC_123",
      handle: "Alice",
    },
  ] satisfies {
    provider: ProjectSocialProvider;
    payload: unknown;
    id: string;
    handle?: string;
  }[])(
    "accepts $provider identity with an optional public handle or display name",
    async ({ provider, payload, id, handle }) => {
      stubIdentity({ data: { data: JSON.stringify(payload) } });
      const { getConnectedSocialIdentity } = await import("./composio.client");
      await expect(
        getConnectedSocialIdentity({
          provider,
          connectedAccountId: "ca_selected",
          executorUserId: input.executorUserId,
        }),
      ).resolves.toMatchObject({ id, handle: handle ?? null });
    },
  );

  describe("LinkedIn photo", () => {
    // The account sync reads the photo after its request ended.
    beforeEach(() => {
      liveLoggerMock.mockReturnValue(null);
    });
    afterEach(() => {
      liveLoggerMock.mockReset();
    });

    const meProfile = {
      id: "li_123",
      vanityName: "alice",
      localizedFirstName: "Alice",
      localizedLastName: "Doe",
      profilePicture: { displayImage: "urn:li:digitalmediaAsset:C4D00" },
    };

    function stubLinkedIn(profile: unknown, userInfo: Response) {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(Response.json({ session_id: "sess_identity" }))
        .mockResolvedValueOnce(
          Response.json({ data: { data: profile }, successful: true }),
        )
        .mockResolvedValueOnce(userInfo)
        .mockResolvedValueOnce(Response.json({}));
      vi.stubGlobal("fetch", fetchMock);
      return fetchMock;
    }

    it("reads the largest photo from a decorated /v2/me profile", async () => {
      const fetchMock = stubIdentity({
        data: {
          data: {
            ...meProfile,
            profilePicture: {
              displayImage: "urn:li:digitalmediaAsset:C4D00",
              "displayImage~": {
                elements: [
                  {
                    identifiers: [
                      { identifier: "https://media.licdn.com/small.jpg" },
                    ],
                  },
                  {
                    identifiers: [
                      { identifier: "https://media.licdn.com/large.jpg" },
                    ],
                  },
                ],
              },
            },
          },
        },
        successful: true,
      });
      const { getConnectedSocialIdentity } = await import("./composio.client");

      await expect(
        getConnectedSocialIdentity({
          provider: "linkedin",
          connectedAccountId: "ca_selected",
          executorUserId: input.executorUserId,
        }),
      ).resolves.toEqual({
        id: "li_123",
        handle: "alice",
        displayName: "Alice Doe",
        avatarUrl: "https://media.licdn.com/large.jpg",
        subscriptionType: null,
      });
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it("falls back to userinfo when the profile has only a media URN", async () => {
      const fetchMock = stubLinkedIn(
        meProfile,
        Response.json({
          data: {
            data: {
              sub: "li_123",
              name: "Alice Doe",
              picture: "https://media.licdn.com/dms/image/alice.jpg",
            },
          },
          successful: true,
        }),
      );
      const { getConnectedSocialIdentity } = await import("./composio.client");

      await expect(
        getConnectedSocialIdentity({
          provider: "linkedin",
          connectedAccountId: "ca_selected",
          executorUserId: input.executorUserId,
        }),
      ).resolves.toEqual({
        id: "li_123",
        handle: "alice",
        displayName: "Alice Doe",
        avatarUrl: "https://media.licdn.com/dms/image/alice.jpg",
        subscriptionType: null,
      });
      expect(JSON.parse(String(fetchMock.mock.calls[2][1].body))).toEqual({
        tool_slug: "LINKEDIN_WHO_AM_I",
        arguments: {},
      });
      expect(fetchMock.mock.calls[3][1].method).toBe("DELETE");
    });

    it("keeps the identity without a photo when userinfo is refused", async () => {
      stubLinkedIn(
        meProfile,
        Response.json({ data: null, error: "forbidden", successful: false }),
      );
      const { getConnectedSocialIdentity } = await import("./composio.client");

      await expect(
        getConnectedSocialIdentity({
          provider: "linkedin",
          connectedAccountId: "ca_selected",
          executorUserId: input.executorUserId,
        }),
      ).resolves.toMatchObject({
        id: "li_123",
        displayName: "Alice Doe",
        avatarUrl: null,
      });
      expect(coreLogEvents()).toEqual([
        expect.objectContaining({
          level: "info",
          operation: "composio_linkedin_userinfo",
          linkedInPhoto: expect.objectContaining({
            found: false,
            profile: {
              keyPaths: expect.arrayContaining(["id", "profilePicture"]),
              otherKeys: 0,
            },
          }),
        }),
      ]);
      expect(JSON.stringify(coreLogEvents())).not.toContain("licdn");
    });

    it("counts profile and userinfo keys it does not know instead of naming them", async () => {
      stubLinkedIn(
        { ...meProfile, "Ada private launch plan": true },
        Response.json({
          data: { data: { sub: "li_123", "Ada private note": "x" } },
          successful: true,
        }),
      );
      const { getConnectedSocialIdentity } = await import("./composio.client");

      await getConnectedSocialIdentity({
        provider: "linkedin",
        connectedAccountId: "ca_selected",
        executorUserId: input.executorUserId,
      });

      expect(coreLogEvents()).toEqual([
        expect.objectContaining({
          linkedInPhoto: expect.objectContaining({
            profile: expect.objectContaining({ otherKeys: 1 }),
            userInfo: expect.objectContaining({ otherKeys: 1 }),
          }),
        }),
      ]);
      expect(JSON.stringify(coreLogEvents())).not.toContain("Ada private");
    });

    it("keeps a failed userinfo lookup's answer out of the log", async () => {
      const warnings = expectCoreLogWhys(
        "warn",
        "Composio could not look up a LinkedIn member's userinfo",
        ["The LinkedIn userinfo tool call through Composio failed"],
      );
      const fetchMock = stubLinkedIn(meProfile, Response.json({}));
      fetchMock.mockReset();
      fetchMock
        .mockResolvedValueOnce(Response.json({ session_id: "sess_identity" }))
        .mockResolvedValueOnce(
          Response.json({ data: { data: meProfile }, successful: true }),
        )
        .mockRejectedValueOnce(
          new Error("Alice Doe <alice.private@example.com> is not allowed"),
        )
        .mockResolvedValueOnce(Response.json({}));
      const { getConnectedSocialIdentity } = await import("./composio.client");

      await expect(
        getConnectedSocialIdentity({
          provider: "linkedin",
          connectedAccountId: "ca_selected",
          executorUserId: input.executorUserId,
        }),
      ).resolves.toMatchObject({ id: "li_123", avatarUrl: null });
      expect(warnings[0]?.cause).toBeUndefined();
      expect(JSON.stringify(coreLogEvents())).not.toContain("alice.private");
      expect(JSON.stringify(coreLogEvents())).not.toContain("not allowed");
    });

    it("ignores a non-https photo value", async () => {
      const { linkedInAvatarUrl } = await import("./composio.client");
      expect(linkedInAvatarUrl({ picture: "urn:li:digitalmediaAsset:1" })).toBe(
        null,
      );
      expect(linkedInAvatarUrl({ picture: "http://insecure/a.jpg" })).toBe(
        null,
      );
    });
  });

  it.each([null, { session_id: "" }, { session_id: 123 }])(
    "rejects invalid session metadata before tool execution: %j",
    async (metadata) => {
      const fetchMock = vi.fn().mockResolvedValue(Response.json(metadata));
      vi.stubGlobal("fetch", fetchMock);
      const { getConnectedSocialIdentity } = await import("./composio.client");
      await expect(
        getConnectedSocialIdentity({
          provider: "x",
          connectedAccountId: "ca_selected",
          executorUserId: input.executorUserId,
        }),
      ).rejects.toMatchObject({ name: "ComposioApiError" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it("preserves identity when cleanup fails without logging transport secrets", async () => {
    const fetchMock = stubIdentity({ data: { id: "fb_123" } });
    fetchMock
      .mockReset()
      .mockResolvedValueOnce(Response.json({ session_id: "sess_identity" }))
      .mockResolvedValueOnce(
        Response.json({ data: { data: [{ id: "page_123", name: "Alice" }] } }),
      )
      .mockRejectedValueOnce(new Error("private-token private-session-url"));
    const warnings = expectCoreLogWhys(
      "warn",
      "Composio could not delete a tool session",
      ["The Composio tool session delete request failed"],
    );
    const { getConnectedSocialIdentity } = await import("./composio.client");
    await expect(
      getConnectedSocialIdentity({
        provider: "facebook",
        connectedAccountId: "ca_selected",
        executorUserId: input.executorUserId,
      }),
    ).resolves.toMatchObject({ id: "page_123", handle: "Alice" });
    expect(warnings[0]?.event).toMatchObject({
      provider: "composio",
      composioOperation: "delete Project Facebook identity session",
      failure: { errorName: "ComposioApiError" },
    });
    expect(warnings[0]?.cause).toBeUndefined();
    expect(JSON.stringify(coreLogEvents())).not.toContain("private-");
  });

  it("sanitizes execute transport failures and deletes the identity session", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ session_id: "sess_identity" }))
      .mockRejectedValueOnce(new Error("Bearer private-token private-url"))
      .mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal("fetch", fetchMock);
    const { getConnectedSocialIdentity } = await import("./composio.client");
    await expect(
      getConnectedSocialIdentity({
        provider: "x",
        connectedAccountId: "ca_selected",
        executorUserId: input.executorUserId,
      }),
    ).rejects.toMatchObject({
      name: "ComposioApiError",
      message: "Composio API request failed",
      httpStatus: 503,
      body: undefined,
    });
    expect(fetchMock.mock.calls[2][1].method).toBe("DELETE");
  });
});

describe("getComposio", () => {
  it("never asks npm for the SDK's latest version", async () => {
    vi.resetModules();
    getEnvMock.mockReturnValue({ COMPOSIO_API_KEY: "test-composio-key" });
    const fetchSpy = vi.fn(async (_input: unknown) =>
      Response.json({ version: "0.0.1" }),
    );
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const { getComposio } = await import("@/clients/composio.client");
      expect(await getComposio()).not.toBeNull();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("getComposioConnectedAccount", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    getEnvMock.mockReturnValue({
      COMPOSIO_API_BASE_URL: "https://backend.composio.dev",
      COMPOSIO_API_KEY: "test-composio-key",
    });
  });

  it("reads the nested status when the top-level one is empty", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          id: "ca_google",
          status: "",
          state: { status: "ACTIVE" },
          toolkit: { slug: "google_analytics" },
          auth_config: { id: "ac_google" },
        }),
      ),
    );
    const { getComposioConnectedAccount } = await import("./composio.client");
    await expect(
      getComposioConnectedAccount("ca_google"),
    ).resolves.toMatchObject({ status: "ACTIVE" });
  });
});
