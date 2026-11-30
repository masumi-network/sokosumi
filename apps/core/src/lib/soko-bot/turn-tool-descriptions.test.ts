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
  skillsOnDemand: false,
  source: "CHAT" as string,
  meetingPrep: false,
  sharedScope: null as {
    sokoBotId: string;
    workspaceId: string;
    projectId: string | null;
  } | null,
  actingUserId: "user-1" as string | null,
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
    sokoBotTurn: { findUnique: async () => null },
  },
}));
vi.mock("@/services/soko-bot-runtime.service", () => ({
  sokoBotRuntimeService: {
    authorize: async () => ({
      askedByKind: "OWNER",
      complexity: "SIMPLE",
      meetingPrep: fixture.meetingPrep,
      reader: { sharedScope: fixture.sharedScope },
      scope: { network: "mainnet" as const },
      grant: { capabilities: fixture.capabilities },
      turn: {
        versionId: fixture.versionId,
        source: fixture.source,
        actingUserId: fixture.actingUserId,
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
    fixture.sharedScope = null;
    fixture.actingUserId = "user-1";
    fixture.packet = {};
    fixture.capabilities = ["create_schedule", "preview_result", "wait_for"];
    const prepared = await prepareTurn("session", "turn", { sandbox: false });
    expect(prepared.toolDescriptions).toEqual({});
    expect(SOKO_BOT_TOOL_DESCRIPTIONS.create_schedule).toContain("post_chat");
  });

  it("adds the scheduled-run owner-report hint on personal bots only without changing skillsOnDemand cacheKey", async () => {
    const original = { ...fixture };
    try {
      fixture.versionId = "v36";
      fixture.skillsOnDemand = true;
      fixture.capabilities = ["list_tasks"];
      fixture.meetingPrep = false;
      fixture.sharedScope = null;
      fixture.actingUserId = "user-1";
      fixture.packet = {};

      fixture.source = "CHAT";
      const chatTurn = await prepareTurn("session", "turn", { sandbox: false });

      fixture.source = "EVENT";
      const eventTurn = await prepareTurn("session", "turn", {
        sandbox: false,
      });

      fixture.source = "SCHEDULE";
      const scheduleTurn = await prepareTurn("session", "turn", {
        sandbox: false,
      });
      expect(scheduleTurn.system).toBe(chatTurn.system);
      expect(scheduleTurn.system).toBe(eventTurn.system);
      expect(scheduleTurn.cacheKey).toBe(eventTurn.cacheKey);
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

      // Shared team bots and Cuso CMO skip the owner-report hint.
      fixture.meetingPrep = false;
      fixture.sharedScope = {
        sokoBotId: "bot",
        workspaceId: "ws-1",
        projectId: null,
      };
      const sharedTurn = await prepareTurn("session", "turn", {
        sandbox: false,
      });
      expect(sharedTurn.preamble).not.toContain(
        SCHEDULED_RUN_OWNER_REPORT_HINT,
      );

      fixture.sharedScope = null;
      fixture.actingUserId = null;
      const ownerlessTurn = await prepareTurn("session", "turn", {
        sandbox: false,
      });
      expect(ownerlessTurn.preamble).not.toContain(
        SCHEDULED_RUN_OWNER_REPORT_HINT,
      );

      fixture.actingUserId = "user-1";
      fixture.versionId = "cmo-v25";
      const cmoTurn = await prepareTurn("session", "turn", {
        sandbox: false,
      });
      expect(cmoTurn.preamble).not.toContain(SCHEDULED_RUN_OWNER_REPORT_HINT);

      // Non-skillsOnDemand personal scheduled turns place the hint in system.
      fixture.versionId = "v36";
      fixture.skillsOnDemand = false;
      const legacyScheduleTurn = await prepareTurn("session", "turn", {
        sandbox: false,
      });
      expect(legacyScheduleTurn.system).toContain(
        SCHEDULED_RUN_OWNER_REPORT_HINT,
      );
    } finally {
      Object.assign(fixture, original);
    }
  });

  it("keeps the same static system prompt and cache key for EVENT and SCHEDULE with identical tools under skillsOnDemand", async () => {
    const original = { ...fixture };
    try {
      fixture.skillsOnDemand = true;
      fixture.versionId = "v37";
      fixture.capabilities = ["create_task", "list_tasks"];
      fixture.packet = {};
      fixture.source = "EVENT";
      const event = await prepareTurn("session", "turn", { sandbox: false });
      fixture.source = "SCHEDULE";
      const scheduled = await prepareTurn("session", "turn", {
        sandbox: false,
      });
      expect(scheduled.cacheKey).toBeTruthy();
      expect(scheduled.cacheKey).toBe(event.cacheKey);
      expect(scheduled.system).toBe(event.system);
      expect(scheduled.preamble).toContain(
        "This turn is already a scheduled background run:",
      );
      expect(scheduled.preamble).toContain("This scheduled run can create");
      expect(scheduled.preamble).toContain(SCHEDULED_RUN_OWNER_REPORT_HINT);

      // Also when create_task and start_background_run are both absent:
      // static system/cacheKey stays identical while preamble tells the run
      // to work directly without start_background_run.
      fixture.capabilities = ["list_tasks", "update_memory"];
      fixture.source = "EVENT";
      const eventNoTask = await prepareTurn("session", "turn", {
        sandbox: false,
      });
      fixture.source = "SCHEDULE";
      const scheduledNoTask = await prepareTurn("session", "turn", {
        sandbox: false,
      });
      expect(scheduledNoTask.cacheKey).toBeTruthy();
      expect(scheduledNoTask.cacheKey).toBe(eventNoTask.cacheKey);
      expect(scheduledNoTask.system).toBe(eventNoTask.system);
      expect(scheduledNoTask.system).not.toContain(
        "This turn is already a scheduled background run:",
      );
      expect(scheduledNoTask.preamble).toContain(
        "This turn is already a scheduled background run:",
      );
      expect(scheduledNoTask.preamble).toContain(
        "start_background_run is neither needed nor available here",
      );
      expect(scheduledNoTask.preamble).not.toContain(
        "This scheduled run can create and manage Tasks directly",
      );
      expect(scheduledNoTask.preamble).toContain(
        SCHEDULED_RUN_OWNER_REPORT_HINT,
      );
    } finally {
      Object.assign(fixture, original);
    }
  });

  it("clarifies scheduled background-run execution and optional Task availability on SCHEDULE turns without duplicating packet hints", async () => {
    const original = { ...fixture };
    try {
      fixture.versionId = "v37";
      fixture.source = "SCHEDULE";
      fixture.packet = {};
      fixture.capabilities = ["create_task", "find_coworkers", "list_tasks"];
      const prepared = await prepareTurn("session", "turn", { sandbox: false });
      expect(prepared.system).toContain(
        "This turn is already a scheduled background run:",
      );
      expect(prepared.system).toContain(
        "This scheduled run can create and manage Tasks directly (create_task, find_coworkers, list_tasks)",
      );

      // When context.packet.trigger.hints already carries the hint, prepareTurn does not duplicate it.
      fixture.packet = {
        trigger: {
          hints: [
            "This turn is already a scheduled background run: start_background_run is neither needed nor available here, so never refuse or give up because you cannot start a background run. Carry out the scheduled work directly in this turn using your available tools.",
          ],
        },
      };
      const alreadyHinted = await prepareTurn("session", "turn", {
        sandbox: false,
      });
      expect(alreadyHinted.system).not.toContain(
        "This turn is already a scheduled background run:",
      );

      // Without create_task AND without start_background_run, scheduled runs still
      // get the scheduled background-run hint without claiming Task creation.
      fixture.packet = {};
      fixture.capabilities = ["list_tasks", "update_memory"];
      const noCreateTask = await prepareTurn("session", "turn", {
        sandbox: false,
      });
      expect(noCreateTask.system).toContain(
        "This turn is already a scheduled background run:",
      );
      expect(noCreateTask.system).toContain(
        "start_background_run is neither needed nor available here",
      );
      expect(noCreateTask.system).not.toContain(
        "This scheduled run can create and manage Tasks directly",
      );

      // Even if a SCHEDULE turn inherited start_background_run in its grant,
      // offeredCapabilities strips it (mayStartBackgroundRun is CHAT-only), so
      // prepareTurn still emits the scheduled background-run hint.
      fixture.capabilities = ["list_tasks", "start_background_run"];
      const withInheritedBackgroundRun = await prepareTurn("session", "turn", {
        sandbox: false,
      });
      expect(withInheritedBackgroundRun.system).toContain(
        "This turn is already a scheduled background run:",
      );
      expect(withInheritedBackgroundRun.system).not.toContain(
        "This scheduled run can create and manage Tasks directly",
      );

      // On skillsOnDemand, the scheduled-run hint goes into preamble so the static system cache stays invariant.
      fixture.skillsOnDemand = true;
      fixture.packet = {};
      fixture.capabilities = ["create_task", "find_coworkers", "list_tasks"];
      const onDemand = await prepareTurn("session", "turn", { sandbox: false });
      expect(onDemand.system).not.toContain(
        "This turn is already a scheduled background run:",
      );
      expect(onDemand.system).not.toContain(
        "This scheduled run can create and manage Tasks directly",
      );
      expect(onDemand.preamble).toContain(
        "This turn is already a scheduled background run:",
      );
      expect(onDemand.preamble).toContain(
        "This scheduled run can create and manage Tasks directly (create_task, find_coworkers, list_tasks)",
      );
    } finally {
      Object.assign(fixture, original);
    }
  });
});
