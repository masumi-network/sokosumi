import { createMcpHandler } from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CmoMcpCaller } from "./auth";

const h = vi.hoisted(() => ({
  getCmoCatalog: vi.fn(),
  registerCusoForAgent: vi.fn(),
  listCusosForUser: vi.fn(),
  listUserCmoAgentTokens: vi.fn(),
  revokeUserCmoAgentTokens: vi.fn(),
  listCmoMcpChatHistory: vi.fn(),
  requireCmoMcpCuso: vi.fn(),
  requireCmoMcpOverview: vi.fn(),
  formatCmoMcpStatus: vi.fn(),
  waitForCmoMcpTarget: vi.fn(),
}));

vi.mock("@/services/cmo-catalog.service", () => ({
  getCmoCatalog: h.getCmoCatalog,
}));

vi.mock("@/services/cmo-cuso.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/cmo-cuso.service")>();
  return {
    ...actual,
    listCusosForUser: h.listCusosForUser,
  };
});

vi.mock("./auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./auth")>();
  return {
    ...actual,
    listUserCmoAgentTokens: h.listUserCmoAgentTokens,
    revokeUserCmoAgentTokens: h.revokeUserCmoAgentTokens,
  };
});

vi.mock("./chat", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./chat")>();
  return {
    ...actual,
    listCmoMcpChatHistory: h.listCmoMcpChatHistory,
  };
});

vi.mock("./register", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./register")>();
  return {
    ...actual,
    registerCusoForAgent: h.registerCusoForAgent,
  };
});

vi.mock("./status", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./status")>();
  return {
    ...actual,
    requireCmoMcpCuso: h.requireCmoMcpCuso,
    requireCmoMcpOverview: h.requireCmoMcpOverview,
    formatCmoMcpStatus: h.formatCmoMcpStatus,
    waitForCmoMcpTarget: h.waitForCmoMcpTarget,
  };
});

import { createCmoMcpServer } from "./server";
import { getCmoMcpSkillCatalog } from "./skills";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const STRATEGY_ID = "22222222-2222-4222-8222-222222222222";
const POST_ID = "33333333-3333-4333-8333-333333333333";
const USER_ID = "user-mcp-smoke";

const ACTIVE_AGENT_CALLER: CmoMcpCaller = {
  userId: USER_ID,
  authKind: "agent_token",
  accessLevel: "active",
  boundProjectId: PROJECT_ID,
  agentKeyId: "key-self",
  authContext: {
    actor: "user",
    userId: USER_ID,
    organizationId: null,
    role: "user",
  },
};

const PENDING_PAYMENT_CALLER: CmoMcpCaller = {
  ...ACTIVE_AGENT_CALLER,
  accessLevel: "pending_payment",
};

/** Exact set of 29 curated CMO.xyz MCP tools registered by `createCmoMcpServer`. */
const EXPECTED_TOOL_NAMES = [
  "cuso_agent_tokens_list",
  "cuso_agent_tokens_revoke",
  "cuso_billing_portal",
  "cuso_brand_update",
  "cuso_chat_history",
  "cuso_chat_send",
  "cuso_competitors_manage",
  "cuso_competitors_read",
  "cuso_connect_channel",
  "cuso_draft_manage",
  "cuso_get_checkout_link",
  "cuso_get_status",
  "cuso_list",
  "cuso_piece_text_read",
  "cuso_plans",
  "cuso_register",
  "cuso_seo_read",
  "cuso_seo_work",
  "cuso_skills_read",
  "cuso_strategy_answer_question",
  "cuso_strategy_approve",
  "cuso_strategy_request",
  "cuso_tiktok_creator_read",
  "cuso_trends_breakouts",
  "cuso_trends_post_detail",
  "cuso_trends_refresh",
  "cuso_trends_watchlist_list",
  "cuso_trends_watchlist_manage",
  "cuso_wait",
] as const;

