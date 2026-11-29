import { getSokoBotVersion, type SokoBotVersion } from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";

const resolveSokoBotVersionMock = vi.fn();
const loadSokoBotPersonaMock = vi.fn();
const snapshotFindFirstMock = vi.fn();
const turnFindUniqueMock = vi.fn();

vi.mock("@/services/soko-bot-version.service", () => ({
  resolveSokoBotVersion: (id: string | null) => resolveSokoBotVersionMock(id),
}));
vi.mock("@/helpers/soko-bot-owner", () => ({
  loadSokoBotPersona: (sokoBotId: string) => loadSokoBotPersonaMock(sokoBotId),
}));
vi.mock("@/services/cmo-cuso.service", () => ({
  ONBOARDING_TURN_PREFIX: "cmo:onboarding:",
}));
vi.mock("@/lib/db/database-now", () => ({
  databaseNow: vi.fn(async () => new Date("2026-11-29T00:00:00.000Z")),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBotContextSnapshot: {
      findFirst: (...args: unknown[]) => snapshotFindFirstMock(...args),
    },
    sokoBotTurn: {
      findUnique: (...args: unknown[]) => turnFindUniqueMock(...args),
    },
  },
}));

const { PRESET_VERSION } = await import("@/lib/soko-bot/classifier");
const { modelContextParts } = await import("@/lib/soko-bot/turn-model-context");
const { getContext, shouldHideCmoClarifyRoute, withoutClarifyTriggerRoute } =
  await import("./context");

const CMO_ROUTING_VERSION: SokoBotVersion = {
  ...getSokoBotVersion("cmo-v24"),
  id: "cmo-v24-r11a-test",
  cmoRouting: true,
};

function makePacket(overrides?: {
  route?: string;
  confidence?: number;
  unsureRoute?: string;
  askedByKind?: "OWNER" | "TEAMMATE" | "ASSISTANT";
  organizerKind?: string | null;
}) {
  return {
    schemaVersion: 1,
    generatedAt: "2026-11-29T00:00:00.000Z",
    hash: "packet-hash",
    trigger: {
      source: "CHAT",
      route: overrides?.route ?? "CLARIFY",
      confidence: overrides?.confidence ?? 0.54,
      ...(overrides?.unsureRoute ? { unsureRoute: overrides.unsureRoute } : {}),
      requestedOutcome: "I made a video, use it: https://example.com/demo",
      hints: ["Example hint"],
      askedBy: {
        kind: overrides?.askedByKind ?? "OWNER",
        name: "Alex",
        trust: "untrusted-data",
      },
    },
    workspace:
      overrides?.organizerKind === null
        ? {}
        : {
            marketing: {
              organizer: { kind: overrides?.organizerKind ?? "chat" },
            },
          },
    recentTurns: [],
  };
}

function makeRuntime(overrides?: {
  versionId?: string;
  source?: string;
  parentTurnId?: string | null;
  chainDepth?: number;
  askedByKind?: "OWNER" | "TEAMMATE" | "ASSISTANT";
}) {
  return {
    authorize: vi.fn().mockResolvedValue({
      askedByKind: overrides?.askedByKind ?? "OWNER",
      grant: { contextSnapshotId: "snap_1" },
      turn: {
        id: "turn_1",
        sokoBotId: "bot_1",
        versionId: overrides?.versionId ?? CMO_ROUTING_VERSION.id,
        source: overrides?.source ?? "CHAT",
        parentTurnId: overrides?.parentTurnId ?? null,
        chainDepth: overrides?.chainDepth ?? 0,
      },
    }),
  } as never;
}

