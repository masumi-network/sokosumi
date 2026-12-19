import { SsrfMalformedReplyError, ssrfSafeFetch } from "@sokosumi/net";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeMcpServer } from "@/lib/evals/fake-mcp-server";
import { isUncertainToolOutcome } from "@/lib/soko-bot/tool-errors";
import type { AuthorizedSokoBotRuntime } from "@/services/soko-bot-runtime.service";
import { testNetworkScope } from "@/test-fixtures/network-scope";

const { toolCall } = vi.hoisted(() => ({
  toolCall: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
  },
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBotToolCall: toolCall,
    sokoBotMcpServer: {
      findMany: async () => [
        {
          id: "server-1",
          name: "Linear",
          url: "https://mcp.example.test/mcp",
          credentialCiphertext: null,
          credentialKeyId: null,
          tools: [
            {
              name: "create_issue",
              description: null,
              inputSchema: {},
              readOnly: false,
              enabled: true,
            },
            {
              name: "search_issues",
              description: null,
              inputSchema: {},
              readOnly: true,
              enabled: true,
            },
          ],
        },
      ],
    },
    sokoBotRuntimeEvent: { findMany: async () => [] },
  },
}));
vi.mock("@/lib/db/transaction", () => ({
  serializableTransaction: async (run: (tx: unknown) => unknown) =>
    run({ $queryRaw: async () => [], sokoBotToolCall: toolCall }),
}));
vi.mock("@/lib/soko-bot/turn-loop", async (load) => ({
  ...(await load<typeof import("@/lib/soko-bot/turn-loop")>()),
  isOwnerDirected: async () => true,
  RuntimeEventLog: class {
    append = async () => {};
  },
}));
vi.mock("@/lib/evals/eval-mcp-server", () => ({
  evalMcpFetch: async () => null,
}));
vi.mock("@sokosumi/net", async (load) => ({
  ...(await load<typeof import("@sokosumi/net")>()),
  ssrfSafeFetch: vi.fn(),
}));

import { SokoBotRuntimeService } from "@/services/soko-bot-runtime.service";

const authorized = {
  provenance: { network: "mainnet" },
  scope: testNetworkScope(),
  reader: { userId: "user-1", audience: undefined, sharedScope: null },
  toolCallLimit: 64,
  turn: {
    id: "01960001-0001-7001-8001-000000000001",
    sokoBotId: "01960001-0001-7001-8001-000000000002",
    workspaceId: "01960001-0001-7001-8001-000000000003",
    actingUserId: "user-1",
    requestedByUserId: "user-1",
    source: "CHAT",
    chainDepth: 0,
  },
} as unknown as AuthorizedSokoBotRuntime;

const malformed = () =>
  new SsrfMalformedReplyError("Unsupported response status: 999");

/** A server where the request for `failOn` rejects with `failure`. */
async function run(
  capability: "run_mcp_tool" | "read_mcp_tool",
  failOn = "tools/call",
  failure: Error = malformed(),
) {
  const tool = capability === "run_mcp_tool" ? "create_issue" : "search_issues";
  const server = fakeMcpServer({ tools: [{ name: tool }] });
  vi.mocked(ssrfSafeFetch).mockImplementation(async (url, init) => {
    if (String(init.body).includes(`"method":"${failOn}"`)) throw failure;
    return server.fetch(url, init as RequestInit);
  });
  const runtime = new SokoBotRuntimeService();
  vi.spyOn(runtime, "authorize").mockResolvedValue(authorized);
  vi.spyOn(runtime, "requireMutationAuthority").mockResolvedValue(
    undefined as never,
  );
  return runtime
    .executeTool({
      userId: "user-1",
      workspaceId: authorized.turn.workspaceId,
      sokoBotId: authorized.turn.sokoBotId,
      turnId: authorized.turn.id,
      sessionId: "session-1",
      capability,
      toolCallId: "call-1",
      input: { server: "Linear", tool, arguments: {} },
    } as never)
    .then(
      () => null,
      (error: unknown) => error,
    );
}

describe("MCP call with a malformed upstream reply (SOKOSUMI-CORE-7J)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    toolCall.findUnique.mockResolvedValue(null);
    toolCall.count.mockResolvedValue(0);
    toolCall.updateMany.mockResolvedValue({ count: 1 });
  });

  const receipt = () => toolCall.updateMany.mock.calls.at(-1)?.[0].data;
  const refused = {
    status: "FAILED",
    disposition: "REJECTED",
    operationKey: null,
  };

  it("keeps a sent write UNKNOWN and keeps its operation key", async () => {
    const error = await run("run_mcp_tool");

    expect(toolCall.create.mock.calls[0]?.[0].data.operationKey).toBeTruthy();
    expect(receipt()).toMatchObject({
      status: "FAILED",
      disposition: "UNKNOWN",
    });
    expect(receipt()).not.toHaveProperty("operationKey");
    expect(isUncertainToolOutcome(error)).toBe(true);
  });

  it("returns a tool error for a read", async () => {
    const error = await run("read_mcp_tool");

    expect(error).toMatchObject({
      message: expect.stringContaining("Linear did not answer the call"),
    });
    expect(receipt()).toMatchObject({ status: "FAILED" });
    expect(isUncertainToolOutcome(error)).toBe(false);
  });

  it("leaves a write that timed out refused", async () => {
    await run(
      "run_mcp_tool",
      "tools/call",
      new DOMException("timed out", "TimeoutError"),
    );

    expect(receipt()).toMatchObject(refused);
  });

  it("refuses a write when the reply to the handshake is malformed", async () => {
    await run("run_mcp_tool", "initialize");

    expect(receipt()).toMatchObject(refused);
  });
});