/** Schema-valid minimal inputs for every authenticated CMO.xyz MCP tool. */
const AUTHENTICATED_TOOL_SMOKE_ARGS: Record<string, Record<string, unknown>> = {
  cuso_agent_tokens_list: {},
  cuso_agent_tokens_revoke: { keyId: "key-self" },
  cuso_billing_portal: { projectId: PROJECT_ID },
  cuso_brand_update: { projectId: PROJECT_ID, action: "confirm" },
  cuso_chat_history: { projectId: PROJECT_ID, limit: 10 },
  cuso_chat_send: { projectId: PROJECT_ID, message: "Hello Cuso" },
  cuso_competitors_manage: {
    projectId: PROJECT_ID,
    action: "add",
    name: "RivalCo",
  },
  cuso_competitors_read: { projectId: PROJECT_ID, view: "overview" },
  cuso_connect_channel: {
    projectId: PROJECT_ID,
    provider: "linkedin",
    action: "connect",
  },
  cuso_draft_manage: {
    projectId: PROJECT_ID,
    postId: POST_ID,
    action: "approve",
    expectedRevision: 1,
  },
  cuso_get_checkout_link: { projectId: PROJECT_ID, billingInterval: "month" },
  cuso_get_status: { projectId: PROJECT_ID, section: "overview" },
  cuso_list: {},
  cuso_piece_text_read: { projectId: PROJECT_ID, entryId: "newsletter-w1-6" },
  cuso_seo_read: { projectId: PROJECT_ID, view: "overview" },
  cuso_seo_work: { projectId: PROJECT_ID, action: "request_ideas" },
  cuso_strategy_answer_question: {
    projectId: PROJECT_ID,
    questionId: "q-1",
    answer: "yes",
  },
  cuso_strategy_approve: { projectId: PROJECT_ID, strategyId: STRATEGY_ID },
  cuso_strategy_request: { projectId: PROJECT_ID },
  cuso_tiktok_creator_read: { projectId: PROJECT_ID, postId: POST_ID },
  cuso_trends_breakouts: { projectId: PROJECT_ID },
  cuso_trends_post_detail: { projectId: PROJECT_ID, postId: POST_ID },
  cuso_trends_refresh: { projectId: PROJECT_ID },
  cuso_trends_watchlist_list: { projectId: PROJECT_ID },
  cuso_trends_watchlist_manage: {
    projectId: PROJECT_ID,
    action: "add",
    platform: "tiktok",
    handleOrUrl: "@acme_creator",
  },
  cuso_wait: {
    projectId: PROJECT_ID,
    target: "research",
    timeoutSeconds: 1,
  },
};

const EXPECTED_STATIC_CUSO_RESOURCES = ["cuso://cusos", "cuso://plans"];

const EXPECTED_CUSO_RESOURCE_TEMPLATES = [
  "cuso://projects/{projectId}/brand-brain",
  "cuso://projects/{projectId}/calendar",
  "cuso://projects/{projectId}/chat/recent",
  "cuso://projects/{projectId}/competitors",
  "cuso://projects/{projectId}/drafts",
  "cuso://projects/{projectId}/overview",
  "cuso://projects/{projectId}/production/status",
  "cuso://projects/{projectId}/reports",
  "cuso://projects/{projectId}/seo",
  "cuso://projects/{projectId}/strategy/current",
  "cuso://projects/{projectId}/trends/breakouts",
];

const EXPECTED_PROMPT_NAMES = [
  "adapt-breakout-trend",
  "daily-cmo-briefing",
  "marketing-council",
  "onboard-cuso",
  "review-waiting-drafts",
  "weekly-marketing-review",
];

interface ListedTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: { type?: string };
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
}

interface ToolCallRpcResponse {
  result?: {
    isError?: boolean;
    content: Array<{ type: string; text: string }>;
  };
  error?: { code: number; message: string };
}

async function rpcCall<T>(
  caller: CmoMcpCaller | null,
  body: Record<string, unknown>,
): Promise<{ status: number; data: T }> {
  const catalog = await getCmoMcpSkillCatalog();
  const handler = createMcpHandler(() =>
    createCmoMcpServer(
      {
        caller,
        clientIp: "198.51.100.10",
        requestUrl: "https://mcp.cmo.xyz/",
        hostHeader: "mcp.cmo.xyz",
      },
      catalog,
    ),
  );
  const res = await handler.fetch(
    new Request("https://mcp.cmo.xyz/", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Host: "mcp.cmo.xyz",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }),
    }),
  );
  const raw = await res.text();
  const dataLines = raw
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trim())
    .filter(Boolean);
  const lastDataLine = dataLines.at(-1);
  return { status: res.status, data: JSON.parse(lastDataLine ?? raw) };
}

