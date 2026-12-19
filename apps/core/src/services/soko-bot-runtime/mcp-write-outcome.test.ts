import { SsrfMalformedReplyError, ssrfSafeFetch } from "@sokosumi/net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeMcpServer } from "@/lib/evals/fake-mcp-server";
import { isUncertainToolOutcome } from "@/lib/soko-bot/tool-errors";
import type { AuthorizedSokoBotRuntime } from "@/services/soko-bot-runtime.service";
import { testNetworkScope } from "@/test-fixtures/network-scope";
import { rowStore } from "@/test-fixtures/where-match";

const { toolCall } = vi.hoisted(() => ({
  toolCall: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
    findFirst: vi.fn(),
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
const { authProvider } = vi.hoisted(() => ({
  authProvider: { current: undefined as unknown },
}));
vi.mock("@/services/soko-bot-mcp.service", async (load) => {
  const real = await load<typeof import("@/services/soko-bot-mcp.service")>();
  return {
    ...real,
    mcpServerTarget: async (
      server: Parameters<typeof real.mcpServerTarget>[0],
    ) => ({
      ...(await real.mcpServerTarget(server)),
      authProvider: authProvider.current,
    }),
  };
});
vi.mock("@/services/soko-bot-outcome.service", async (load) => ({
  ...(await load<typeof import("@/services/soko-bot-outcome.service")>()),
  assessSokoBotIntentOutcome: async () => {},
}));
vi.mock("@/lib/evals/eval-mcp-server", () => ({
  evalMcpFetch: async () => null,
}));
vi.mock("@sokosumi/net", async (load) => ({
  ...(await load<typeof import("@sokosumi/net")>()),
  ssrfSafeFetch: vi.fn(),
}));

import { SokoBotRuntimeService } from "@/services/soko-bot-runtime.service";
import {
  listUncertainSokoBotActions,
  resolveUncertainSokoBotAction,
} from "@/services/soko-bot-uncertain-action.service";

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

type Failure =
  | Error
  | Response
  | ((
      init: Parameters<typeof ssrfSafeFetch>[1],
    ) => Response | Promise<Response>);

/**
 * A server where the request for `failOn` rejects with `failure`, or is
 * answered with it when it is a `Response` or makes one.
 */
async function run(
  capability: "run_mcp_tool" | "read_mcp_tool",
  failOn = "tools/call",
  failure: Failure = malformed(),
  serverTool?: string,
) {
  const tool = capability === "run_mcp_tool" ? "create_issue" : "search_issues";
  const server = fakeMcpServer({ tools: [{ name: serverTool ?? tool }] });
  vi.mocked(ssrfSafeFetch).mockImplementation(async (url, init) => {
    if (String(init.body).includes(`"method":"${failOn}"`)) {
      if (failure instanceof Response) return failure;
      if (typeof failure === "function") return failure(init);
      throw failure;
    }
    return server.fetch(url, init as RequestInit);
  });
  return execute(capability, tool);
}

function execute(capability: string, tool: string, toolCallId = "call-1") {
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
      toolCallId,
      input: { server: "Linear", tool, arguments: {} },
    } as never)
    .then(
      (result: unknown) => result,
      (error: unknown) => error,
    );
}

describe("MCP write whose reply is lost or malformed (SOKOSUMI-CORE-7J)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authProvider.current = undefined;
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

  const unknown = { status: "FAILED", disposition: "UNKNOWN" };

  it("keeps a write that timed out after it was sent UNKNOWN", async () => {
    const error = await run(
      "run_mcp_tool",
      "tools/call",
      new DOMException("timed out", "TimeoutError"),
    );

    expect(receipt()).toMatchObject(unknown);
    expect(receipt()).not.toHaveProperty("operationKey");
    expect(isUncertainToolOutcome(error)).toBe(true);
  });

  it("keeps a write the server answered with a 5xx UNKNOWN", async () => {
    const error = await run(
      "run_mcp_tool",
      "tools/call",
      new Response("upstream failed", { status: 502 }),
    );

    expect(receipt()).toMatchObject(unknown);
    expect(isUncertainToolOutcome(error)).toBe(true);
  });

  it("keeps a write whose connection was reset UNKNOWN", async () => {
    const error = await run(
      "run_mcp_tool",
      "tools/call",
      Object.assign(new TypeError("fetch failed"), {
        cause: Object.assign(new Error("socket hang up"), {
          code: "ECONNRESET",
        }),
      }),
    );

    expect(receipt()).toMatchObject(unknown);
    expect(isUncertainToolOutcome(error)).toBe(true);
  });

  it("keeps a write UNKNOWN when the server answers a plain 4xx", async () => {
    const error = await run(
      "run_mcp_tool",
      "tools/call",
      new Response("Too many requests", { status: 429 }),
    );

    expect(receipt()).toMatchObject(unknown);
    expect(isUncertainToolOutcome(error)).toBe(true);
  });

  it("keeps a write the server answered with 401 UNKNOWN", async () => {
    const error = await run(
      "run_mcp_tool",
      "tools/call",
      new Response("Unauthorized", { status: 401 }),
    );

    expect(receipt()).toMatchObject(unknown);
    expect(isUncertainToolOutcome(error)).toBe(true);
  });

  it("never signs in again and resends a write the server answered with 401", async () => {
    let tokens = {
      access_token: "access-1",
      token_type: "Bearer",
      refresh_token: "refresh-1",
    };
    authProvider.current = {
      tokens: async () => tokens,
      saveTokens: async (next: typeof tokens) => {
        tokens = next;
      },
      redirectToAuthorization: async () => {},
      saveCodeVerifier: async () => {},
      codeVerifier: async () => "verifier",
      redirectUrl: "https://app.example.test/callback",
      clientMetadata: { redirect_uris: [] },
      clientInformation: async () => ({ client_id: "client-1" }),
    };
    const server = fakeMcpServer({
      tools: [{ name: "create_issue" }],
      oauth: true,
    });
    let writes = 0;
    const afterWrite: string[] = [];
    vi.mocked(ssrfSafeFetch).mockImplementation(async (url, init) => {
      if (writes > 0) afterWrite.push(String(url));
      if (String(init.body).includes('"method":"tools/call"')) {
        writes += 1;
        // The handler ran the write, then refused the token.
        if (writes === 1)
          return new Response("Unauthorized", {
            status: 401,
            headers: {
              "www-authenticate":
                'Bearer resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource/mcp"',
            },
          });
      }
      return server.fetch(url, init as RequestInit);
    });

    await execute("run_mcp_tool", "create_issue");

    expect(writes).toBe(1);
    // Signing in again is the SDK's first step to sending the call again.
    expect(afterWrite).toEqual([]);
    expect(receipt()).toMatchObject(unknown);
  });

  it("replays a write the owner confirmed ran instead of sending it again", async () => {
    await run(
      "run_mcp_tool",
      "tools/call",
      new DOMException("timed out", "TimeoutError"),
    );
    const sent = toolCall.create.mock.calls[0]?.[0].data;
    const confirmed = {
      server: "Linear",
      tool: "create_issue",
      ownerConfirmed: true,
    };
    toolCall.findUnique.mockResolvedValue({
      ...sent,
      status: "COMPLETED",
      disposition: "APPLIED",
      verification: "NONE",
      result: confirmed,
    });
    vi.mocked(ssrfSafeFetch).mockClear();

    const replay = await execute("run_mcp_tool", "create_issue");

    expect(replay).toEqual(confirmed);
    expect(ssrfSafeFetch).not.toHaveBeenCalled();
  });

  it("refuses a write whose connection never came up", async () => {
    const real =
      await vi.importActual<typeof import("@sokosumi/net")>("@sokosumi/net");
    // The guard refuses a loopback address before it connects.
    await run("run_mcp_tool", "tools/call", (init) =>
      real.ssrfSafeFetch("http://127.0.0.1:9/mcp", init),
    );

    expect(receipt()).toMatchObject(refused);
  });

  it("keeps a write UNKNOWN even when the server answers it with a refusal", async () => {
    const error = await run("run_mcp_tool", "none", malformed(), "other_tool");

    expect(receipt()).toMatchObject(unknown);
    expect(isUncertainToolOutcome(error)).toBe(true);
  });

  it("keeps a write UNKNOWN when a refusal for this id is not valid JSON-RPC", async () => {
    const error = await run("run_mcp_tool", "tools/call", (init) =>
      Response.json({
        id: JSON.parse(String(init.body)).id,
        error: { code: -32602, message: "Invalid params" },
      }),
    );

    expect(receipt()).toMatchObject(unknown);
    expect(isUncertainToolOutcome(error)).toBe(true);
  });
  it("leaves a write refused when sign-in before the call gets a malformed reply", async () => {
    authProvider.current = {
      tokens: async () => ({ access_token: "old", token_type: "Bearer" }),
      saveTokens: async () => {},
      redirectToAuthorization: async () => {},
      saveCodeVerifier: async () => {},
      codeVerifier: async () => "verifier",
      redirectUrl: "https://app.example.test/callback",
      clientMetadata: { redirect_uris: [] },
      clientInformation: async () => ({ client_id: "client" }),
    };
    const server = fakeMcpServer({ tools: [{ name: "create_issue" }] });
    const signIn = vi.fn();
    vi.mocked(ssrfSafeFetch).mockImplementation(async (url, init) => {
      if (String(url) !== "https://mcp.example.test/mcp") {
        signIn();
        throw malformed();
      }
      if (String(init.body).includes('"method":"initialize"'))
        return new Response("Unauthorized", { status: 401 });
      if (String(init.body).includes('"method":"tools/call"'))
        throw new Error("the call must not be sent");
      return server.fetch(url, init as RequestInit);
    });

    await execute("run_mcp_tool", "create_issue");

    expect(signIn).toHaveBeenCalled();
    expect(receipt()).toMatchObject(refused);
  });

  it("refuses a write when the reply to the handshake is malformed", async () => {
    await run("run_mcp_tool", "initialize");

    expect(receipt()).toMatchObject(refused);
  });
});

