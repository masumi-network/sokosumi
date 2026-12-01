import {
  CALL_TOOL_NAME,
  FIND_TOOL_MAX_MATCHES,
  FIND_TOOL_NAME,
  type SokoBotCapability,
} from "@sokosumi/soko-bot";
import type { ToolSet } from "ai";
import { describe, expect, it, vi } from "vitest";
import {
  buildTurnToolSet,
  type FindDeferredToolsResult,
  findDeferredTools,
  invokedToolName,
  type PreparedDeferredTools,
  unwrapDeferredToolCall,
} from "./deferred-tools";
import { TypedToolError } from "./tool-errors";

const CALL_OPTIONS = {
  toolCallId: "tc_123",
  messages: [],
  context: undefined,
};

async function invokeTool(
  tools: ToolSet,
  name: string,
  input: unknown,
): Promise<unknown> {
  const entry = tools[name];
  if (!entry?.execute) throw new Error(`Missing execute for tool ${name}`);
  return entry.execute(input as never, CALL_OPTIONS);
}

describe("deferred tools runtime (E17 / R7-B)", () => {
  it("exposes every offered capability directly when deferredTools is off", async () => {
    const executeCapability = vi.fn(async () => ({ ok: true }));
    const { tools, partToolsFor } = buildTurnToolSet({
      capabilities: ["list_tasks", "create_newsletter_issue"],
      deferredTools: null,
      executeCapability,
    });

    expect(Object.keys(tools).sort()).toEqual([
      "create_newsletter_issue",
      "list_tasks",
    ]);
    expect(Object.keys(partToolsFor({ tools: ["list_tasks"] }))).toEqual([
      "list_tasks",
    ]);

    const result = await invokeTool(tools, "list_tasks", {});
    expect(result).toEqual({ ok: true });
    expect(executeCapability).toHaveBeenCalledWith(
      "list_tasks",
      {},
      expect.objectContaining({ toolCallId: "tc_123" }),
    );
  });

  it("exposes only core + find_tool + call_tool and never widens offered capabilities", () => {
    const executeCapability = vi.fn(async () => ({ ok: true }));
    const deferredTools: PreparedDeferredTools = {
      core: ["list_tasks", "bash"],
      deferred: ["create_newsletter_issue", "publish_announcement"],
      granted: [
        "list_tasks",
        "bash",
        "create_newsletter_issue",
        "publish_announcement",
      ],
    };
    const { tools } = buildTurnToolSet({
      // Only list_tasks and create_newsletter_issue are actually offered.
      capabilities: ["list_tasks", "create_newsletter_issue"],
      deferredTools,
      executeCapability,
    });

    expect(Object.keys(tools).sort()).toEqual([
      CALL_TOOL_NAME,
      FIND_TOOL_NAME,
      "list_tasks",
    ]);
    expect(tools.bash).toBeUndefined();
    expect(tools.create_newsletter_issue).toBeUndefined();
  });

  it("loads schemas only for granted deferred tools, hiding ungranted and unknown tools", () => {
    const result = findDeferredTools({
      names: [
        "save_brand_brain",
        "list_tasks",
        "send_email_draft",
        "publish_announcement",
        "create_table",
      ],
      core: new Set<SokoBotCapability>(["list_tasks"]),
      deferred: [
        "save_brand_brain",
        "send_email_draft",
        "create_table",
        "create_newsletter_issue",
      ],
      // send_email_draft is deferred/offered but NOT granted on this route.
      granted: new Set<SokoBotCapability>([
        "list_tasks",
        "save_brand_brain",
        "create_table",
        "create_newsletter_issue",
      ]),
      descriptions: {
        save_brand_brain: "Custom Cuso brand brain description",
      },
    });

    expect(result.matches.map((m) => m.name)).toEqual([
      "save_brand_brain",
      "create_table",
    ]);
    expect(result.matches[0]?.description).toBe(
      "Custom Cuso brand brain description",
    );
    // Large schemas (like save_brand_brain) must arrive whole without 16 KB cap.
    expect(
      JSON.stringify(result.matches[0]?.inputSchema).length,
    ).toBeGreaterThan(16_000);
    expect(result.alreadyDirect).toEqual(["list_tasks"]);
    expect(result.unavailableOnThisTurn).toEqual(["send_email_draft"]);
    expect(result.unknown).toEqual(["publish_announcement"]);
    expect(result.suggestions ?? []).not.toContain("send_email_draft");
  });

  it("ranks keyword queries over granted deferred tools only and caps matches at 5", () => {
    const deferred: SokoBotCapability[] = [
      "create_newsletter_issue",
      "list_newsletter_issues",
      "get_newsletter_issue",
      "update_newsletter_issue",
      "delete_newsletter_issue",
      "preview_newsletter_issue",
      "submit_newsletter_issue",
    ];
    // Withhold submit_newsletter_issue from granted.
    const granted = new Set<SokoBotCapability>(
      deferred.filter((c) => c !== "submit_newsletter_issue"),
    );

    const res = findDeferredTools({
      query: "newsletter",
      core: new Set(),
      deferred,
      granted,
    });
    expect(res.matches).toHaveLength(FIND_TOOL_MAX_MATCHES);
    expect(res.matches.map((m) => m.name)).not.toContain(
      "submit_newsletter_issue",
    );

    const blocked = findDeferredTools({
      query: "submit_newsletter_issue",
      core: new Set(),
      deferred: ["submit_newsletter_issue"],
      granted: new Set(),
    });
    expect(blocked.matches).toEqual([]);
    expect(blocked.unavailableOnThisTurn).toEqual(["submit_newsletter_issue"]);

    const empty = findDeferredTools({
      core: new Set(),
      deferred,
      granted,
    });
    expect(empty.matches).toEqual([]);
    expect(empty.note).toContain("names");
  });

  it("enforces permissions, schema validation, and real capability dispatch through call_tool", async () => {
    const executeCapability = vi.fn(async () => ({
      tableId: "tbl_1",
      ok: true,
    }));
    const { tools } = buildTurnToolSet({
      capabilities: [
        "list_tasks",
        "list_tables",
        "send_email_draft",
        "create_newsletter_issue",
      ],
      deferredTools: {
        core: ["list_tasks"],
        deferred: [
          "list_tables",
          "send_email_draft",
          "create_newsletter_issue",
        ],
        // send_email_draft intentionally NOT granted on this turn.
        granted: ["list_tasks", "list_tables", "create_newsletter_issue"],
      },
      executeCapability,
    });

    const found = (await invokeTool(tools, FIND_TOOL_NAME, {
      names: ["list_tables"],
    })) as FindDeferredToolsResult;
    expect(found.matches.map((m) => m.name)).toEqual(["list_tables"]);

    // Valid granted deferred tool dispatches through executeCapability with real name & toolCallId.
    const ok = await invokeTool(tools, CALL_TOOL_NAME, {
      name: "list_tables",
      input: {},
    });
    expect(ok).toEqual({ tableId: "tbl_1", ok: true });
    expect(executeCapability).toHaveBeenCalledTimes(1);
    expect(executeCapability).toHaveBeenCalledWith(
      "list_tables",
      { limit: 50 },
      expect.objectContaining({ toolCallId: "tc_123" }),
    );

    // Meta-recursion rejected before executor.
    await expect(
      invokeTool(tools, CALL_TOOL_NAME, {
        name: CALL_TOOL_NAME,
        input: { name: "list_tables" },
      }),
    ).rejects.toThrow("Cannot invoke");
    await expect(
      invokeTool(tools, CALL_TOOL_NAME, {
        name: FIND_TOOL_NAME,
        input: { query: "table" },
      }),
    ).rejects.toThrow("Cannot invoke");

    // Unoffered tool rejected before executor.
    await expect(
      invokeTool(tools, CALL_TOOL_NAME, {
        name: "publish_announcement",
        input: {},
      }),
    ).rejects.toThrow("not available on this turn");

    // Offered-but-ungranted tool rejected before executor.
    await expect(
      invokeTool(tools, CALL_TOOL_NAME, {
        name: "send_email_draft",
        input: { draftId: "d1" },
      }),
    ).rejects.toThrow("not available on this turn's route");

    // Invalid schema rejected with actionable error + find_tool hint BEFORE executor.
    await expect(
      invokeTool(tools, CALL_TOOL_NAME, {
        name: "create_newsletter_issue",
        input: { badField: 1 },
      }),
    ).rejects.toThrow(/Invalid input for create_newsletter_issue.*find_tool/);

    expect(executeCapability).toHaveBeenCalledTimes(1);
  });

  it("gives TurnParts only their explicit part.tools directly, never find_tool or call_tool", async () => {
    const executeCapability = vi.fn(async () => ({ saved: true }));
    const { tools, partToolsFor } = buildTurnToolSet({
      capabilities: [
        "search_exa",
        "read_skill",
        "save_brand_brain",
        "create_newsletter_issue",
      ],
      deferredTools: {
        core: ["search_exa", "read_skill"],
        deferred: ["save_brand_brain", "create_newsletter_issue"],
        granted: [
          "search_exa",
          "read_skill",
          "save_brand_brain",
          "create_newsletter_issue",
        ],
      },
      executeCapability,
    });

    // Main loop has core + meta-tools (not save_brand_brain directly).
    expect(tools.save_brand_brain).toBeUndefined();
    expect(tools[FIND_TOOL_NAME]).toBeDefined();
    expect(tools[CALL_TOOL_NAME]).toBeDefined();

    // Cuso onboarding part gets save_brand_brain directly and NO meta-tools.
    const part = partToolsFor({
      tools: ["search_exa", "save_brand_brain", "not_offered_tool"],
    });
    expect(Object.keys(part).sort()).toEqual([
      "save_brand_brain",
      "search_exa",
    ]);
    expect(part[FIND_TOOL_NAME]).toBeUndefined();
    expect(part[CALL_TOOL_NAME]).toBeUndefined();
  });

  it("unwraps call_tool names and inputs cleanly for loop/idle/history checks", () => {
    expect(invokedToolName("list_tasks", {})).toBe("list_tasks");
    expect(
      invokedToolName(CALL_TOOL_NAME, {
        name: "create_newsletter_issue",
        input: { title: "Hi" },
      }),
    ).toBe("create_newsletter_issue");
    expect(invokedToolName(CALL_TOOL_NAME, { name: "   " })).toBe(
      CALL_TOOL_NAME,
    );
    expect(
      unwrapDeferredToolCall({
        toolName: CALL_TOOL_NAME,
        input: { name: "bash", input: { command: "sleep 60" } },
      }),
    ).toEqual({ toolName: "bash", input: { command: "sleep 60" } });
    expect(
      unwrapDeferredToolCall({
        toolName: "list_tasks",
        input: { limit: 5 },
      }),
    ).toEqual({ toolName: "list_tasks", input: { limit: 5 } });
  });

  it("classifies pre-dispatch call_tool rejections as TypedToolError when typedToolErrors is enabled", async () => {
    const executeCapability = vi.fn(async () => ({ ok: true }));
    const { tools } = buildTurnToolSet({
      capabilities: [
        "list_tasks",
        "send_email_draft",
        "create_newsletter_issue",
      ],
      deferredTools: {
        core: ["list_tasks"],
        deferred: ["send_email_draft", "create_newsletter_issue"],
        granted: ["list_tasks", "create_newsletter_issue"],
      },
      typedToolErrors: true,
      executeCapability,
    });

    const captureTypedError = async (
      input: Record<string, unknown>,
    ): Promise<TypedToolError> => {
      try {
        await invokeTool(tools, CALL_TOOL_NAME, input);
      } catch (error) {
        expect(error).toBeInstanceOf(TypedToolError);
        if (error instanceof TypedToolError) return error;
      }
      throw new Error("Expected call_tool to throw TypedToolError");
    };

    const metaErr = await captureTypedError({
      name: FIND_TOOL_NAME,
      input: { query: "email" },
    });
    expect(metaErr.payload.kind).toBe("invalid_input");
    expect(metaErr.payload.retryable).toBe(true);

    const unofferedErr = await captureTypedError({
      name: "publish_announcement",
      input: {},
    });
    expect(unofferedErr.payload.kind).toBe("forbidden");
    expect(unofferedErr.payload.retryable).toBe(false);

    const ungrantedErr = await captureTypedError({
      name: "send_email_draft",
      input: { draftId: "d1" },
    });
    expect(ungrantedErr.payload.kind).toBe("forbidden");
    expect(ungrantedErr.payload.retryable).toBe(false);

    const schemaErr = await captureTypedError({
      name: "create_newsletter_issue",
      input: { badField: 1 },
    });
    expect(schemaErr.payload.kind).toBe("invalid_input");
    expect(schemaErr.payload.retryable).toBe(true);
    expect(schemaErr.payload.message).toMatch(
      /Invalid input for create_newsletter_issue.*find_tool/,
    );

    expect(executeCapability).not.toHaveBeenCalled();

    // Flag-off keeps throwing plain Error (never TypedToolError).
    const { tools: legacyTools } = buildTurnToolSet({
      capabilities: ["list_tasks", "create_newsletter_issue"],
      deferredTools: {
        core: ["list_tasks"],
        deferred: ["create_newsletter_issue"],
        granted: ["list_tasks", "create_newsletter_issue"],
      },
      executeCapability,
    });
    let legacyErr: unknown = null;
    try {
      await invokeTool(legacyTools, CALL_TOOL_NAME, {
        name: "create_newsletter_issue",
        input: { badField: 1 },
      });
    } catch (error) {
      legacyErr = error;
    }
    expect(legacyErr).toBeInstanceOf(Error);
    expect(legacyErr).not.toBeInstanceOf(TypedToolError);
  });

  it("exposes gtm-channel-fit in read_writing_skill schema and call_tool only when gtmChannelWeighting is true", async () => {
    const executeCapability = vi.fn(async () => ({ ok: true }));
    const offFound = findDeferredTools({
      names: ["read_writing_skill"],
      core: new Set(["list_tasks"]),
      deferred: ["read_writing_skill"],
      granted: new Set(["list_tasks", "read_writing_skill"]),
    });
    expect(JSON.stringify(offFound.matches[0]?.inputSchema)).not.toContain(
      "gtm-channel-fit",
    );

    const onFound = findDeferredTools({
      names: ["read_writing_skill"],
      core: new Set(["list_tasks"]),
      deferred: ["read_writing_skill"],
      granted: new Set(["list_tasks", "read_writing_skill"]),
      gtmChannelWeighting: true,
    });
    expect(JSON.stringify(onFound.matches[0]?.inputSchema)).toContain(
      "gtm-channel-fit",
    );

    const { tools: offTools } = buildTurnToolSet({
      capabilities: ["list_tasks", "read_writing_skill"],
      deferredTools: {
        core: ["list_tasks"],
        deferred: ["read_writing_skill"],
        granted: ["list_tasks", "read_writing_skill"],
      },
      executeCapability,
    });
    await expect(
      invokeTool(offTools, CALL_TOOL_NAME, {
        name: "read_writing_skill",
        input: { skill: "gtm-channel-fit" },
      }),
    ).rejects.toThrow(/Invalid input for read_writing_skill/);
    expect(executeCapability).not.toHaveBeenCalled();

    const { tools: onTools } = buildTurnToolSet({
      capabilities: ["list_tasks", "read_writing_skill"],
      deferredTools: {
        core: ["list_tasks"],
        deferred: ["read_writing_skill"],
        granted: ["list_tasks", "read_writing_skill"],
      },
      gtmChannelWeighting: true,
      executeCapability,
    });
    await invokeTool(onTools, CALL_TOOL_NAME, {
      name: "read_writing_skill",
      input: { skill: "gtm-channel-fit" },
    });
    expect(executeCapability).toHaveBeenCalledExactlyOnceWith(
      "read_writing_skill",
      { skill: "gtm-channel-fit" },
      expect.any(Object),
    );
  });

  it("exposes weekly-adaptation in read_writing_skill schema and call_tool only when weeklyMetricsAdaptation is true", async () => {
    const executeCapability = vi.fn(async () => ({ ok: true }));
    const offFound = findDeferredTools({
      names: ["read_writing_skill"],
      core: new Set(["list_tasks"]),
      deferred: ["read_writing_skill"],
      granted: new Set(["list_tasks", "read_writing_skill"]),
    });
    expect(JSON.stringify(offFound.matches[0]?.inputSchema)).not.toContain(
      "weekly-adaptation",
    );

    const onFound = findDeferredTools({
      names: ["read_writing_skill"],
      core: new Set(["list_tasks"]),
      deferred: ["read_writing_skill"],
      granted: new Set(["list_tasks", "read_writing_skill"]),
      weeklyMetricsAdaptation: true,
    });
    expect(JSON.stringify(onFound.matches[0]?.inputSchema)).toContain(
      "weekly-adaptation",
    );

    const { tools: offTools } = buildTurnToolSet({
      capabilities: ["list_tasks", "read_writing_skill"],
      deferredTools: {
        core: ["list_tasks"],
        deferred: ["read_writing_skill"],
        granted: ["list_tasks", "read_writing_skill"],
      },
      executeCapability,
    });
    await expect(
      invokeTool(offTools, CALL_TOOL_NAME, {
        name: "read_writing_skill",
        input: { skill: "weekly-adaptation" },
      }),
    ).rejects.toThrow(/Invalid input for read_writing_skill/);
    expect(executeCapability).not.toHaveBeenCalled();

    const { tools: onTools } = buildTurnToolSet({
      capabilities: ["list_tasks", "read_writing_skill"],
      deferredTools: {
        core: ["list_tasks"],
        deferred: ["read_writing_skill"],
        granted: ["list_tasks", "read_writing_skill"],
      },
      weeklyMetricsAdaptation: true,
      executeCapability,
    });
    await invokeTool(onTools, CALL_TOOL_NAME, {
      name: "read_writing_skill",
      input: { skill: "weekly-adaptation" },
    });
    expect(executeCapability).toHaveBeenCalledExactlyOnceWith(
      "read_writing_skill",
      { skill: "weekly-adaptation" },
      expect.any(Object),
    );
  });

  it("exposes trend-adaptation in read_writing_skill schema and call_tool only when trendRadar is true", async () => {
    const executeCapability = vi.fn(async () => ({ ok: true }));
    const offFound = findDeferredTools({
      names: ["read_writing_skill"],
      core: new Set(["list_tasks"]),
      deferred: ["read_writing_skill"],
      granted: new Set(["list_tasks", "read_writing_skill"]),
    });
    expect(JSON.stringify(offFound.matches[0]?.inputSchema)).not.toContain(
      "trend-adaptation",
    );

    const onFound = findDeferredTools({
      names: ["read_writing_skill"],
      core: new Set(["list_tasks"]),
      deferred: ["read_writing_skill"],
      granted: new Set(["list_tasks", "read_writing_skill"]),
      trendRadar: true,
    });
    expect(JSON.stringify(onFound.matches[0]?.inputSchema)).toContain(
      "trend-adaptation",
    );

    const { tools: offTools } = buildTurnToolSet({
      capabilities: ["list_tasks", "read_writing_skill"],
      deferredTools: {
        core: ["list_tasks"],
        deferred: ["read_writing_skill"],
        granted: ["list_tasks", "read_writing_skill"],
      },
      executeCapability,
    });
    await expect(
      invokeTool(offTools, CALL_TOOL_NAME, {
        name: "read_writing_skill",
        input: { skill: "trend-adaptation" },
      }),
    ).rejects.toThrow(/Invalid input for read_writing_skill/);
    expect(executeCapability).not.toHaveBeenCalled();

    const { tools: onTools } = buildTurnToolSet({
      capabilities: ["list_tasks", "read_writing_skill"],
      deferredTools: {
        core: ["list_tasks"],
        deferred: ["read_writing_skill"],
        granted: ["list_tasks", "read_writing_skill"],
      },
      trendRadar: true,
      executeCapability,
    });
    await invokeTool(onTools, CALL_TOOL_NAME, {
      name: "read_writing_skill",
      input: { skill: "trend-adaptation" },
    });
    expect(executeCapability).toHaveBeenCalledExactlyOnceWith(
      "read_writing_skill",
      { skill: "trend-adaptation" },
      expect.any(Object),
    );
  });

  it("exposes viral-storytelling in read_writing_skill schema and call_tool only when launchVideoStorytelling is true", async () => {
    const executeCapability = vi.fn(async () => ({ ok: true }));
    const offFound = findDeferredTools({
      names: ["read_writing_skill"],
      core: new Set(["list_tasks"]),
      deferred: ["read_writing_skill"],
      granted: new Set(["list_tasks", "read_writing_skill"]),
    });
    expect(JSON.stringify(offFound.matches[0]?.inputSchema)).not.toContain(
      "viral-storytelling",
    );

    const onFound = findDeferredTools({
      names: ["read_writing_skill"],
      core: new Set(["list_tasks"]),
      deferred: ["read_writing_skill"],
      granted: new Set(["list_tasks", "read_writing_skill"]),
      launchVideoStorytelling: true,
    });
    expect(JSON.stringify(onFound.matches[0]?.inputSchema)).toContain(
      "viral-storytelling",
    );

    const { tools: offTools } = buildTurnToolSet({
      capabilities: ["list_tasks", "read_writing_skill"],
      deferredTools: {
        core: ["list_tasks"],
        deferred: ["read_writing_skill"],
        granted: ["list_tasks", "read_writing_skill"],
      },
      executeCapability,
    });
    await expect(
      invokeTool(offTools, CALL_TOOL_NAME, {
        name: "read_writing_skill",
        input: { skill: "viral-storytelling" },
      }),
    ).rejects.toThrow(/Invalid input for read_writing_skill/);
    expect(executeCapability).not.toHaveBeenCalled();

    const { tools: onTools } = buildTurnToolSet({
      capabilities: ["list_tasks", "read_writing_skill"],
      deferredTools: {
        core: ["list_tasks"],
        deferred: ["read_writing_skill"],
        granted: ["list_tasks", "read_writing_skill"],
      },
      launchVideoStorytelling: true,
      executeCapability,
    });
    await invokeTool(onTools, CALL_TOOL_NAME, {
      name: "read_writing_skill",
      input: { skill: "viral-storytelling" },
    });
    expect(executeCapability).toHaveBeenCalledExactlyOnceWith(
      "read_writing_skill",
      { skill: "viral-storytelling" },
      expect.any(Object),
    );
  });

  it("exposes and dispatches read_trend_breakouts and read_trend_post through find_tool and call_tool", async () => {
    const executeCapability = vi.fn(async () => ({ ok: true }));
    const found = findDeferredTools({
      names: ["read_trend_breakouts", "read_trend_post"],
      core: new Set(["list_tasks"]),
      deferred: ["read_trend_breakouts", "read_trend_post"],
      granted: new Set([
        "list_tasks",
        "read_trend_breakouts",
        "read_trend_post",
      ]),
      trendRadar: true,
    });
    expect(found.matches.map((match) => match.name)).toEqual([
      "read_trend_breakouts",
      "read_trend_post",
    ]);

    const { tools } = buildTurnToolSet({
      capabilities: ["list_tasks", "read_trend_breakouts", "read_trend_post"],
      deferredTools: {
        core: ["list_tasks"],
        deferred: ["read_trend_breakouts", "read_trend_post"],
        granted: ["list_tasks", "read_trend_breakouts", "read_trend_post"],
      },
      trendRadar: true,
      executeCapability,
    });
    await invokeTool(tools, CALL_TOOL_NAME, {
      name: "read_trend_breakouts",
      input: { platform: "tiktok" },
    });
    expect(executeCapability).toHaveBeenCalledWith(
      "read_trend_breakouts",
      {
        platform: "tiktok",
        windowDays: 14,
        includeNichePeers: true,
        limit: 10,
      },
      expect.any(Object),
    );
  });

  it("exposes marketing-council and advisors in skill reader schemas and call_tool only when marketingCouncil is true", async () => {
    const executeCapability = vi.fn(async () => ({ ok: true }));
    const offFound = findDeferredTools({
      names: ["read_writing_skill", "read_skill"],
      core: new Set(["list_tasks"]),
      deferred: ["read_writing_skill", "read_skill"],
      granted: new Set(["list_tasks", "read_writing_skill", "read_skill"]),
    });
    for (const match of offFound.matches) {
      expect(JSON.stringify(match.inputSchema)).not.toContain(
        "marketing-council",
      );
      expect(JSON.stringify(match.inputSchema)).not.toContain("april-dunford");
    }

    const onFound = findDeferredTools({
      names: ["read_writing_skill", "read_skill"],
      core: new Set(["list_tasks"]),
      deferred: ["read_writing_skill", "read_skill"],
      granted: new Set(["list_tasks", "read_writing_skill", "read_skill"]),
      marketingCouncil: true,
    });
    const writeMatch = onFound.matches.find(
      (match) => match.name === "read_writing_skill",
    );
    const readMatch = onFound.matches.find(
      (match) => match.name === "read_skill",
    );
    expect(JSON.stringify(writeMatch?.inputSchema)).toContain(
      "marketing-council",
    );
    expect(JSON.stringify(writeMatch?.inputSchema)).toContain("april-dunford");
    expect(JSON.stringify(readMatch?.inputSchema)).toContain("april-dunford");

    const { tools: offTools } = buildTurnToolSet({
      capabilities: ["list_tasks", "read_writing_skill"],
      deferredTools: {
        core: ["list_tasks"],
        deferred: ["read_writing_skill"],
        granted: ["list_tasks", "read_writing_skill"],
      },
      executeCapability,
    });
    await expect(
      invokeTool(offTools, CALL_TOOL_NAME, {
        name: "read_writing_skill",
        input: { skill: "marketing-council", advisors: ["april-dunford"] },
      }),
    ).rejects.toThrow(/Invalid input for read_writing_skill/);
    expect(executeCapability).not.toHaveBeenCalled();

    const { tools: onTools } = buildTurnToolSet({
      capabilities: ["list_tasks", "read_writing_skill", "read_skill"],
      deferredTools: {
        core: ["list_tasks"],
        deferred: ["read_writing_skill", "read_skill"],
        granted: ["list_tasks", "read_writing_skill", "read_skill"],
      },
      marketingCouncil: true,
      executeCapability,
    });
    await invokeTool(onTools, CALL_TOOL_NAME, {
      name: "read_writing_skill",
      input: {
        skill: "marketing-council",
        advisors: ["april-dunford", "alex-hormozi", "byron-sharp"],
      },
    });
    expect(executeCapability).toHaveBeenCalledWith(
      "read_writing_skill",
      {
        skill: "marketing-council",
        advisors: ["april-dunford", "alex-hormozi", "byron-sharp"],
      },
      expect.any(Object),
    );
    await invokeTool(onTools, CALL_TOOL_NAME, {
      name: "read_skill",
      input: {
        skill: "marketing-council",
        advisors: ["seth-godin", "byron-sharp"],
      },
    });
    expect(executeCapability).toHaveBeenLastCalledWith(
      "read_skill",
      {
        skill: "marketing-council",
        advisors: ["seth-godin", "byron-sharp"],
      },
      expect.any(Object),
    );
  });
});