describe("CMO.xyz MCP server registry completeness and in-memory dispatch smoke", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.getCmoCatalog.mockResolvedValue({
      plans: [
        {
          tier: "starter",
          name: "Starter",
          interval: "month",
          credits: 5000,
          priceAmount: 9900,
          currency: "usd",
          productId: "prod-starter",
        },
      ],
      topUps: [],
    });
    h.registerCusoForAgent.mockResolvedValue({
      projectId: PROJECT_ID,
      status: "awaiting_subscription",
      agentToken: "cmo_agent_test_token",
      tokenStatus: "pending_payment",
      tokenExpiresAt: "2026-12-03T00:00:00.000Z",
      checkoutUrl: "https://checkout.polar.sh/cs_smoke",
      availablePlans: [],
      instructions: "Complete checkout to activate Cuso.",
    });
    h.listCusosForUser.mockResolvedValue([
      {
        projectId: PROJECT_ID,
        businessName: "Acme",
        websiteUrl: "https://acme.example/",
        hiring: false,
        createdAt: new Date("2026-11-30T10:00:00.000Z"),
      },
    ]);
    h.listUserCmoAgentTokens.mockResolvedValue([
      {
        keyId: "key-self",
        projectId: PROJECT_ID,
        status: "active",
        createdAt: "2026-11-30T10:00:00.000Z",
        expiresAt: null,
      },
    ]);
    h.revokeUserCmoAgentTokens.mockResolvedValue(1);
    h.requireCmoMcpCuso.mockResolvedValue({
      projectId: PROJECT_ID,
      sokoBotId: "bot-1",
      workspaceId: "ws-1",
    });
    h.listCmoMcpChatHistory.mockResolvedValue({
      messages: [],
      hasMore: false,
    });
    h.requireCmoMcpOverview.mockResolvedValue({ projectId: PROJECT_ID });
    h.formatCmoMcpStatus.mockReturnValue({
      projectId: PROJECT_ID,
      stage: "active",
    });
    h.waitForCmoMcpTarget.mockResolvedValue({
      projectId: PROJECT_ID,
      target: "subscription",
      done: true,
      timedOut: false,
      stage: "researching",
    });
  });

  it("registers all 29 tools, 13 cuso:// resources/templates, and 6 prompts with complete metadata and zero Sokosumi branding", async () => {
    const [toolsRes, resourcesRes, templatesRes, promptsRes] =
      await Promise.all([
        rpcCall<{ result: { tools: ListedTool[] } }>(null, {
          method: "tools/list",
          params: {},
        }),
        rpcCall<{
          result: {
            resources: Array<{
              uri: string;
              name: string;
              description?: string;
            }>;
          };
        }>(null, { method: "resources/list", params: {} }),
        rpcCall<{
          result: {
            resourceTemplates: Array<{
              uriTemplate: string;
              name: string;
              description?: string;
            }>;
          };
        }>(null, { method: "resources/templates/list", params: {} }),
        rpcCall<{
          result: {
            prompts: Array<{ name: string; description?: string }>;
          };
        }>(null, { method: "prompts/list", params: {} }),
      ]);

    expect(toolsRes.status).toBe(200);
    const tools = toolsRes.data.result.tools;
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      ...EXPECTED_TOOL_NAMES,
    ]);
    expect(tools).toHaveLength(29);

    for (const tool of tools) {
      expect(tool.title, `${tool.name} title`).toBeTruthy();
      expect(tool.description, `${tool.name} description`).toBeTruthy();
      expect(tool.inputSchema?.type, `${tool.name} inputSchema.type`).toBe(
        "object",
      );
      expect(
        typeof tool.annotations?.readOnlyHint,
        `${tool.name} readOnlyHint`,
      ).toBe("boolean");
      expect(
        typeof tool.annotations?.destructiveHint,
        `${tool.name} destructiveHint`,
      ).toBe("boolean");
      expect(
        typeof tool.annotations?.idempotentHint,
        `${tool.name} idempotentHint`,
      ).toBe("boolean");
      expect(
        typeof tool.annotations?.openWorldHint,
        `${tool.name} openWorldHint`,
      ).toBe("boolean");
      if (tool.annotations?.readOnlyHint) {
        expect(
          tool.annotations.destructiveHint,
          `${tool.name} read-only tool must not be destructive`,
        ).toBe(false);
      }
      expect(tool.title, `${tool.name} title branding`).not.toMatch(
        /sokosumi/i,
      );
      expect(tool.description, `${tool.name} description branding`).not.toMatch(
        /sokosumi/i,
      );
    }

    const staticCusoUris = resourcesRes.data.result.resources
      .map((item) => item.uri)
      .filter((uri) => uri.startsWith("cuso://"))
      .sort();
    expect(staticCusoUris).toEqual(EXPECTED_STATIC_CUSO_RESOURCES);

    const cusoTemplates = templatesRes.data.result.resourceTemplates
      .map((item) => item.uriTemplate)
      .filter((uri) => uri.startsWith("cuso://"))
      .sort();
    expect(cusoTemplates).toEqual(EXPECTED_CUSO_RESOURCE_TEMPLATES);

    const prompts = promptsRes.data.result.prompts;
    expect(prompts.map((prompt) => prompt.name).sort()).toEqual(
      EXPECTED_PROMPT_NAMES,
    );
    for (const prompt of prompts) {
      expect(prompt.description, `${prompt.name} description`).toBeTruthy();
      expect(prompt.description, `${prompt.name} branding`).not.toMatch(
        /sokosumi/i,
      );
    }
  });

  it("dispatches all 29 registered tools with valid schemas through JSON-RPC without crashes", async () => {
    const smokeToolNames = [
      "cuso_plans",
      "cuso_skills_read",
      "cuso_register",
      ...Object.keys(AUTHENTICATED_TOOL_SMOKE_ARGS),
    ].sort();
    expect(smokeToolNames).toEqual([...EXPECTED_TOOL_NAMES]);

    // 3 public tools dispatch cleanly unauthenticated.
    const plansCall = await rpcCall<ToolCallRpcResponse>(null, {
      method: "tools/call",
      params: { name: "cuso_plans", arguments: { billingInterval: "month" } },
    });
    expect(plansCall.data.error).toBeUndefined();
    expect(plansCall.data.result?.isError).toBeFalsy();
    expect(JSON.parse(plansCall.data.result?.content[0]?.text ?? "{}")).toEqual(
      expect.objectContaining({
        plans: [expect.objectContaining({ tier: "starter" })],
      }),
    );

    const skillsCall = await rpcCall<ToolCallRpcResponse>(null, {
      method: "tools/call",
      params: {
        name: "cuso_skills_read",
        arguments: {
          slug: "marketing-council",
          advisors: ["april-dunford", "alex-hormozi", "byron-sharp"],
        },
      },
    });
    expect(skillsCall.data.error).toBeUndefined();
    expect(skillsCall.data.result?.isError).toBeFalsy();
    const skillsPayload = JSON.parse(
      skillsCall.data.result?.content[0]?.text ?? "{}",
    );
    expect(skillsPayload.slug).toBe("marketing-council");
    expect(skillsPayload.advisors).toEqual([
      "april-dunford",
      "alex-hormozi",
      "byron-sharp",
    ]);

    const registerCall = await rpcCall<ToolCallRpcResponse>(null, {
      method: "tools/call",
      params: {
        name: "cuso_register",
        arguments: {
          ownerEmail: "founder@acme.example",
          websiteUrl: "https://acme.example",
        },
      },
    });
    expect(registerCall.data.error).toBeUndefined();
    expect(registerCall.data.result?.isError).toBeFalsy();
    expect(h.registerCusoForAgent).toHaveBeenCalledOnce();

    // All 26 authenticated tools validate schemas and reach their auth guard cleanly.
    for (const [name, args] of Object.entries(AUTHENTICATED_TOOL_SMOKE_ARGS)) {
      const res = await rpcCall<ToolCallRpcResponse>(null, {
        method: "tools/call",
        params: { name, arguments: args },
      });
      expect(res.status, `${name} HTTP status`).toBe(200);
      expect(res.data.error, `${name} JSON-RPC error`).toBeUndefined();
      expect(res.data.result?.isError, `${name} isError`).toBe(true);
      const payload = JSON.parse(res.data.result?.content[0]?.text ?? "{}");
      expect(payload, `${name} unauthenticated payload`).toMatchObject({
        error: "forbidden",
        message: expect.any(String),
      });
    }
  });

  it("handles authenticated core server tool dispatch and marketing-council prompt rendering", async () => {
    const listCall = await rpcCall<ToolCallRpcResponse>(ACTIVE_AGENT_CALLER, {
      method: "tools/call",
      params: { name: "cuso_list", arguments: {} },
    });
    expect(listCall.data.result?.isError).toBeFalsy();
    expect(
      JSON.parse(listCall.data.result?.content[0]?.text ?? "{}").cusos,
    ).toHaveLength(1);

    const statusCall = await rpcCall<ToolCallRpcResponse>(ACTIVE_AGENT_CALLER, {
      method: "tools/call",
      params: {
        name: "cuso_get_status",
        arguments: { projectId: PROJECT_ID, section: "overview" },
      },
    });
    expect(statusCall.data.result?.isError).toBeFalsy();
    expect(h.formatCmoMcpStatus).toHaveBeenCalledWith(
      { projectId: PROJECT_ID },
      "overview",
    );

    const chatCall = await rpcCall<ToolCallRpcResponse>(ACTIVE_AGENT_CALLER, {
      method: "tools/call",
      params: {
        name: "cuso_chat_history",
        arguments: { projectId: PROJECT_ID, limit: 15 },
      },
    });
    expect(chatCall.data.result?.isError).toBeFalsy();
    expect(h.listCmoMcpChatHistory).toHaveBeenCalledOnce();

    const revokeOther = await rpcCall<ToolCallRpcResponse>(
      ACTIVE_AGENT_CALLER,
      {
        method: "tools/call",
        params: {
          name: "cuso_agent_tokens_revoke",
          arguments: { keyId: "key-other" },
        },
      },
    );
    expect(revokeOther.data.result?.isError).toBe(true);
    expect(
      JSON.parse(revokeOther.data.result?.content[0]?.text ?? "{}"),
    ).toMatchObject({ error: "forbidden", message: expect.any(String) });

    const promptCall = await rpcCall<{
      result?: {
        messages: Array<{
          role: string;
          content: { type: string; text: string };
        }>;
      };
    }>(ACTIVE_AGENT_CALLER, {
      method: "prompts/get",
      params: {
        name: "marketing-council",
        arguments: {
          projectId: PROJECT_ID,
          question: "Should we drop our 14-day free trial?",
          advisors: "april-dunford, byron-sharp",
        },
      },
    });
    const text = promptCall.data.result?.messages[0]?.content.text ?? "";
    expect(text).toContain("april-dunford");
    expect(text).toContain("byron-sharp");
    expect(text).toContain("Disagreement Map");
    expect(text).toContain("Chair Synthesis");
  });

  it("rejects invalid Zod tool inputs, enforces pending_payment payment_required while allowing subscription wait, and reads cuso:// resources", async () => {
    // (a) Invalid Zod input is rejected before reaching the tool handler.
    const invalidInput = await rpcCall<ToolCallRpcResponse>(
      ACTIVE_AGENT_CALLER,
      {
        method: "tools/call",
        params: {
          name: "cuso_get_status",
          arguments: { projectId: "not-a-uuid", section: "overview" },
        },
      },
    );
    expect(invalidInput.status).toBe(200);
    expect(
      invalidInput.data.error !== undefined ||
        invalidInput.data.result?.isError === true,
    ).toBe(true);
    expect(h.requireCmoMcpOverview).not.toHaveBeenCalled();

    // (b) pending_payment blocks operational tools with payment_required,
    // while cuso_wait(target: "subscription") remains allowed.
    const blockedChatHistory = await rpcCall<ToolCallRpcResponse>(
      PENDING_PAYMENT_CALLER,
      {
        method: "tools/call",
        params: {
          name: "cuso_chat_history",
          arguments: { projectId: PROJECT_ID, limit: 10 },
        },
      },
    );
    expect(blockedChatHistory.data.error).toBeUndefined();
    expect(blockedChatHistory.data.result?.isError).toBe(true);
    expect(
      JSON.parse(blockedChatHistory.data.result?.content[0]?.text ?? "{}"),
    ).toMatchObject({ error: "payment_required", message: expect.any(String) });
    expect(h.listCmoMcpChatHistory).not.toHaveBeenCalled();

    const blockedDraftsStatus = await rpcCall<ToolCallRpcResponse>(
      PENDING_PAYMENT_CALLER,
      {
        method: "tools/call",
        params: {
          name: "cuso_get_status",
          arguments: { projectId: PROJECT_ID, section: "drafts" },
        },
      },
    );
    expect(blockedDraftsStatus.data.error).toBeUndefined();
    expect(blockedDraftsStatus.data.result?.isError).toBe(true);
    expect(
      JSON.parse(blockedDraftsStatus.data.result?.content[0]?.text ?? "{}"),
    ).toMatchObject({ error: "payment_required", message: expect.any(String) });
    expect(h.requireCmoMcpOverview).not.toHaveBeenCalled();

    const blockedResearchWait = await rpcCall<ToolCallRpcResponse>(
      PENDING_PAYMENT_CALLER,
      {
        method: "tools/call",
        params: {
          name: "cuso_wait",
          arguments: {
            projectId: PROJECT_ID,
            target: "research",
            timeoutSeconds: 1,
          },
        },
      },
    );
    expect(blockedResearchWait.data.error).toBeUndefined();
    expect(blockedResearchWait.data.result?.isError).toBe(true);
    expect(
      JSON.parse(blockedResearchWait.data.result?.content[0]?.text ?? "{}"),
    ).toMatchObject({ error: "payment_required", message: expect.any(String) });
    expect(h.waitForCmoMcpTarget).not.toHaveBeenCalled();

    const allowedSubWait = await rpcCall<ToolCallRpcResponse>(
      PENDING_PAYMENT_CALLER,
      {
        method: "tools/call",
        params: {
          name: "cuso_wait",
          arguments: {
            projectId: PROJECT_ID,
            target: "subscription",
            timeoutSeconds: 1,
          },
        },
      },
    );
    expect(allowedSubWait.data.error).toBeUndefined();
    expect(allowedSubWait.data.result?.isError).toBeFalsy();
    expect(h.waitForCmoMcpTarget).toHaveBeenCalledWith(
      expect.objectContaining({
        caller: PENDING_PAYMENT_CALLER,
        projectId: PROJECT_ID,
        target: "subscription",
      }),
    );

    // (c) Direct resources/read smoke on public cuso://plans and authenticated cuso://projects/{projectId}/overview.
    const plansResource = await rpcCall<{
      result?: { contents: Array<{ uri: string; text: string }> };
      error?: { code: number; message: string };
    }>(null, {
      method: "resources/read",
      params: { uri: "cuso://plans" },
    });
    expect(plansResource.data.error).toBeUndefined();
    const plansText = plansResource.data.result?.contents[0]?.text ?? "";
    expect(plansText).not.toMatch(/sokosumi/i);
    expect(JSON.parse(plansText)).toMatchObject({
      plans: [expect.objectContaining({ tier: "starter" })],
    });

    const overviewResource = await rpcCall<{
      result?: { contents: Array<{ uri: string; text: string }> };
      error?: { code: number; message: string };
    }>(ACTIVE_AGENT_CALLER, {
      method: "resources/read",
      params: { uri: `cuso://projects/${PROJECT_ID}/overview` },
    });
    expect(overviewResource.data.error).toBeUndefined();
    expect(
      JSON.parse(overviewResource.data.result?.contents[0]?.text ?? "{}"),
    ).toEqual({
      projectId: PROJECT_ID,
      stage: "active",
    });

    const pendingOverviewResource = await rpcCall<{
      result?: { contents: Array<{ uri: string; text: string }> };
      error?: { code: number; message: string };
    }>(PENDING_PAYMENT_CALLER, {
      method: "resources/read",
      params: { uri: `cuso://projects/${PROJECT_ID}/overview` },
    });
    expect(pendingOverviewResource.data.error).toBeDefined();
    expect(pendingOverviewResource.data.error?.message).toMatch(
      /subscription confirmation/i,
    );
  });
});