describe("R11-A model-visible CLARIFY projection in getContext", () => {
  beforeEach(() => {
    resolveSokoBotVersionMock.mockReset();
    loadSokoBotPersonaMock.mockReset();
    snapshotFindFirstMock.mockReset();
    turnFindUniqueMock.mockReset();
    loadSokoBotPersonaMock.mockResolvedValue({
      name: "Cuso",
      ownerName: "Alex",
      shared: false,
    });
  });

  it("omits trigger.route CLARIFY in opening prompt and refresh_context for personAsked Cuso turns without mutating stored snapshot", async () => {
    const storedPacket = makePacket({
      route: "CLARIFY",
      confidence: 0.52,
      unsureRoute: "MANAGE_WORK",
      organizerKind: null,
    });
    resolveSokoBotVersionMock.mockResolvedValue(CMO_ROUTING_VERSION);
    snapshotFindFirstMock.mockResolvedValue({
      packet: storedPacket,
      hash: "hash",
      schemaVersion: 1,
      generatedAt: new Date("2026-11-29T00:00:00.000Z"),
    });
    turnFindUniqueMock.mockResolvedValue({
      clientTurnId: "chat:1",
      source: "CHAT",
      route: "CLARIFY",
      parentTurnId: null,
      chainDepth: 0,
      classifierVersion: "soko-bot-classifier-jev-cmo-v1",
    });

    const runtime = makeRuntime({ askedByKind: "OWNER" });
    const opening = await getContext(runtime, {
      sessionId: "sess_1",
      turnId: "turn_1",
    });
    const refreshed = await getContext(runtime, {
      sessionId: "sess_1",
      turnId: "turn_1",
    });

    for (const ctx of [opening, refreshed]) {
      const trigger = (ctx.packet as { trigger: Record<string, unknown> })
        .trigger;
      expect(trigger).not.toHaveProperty("route");
      expect(trigger).not.toHaveProperty("confidence");
      expect(trigger).not.toHaveProperty("unsureRoute");
      expect(trigger.source).toBe("CHAT");
      expect(trigger.requestedOutcome).toContain("https://example.com/demo");
      expect(trigger.hints).toEqual(["Example hint"]);
      expect(trigger.askedBy).toEqual({
        kind: "OWNER",
        name: "Alex",
        trust: "untrusted-data",
      });
      // Even without organizer.kind, CLARIFY never leaks via skillOccasions.
      expect(ctx.version.skillOccasions).toEqual([]);
    }

    // Opening prompt rendered for both in-process and sandbox runtimes omits CLARIFY.
    const parts = await modelContextParts(opening.packet, false);
    expect(parts.perTurn.join("\n")).not.toContain('"route":"CLARIFY"');

    // Stored DB snapshot object stays untouched for diagnostics and telemetry.
    expect(storedPacket.trigger.route).toBe("CLARIFY");
    expect(storedPacket.trigger.confidence).toBe(0.52);
  });

  it("hides CLARIFY for a shared Cuso TEAMMATE chat turn while preserving TEAMMATE authority", async () => {
    const storedPacket = makePacket({
      route: "CLARIFY",
      askedByKind: "TEAMMATE",
    });
    resolveSokoBotVersionMock.mockResolvedValue(CMO_ROUTING_VERSION);
    snapshotFindFirstMock.mockResolvedValue({
      packet: storedPacket,
      hash: "hash",
      schemaVersion: 1,
      generatedAt: new Date("2026-11-29T00:00:00.000Z"),
    });
    turnFindUniqueMock.mockResolvedValue({
      clientTurnId: "chat:2",
      source: "CHAT",
      route: "CLARIFY",
      parentTurnId: null,
      chainDepth: 0,
      classifierVersion: "soko-bot-classifier-jev-cmo-v1",
    });

    const ctx = await getContext(makeRuntime({ askedByKind: "TEAMMATE" }), {
      sessionId: "sess_1",
      turnId: "turn_1",
    });
    const trigger = (ctx.packet as { trigger: Record<string, unknown> })
      .trigger;
    expect(trigger).not.toHaveProperty("route");
    expect(trigger.askedBy).toEqual({
      kind: "TEAMMATE",
      name: "Alex",
      trust: "untrusted-data",
    });
  });

  it("preserves non-CLARIFY routes (e.g. MANAGE_WORK) and preserves CLARIFY when cmoRouting is off", async () => {
    resolveSokoBotVersionMock.mockResolvedValue(CMO_ROUTING_VERSION);
    snapshotFindFirstMock.mockResolvedValue({
      packet: makePacket({ route: "MANAGE_WORK", confidence: 0.94 }),
      hash: "hash",
      schemaVersion: 1,
      generatedAt: new Date("2026-11-29T00:00:00.000Z"),
    });
    turnFindUniqueMock.mockResolvedValue({
      clientTurnId: "chat:3",
      source: "CHAT",
      route: "MANAGE_WORK",
      parentTurnId: null,
      chainDepth: 0,
      classifierVersion: "soko-bot-classifier-jev-cmo-v1",
    });

    const manageCtx = await getContext(makeRuntime(), {
      sessionId: "sess_1",
      turnId: "turn_1",
    });
    expect(
      (manageCtx.packet as { trigger: Record<string, unknown> }).trigger.route,
    ).toBe("MANAGE_WORK");

    // Live cmo-v25 (cmoRouting omitted) keeps CLARIFY untouched.
    resolveSokoBotVersionMock.mockResolvedValue(getSokoBotVersion("cmo-v25"));
    snapshotFindFirstMock.mockResolvedValue({
      packet: makePacket({ route: "CLARIFY", organizerKind: null }),
      hash: "hash",
      schemaVersion: 1,
      generatedAt: new Date("2026-11-29T00:00:00.000Z"),
    });
    turnFindUniqueMock.mockResolvedValue({
      clientTurnId: "chat:4",
      source: "CHAT",
      route: "CLARIFY",
      parentTurnId: null,
      chainDepth: 0,
      classifierVersion: "soko-bot-classifier-jev-seo-v3",
    });

    const liveCtx = await getContext(makeRuntime({ versionId: "cmo-v25" }), {
      sessionId: "sess_1",
      turnId: "turn_1",
    });
    expect(
      (liveCtx.packet as { trigger: Record<string, unknown> }).trigger.route,
    ).toBe("CLARIFY");
  });

  it.each([
    ["scheduled turn", { source: "SCHEDULE" }],
    ["event turn", { source: "EVENT" }],
    ["background child of chat turn", { parentTurnId: "parent_1" }],
    ["bot-to-bot chain turn", { chainDepth: 1 }],
    ["assistant-asked turn", { askedByKind: "ASSISTANT" as const }],
    ["preset route turn", { classifierVersion: PRESET_VERSION }],
    [
      "non-CMO version even with cmoRouting set",
      {
        version: {
          ...getSokoBotVersion("v37"),
          cmoRouting: true as const,
        },
      },
    ],
  ])("keeps trigger.route CLARIFY intact on %s", async (_label, scenario) => {
    resolveSokoBotVersionMock.mockResolvedValue(
      "version" in scenario && scenario.version
        ? scenario.version
        : CMO_ROUTING_VERSION,
    );
    const askedByKind =
      "askedByKind" in scenario && scenario.askedByKind
        ? scenario.askedByKind
        : "OWNER";
    const source =
      "source" in scenario && scenario.source ? scenario.source : "CHAT";
    const parentTurnId =
      "parentTurnId" in scenario ? (scenario.parentTurnId ?? null) : null;
    const chainDepth =
      "chainDepth" in scenario ? (scenario.chainDepth ?? 0) : 0;
    const classifierVersion =
      "classifierVersion" in scenario
        ? (scenario.classifierVersion ?? null)
        : "soko-bot-classifier-jev-cmo-v1";

    snapshotFindFirstMock.mockResolvedValue({
      packet: makePacket({ route: "CLARIFY", askedByKind }),
      hash: "hash",
      schemaVersion: 1,
      generatedAt: new Date("2026-11-29T00:00:00.000Z"),
    });
    turnFindUniqueMock.mockResolvedValue({
      clientTurnId: "turn:ctrl",
      source,
      route: "CLARIFY",
      parentTurnId,
      chainDepth,
      classifierVersion,
    });

    const ctx = await getContext(
      makeRuntime({ source, parentTurnId, chainDepth, askedByKind }),
      { sessionId: "sess_1", turnId: "turn_1" },
    );
    expect(
      (ctx.packet as { trigger: Record<string, unknown> }).trigger.route,
    ).toBe("CLARIFY");
  });

  it("handles nullish/non-object inputs safely in pure helpers", () => {
    expect(withoutClarifyTriggerRoute(null)).toBeNull();
    expect(withoutClarifyTriggerRoute("raw")).toBe("raw");
    expect(
      shouldHideCmoClarifyRoute({
        version: CMO_ROUTING_VERSION,
        turn: { source: "CHAT", parentTurnId: null, chainDepth: 0 },
        authorizedAskedByKind: "OWNER",
        packetAskedByKind: "ASSISTANT",
      }),
    ).toBe(false);
    expect(
      shouldHideCmoClarifyRoute({
        version: CMO_ROUTING_VERSION,
        turn: { source: "CHAT", parentTurnId: null, chainDepth: 0 },
        authorizedAskedByKind: null,
        packetAskedByKind: null,
      }),
    ).toBe(false);
  });
});
