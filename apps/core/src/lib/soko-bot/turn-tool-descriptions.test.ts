import {
  getSokoBotVersion,
  SOKO_BOT_TOOL_DESCRIPTIONS,
  type SokoBotCapability,
  sokoBotToolDescription,
} from "@sokosumi/soko-bot";
import { describe, expect, it, vi } from "vitest";
import { SCHEDULED_RUN_OWNER_REPORT_HINT } from "./context-packet";
import { prepareTurn } from "./turn-loop";

const fixture = vi.hoisted(() => ({
  versionId: "v36",
  skillsOnDemand: undefined as true | undefined,
  source: "CHAT" as "CHAT" | "SCHEDULE",
  meetingPrep: false,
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
      meetingPrep: fixture.meetingPrep,
      scope: { network: "mainnet" },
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
    fixture.meetingPrep = false;
    fixture.packet = {};
    fixture.capabilities = ["create_schedule", "preview_result", "wait_for"];
    const prepared = await prepareTurn("session", "turn", { sandbox: false });
    expect(prepared.toolDescriptions).toEqual({});
    expect(SOKO_BOT_TOOL_DESCRIPTIONS.create_schedule).toContain("post_chat");
  });

  it("adds the scheduled-run owner-report hint without changing skillsOnDemand cacheKey", async () => {
    fixture.versionId = "v36";
    fixture.skillsOnDemand = true;
    fixture.capabilities = ["list_tasks"];
    fixture.meetingPrep = false;
    fixture.packet = {};

    fixture.source = "CHAT";
    const chatTurn = await prepareTurn("session", "turn", { sandbox: false });

    fixture.source = "SCHEDULE";
    const scheduleTurn = await prepareTurn("session", "turn", {
      sandbox: false,
    });
    expect(scheduleTurn.system).toBe(chatTurn.system);
    expect(scheduleTurn.preamble).toContain(SCHEDULED_RUN_OWNER_REPORT_HINT);

    // Pre-populated packet hints are not duplicated in preamble and keep cacheKey invariant.
    fixture.packet = {
      trigger: { hints: [SCHEDULED_RUN_OWNER_REPORT_HINT] },
    };
    const alreadyHinted = await prepareTurn("session", "turn", {
      sandbox: false,
    });
    expect(alreadyHinted.system).toBe(scheduleTurn.system);
    expect(alreadyHinted.cacheKey).toBe(scheduleTurn.cacheKey);
    expect(alreadyHinted.preamble).not.toContain(
      SCHEDULED_RUN_OWNER_REPORT_HINT,
    );

    // Meeting-prep scheduled turns keep their compact prompt without the hint.
    fixture.packet = {};
    fixture.meetingPrep = true;
    const meetingPrepTurn = await prepareTurn("session", "turn", {
      sandbox: false,
    });
    expect(meetingPrepTurn.preamble).not.toContain(
      SCHEDULED_RUN_OWNER_REPORT_HINT,
    );

    // Non-skillsOnDemand scheduled turns place the hint in system.
    fixture.skillsOnDemand = undefined;
    fixture.meetingPrep = false;
    const legacyScheduleTurn = await prepareTurn("session", "turn", {
      sandbox: false,
    });
    expect(legacyScheduleTurn.system).toContain(
      SCHEDULED_RUN_OWNER_REPORT_HINT,
    );

    // Reset shared fixture state.
    fixture.source = "CHAT";
    fixture.meetingPrep = false;
    fixture.packet = {};
  });
});
