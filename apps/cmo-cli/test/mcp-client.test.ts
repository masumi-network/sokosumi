import { describe, expect, it, vi } from "vitest";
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
