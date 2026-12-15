import { describe, expect, it, vi } from "vitest";
import { discoverOAuthMetadata } from "../src/auth/oauth.js";
import {
  CmoMcpClient,
  McpAuthError,
  McpToolError,
  parseWwwAuthenticate,
} from "../src/mcp/client.js";

describe("parseWwwAuthenticate", () => {
  it("extracts resource_metadata, scope, and error from RFC 9728 Bearer challenge", () => {
    const parsed = parseWwwAuthenticate(
      'Bearer resource_metadata="https://mcp.cmo.xyz/.well-known/oauth-protected-resource", scope="cmo:mcp", error="invalid_token"',
    );
    expect(parsed).toEqual({
      resourceMetadataUrl:
        "https://mcp.cmo.xyz/.well-known/oauth-protected-resource",
      scope: "cmo:mcp",
      error: "invalid_token",
    });
  });
});

describe("CmoMcpClient", () => {
  it("calls tools over JSON-RPC and parses structuredContent", async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            content: [{ type: "text", text: '{"plans":[{"name":"Starter"}]}' }],
            structuredContent: { plans: [{ name: "Starter" }] },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const client = new CmoMcpClient({
      mcpUrl: "https://mcp.cmo.xyz",
      fetchImpl: fetchMock as unknown as typeof fetch,
      getAccessToken: () => "cmo_agent_test",
    });

    const res = await client.callTool<{ plans: Array<{ name: string }> }>(
      "cuso_plans",
      { billingInterval: "month" },
    );
    expect(res.data?.plans[0]?.name).toBe("Starter");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer cmo_agent_test",
    );
  });

  it("streams SSE notifications/progress events and resolves final JSON-RPC result", async () => {
    const encoder = new TextEncoder();
    const ssePayload = [
      'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progressToken":"tok","progress":1,"total":3,"message":"Reading brand context..."}}\n\n',
      'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progressToken":"tok","progress":2,"total":3,"message":"Drafting reply..."}}\n\n',
      'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"{\\"done\\":true,\\"reply\\":\\"Here are 3 LinkedIn drafts.\\"}"}]}}\n\n',
    ].join("");

    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(ssePayload));
        controller.close();
      },
    });

    const fetchMock = vi.fn(
      async () =>
        new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
    );

    const client = new CmoMcpClient({
      mcpUrl: "https://mcp.cmo.xyz",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const progressMessages: string[] = [];
    const res = await client.callTool<{ done: boolean; reply: string }>(
      "cuso_wait",
      {
        projectId: "019a0000-0000-7000-8000-000000000001",
        target: "chat_reply",
      },
      {
        onProgress: (ev) => {
          if (ev.message) progressMessages.push(ev.message);
        },
      },
    );

    expect(progressMessages).toEqual([
      "Reading brand context...",
      "Drafting reply...",
    ]);
    expect(res.data).toEqual({
      done: true,
      reply: "Here are 3 LinkedIn drafts.",
    });
  });

  it("throws McpAuthError with parsed challenge on HTTP 401", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ message: "Sign in required" }), {
          status: 401,
          headers: {
            "Content-Type": "application/json",
            "WWW-Authenticate":
              'Bearer resource_metadata="https://mcp.cmo.xyz/.well-known/oauth-protected-resource", scope="cmo:mcp"',
          },
        }),
    );

    const client = new CmoMcpClient({
      mcpUrl: "https://mcp.cmo.xyz",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(client.callTool("cuso_list")).rejects.toSatisfy(
      (err: unknown) => {
        return (
          err instanceof McpAuthError &&
          err.status === 401 &&
          err.challenge.scope === "cmo:mcp"
        );
      },
    );
  });

  it("throws McpToolError when tool returns isError: true", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              isError: true,
              content: [
                { type: "text", text: '{"message":"Project not found"}' },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );

    const client = new CmoMcpClient({
      mcpUrl: "https://mcp.cmo.xyz",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(client.callTool("cuso_get_status")).rejects.toBeInstanceOf(
      McpToolError,
    );
  });
});

