import { createMcpHandler } from "@modelcontextprotocol/server";
import { CMO_MCP_UI } from "@sokosumi/mcp-ui";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CmoMcpCaller } from "./auth";
import { resetCmoMcpRateLimitForTests } from "./rate-limit";

const h = vi.hoisted(() => ({
  getCmoCatalog: vi.fn(),
  registerCusoForAgent: vi.fn(),
  listCusosForUser: vi.fn(),
  startCmoOnboarding: vi.fn(),
  startCmoProductionForProject: vi.fn(),
  setCmoAdBudget: vi.fn(),
  setCmoChannelProductionMode: vi.fn(),
  setCusoEmailAsks: vi.fn(),
  readCusoEmailAsks: vi.fn(),
  requireCmoStrategyFitted: vi.fn(),
  approveMarketingStrategy: vi.fn(),
  mayApproveMarketingStrategy: vi.fn(),
  setCmoPresenter: vi.fn(),
  clearCmoPresenter: vi.fn(),
  createCmoHumanApprovalLink: vi.fn(),
  projectFindFirst: vi.fn(),
  marketingStrategyFindFirst: vi.fn(),
  listUserCmoAgentTokens: vi.fn(),
  revokeUserCmoAgentTokens: vi.fn(),
  sendEmail: vi.fn(),
  userFindUnique: vi.fn(),
  listCmoMcpChatHistory: vi.fn(),
  postCusoMemberMessage: vi.fn(),
  assertCmoMcpPaidForWork: vi.fn(),
  requireCmoMcpCuso: vi.fn(),
  requireCmoMcpOverview: vi.fn(),
  formatCmoMcpStatus: vi.fn(),
  waitForCmoMcpTarget: vi.fn(),
}));

vi.mock("@/clients/email.client", () => ({ sendEmail: h.sendEmail }));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    user: { findUnique: h.userFindUnique },
    project: { findFirst: h.projectFindFirst },
    marketingStrategy: { findFirst: h.marketingStrategyFindFirst },
  },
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
    startCmoProductionForProject: h.startCmoProductionForProject,
  };
});

vi.mock("@/services/cmo-hiring.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/cmo-hiring.service")>();
  return {
    ...actual,
    startCmoOnboarding: h.startCmoOnboarding,
  };
});

vi.mock("@/services/cmo-strategy.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/cmo-strategy.service")>();
  return {
    ...actual,
    setCmoAdBudget: h.setCmoAdBudget,
    setCmoChannelProductionMode: h.setCmoChannelProductionMode,
    requireCmoStrategyFitted: h.requireCmoStrategyFitted,
  };
});

vi.mock("@/services/marketing-strategy.service", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/services/marketing-strategy.service")
    >();
  return {
    ...actual,
    approveMarketingStrategy: h.approveMarketingStrategy,
    mayApproveMarketingStrategy: h.mayApproveMarketingStrategy,
  };
});

vi.mock("@/services/cmo-presenter.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/cmo-presenter.service")>();
  return {
    ...actual,
    setCmoPresenter: h.setCmoPresenter,
    clearCmoPresenter: h.clearCmoPresenter,
  };
});

vi.mock("@/services/cuso-email-asks.service", () => ({
  setCusoEmailAsks: h.setCusoEmailAsks,
  readCusoEmailAsks: h.readCusoEmailAsks,
}));

