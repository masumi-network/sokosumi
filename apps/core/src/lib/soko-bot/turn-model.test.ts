import { CMO_PRODUCTION_TURN_PREFIX } from "@sokosumi/soko-bot";
import { describe, expect, it } from "vitest";
import {
  chooseTurnModel,
  chooseTurnReasoningEffort,
  isCmoBrandBrainTurn,
  isCmoMonthReviewRewriteTurn,
  type TurnModelInput,
  turnRunModel,
} from "./turn-model";

const NOW = new Date("2026-11-21T10:00:00Z");
const routed = { model: "openai/gpt-6-luna", strongModel: "openai/strong" };

function input(overrides: Partial<TurnModelInput> = {}): TurnModelInput {
  return {
    version: routed,
    clientTurnId: "chat:1",
    preset: false,
    background: false,
    classification: {
      route: "DIRECT_RESPONSE",
      complexity: { label: "NORMAL", probabilities: { NORMAL: 0.7 } },
    },
    previous: null,
    now: NOW,
    ...overrides,
  };
}

function complexity(label: "SIMPLE" | "NORMAL" | "COMPLEX", complex: number) {
  return { label, probabilities: { COMPLEX: complex } };
}

describe("chooseTurnModel", () => {
  it("keeps only confident, standalone simple reads cheap on strong owner chat", () => {
    const version = { ...routed, strongOwnerChat: true as const };
    const simpleRead = input({
      version,
      ownerChat: true,
      creativeOrMultiStepProbability: 0.02,
      classification: {
        route: "DIRECT_RESPONSE",
        complexity: { label: "SIMPLE", probabilities: { SIMPLE: 0.94 } },
        signals: {
          refersToEarlier: 0.02,
          statesPreference: 0,
          aboutMail: 0,
          aboutTasks: 0,
        },
      },
    });
    expect(chooseTurnModel(simpleRead)).toEqual({
      model: version.model,
      reason: "default",
    });
    for (const overrides of [
      { creativeOrMultiStepProbability: undefined },
      { creativeOrMultiStepProbability: 0.4 },
      { creativeOrMultiStepProbability: 0.9 },
      {
        classification: { ...simpleRead.classification, route: "MANAGE_WORK" },
      },
      { classification: { ...simpleRead.classification, signals: undefined } },
      {
        classification: {
          ...simpleRead.classification,
          complexity: complexity("SIMPLE", 0.2),
        },
      },
    ] satisfies Partial<TurnModelInput>[]) {
      expect(chooseTurnModel({ ...simpleRead, ...overrides }).model).toBe(
        version.strongModel,
      );
    }
  });

  it("restricts the creative signal to owner work and carries that work into a related follow-up", () => {
    const request = input({ creativeOrMultiStepProbability: 0.96 });
    for (const changes of [
      { ownerChat: false },
      { ownerChat: true, preset: true },
      { ownerChat: true, background: true },
      { ownerChat: true, version: { model: routed.model } },
    ]) {
      expect(chooseTurnModel({ ...request, ...changes }).model).toBe(
        routed.model,
      );
    }
    const picked = chooseTurnModel({ ...request, ownerChat: true });
    expect(
      chooseTurnModel(
        input({
          ownerChat: true,
          previous: { modelReason: picked.reason, createdAt: NOW },
          classification: {
            ...request.classification,
            signals: {
              refersToEarlier: 0.97,
              statesPreference: 0,
              aboutMail: 0,
              aboutTasks: 0,
            },
          },
        }),
      ).reason,
    ).toBe("complex_thread");
  });

  it("honors a winning COMPLEX vote even when the other two choices split the rest", () => {
    expect(
      chooseTurnModel(
        input({
          ownerChat: true,
          classification: {
            route: "DIRECT_RESPONSE",
            complexity: {
              label: "COMPLEX",
              probabilities: { SIMPLE: 0.25, NORMAL: 0.35, COMPLEX: 0.4 },
            },
          },
        }),
      ),
    ).toEqual({ model: routed.strongModel, reason: "complex" });
  });

  it("keeps a version without a stronger model on its own", () => {
    expect(
      chooseTurnModel(
        input({
          version: { model: "openai/gpt-6-luna" },
          classification: { route: "HIRE_AGENT" },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6-luna", reason: "default" });
  });

  it.each([
    "cmo:strategy:bot:1795224917566",
    "cmo:strategy:bot:fix:1:1795224917566",
    "cmo:strategy:bot:patch:1795224917566",
    "cmo:strategy:bot:finish:1795224917566:2",
  ])(
    "puts every strategy turn (%s) up, though Core wrote it",
    (clientTurnId) => {
      expect(chooseTurnModel(input({ clientTurnId, preset: true }))).toEqual({
        model: "openai/strong",
        reason: "strategy",
      });
    },
  );

  it("puts a start_background_run run up but not CMO production", () => {
    expect(
      chooseTurnModel(
        input({
          clientTurnId: "background:turn-1:abc",
          preset: true,
          background: true,
        }),
      ).reason,
    ).toBe("background_run");
    expect(
      chooseTurnModel(
        input({
          clientTurnId: "cmo:production:bot:1:0",
          preset: true,
          background: true,
        }),
      ).reason,
    ).toBe("default");
  });

  it("leaves routines on the version's model", () => {
    expect(
      chooseTurnModel(
        input({
          clientTurnId: "schedule:dreaming:1",
          preset: true,
          classification: { route: "MANAGE_WORK" },
        }),
      ).reason,
    ).toBe("default");
  });

  it("puts hiring and mixed requests up", () => {
    for (const route of ["HIRE_AGENT", "MIXED"] as const)
      expect(chooseTurnModel(input({ classification: { route } })).reason).toBe(
        "orchestration",
      );
  });

  it("puts a chat turn up from Jev's complex share of one half", () => {
    expect(
      chooseTurnModel(
        input({
          classification: {
            route: "DELEGATE_TASK",
            complexity: complexity("COMPLEX", 0.5),
          },
        }),
      ),
    ).toEqual({ model: "openai/strong", reason: "complex" });
    expect(
      chooseTurnModel(
        input({
          classification: {
            route: "DELEGATE_TASK",
            complexity: complexity("NORMAL", 0.49),
          },
        }),
      ).reason,
    ).toBe("default");
  });

  it("stays up in a complex conversation until a simple message", () => {
    const previous = {
      modelReason: "complex",
      createdAt: new Date(NOW.getTime() - 10 * 60_000),
    };
    const followUp = (refersToEarlier: number) =>
      chooseTurnModel(
        input({
          previous,
          classification: {
            route: "DIRECT_RESPONSE",
            complexity: complexity("NORMAL", 0.1),
            signals: {
              refersToEarlier,
              statesPreference: 0,
              aboutMail: 0,
              aboutTasks: 0,
            },
          },
        }),
      ).reason;
    expect(followUp(0.8)).toBe("complex_thread");
    // A new subject minutes later is not the same conversation.
    expect(followUp(0.4)).toBe("default");
    expect(
      chooseTurnModel(
        input({
          previous,
          classification: {
            route: "DIRECT_RESPONSE",
            complexity: complexity("SIMPLE", 0.1),
          },
        }),
      ).reason,
    ).toBe("default");
  });

  it("does not carry a stale or default thread", () => {
    const normal = {
      route: "DIRECT_RESPONSE" as const,
      complexity: complexity("NORMAL", 0.1),
    };
    expect(
      chooseTurnModel(
        input({
          classification: normal,
          previous: {
            modelReason: "complex",
            createdAt: new Date(NOW.getTime() - 31 * 60_000),
          },
        }),
      ).reason,
    ).toBe("default");
    expect(
      chooseTurnModel(
        input({
          classification: normal,
          previous: { modelReason: "default", createdAt: NOW },
        }),
      ).reason,
    ).toBe("default");
  });

  it("stays on the version's model when Jev gave no complexity", () => {
    expect(
      chooseTurnModel(
        input({
          classification: { route: "CLARIFY" },
          previous: { modelReason: "complex", createdAt: NOW },
        }),
      ).reason,
    ).toBe("default");
  });

  it("promotes direct owner chat turns to strongModel on both Soko Bot and CMO when strongOwnerChat is enabled", () => {
    const sokoStrong = {
      model: "openai/gpt-6-luna",
      strongModel: "openai/gpt-6.2-sol",
      strongOwnerChat: true as const,
    };
    const cmoStrong = {
      ...routed,
      profile: "cmo" as const,
      strongOwnerChat: true as const,
    };

    // Simple, normal, clarify, and missing-complexity direct owner chats all promote on both profiles.
    for (const version of [sokoStrong, cmoStrong]) {
      for (const classification of [
        {
          route: "MANAGE_WORK" as const,
          complexity: complexity("SIMPLE", 0.05),
        },
        {
          route: "DIRECT_RESPONSE" as const,
          complexity: complexity("NORMAL", 0.2),
        },
        { route: "CLARIFY" as const },
      ]) {
        const picked = chooseTurnModel(
          input({
            version,
            ownerChat: true,
            classification,
          }),
        );
        expect(picked).toEqual({
          model: version.strongModel,
          reason: "owner_chat",
        });
        // Promoting to strongModel also drops the low-effort cap on light turns.
        expect(effort({ version, ownerChat: true, classification })).toBe(
          "medium",
        );
      }
    }

    // Preserves higher-specificity reasons and cmoStrategyStepTurn exemption.
    expect(
      chooseTurnModel(
        input({
          version: sokoStrong,
          ownerChat: true,
          classification: {
            route: "MANAGE_WORK",
            complexity: complexity("COMPLEX", 0.7),
          },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6.2-sol", reason: "complex" });
    expect(
      chooseTurnModel(
        input({
          version: cmoStrong,
          ownerChat: true,
          clientTurnId: "cmo:strategy:step:bot:1",
          preset: true,
        }),
      ),
    ).toEqual({ model: "openai/gpt-6-luna", reason: "default" });

    // Non-ownerChat, presets, background child turns, unflagged versions,
    // and versions without strongModel stay on the default model.
    for (const version of [sokoStrong, cmoStrong]) {
      expect(chooseTurnModel(input({ version, ownerChat: false }))).toEqual({
        model: "openai/gpt-6-luna",
        reason: "default",
      });
      expect(chooseTurnModel(input({ version }))).toEqual({
        model: "openai/gpt-6-luna",
        reason: "default",
      });
      expect(
        chooseTurnModel(input({ version, ownerChat: true, preset: true })),
      ).toEqual({ model: "openai/gpt-6-luna", reason: "default" });
      expect(
        chooseTurnModel(
          input({
            version,
            ownerChat: true,
            background: true,
            clientTurnId: "cmo:production:bot:1:0",
          }),
        ),
      ).toEqual({ model: "openai/gpt-6-luna", reason: "default" });
    }
    expect(
      chooseTurnModel(
        input({
          version: { ...routed },
          ownerChat: true,
        }),
      ),
    ).toEqual({ model: "openai/gpt-6-luna", reason: "default" });
    expect(
      chooseTurnModel(
        input({
          version: { ...routed, profile: "cmo" as const },
          ownerChat: true,
        }),
      ),
    ).toEqual({ model: "openai/gpt-6-luna", reason: "default" });
    expect(
      chooseTurnModel(
        input({
          version: {
            model: "openai/gpt-6-luna",
            strongOwnerChat: true as const,
          },
          ownerChat: true,
        }),
      ),
    ).toEqual({ model: "openai/gpt-6-luna", reason: "default" });
    expect(
      chooseTurnModel(
        input({
          version: {
            model: "openai/gpt-6-luna",
            profile: "cmo" as const,
            strongOwnerChat: true as const,
          },
          ownerChat: true,
        }),
      ),
    ).toEqual({ model: "openai/gpt-6-luna", reason: "default" });

    // owner_chat does not count as a STRONG_REASON for complex_thread carry-over.
    expect(
      chooseTurnModel(
        input({
          version: sokoStrong,
          ownerChat: false,
          previous: {
            modelReason: "owner_chat",
            createdAt: new Date(NOW.getTime() - 5 * 60_000),
          },
          classification: {
            route: "DIRECT_RESPONSE",
            complexity: complexity("NORMAL", 0.1),
            signals: {
              refersToEarlier: 0.9,
              statesPreference: 0,
              aboutMail: 0,
              aboutTasks: 0,
            },
          },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6-luna", reason: "default" });
  });
});

describe("strongOwnerFollowUps opt-in routing", () => {
  const withFollowUps = {
    model: "openai/gpt-6-luna",
    strongModel: "openai/gpt-6.2-sol",
    strongOwnerFollowUps: true as const,
  };

  it("routes owner EVENT/watch follow-ups and owner schedules to strongModel when enabled", () => {
    // Owner delegation EVENT wake (preset route).
    expect(
      chooseTurnModel(
        input({
          version: withFollowUps,
          clientTurnId: "event:abc123",
          preset: true,
          background: false,
          ownerFollowUp: true,
          classification: { route: "DELEGATE_TASK" },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6.2-sol", reason: "owner_followup" });

    // Owner watch wake (runs with background parentTurnId + preset route).
    expect(
      chooseTurnModel(
        input({
          version: withFollowUps,
          clientTurnId: "watch:watch-1",
          preset: true,
          background: true,
          ownerFollowUp: true,
          classification: { route: "DELEGATE_TASK" },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6.2-sol", reason: "owner_followup" });

    // Owner-authored non-system SCHEDULE run.
    expect(
      chooseTurnModel(
        input({
          version: withFollowUps,
          clientTurnId:
            "schedule:01960001-0001-7001-8001-000000000001:2026-11-30",
          preset: true,
          background: false,
          ownerSchedule: true,
          classification: { route: "MANAGE_WORK" },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6.2-sol", reason: "owner_schedule" });
  });

  it("keeps unflagged versions and versions without strongModel on default model", () => {
    expect(
      chooseTurnModel(
        input({
          version: routed,
          clientTurnId: "event:abc123",
          preset: true,
          ownerFollowUp: true,
        }),
      ),
    ).toEqual({ model: "openai/gpt-6-luna", reason: "default" });

    expect(
      chooseTurnModel(
        input({
          version: routed,
          clientTurnId: "schedule:sched-1:2026-11-30",
          preset: true,
          ownerSchedule: true,
        }),
      ),
    ).toEqual({ model: "openai/gpt-6-luna", reason: "default" });

    expect(
      chooseTurnModel(
        input({
          version: {
            model: "openai/gpt-6-luna",
            strongOwnerFollowUps: true as const,
          },
          clientTurnId: "event:abc123",
          preset: true,
          ownerFollowUp: true,
        }),
      ),
    ).toEqual({ model: "openai/gpt-6-luna", reason: "default" });
  });

  it("never upgrades system schedules, mail syncs, dreaming, stand-ups, or CMO production runs", () => {
    for (const [label, overrides] of [
      [
        "dreaming",
        {
          clientTurnId: "schedule:dreaming:1",
          preset: true,
          background: false,
          ownerFollowUp: false,
          ownerSchedule: false,
        },
      ],
      [
        "stand-up",
        {
          clientTurnId: "schedule:standup:1",
          preset: true,
          background: false,
          ownerFollowUp: false,
          ownerSchedule: false,
        },
      ],
      [
        "mail sync",
        {
          clientTurnId: "ingest:delta:bot:2026-11-30T10",
          preset: true,
          background: false,
          ownerFollowUp: false,
          ownerSchedule: false,
        },
      ],
      [
        "CMO production run even if ownerFollowUp were set",
        {
          clientTurnId: `${CMO_PRODUCTION_TURN_PREFIX}bot-1:1700000000:1:42`,
          preset: true,
          background: true,
          ownerFollowUp: true,
        },
      ],
      [
        "background turn with ownerSchedule set",
        {
          clientTurnId: "schedule:sched-1:2026-11-30",
          preset: true,
          background: true,
          ownerSchedule: true,
        },
      ],
    ] as const) {
      expect(
        chooseTurnModel(
          input({
            version: withFollowUps,
            classification: { route: "MANAGE_WORK" },
            ...overrides,
          }),
        ),
        label,
      ).toEqual({ model: "openai/gpt-6-luna", reason: "default" });
    }

    // owner_followup / owner_schedule do not carry complex_thread into later chats.
    for (const modelReason of ["owner_followup", "owner_schedule"] as const) {
      expect(
        chooseTurnModel(
          input({
            version: withFollowUps,
            ownerChat: false,
            previous: {
              modelReason,
              createdAt: new Date(NOW.getTime() - 5 * 60_000),
            },
            classification: {
              route: "DIRECT_RESPONSE",
              complexity: complexity("NORMAL", 0.1),
              signals: {
                refersToEarlier: 0.9,
                statesPreference: 0,
                aboutMail: 0,
                aboutTasks: 0,
              },
            },
          }),
        ),
        modelReason,
      ).toEqual({ model: "openai/gpt-6-luna", reason: "default" });
    }
  });
});

describe("turnRunModel", () => {
  it("runs the stored model only when it is the version's stronger or wake model", () => {
    expect(turnRunModel(routed, "openai/strong")).toBe("openai/strong");
    expect(turnRunModel(routed, "openai/other")).toBe("openai/gpt-6-luna");
    expect(turnRunModel(routed, null)).toBe("openai/gpt-6-luna");
    expect(turnRunModel({ model: "openai/gpt-6-luna" }, "openai/strong")).toBe(
      "openai/gpt-6-luna",
    );
    const withWake = {
      ...routed,
      wakeModel: "openai/gpt-6.1-terra",
    };
    expect(turnRunModel(withWake, "openai/gpt-6.1-terra")).toBe(
      "openai/gpt-6.1-terra",
    );
    expect(turnRunModel(withWake, "openai/strong")).toBe("openai/strong");
    expect(turnRunModel(withWake, "openai/other")).toBe("openai/gpt-6-luna");
  });
});

describe("selectiveOwnerWakes and wakeModel routing", () => {
  const selectiveWithTerra = {
    model: "openai/gpt-6-luna",
    strongModel: "openai/gpt-6.2-sol",
    wakeModel: "openai/gpt-6.1-terra",
    strongOwnerChat: true as const,
    strongOwnerFollowUps: true as const,
    selectiveOwnerWakes: true as const,
  };

  it("upgrades wake-eligible owner event follow-ups (completed+followUp or declined/failed) and complex owner schedules to wakeModel", () => {
    expect(
      chooseTurnModel(
        input({
          version: selectiveWithTerra,
          clientTurnId: "event:completed-plan-1",
          preset: true,
          ownerFollowUp: true,
          ownerWakeEligibleFollowUp: true,
          classification: { route: "DELEGATE_TASK" },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6.1-terra", reason: "owner_followup" });

    expect(
      chooseTurnModel(
        input({
          version: selectiveWithTerra,
          clientTurnId: "event:declined-1",
          preset: true,
          ownerFollowUp: true,
          ownerWakeEligibleFollowUp: true,
          classification: { route: "DELEGATE_TASK" },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6.1-terra", reason: "owner_followup" });

    expect(
      chooseTurnModel(
        input({
          version: selectiveWithTerra,
          clientTurnId: "schedule:sched-1:2026-12-01",
          preset: true,
          ownerSchedule: true,
          classification: {
            route: "DELEGATE_TASK",
            complexity: complexity("COMPLEX", 0.85),
          },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6.1-terra", reason: "owner_schedule" });
  });

  it("keeps non-eligible events (status pings, cancellations, no-followUp completions) and simple or normal owner schedules on default model", () => {
    for (const [label, overrides] of [
      [
        "canceled / no-followUp completed event (ownerWakeEligibleFollowUp: false)",
        {
          clientTurnId: "event:canceled-1",
          preset: true,
          ownerFollowUp: true,
          ownerWakeEligibleFollowUp: false,
          classification: { route: "DELEGATE_TASK" as const },
        },
      ],
      [
        "status-only event without wake-eligible flag",
        {
          clientTurnId: "event:status-ping-1",
          preset: true,
          ownerFollowUp: true,
          classification: { route: "DELEGATE_TASK" as const },
        },
      ],
      [
        "SIMPLE owner schedule",
        {
          clientTurnId: "schedule:weekly-digest:2026-12-01",
          preset: true,
          ownerSchedule: true,
          classification: {
            route: "MANAGE_WORK" as const,
            complexity: complexity("SIMPLE", 0.05),
          },
        },
      ],
      [
        "NORMAL owner schedule",
        {
          clientTurnId: "schedule:weekly-digest:2026-12-02",
          preset: true,
          ownerSchedule: true,
          classification: {
            route: "MANAGE_WORK" as const,
            complexity: complexity("NORMAL", 0.3),
          },
        },
      ],
      [
        "owner schedule without Jev complexity",
        {
          clientTurnId: "schedule:unclassified:2026-12-01",
          preset: true,
          ownerSchedule: true,
          classification: { route: "MANAGE_WORK" as const },
        },
      ],
      [
        "non-owner wake-eligible event fails closed",
        {
          clientTurnId: "event:teammate-1",
          preset: true,
          ownerFollowUp: false,
          ownerWakeEligibleFollowUp: true,
          classification: { route: "DELEGATE_TASK" as const },
        },
      ],
      [
        "system schedule with COMPLEX classification fails closed",
        {
          clientTurnId: "schedule:standup:2026-12-01",
          preset: true,
          ownerSchedule: false,
          classification: {
            route: "MANAGE_WORK" as const,
            complexity: complexity("COMPLEX", 0.9),
          },
        },
      ],
    ] as const) {
      expect(
        chooseTurnModel(
          input({
            version: selectiveWithTerra,
            ...overrides,
          }),
        ),
        label,
      ).toEqual({ model: "openai/gpt-6-luna", reason: "default" });
    }
  });

  it("keeps CHAT turns and watch follow-ups on strongModel and falls back to strongModel when wakeModel is unset", () => {
    expect(
      chooseTurnModel(
        input({
          version: selectiveWithTerra,
          clientTurnId: "chat:owner-1",
          ownerChat: true,
          classification: {
            route: "MANAGE_WORK",
            complexity: complexity("SIMPLE", 0.05),
          },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6.2-sol", reason: "owner_chat" });

    expect(
      chooseTurnModel(
        input({
          version: selectiveWithTerra,
          clientTurnId: "watch:studio-job-1",
          preset: true,
          ownerFollowUp: true,
          classification: { route: "MANAGE_WORK" },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6.2-sol", reason: "owner_followup" });

    const { wakeModel: _omitted, ...selectiveFallback } = selectiveWithTerra;
    expect(
      chooseTurnModel(
        input({
          version: selectiveFallback,
          clientTurnId: "event:completed-plan-2",
          preset: true,
          ownerFollowUp: true,
          ownerWakeEligibleFollowUp: true,
          classification: { route: "DELEGATE_TASK" },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6.2-sol", reason: "owner_followup" });

    expect(
      chooseTurnModel(
        input({
          version: selectiveFallback,
          clientTurnId: "schedule:complex-2:2026-12-01",
          preset: true,
          ownerSchedule: true,
          classification: {
            route: "DELEGATE_TASK",
            complexity: complexity("COMPLEX", 0.75),
          },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6.2-sol", reason: "owner_schedule" });
  });

  it("preserves full backward compatibility when strongOwnerFollowUps is set without selectiveOwnerWakes", () => {
    const legacyFollowUps = {
      model: "openai/gpt-6-luna",
      strongModel: "openai/gpt-6.2-sol",
      strongOwnerFollowUps: true as const,
    };
    expect(
      chooseTurnModel(
        input({
          version: legacyFollowUps,
          clientTurnId: "event:declined-legacy",
          preset: true,
          ownerFollowUp: true,
          ownerWakeEligibleFollowUp: false,
          classification: { route: "DELEGATE_TASK" },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6.2-sol", reason: "owner_followup" });

    expect(
      chooseTurnModel(
        input({
          version: legacyFollowUps,
          clientTurnId: "schedule:simple-legacy:2026-12-01",
          preset: true,
          ownerSchedule: true,
          classification: {
            route: "MANAGE_WORK",
            complexity: complexity("SIMPLE", 0.05),
          },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6.2-sol", reason: "owner_schedule" });

    expect(
      effort({
        version: selectiveWithTerra,
        preset: true,
        ownerSchedule: true,
      }),
    ).toBe("medium");
  });

  it("routes non-review CMO_PRODUCTION_TURN_PREFIX runs to wakeModel under selectiveOwnerWakes without altering review rewrites or frozen versions", () => {
    const cmoSelective = {
      ...selectiveWithTerra,
      profile: "cmo" as const,
      strongPostWriter: true as const,
    };
    const productionId = `${CMO_PRODUCTION_TURN_PREFIX}bot-1:1700000000:1:42`;
    const rewriteId = `${CMO_PRODUCTION_TURN_PREFIX}bot-1:1700000000:review:42`;

    expect(
      chooseTurnModel(
        input({
          version: cmoSelective,
          clientTurnId: productionId,
          preset: true,
          background: true,
          classification: { route: "MANAGE_WORK" },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6.1-terra", reason: "cmo_production" });

    expect(
      chooseTurnModel(
        input({
          version: cmoSelective,
          clientTurnId: rewriteId,
          preset: true,
          background: true,
          classification: { route: "MANAGE_WORK" },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6.2-sol", reason: "post_rewrite" });

    // Without wakeModel or without selectiveOwnerWakes (frozen CMO versions), non-review production stays on version.model.
    const { wakeModel: _omittedWake, ...selectiveNoWake } = cmoSelective;
    expect(
      chooseTurnModel(
        input({
          version: selectiveNoWake,
          clientTurnId: productionId,
          preset: true,
          background: true,
          classification: { route: "MANAGE_WORK" },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6-luna", reason: "default" });

    const { selectiveOwnerWakes: _omittedSelective, ...frozenCmo } =
      cmoSelective;
    expect(
      chooseTurnModel(
        input({
          version: frozenCmo,
          clientTurnId: productionId,
          preset: true,
          background: true,
          classification: { route: "MANAGE_WORK" },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6-luna", reason: "default" });

    // Non-CMO profile with CMO_PRODUCTION_TURN_PREFIX never uses the CMO production route.
    expect(
      chooseTurnModel(
        input({
          version: selectiveWithTerra,
          clientTurnId: productionId,
          preset: true,
          background: true,
          classification: { route: "MANAGE_WORK" },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6-luna", reason: "default" });
  });
});

describe("strongPostWriter opt-in routing", () => {
  const cmoSolWriter = {
    model: "openai/gpt-6-luna",
    strongModel: "openai/gpt-6.2-sol",
    profile: "cmo" as const,
    strongPostWriter: true as const,
  };

  it("identifies single and chunked CMO month-review rewrite turns only", () => {
    expect(
      isCmoMonthReviewRewriteTurn(
        `${CMO_PRODUCTION_TURN_PREFIX}bot-1:1700000000:review:42`,
      ),
    ).toBe(true);
    expect(
      isCmoMonthReviewRewriteTurn(
        `${CMO_PRODUCTION_TURN_PREFIX}bot-1:1700000000:review:42:3`,
      ),
    ).toBe(true);
    expect(
      isCmoMonthReviewRewriteTurn(
        `${CMO_PRODUCTION_TURN_PREFIX}bot-1:1700000000:1:42`,
      ),
    ).toBe(false);
    expect(isCmoMonthReviewRewriteTurn("chat:123")).toBe(false);
  });

  it("routes opted-in CMO month-review rewrites to strongModel at high effort without changing frozen versions", () => {
    const rewriteId = `${CMO_PRODUCTION_TURN_PREFIX}bot-1:1700000000:review:42:2`;
    const productionId = `${CMO_PRODUCTION_TURN_PREFIX}bot-1:1700000000:1:42`;
    const base = {
      preset: true,
      background: true,
      classification: { route: "MANAGE_WORK" as const },
      previous: null,
      now: NOW,
    };

    expect(
      chooseTurnModel({
        ...base,
        version: cmoSolWriter,
        clientTurnId: rewriteId,
      }),
    ).toEqual({ model: "openai/gpt-6.2-sol", reason: "post_rewrite" });

    // Regular production runs stay on version.model (write_month_pieces upgrades internally).
    expect(
      chooseTurnModel({
        ...base,
        version: cmoSolWriter,
        clientTurnId: productionId,
      }),
    ).toEqual({ model: "openai/gpt-6-luna", reason: "default" });

    // Unflagged frozen CMO version keeps rewrites on version.model.
    expect(
      chooseTurnModel({
        ...base,
        version: { ...routed, profile: "cmo" as const },
        clientTurnId: rewriteId,
      }),
    ).toEqual({ model: "openai/gpt-6-luna", reason: "default" });

    // Before routing, this was fixed:
    // Reasoning effort explicitly sets medium on opted-in strongModel rewrites.
    for (const clientTurnId of [rewriteId, rewriteId.slice(0, -2)]) {
      expect(effort({ ...base, version: cmoSolWriter, clientTurnId })).toBe(
        "high",
      );
    }
    expect(
      effort({
        ...base,
        version: cmoSolWriter,
        clientTurnId: productionId,
        recovery: true,
      }),
    ).toBe("high");
    expect(
      effort({ ...base, version: cmoSolWriter, clientTurnId: productionId }),
    ).toBe("low");
  });
});

describe("CMO Brand Brain onboarding and refresh model routing", () => {
  const cmoWithSol = {
    model: "openai/gpt-6-luna",
    strongModel: "openai/gpt-6.2-sol",
    profile: "cmo" as const,
  };

  it("identifies onboarding and cmo-brand-refresh turns cleanly", () => {
    expect(isCmoBrandBrainTurn("cmo:onboarding:bot-1")).toBe(true);
    expect(isCmoBrandBrainTurn("cmo:onboarding:bot-1:1795224917566")).toBe(
      true,
    );
    expect(
      isCmoBrandBrainTurn(
        "schedule:01960001-0001-7001-8001-000000000001:2026-12-15",
        "cmo-brand-refresh",
      ),
    ).toBe(true);
    expect(isCmoBrandBrainTurn("schedule:cmo-brand-refresh:2026-12-15")).toBe(
      true,
    );
    expect(
      isCmoBrandBrainTurn(
        "schedule:01960001-0001-7001-8001-000000000001:2026-12-15",
        "cmo-daily-run",
      ),
    ).toBe(false);
    expect(isCmoBrandBrainTurn("chat:1")).toBe(false);
  });

  it("routes cmo:onboarding:* and cmo-brand-refresh turns to openai/gpt-6.2-sol", () => {
    expect(
      chooseTurnModel(
        input({
          version: cmoWithSol,
          clientTurnId: "cmo:onboarding:bot-1",
          preset: true,
          classification: { route: "MANAGE_WORK" },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6.2-sol", reason: "brand_brain" });

    expect(
      chooseTurnModel(
        input({
          version: cmoWithSol,
          clientTurnId: "cmo:onboarding:bot-1:1795224917566",
          preset: true,
          classification: { route: "MANAGE_WORK" },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6.2-sol", reason: "brand_brain" });

    expect(
      chooseTurnModel(
        input({
          version: cmoWithSol,
          clientTurnId:
            "schedule:01960001-0001-7001-8001-000000000001:2026-12-15",
          preset: true,
          presetSystemKey: "cmo-brand-refresh",
          classification: { route: "MANAGE_WORK" },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6.2-sol", reason: "brand_brain" });

    expect(
      chooseTurnModel(
        input({
          version: cmoWithSol,
          clientTurnId: "schedule:cmo-brand-refresh:2026-12-15",
          preset: true,
          classification: { route: "MANAGE_WORK" },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6.2-sol", reason: "brand_brain" });

    // Other CMO system schedules stay on version.model.
    expect(
      chooseTurnModel(
        input({
          version: cmoWithSol,
          clientTurnId:
            "schedule:01960001-0001-7001-8001-000000000001:2026-12-15",
          preset: true,
          presetSystemKey: "cmo-daily-run",
          classification: { route: "MANAGE_WORK" },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6-luna", reason: "default" });

    // Versions without strongModel keep onboarding and refresh on version.model.
    expect(
      chooseTurnModel(
        input({
          version: { model: "openai/gpt-6-luna", profile: "cmo" as const },
          clientTurnId: "cmo:onboarding:bot-1",
          preset: true,
          classification: { route: "MANAGE_WORK" },
        }),
      ),
    ).toEqual({ model: "openai/gpt-6-luna", reason: "default" });
  });
});

function effort(overrides: Partial<TurnModelInput>) {
  const turn = input(overrides);
  return chooseTurnReasoningEffort(turn, chooseTurnModel(turn).reason);
}

describe("turn reasoning effort", () => {
  it.each([
    ["cmo:production:bot:123:1:42", "low"],
    ["cmo:production:bot:123:review:42", "high"],
    ["cmo:production:bot:123:review:42:2", "high"],
  ])("routes %s without a strong writer to %s", (clientTurnId, expected) => {
    expect(
      effort({
        version: { profile: "cmo", model: routed.model },
        clientTurnId,
        preset: true,
        background: true,
        classification: { route: "MANAGE_WORK" },
      }),
    ).toBe(expected);
  });
  it("keeps notifications low while preserving watch and recovery effort", () => {
    const notification = {
      eventNotification: true,
      preset: true,
      clientTurnId: "event:1",
    };
    expect(effort(notification)).toBe("low");
    expect(effort({ ...notification, clientTurnId: "watch:1" })).toBe("medium");
    expect(effort({ ...notification, recovery: true })).toBe("high");
  });
  const simple = {
    route: "DIRECT_RESPONSE" as const,
    complexity: complexity("SIMPLE", 0.02),
  };
  const linked = {
    refersToEarlier: 0.9,
    statesPreference: 0,
    aboutMail: 0,
    aboutTasks: 0,
  };
  it("reserves low for standalone reads and keeps simple edits and ordinary follow-ups at medium", () => {
    expect(effort({ classification: simple })).toBe("low");
    expect(
      effort({ classification: { ...simple, route: "MANAGE_WORK" } }),
    ).toBe("medium");
    expect(effort({ classification: { ...simple, signals: linked } })).toBe(
      "medium",
    );
    expect(effort({ classification: { route: "MANAGE_WORK" } })).toBe("medium");
    expect(effort({ ownerFollowUp: true, preset: true })).toBe("medium");
    expect(effort({ preset: true, clientTurnId: "schedule:daily:1" })).toBe(
      "medium",
    );
  });
  it("keeps complex or creative work high even without a stronger model", () => {
    const version = { model: routed.model };
    for (const route of ["HIRE_AGENT", "MIXED"] as const)
      expect(effort({ version, classification: { route } })).toBe("high");
    expect(
      effort({
        version,
        classification: { ...simple, complexity: complexity("COMPLEX", 0.42) },
      }),
    ).toBe("high");
    expect(
      effort({
        version,
        classification: { ...simple, complexity: complexity("NORMAL", 0.5) },
      }),
    ).toBe("high");
    expect(
      effort({
        version,
        classification: simple,
        creativeOrMultiStepProbability: 0.5,
      }),
    ).toBe("high");
    expect(
      effort({ classification: simple, creativeOrMultiStepProbability: 0.49 }),
    ).toBe("low");
  });
  it("elevates synthesis, orchestration and recovery without raising the strategy dispatcher", () => {
    for (const clientTurnId of [
      "cmo:onboarding:bot:1",
      "cmo:strategy:bot:1",
      "schedule:cmo-brand-refresh:1",
      "background:1",
    ])
      expect(effort({ clientTurnId, preset: true, background: true })).toBe(
        "high",
      );
    expect(
      effort({ clientTurnId: "cmo:strategy:bot:step:1", preset: true }),
    ).toBe("low");
    expect(effort({ recovery: true, classification: simple })).toBe("high");
    const previous = {
      modelReason: "default",
      createdAt: NOW,
      status: "FAILED" as const,
    };
    expect(
      effort({ previous, classification: { ...simple, signals: linked } }),
    ).toBe("high");
    expect(effort({ previous, classification: simple })).toBe("low");
    expect(
      effort({
        previous: { ...previous, status: "COMPLETED", modelReason: "complex" },
        classification: {
          route: "DIRECT_RESPONSE",
          complexity: complexity("NORMAL", 0.1),
          signals: linked,
        },
      }),
    ).toBe("high");
  });
});