describe("discoverOAuthMetadata", () => {
  it("resolves RFC 9728 path-scoped PRM and RFC 8414 path-inserted AS metadata", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === "https://api.sokosumi.com/mcp/cmo") {
        return new Response("Unauthorized", {
          status: 401,
          headers: {
            "WWW-Authenticate":
              'Bearer resource_metadata="https://api.sokosumi.com/.well-known/oauth-protected-resource/mcp/cmo", scope="cmo:mcp"',
          },
        });
      }
      if (
        url ===
        "https://api.sokosumi.com/.well-known/oauth-protected-resource/mcp/cmo"
      ) {
        return new Response(
          JSON.stringify({
            resource: "https://api.sokosumi.com/mcp/cmo",
            authorization_servers: ["https://api.sokosumi.com/auth/cmo"],
            scopes_supported: ["cmo:mcp", "offline_access"],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (
        url ===
        "https://api.sokosumi.com/.well-known/oauth-authorization-server/auth/cmo"
      ) {
        return new Response(
          JSON.stringify({
            issuer: "https://api.sokosumi.com/auth/cmo",
            authorization_endpoint:
              "https://api.sokosumi.com/auth/oauth2/authorize",
            token_endpoint: "https://api.sokosumi.com/auth/oauth2/token",
            registration_endpoint:
              "https://api.sokosumi.com/auth/cmo/oauth2/register",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const meta = await discoverOAuthMetadata(
      "https://api.sokosumi.com/mcp/cmo",
      fetchMock as unknown as typeof fetch,
    );

    expect(meta).toEqual({
      resource: "https://api.sokosumi.com/mcp/cmo",
      authorizationEndpoint: "https://api.sokosumi.com/auth/oauth2/authorize",
      tokenEndpoint: "https://api.sokosumi.com/auth/oauth2/token",
      registrationEndpoint: "https://api.sokosumi.com/auth/cmo/oauth2/register",
      scope: "cmo:mcp offline_access",
    });
  });
});

describe("CmoMcpClient error redaction", () => {
  function toolError(text: string): Response {
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: { isError: true, content: [{ type: "text", text }] },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }

  it("redacts each request's own token while another request overlaps it", async () => {
    const tokens = ["tok-first", "tok-second"];
    let releaseFirst = (_response: Response) => {};
    const fetchImpl: typeof fetch = async (_url, init) => {
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      if (auth.endsWith("tok-first"))
        return new Promise<Response>((resolve) => {
          releaseFirst = resolve;
        });
      return toolError("second failed");
    };
    const client = new CmoMcpClient({
      mcpUrl: "https://mcp.cmo.xyz",
      getAccessToken: () => tokens.shift() ?? null,
      fetchImpl,
    });

    const first = client.callTool("cuso_plans");
    await vi.waitFor(() => expect(tokens).toEqual(["tok-second"]));
    await expect(client.callTool("cuso_plans")).rejects.toThrow(
      "second failed",
    );
    releaseFirst(toolError("bad token tok-first"));

    await expect(first).rejects.toThrow("bad token [redacted]");
  });

  it("replaces an error whose message is read-only", async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new DOMException("bad token tok-read-only", "AbortError");
    };
    const client = new CmoMcpClient({
      mcpUrl: "https://mcp.cmo.xyz",
      getAccessToken: () => "tok-read-only",
      fetchImpl,
    });

    await expect(client.callTool("cuso_plans")).rejects.toMatchObject({
      name: "AbortError",
      message: "bad token [redacted]",
    });
  });

  it("rethrows an abort unchanged", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchImpl: typeof fetch = async (_url, init) => {
      throw init?.signal?.reason;
    };
    const client = new CmoMcpClient({
      mcpUrl: "https://mcp.cmo.xyz",
      getAccessToken: () => "tok-abort",
      fetchImpl,
    });

    await expect(
      client.callTool("cuso_wait", {}, { signal: controller.signal }),
    ).rejects.toBe(controller.signal.reason);
  });
});
