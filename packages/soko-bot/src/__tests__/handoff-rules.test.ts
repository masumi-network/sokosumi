import { describe, expect, it } from "vitest";
import { SOKO_BOT_CAPABILITIES } from "../policy.js";
import {
  applyVersionCapabilities,
  BUILD_ON_RESULT_RULE,
  composeSystemPrompt,
  composeTurnPreamble,
  DECLINE_OPTIONS_RULE,
  getSokoBotVersion,
  SOKO_BOT_PRODUCT_VERSIONS,
  SOKO_BOT_VERSIONS,
  type SokoBotVersion,
} from "../versions/index.js";
import { versionIntegrityProblems } from "../versions/integrity.js";

const ALL_REGISTERED_VERSIONS: readonly SokoBotVersion[] = [
  ...SOKO_BOT_VERSIONS,
  ...SOKO_BOT_PRODUCT_VERSIONS,
];

describe("Wave 2 opt-in flags (strongOwnerFollowUps, declineOptions, buildOnResult)", () => {
  it("keeps all three flags disabled and prompt rules absent on every registered version", () => {
    for (const version of ALL_REGISTERED_VERSIONS) {
      expect(
        version.strongOwnerFollowUps,
        `${version.id} strongOwnerFollowUps`,
      ).toBeUndefined();
      expect(
        version.declineOptions,
        `${version.id} declineOptions`,
      ).toBeUndefined();
      expect(
        version.buildOnResult,
        `${version.id} buildOnResult`,
      ).toBeUndefined();

      const prompt = composeSystemPrompt(version);
      expect(prompt, version.id).not.toContain(DECLINE_OPTIONS_RULE);
      expect(prompt, version.id).not.toContain(BUILD_ON_RESULT_RULE);
    }
  });

  it("keeps DECLINE_OPTIONS_RULE and BUILD_ON_RESULT_RULE sparkle-free and em-dash-free", () => {
    for (const rule of [DECLINE_OPTIONS_RULE, BUILD_ON_RESULT_RULE]) {
      expect(rule).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    }
    expect(DECLINE_OPTIONS_RULE).toContain("find_coworkers");
    expect(DECLINE_OPTIONS_RULE).toContain("create_schedule");
    expect(DECLINE_OPTIONS_RULE).toContain("runAt");
    expect(DECLINE_OPTIONS_RULE).toContain("unrelated Coworker");
    expect(BUILD_ON_RESULT_RULE).toContain("caveat");
    expect(BUILD_ON_RESULT_RULE).toContain("followUp");
  });

  it("appends DECLINE_OPTIONS_RULE and BUILD_ON_RESULT_RULE only when opted in and keeps v40 prompts byte-stable", () => {
    const base = getSokoBotVersion("v40");
    const withDecline: SokoBotVersion = { ...base, declineOptions: true };
    const withBuild: SokoBotVersion = { ...base, buildOnResult: true };
    const withAll: SokoBotVersion = {
      ...base,
      strongOwnerFollowUps: true,
      declineOptions: true,
      buildOnResult: true,
    };

    const chatTurn = {
      clientTurnId: null,
      occasions: ["chat", "DELEGATE_TASK"],
    };
    const wakeTurn = {
      clientTurnId: "event:task",
      occasions: ["event", "DELEGATE_TASK"],
    };

    for (const turn of [chatTurn, wakeTurn]) {
      const basePrompt = composeSystemPrompt(
        base,
        { name: "Ada", ownerName: "Sam" },
        turn,
      );
      const declinePrompt = composeSystemPrompt(
        withDecline,
        { name: "Nova", ownerName: null, shared: true },
        turn,
      );
      const buildPrompt = composeSystemPrompt(
        withBuild,
        { name: "Nova", ownerName: null, shared: true },
        turn,
      );
      const allPrompt = composeSystemPrompt(
        withAll,
        { name: "Ada", ownerName: "Sam" },
        turn,
      );

      expect(declinePrompt).toContain(DECLINE_OPTIONS_RULE);
      expect(declinePrompt).not.toContain(BUILD_ON_RESULT_RULE);
      expect(declinePrompt.replace(`\n\n${DECLINE_OPTIONS_RULE}`, "")).toBe(
        basePrompt,
      );

      expect(buildPrompt).toContain(BUILD_ON_RESULT_RULE);
      expect(buildPrompt).not.toContain(DECLINE_OPTIONS_RULE);
      expect(buildPrompt.replace(`\n\n${BUILD_ON_RESULT_RULE}`, "")).toBe(
        basePrompt,
      );

      expect(allPrompt).toContain(DECLINE_OPTIONS_RULE);
      expect(allPrompt).toContain(BUILD_ON_RESULT_RULE);
      expect(
        allPrompt
          .replace(`\n\n${DECLINE_OPTIONS_RULE}`, "")
          .replace(`\n\n${BUILD_ON_RESULT_RULE}`, ""),
      ).toBe(basePrompt);

      expect(
        composeTurnPreamble(withAll, { name: "Ada", ownerName: "Sam" }, turn),
      ).toBe(
        composeTurnPreamble(base, { name: "Ada", ownerName: "Sam" }, turn),
      );
    }

    const promptA = composeSystemPrompt(
      withAll,
      { name: "Ada", ownerName: "Sam" },
      chatTurn,
    );
    const promptB = composeSystemPrompt(
      withAll,
      { name: "Nova", ownerName: null, shared: true },
      wakeTurn,
    );
    expect(promptA).toBe(promptB);
  });

  it("enforces strongModel for strongOwnerFollowUps and offered tools for declineOptions in versionIntegrityProblems", () => {
    const v40 = getSokoBotVersion("v40");
    const v40Tools = applyVersionCapabilities(v40, SOKO_BOT_CAPABILITIES);
    expect(
      versionIntegrityProblems(
        {
          ...v40,
          strongOwnerFollowUps: true,
          declineOptions: true,
          buildOnResult: true,
        },
        v40Tools,
      ),
    ).toEqual([]);

    const { strongModel: _omitted, ...withoutStrongModel } = v40;
    expect(
      versionIntegrityProblems(
        { ...withoutStrongModel, strongOwnerFollowUps: true },
        v40Tools,
      ),
    ).toContain("strongOwnerFollowUps requires strongModel");

    const narrowTools = v40Tools.filter(
      (tool) => tool !== "find_coworkers" && tool !== "create_schedule",
    );
    expect(
      versionIntegrityProblems({ ...v40, declineOptions: true }, narrowTools),
    ).toEqual(
      expect.arrayContaining([
        "every turn: declineOptions names find_coworkers, not offered",
        "every turn: declineOptions names create_schedule, not offered",
      ]),
    );
  });
});