vi.mock("./callbacks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./callbacks")>();
  return {
    ...actual,
    createCmoHumanApprovalLink: h.createCmoHumanApprovalLink,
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

vi.mock("@/services/cuso-room-message.service", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/services/cuso-room-message.service")
    >();
  return { ...actual, postCusoMemberMessage: h.postCusoMemberMessage };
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
    assertCmoMcpPaidForWork: h.assertCmoMcpPaidForWork,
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

/** Exact set of 43 curated CMO.xyz MCP tools registered by `createCmoMcpServer`. */
const EXPECTED_TOOL_NAMES = [
  "cuso_ads_budget",
  "cuso_ads_manage",
  "cuso_ads_read",
  "cuso_agent_tokens_list",
  "cuso_agent_tokens_revoke",
  "cuso_billing_portal",
  "cuso_brand_update",
  "cuso_channel_mode",
  "cuso_chat_history",
  "cuso_chat_send",
  "cuso_competitors_manage",
  "cuso_competitors_read",
  "cuso_connect_channel",
  "cuso_draft_manage",
  "cuso_email_asks",
  "cuso_get_checkout_link",
  "cuso_get_status",
  "cuso_hire",
  "cuso_list",
  "cuso_media_generate",
  "cuso_media_read",
  "cuso_newsletter_manage",
  "cuso_newsletter_read",
  "cuso_piece_text_read",
  "cuso_plans",
  "cuso_post_create",
  "cuso_presenter",
  "cuso_register",
  "cuso_results_read",
  "cuso_seo_read",
  "cuso_seo_work",
  "cuso_show_today",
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
  cuso_ads_budget: { projectId: PROJECT_ID, monthly: 500, currency: "USD" },
  cuso_ads_manage: {
    projectId: PROJECT_ID,
    action: "pause",
    accountId: "acct-1",
    campaignId: "camp-1",
  },
  cuso_ads_read: { projectId: PROJECT_ID, view: "overview" },
  cuso_agent_tokens_list: {},
  cuso_agent_tokens_revoke: { keyId: "key-self" },
  cuso_billing_portal: { projectId: PROJECT_ID },
  cuso_brand_update: { projectId: PROJECT_ID, action: "confirm" },
  cuso_channel_mode: {
    projectId: PROJECT_ID,
    channel: "linkedin",
    mode: "manual",
  },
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
  cuso_email_asks: { projectId: PROJECT_ID, enabled: true },
  cuso_get_checkout_link: { projectId: PROJECT_ID, billingInterval: "month" },
  cuso_get_status: { projectId: PROJECT_ID, section: "overview" },
  cuso_hire: { websiteUrl: "https://acme.example" },
  cuso_list: {},
  cuso_media_generate: {
    projectId: PROJECT_ID,
    mode: "image",
    idempotencyKey: "smoke-key-1234",
    prompt: "Studio product hero",
  },
  cuso_media_read: { projectId: PROJECT_ID, view: "brand_media" },
  cuso_newsletter_manage: {
    projectId: PROJECT_ID,
    action: "verify_sending_domain",
  },
  cuso_newsletter_read: { projectId: PROJECT_ID, view: "overview" },
  cuso_piece_text_read: { projectId: PROJECT_ID, entryId: "newsletter-w1-6" },
  cuso_post_create: {
    projectId: PROJECT_ID,
    provider: "x",
    text: "Shipping the release today.",
  },
  cuso_presenter: { projectId: PROJECT_ID, action: "clear" },
  cuso_results_read: { projectId: PROJECT_ID, view: "overview" },
  cuso_seo_read: { projectId: PROJECT_ID, view: "overview" },
  cuso_seo_work: { projectId: PROJECT_ID, action: "request_ideas" },
  cuso_show_today: { projectId: PROJECT_ID },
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
    title?: string;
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

/** Every `description` string anywhere in a JSON Schema. */
function collectSchemaDescriptions(schema: unknown): string[] {
  if (Array.isArray(schema)) return schema.flatMap(collectSchemaDescriptions);
  if (!schema || typeof schema !== "object") return [];
  return Object.entries(schema).flatMap(([key, value]) =>
    key === "description" && typeof value === "string"
      ? [value]
      : collectSchemaDescriptions(value),
  );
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
    resetCmoMcpRateLimitForTests();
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

  it("registers all 43 tools, 13 cuso:// resources/templates, and 6 prompts with complete metadata and zero Sokosumi branding", async () => {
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
    expect(tools).toHaveLength(43);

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

  // Claude's connector directory flags a tool without `annotations.title`.
  it("titles every tool in its annotations, matching its human title", async () => {
    const { data } = await rpcCall<{ result: { tools: ListedTool[] } }>(null, {
      method: "tools/list",
      params: {},
    });
    expect(data.result.tools).toHaveLength(EXPECTED_TOOL_NAMES.length);
    for (const tool of data.result.tools) {
      expect(tool.annotations?.title, tool.name).toBe(tool.title);
    }
  });

  // Directory policy: a tool's description, and each of its parameter
  // descriptions, talks only about that tool. Cross-tool guidance lives in
  // the server instructions and the `skill://cuso/...` skills.
  it("never names another tool in a tool or parameter description", async () => {
    const { data } = await rpcCall<{
      result: {
        tools: Array<
          ListedTool & { inputSchema?: unknown; outputSchema?: unknown }
        >;
      };
    }>(null, { method: "tools/list", params: {} });
    const mentions: string[] = [];
    for (const tool of data.result.tools) {
      const texts = [
        tool.description ?? "",
        ...collectSchemaDescriptions(tool.inputSchema),
        ...collectSchemaDescriptions(tool.outputSchema),
      ];
      for (const text of texts) {
        for (const name of text.match(/cuso_[a-z_]+/g) ?? []) {
          if (name !== tool.name) mentions.push(`${tool.name} → ${name}`);
        }
      }
    }
    expect(mentions).toEqual([]);
  });

  it("dispatches all 43 registered tools with valid schemas through JSON-RPC without crashes", async () => {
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

  it("supports web-parity cuso_hire, first-party CLI direct strategy approval, and Phase 2 onboarding tools while preserving ADR 0077 for external agents", async () => {
    const firstPartyCliCaller: CmoMcpCaller = {
      userId: USER_ID,
      authKind: "oauth",
      boundProjectId: null,
      accessLevel: "active",
      agentKeyId: null,
      isFirstPartyCli: true,
      authContext: {
        actor: "user",
        userId: USER_ID,
        organizationId: null,
        role: "user",
        authenticationMethod: "oauth",
      },
    };
    const externalOAuthCaller: CmoMcpCaller = {
      ...firstPartyCliCaller,
      isFirstPartyCli: false,
    };

    h.startCmoOnboarding.mockResolvedValue({
      projectId: PROJECT_ID,
      businessName: "Acme",
      websiteUrl: "https://acme.example",
    });
    h.requireCmoMcpCuso.mockResolvedValue({
      projectId: PROJECT_ID,
      workspaceId: "ws-1",
      sokoBotId: "bot-1",
      businessName: "Acme",
      websiteUrl: "https://acme.example",
    });
    h.projectFindFirst.mockResolvedValue({
      workspace: { id: "ws-1", userId: USER_ID, organizationId: null },
    });
    h.marketingStrategyFindFirst.mockResolvedValue({
      id: STRATEGY_ID,
      updatedAt: new Date("2026-12-04T12:00:00.000Z"),
      approvedAt: null,
    });
    h.mayApproveMarketingStrategy.mockResolvedValue(true);
    h.requireCmoStrategyFitted.mockResolvedValue(undefined);
    h.approveMarketingStrategy.mockResolvedValue({
      id: STRATEGY_ID,
      approvedAt: new Date("2026-12-04T12:05:00.000Z"),
    });
    h.startCmoProductionForProject.mockResolvedValue(undefined);
    h.createCmoHumanApprovalLink.mockResolvedValue({
      approvalUrl: "https://app.cmo.xyz/approve/signed-token",
      expiresAt: "2026-12-04T13:00:00.000Z",
    });
    h.userFindUnique.mockResolvedValue({
      email: "owner@acme.example",
      name: "Owner",
    });
    h.sendEmail.mockResolvedValue({ id: "email-1" });
    h.setCmoAdBudget.mockResolvedValue({ turnId: "turn-ads-1", queued: false });
    h.setCmoChannelProductionMode.mockResolvedValue(undefined);
    h.setCmoPresenter.mockResolvedValue(undefined);
    h.clearCmoPresenter.mockResolvedValue(undefined);

    for (const action of ["confirm", "answer_question"]) {
      const result = await rpcCall<ToolCallRpcResponse>(firstPartyCliCaller, {
        method: "tools/call",
        params: {
          name: "cuso_brand_update",
          arguments: {
            projectId: PROJECT_ID,
            action,
            questionId: "price",
            answer: "yes",
          },
        },
      });
      expect(result.data.result?.isError).toBe(true);
      expect(
        JSON.parse(result.data.result?.content[0]?.text ?? "{}"),
      ).toMatchObject({ error: "person_approval_required" });
    }

    // 1. cuso_hire: OAuth succeeds & normalizes bare domain; agent_token is rejected.
    const hireOk = await rpcCall<ToolCallRpcResponse>(firstPartyCliCaller, {
      method: "tools/call",
      params: { name: "cuso_hire", arguments: { websiteUrl: "acme.example" } },
    });
    expect(hireOk.data.result?.isError).toBeFalsy();
    expect(h.startCmoOnboarding).toHaveBeenCalledWith({
      userId: USER_ID,
      websiteUrl: "https://acme.example",
    });

    const hireBlocked = await rpcCall<ToolCallRpcResponse>(
      ACTIVE_AGENT_CALLER,
      {
        method: "tools/call",
        params: {
          name: "cuso_hire",
          arguments: { websiteUrl: "acme.example" },
        },
      },
    );
    expect(hireBlocked.data.result?.isError).toBe(true);
    expect(
      JSON.parse(hireBlocked.data.result?.content[0]?.text ?? "{}"),
    ).toMatchObject({ error: "forbidden" });

    // 2. cuso_strategy_approve Option B: first-party CLI approves directly when confirmDirect=true.
    const directApprove = await rpcCall<ToolCallRpcResponse>(
      firstPartyCliCaller,
      {
        method: "tools/call",
        params: {
          name: "cuso_strategy_approve",
          arguments: {
            projectId: PROJECT_ID,
            strategyId: STRATEGY_ID,
            confirmDirect: true,
          },
        },
      },
    );
    expect(directApprove.data.result?.isError).toBeFalsy();
    expect(
      JSON.parse(directApprove.data.result?.content[0]?.text ?? "{}"),
    ).toMatchObject({ status: "approved", strategyId: STRATEGY_ID });
    expect(h.approveMarketingStrategy).toHaveBeenCalledTimes(1);
    expect(h.startCmoProductionForProject).toHaveBeenCalledWith(PROJECT_ID);

    // 3. External OAuth client & agent token CANNOT bypass ADR 0077 even with confirmDirect=true.
    for (const untrustedCaller of [externalOAuthCaller, ACTIVE_AGENT_CALLER]) {
      const linkOnly = await rpcCall<ToolCallRpcResponse>(untrustedCaller, {
        method: "tools/call",
        params: {
          name: "cuso_strategy_approve",
          arguments: {
            projectId: PROJECT_ID,
            strategyId: STRATEGY_ID,
            confirmDirect: true,
          },
        },
      });
      expect(linkOnly.data.result?.isError).toBeFalsy();
      expect(
        JSON.parse(linkOnly.data.result?.content[0]?.text ?? "{}"),
      ).toMatchObject({
        status: "approval_required",
        expiresAt: "2026-12-04T13:00:00.000Z",
      });
      // The link approves on its own, so only the owner's inbox gets it.
      expect(JSON.stringify(linkOnly.data)).not.toContain("signed-token");
      expect(h.sendEmail).toHaveBeenLastCalledWith(
        expect.objectContaining({
          to: "owner@acme.example",
          html: expect.stringContaining(
            "https://app.cmo.xyz/approve/signed-token",
          ),
        }),
      );
    }
    expect(h.sendEmail).toHaveBeenCalledTimes(2);

    // A link that could not be sent is an error, never a link in the answer.
    h.sendEmail.mockRejectedValueOnce(new Error("resend is down"));
    const unsent = await rpcCall<ToolCallRpcResponse>(ACTIVE_AGENT_CALLER, {
      method: "tools/call",
      params: {
        name: "cuso_strategy_approve",
        arguments: { projectId: PROJECT_ID, strategyId: STRATEGY_ID },
      },
    });
    expect(unsent.data.result?.isError).toBe(true);
    expect(JSON.stringify(unsent.data)).not.toContain("signed-token");
    expect(h.approveMarketingStrategy).toHaveBeenCalledTimes(1);

    // 4. Phase 2 tools: cuso_ads_budget, cuso_channel_mode, cuso_presenter.
    const adsRes = await rpcCall<ToolCallRpcResponse>(firstPartyCliCaller, {
      method: "tools/call",
      params: {
        name: "cuso_ads_budget",
        arguments: { projectId: PROJECT_ID, monthly: 1000, currency: "usd" },
      },
    });
    expect(adsRes.data.result?.isError).toBeFalsy();
    expect(h.setCmoAdBudget).toHaveBeenCalledWith({
      userId: USER_ID,
      projectId: PROJECT_ID,
      monthly: 1000,
    });

    // The amount is US dollars: another currency is refused, never relabelled.
    h.setCmoAdBudget.mockClear();
    const eurRes = await rpcCall<ToolCallRpcResponse>(firstPartyCliCaller, {
      method: "tools/call",
      params: {
        name: "cuso_ads_budget",
        arguments: { projectId: PROJECT_ID, monthly: 1000, currency: "eur" },
      },
    });
    expect(
      eurRes.data.result?.isError ?? Boolean(eurRes.data.error),
    ).toBeTruthy();
    expect(h.setCmoAdBudget).not.toHaveBeenCalled();

    const modeRes = await rpcCall<ToolCallRpcResponse>(firstPartyCliCaller, {
      method: "tools/call",
      params: {
        name: "cuso_channel_mode",
        arguments: {
          projectId: PROJECT_ID,
          channel: "instagram",
          mode: "manual",
        },
      },
    });
    expect(modeRes.data.result?.isError).toBeFalsy();
    expect(h.setCmoChannelProductionMode).toHaveBeenCalledWith({
      userId: USER_ID,
      projectId: PROJECT_ID,
      channel: "instagram",
      mode: "manual",
    });

    const presenterNoConsent = await rpcCall<ToolCallRpcResponse>(
      firstPartyCliCaller,
      {
        method: "tools/call",
        params: {
          name: "cuso_presenter",
          arguments: {
            projectId: PROJECT_ID,
            action: "set",
            photoBase64: Buffer.from("fake-jpg").toString("base64"),
            consent: false,
          },
        },
      },
    );
    expect(presenterNoConsent.data.result?.isError).toBe(true);

    const presenterOk = await rpcCall<ToolCallRpcResponse>(
      firstPartyCliCaller,
      {
        method: "tools/call",
        params: {
          name: "cuso_presenter",
          arguments: {
            projectId: PROJECT_ID,
            action: "set",
            photoBase64: Buffer.from("fake-jpg").toString("base64"),
            consent: true,
          },
        },
      },
    );
    expect(presenterOk.data.result?.isError).toBeFalsy();
    expect(h.setCmoPresenter).toHaveBeenCalledTimes(1);

    const presenterClear = await rpcCall<ToolCallRpcResponse>(
      firstPartyCliCaller,
      {
        method: "tools/call",
        params: {
          name: "cuso_presenter",
          arguments: { projectId: PROJECT_ID, action: "clear" },
        },
      },
    );
    expect(presenterClear.data.result?.isError).toBeFalsy();
    expect(h.clearCmoPresenter).toHaveBeenCalledTimes(1);

    // cuso_chat_send: first-party CLI OAuth writes source="cmo_cli", external OAuth keeps source="mcp"
    h.assertCmoMcpPaidForWork.mockResolvedValue(undefined);
    h.postCusoMemberMessage.mockResolvedValue({
      messageId: "msg-chat-1",
      mentionId: "men-chat-1",
      roomId: "room-1",
      createdAt: "2026-12-08T10:00:00.000Z",
      deduplicated: false,
    });
    const cliChat = await rpcCall<ToolCallRpcResponse>(firstPartyCliCaller, {
      method: "tools/call",
      params: {
        name: "cuso_chat_send",
        arguments: { projectId: PROJECT_ID, message: "Approve post 1" },
      },
    });
    expect(cliChat.data.result?.isError).toBeFalsy();
    expect(h.postCusoMemberMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: "cmo_cli" }),
    );

    const extChat = await rpcCall<ToolCallRpcResponse>(externalOAuthCaller, {
      method: "tools/call",
      params: {
        name: "cuso_chat_send",
        arguments: { projectId: PROJECT_ID, message: "Approve post 1" },
      },
    });
    expect(extChat.data.result?.isError).toBeFalsy();
    expect(h.postCusoMemberMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: "mcp" }),
    );
  });

  it("reads and sets the member's asks by email for one Cuso", async () => {
    h.readCusoEmailAsks.mockResolvedValue({ available: true, enabled: true });
    h.setCusoEmailAsks.mockResolvedValue({ enabled: true });

    const set = await rpcCall<ToolCallRpcResponse>(ACTIVE_AGENT_CALLER, {
      method: "tools/call",
      params: {
        name: "cuso_email_asks",
        arguments: { projectId: PROJECT_ID, enabled: true },
      },
    });
    expect(set.data.result?.isError).toBeFalsy();
    expect(h.setCusoEmailAsks).toHaveBeenCalledWith(
      { userId: USER_ID, projectId: PROJECT_ID },
      { enabled: true },
    );
    expect(JSON.parse(set.data.result?.content[0]?.text ?? "{}")).toEqual({
      projectId: PROJECT_ID,
      available: true,
      enabled: true,
    });

    h.setCusoEmailAsks.mockClear();
    await rpcCall<ToolCallRpcResponse>(ACTIVE_AGENT_CALLER, {
      method: "tools/call",
      params: {
        name: "cuso_email_asks",
        arguments: { projectId: PROJECT_ID, recoveryEmails: false },
      },
    });
    expect(h.setCusoEmailAsks).toHaveBeenCalledWith(
      { userId: USER_ID, projectId: PROJECT_ID },
      { recoveryEmails: false },
    );

    h.setCusoEmailAsks.mockClear();
    const read = await rpcCall<ToolCallRpcResponse>(ACTIVE_AGENT_CALLER, {
      method: "tools/call",
      params: { name: "cuso_email_asks", arguments: { projectId: PROJECT_ID } },
    });
    expect(read.data.result?.isError).toBeFalsy();
    expect(h.setCusoEmailAsks).not.toHaveBeenCalled();
  });

  it("maps SokoBotBusyError to conflict with sanitized Cuso wording instead of internal_error", async () => {
    const { SokoBotBusyError } = await import(
      "@/services/soko-bot-control-plane.service"
    );
    const caller: CmoMcpCaller = {
      userId: USER_ID,
      authKind: "oauth",
      boundProjectId: null,
      accessLevel: "active",
      agentKeyId: null,
      isFirstPartyCli: true,
      authContext: {
        actor: "user",
        userId: USER_ID,
        organizationId: null,
        role: "user",
        authenticationMethod: "oauth",
      },
    };
    h.setCmoAdBudget.mockRejectedValueOnce(
      new SokoBotBusyError("This Soko Bot has reached its owner's daily limit"),
    );
    const res = await rpcCall<ToolCallRpcResponse>(caller, {
      method: "tools/call",
      params: {
        name: "cuso_ads_budget",
        arguments: { projectId: PROJECT_ID, monthly: 500, currency: "USD" },
      },
    });
    expect(res.data.result?.isError).toBe(true);
    const body = JSON.parse(res.data.result?.content?.[0]?.text ?? "{}") as {
      error?: string;
      message?: string;
    };
    expect(body.error).toBe("conflict");
    expect(body.message).toContain("This Cuso");
    expect(body.message).not.toMatch(/soko\s*bot/i);
  });
});

describe("CMO.xyz views (MCP Apps, ADR 0083 and 0088)", () => {
  const overview = {
    projectId: PROJECT_ID,
    businessName: "Acme",
    stage: "active",
    waitingDraftCount: 2,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    resetCmoMcpRateLimitForTests();
    h.requireCmoMcpOverview.mockResolvedValue({ projectId: PROJECT_ID });
    h.formatCmoMcpStatus.mockReturnValue(overview);
  });

  it("advertises the MCP Apps extension", async () => {
    const init = await rpcCall<{
      result?: { capabilities: { extensions?: Record<string, unknown> } };
    }>(null, {
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "1.0.0" },
      },
    });
    expect(init.data.result?.capabilities.extensions).toHaveProperty([
      "io.modelcontextprotocol/ui",
    ]);
  });

  it("links cuso_show_today to the Today view, read-only", async () => {
    const list = await rpcCall<{
      result: {
        tools: Array<
          ListedTool & { _meta?: { ui?: { resourceUri?: string } } }
        >;
      };
    }>(null, { method: "tools/list", params: {} });
    const show = list.data.result.tools.find(
      (tool) => tool.name === "cuso_show_today",
    );
    expect(show?._meta?.ui?.resourceUri).toBe(CMO_MCP_UI.today.uri);
    expect(show?.annotations?.readOnlyHint).toBe(true);
    // UI belongs to the show tool only: the data twin stays plain.
    expect(
      list.data.result.tools.find((tool) => tool.name === "cuso_get_status"),
    ).not.toHaveProperty("_meta.ui");
  });

  it("ships a show tool for every CMO view", async () => {
    const list = await rpcCall<{
      result: { tools: Array<{ _meta?: { ui?: { resourceUri?: string } } }> };
    }>(null, { method: "tools/list", params: {} });
    const shown = list.data.result.tools.flatMap(
      (tool) => tool._meta?.ui?.resourceUri ?? [],
    );
    expect(shown.sort()).toEqual(
      Object.values(CMO_MCP_UI)
        .map((view) => view.uri)
        .sort(),
    );
  });

  it("returns cuso_get_status's overview with the view and CMO's link base", async () => {
    const call = await rpcCall<{
      result?: {
        structuredContent?: unknown;
        _meta?: Record<string, unknown>;
        isError?: boolean;
      };
    }>(ACTIVE_AGENT_CALLER, {
      method: "tools/call",
      params: { name: "cuso_show_today", arguments: { projectId: PROJECT_ID } },
    });
    expect(call.data.result?.isError).toBeFalsy();
    expect(h.formatCmoMcpStatus).toHaveBeenCalledWith(
      { projectId: PROJECT_ID },
      "overview",
    );
    expect(call.data.result?.structuredContent).toEqual(overview);
    expect(call.data.result?._meta).toEqual({
      ui: { resourceUri: CMO_MCP_UI.today.uri },
      cmo: { webBaseUrl: "https://app.cmo.xyz" },
    });
  });

  it("lists and reads the view under ui://cmo/, whatever the hash", async () => {
    const list = await rpcCall<{
      result: { resources: Array<{ uri: string; mimeType?: string }> };
    }>(null, { method: "resources/list", params: {} });
    expect(list.data.result.resources).toContainEqual(
      expect.objectContaining({
        uri: CMO_MCP_UI.today.uri,
        mimeType: "text/html;profile=mcp-app",
      }),
    );

    for (const uri of [CMO_MCP_UI.today.uri, "ui://cmo/today.00000000.html"]) {
      const read = await rpcCall<{
        result?: {
          contents: Array<{ uri: string; mimeType: string; text: string }>;
        };
      }>(null, { method: "resources/read", params: { uri } });
      expect(read.data.result?.contents).toEqual([
        {
          uri,
          mimeType: "text/html;profile=mcp-app",
          text: CMO_MCP_UI.today.html,
        },
      ]);
    }
    expect(CMO_MCP_UI.today.html).not.toMatch(/sokosumi/i);
  });

  it("refuses a view it does not have", async () => {
    const read = await rpcCall<{ error?: { message: string } }>(null, {
      method: "resources/read",
      params: { uri: "ui://cmo/tasks-board.00000000.html" },
    });
    expect(read.data.error).toBeDefined();
  });
});
