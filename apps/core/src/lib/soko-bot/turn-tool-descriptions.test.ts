import {
  getSokoBotVersion,
  SOKO_BOT_TOOL_DESCRIPTIONS,
  type SokoBotCapability,
  sokoBotToolDescription,
} from "@sokosumi/soko-bot";
import { describe, expect, it, vi } from "vitest";
import { prepareTurn } from "./turn-loop";

const fixture = vi.hoisted(() => ({
  versionId: "v36",
  skillsOnDemand: false,
  source: "CHAT" as string,
  packet: {} as Record<string, unknown>,
  capabilities: [
    "create_schedule",
    "preview_result",
    "wait_for",
    "create_task",
  ] as SokoBotCapability[],
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBotMcpServer: { findMany: async () => [] },
  },
}));
vi.mock("@/services/soko-bot-runtime.service", () => ({
  sokoBotRuntimeService: {
    authorize: async () => ({
      askedByKind: "OWNER",
      complexity: "SIMPLE",
      grant: { capabilities: fixture.capabilities },
      turn: {
        versionId: fixture.versionId,
        source: fixture.source,
        chainDepth: 0,
        sokoBotId: "bot",
        modelId: null,
      },
    }),
    getContext: async () => ({
      version: { id: fixture.versionId, name: "test", systemPrompt: "" },
      packet: fixture.packet,
    }),
  },
}));
vi.mock("@/services/soko-bot-version.service", () => ({
  resolveRunnableSokoBotVersion: async (id: string) => ({
    ...getSokoBotVersion(id),
    ...(fixture.skillsOnDemand ? { skillsOnDemand: true as const } : {}),
  }),
}));
vi.mock("./turn-model-context", () => ({
  modelContextBlock: async () => [],
  modelContextParts: async () => ({ fixed: [], perTurn: [] }),
}));

describe("prepareTurn toolDescriptions", () => {
  it.each(["v35", "v36", "v37"])(
    "passes messaging-aware tool descriptions to both runners on %s",
    async (versionId) => {
      fixture.versionId = versionId;
      fixture.capabilities = [
        "create_schedule",
        "preview_result",
        "wait_for",
        "create_task",
      ];
      const version = getSokoBotVersion(versionId);
      const prepared = await prepareTurn("session", "turn", { sandbox: false });

      for (const capability of [
        "create_schedule",
        "preview_result",
        "wait_for",
      ] as const) {
        const expected = sokoBotToolDescription(capability, version);
        const delivered =
          prepared.toolDescriptions[capability] ??
          SOKO_BOT_TOOL_DESCRIPTIONS[capability];
        expect(delivered).toBe(expected);
        expect(delivered).toContain("send_message");
        expect(delivered).not.toContain("post_chat");
        expect(delivered).not.toContain("ask_coworker");
      }

      // Unchanged descriptions stay omitted so prepared payloads stay small.
      expect(prepared.toolDescriptions.create_task).toBeUndefined();
    },
  );

  it("keeps legacy post_chat descriptions unchanged on v34", async () => {
    fixture.versionId = "v34";
    fixture.source = "CHAT";
    fixture.packet = {};
    fixture.capabilities = ["create_schedule", "preview_result", "wait_for"];
    const prepared = await prepareTurn("session", "turn", { sandbox: false });
    expect(prepared.toolDescriptions).toEqual({});
    expect(SOKO_BOT_TOOL_DESCRIPTIONS.create_schedule).toContain("post_chat");
  });

  it("clarifies Task availability on SCHEDULE turns with create_task without duplicating packet hints", async () => {
    fixture.versionId = "v37";
    fixture.source = "SCHEDULE";
    fixture.packet = {};
    fixture.capabilities = ["create_task", "find_coworkers", "list_tasks"];
    const prepared = await prepareTurn("session", "turn", { sandbox: false });
    expect(prepared.system).toContain(
      "This scheduled run can create and manage Tasks directly (create_task, find_coworkers, list_tasks)",
    );

    // When context.packet.trigger.hints already carries the hint, prepareTurn does not duplicate it.
    fixture.packet = {
      trigger: {
        hints: [
          "This scheduled run can create and manage Tasks directly (create_task).",
        ],
      },
    };
    const alreadyHinted = await prepareTurn("session", "turn", {
      sandbox: false,
    });
    expect(alreadyHinted.system).not.toContain(
      "This scheduled run can create and manage Tasks directly",
    );

    // Without create_task granted, scheduled runs never claim Task creation is available.
    fixture.packet = {};
    fixture.capabilities = ["list_tasks", "update_memory"];
    const readOnly = await prepareTurn("session", "turn", { sandbox: false });
    expect(readOnly.system).not.toContain(
      "This scheduled run can create and manage Tasks directly",
    );

    // On skillsOnDemand, the scheduled-run Task hint goes into preamble so the static system cache stays invariant.
    fixture.skillsOnDemand = true;
    fixture.packet = {};
    fixture.capabilities = ["create_task", "find_coworkers", "list_tasks"];
    const onDemand = await prepareTurn("session", "turn", { sandbox: false });
    expect(onDemand.system).not.toContain(
      "This scheduled run can create and manage Tasks directly",
    );
    expect(onDemand.preamble).toContain(
      "This scheduled run can create and manage Tasks directly (create_task, find_coworkers, list_tasks)",
    );

    // Reset shared fixture for any later tests.
    fixture.skillsOnDemand = false;
    fixture.source = "CHAT";
    fixture.packet = {};
  });
});