describe("owner settling an MCP write while it is in flight", () => {
  afterEach(() => {
    for (const fn of Object.values(toolCall)) fn.mockReset();
  });

  it("cannot free the write until its dispatch ends, so a retry never sends it twice", async () => {
    const store = rowStore<Record<string, unknown>>([]);
    toolCall.findUnique.mockImplementation(
      async ({
        where,
      }: {
        where: {
          operationKey?: string;
          turnId_toolCallId?: { toolCallId: string };
        };
      }) =>
        store.rows.find((row) =>
          where.operationKey
            ? row.operationKey === where.operationKey
            : row.toolCallId === where.turnId_toolCallId?.toolCallId,
        ) ?? null,
    );
    toolCall.create.mockImplementation(async ({ data }) => {
      store.rows.push({
        id: `row-${store.rows.length + 1}`,
        status: "PENDING",
        disposition: null,
        verification: "NONE",
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      });
    });
    toolCall.count.mockResolvedValue(0);
    toolCall.updateMany.mockImplementation(store.updateMany);
    toolCall.findFirst.mockImplementation(store.findFirst);
    toolCall.findMany.mockImplementation(store.findMany);
    const server = fakeMcpServer({ tools: [{ name: "create_issue" }] });
    let sends = 0;
    let dropReply!: (error: unknown) => void;
    const reply = new Promise<Response>((_, reject) => {
      dropReply = reject;
    });
    vi.mocked(ssrfSafeFetch).mockImplementation(async (url, init) => {
      if (String(init.body).includes('"method":"tools/call"')) {
        sends += 1;
        return reply;
      }
      return server.fetch(url, init as RequestInit);
    });
    const botId = authorized.turn.sokoBotId;

    const first = execute("run_mcp_tool", "create_issue");
    await vi.waitFor(() => expect(sends).toBe(1));
    const sent = store.rows[0]!;
    expect(sent).toMatchObject({ status: "PENDING", disposition: "UNKNOWN" });

    // The server holds its reply: the owner can neither see nor free the write.
    expect(await listUncertainSokoBotActions(botId)).toEqual([]);
    expect(
      await resolveUncertainSokoBotAction(
        botId,
        String(sent.id),
        "DID_NOT_RUN",
      ),
    ).toBeNull();
    expect(sent.operationKey).toBeTruthy();
    const retry = await execute("run_mcp_tool", "create_issue", "call-2");
    expect(isUncertainToolOutcome(retry)).toBe(true);
    expect(sends).toBe(1);

    // The reply is lost: the dispatch has ended, and now the owner decides.
    dropReply(new DOMException("timed out", "TimeoutError"));
    await first;
    expect(sent).toMatchObject({ status: "FAILED", disposition: "UNKNOWN" });
    expect(await listUncertainSokoBotActions(botId)).toHaveLength(1);
    expect(
      await resolveUncertainSokoBotAction(
        botId,
        String(sent.id),
        "DID_NOT_RUN",
      ),
    ).toMatchObject({ outcome: "DID_NOT_RUN" });
    expect(sent).toMatchObject({ disposition: "REJECTED", operationKey: null });
  });
});
