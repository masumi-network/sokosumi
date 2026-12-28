import { describe, expect, it } from "vitest";
import { SOKO_BOT_CAPABILITIES } from "../policy.js";
import {
  applyVersionCapabilities,
  BUILD_ON_RESULT_RULE,
  composeSystemPrompt,
  composeTurnPreamble,
  DECLINE_OPTIONS_RULE,
  DECLINE_OPTIONS_V2_RULE,
  getSokoBotVersion,
  LEAN_CLOSEOUT_AND_GROUNDING_RULE,
  OWNER_CLOSEOUT_HYGIENE_RULE,
  SOKO_BOT_PRODUCT_VERSIONS,
  SOKO_BOT_VERSIONS,
  type SokoBotVersion,
} from "../versions/index.js";
import { versionIntegrityProblems } from "./support/integrity.js";

const ALL_REGISTERED_VERSIONS: readonly SokoBotVersion[] = [
  ...SOKO_BOT_VERSIONS,
  ...SOKO_BOT_PRODUCT_VERSIONS,
];

describe("Wave 2 opt-in flags (strongOwnerFollowUps, declineOptions, buildOnResult)", () => {
  it("keeps handoff flags disabled on all frozen versions (v1..v40, cmo-v1..cmo-v29) and enabled only on opt-in candidates", () => {
    const selectiveWakes = new Set([
      "v41",
      "cmo-v30",
      "cmo-v31",
      "cmo-v32",
      "cmo-v33",
      "cmo-v34",
      "cmo-v35",
      "cmo-v36",
      "cmo-v37",
      "cmo-v38",
      "cmo-v39",
      "cmo-v40",
      "cmo-v41",
      "cmo-v42",
      "cmo-v43",
      "cmo-v44",
      "cmo-v45",
      "cmo-v46",
    ]);
    const v41Only = new Set(["v41"]);
    const v42Only = new Set(["v42", "v43", "v44", "v45", "v46"]);
    const buildOnResultSet = new Set([
      "v41",
      "v42",
      "v43",
      "v44",
      "v45",
      "v46",
    ]);
    for (const version of ALL_REGISTERED_VERSIONS) {
      expect(
        version.strongOwnerFollowUps,
        `${version.id} strongOwnerFollowUps`,
      ).toBe(selectiveWakes.has(version.id) ? true : undefined);
      expect(version.declineOptions, `${version.id} declineOptions`).toBe(
        v41Only.has(version.id) ? true : undefined,
      );
      expect(version.declineOptionsV2, `${version.id} declineOptionsV2`).toBe(
        v42Only.has(version.id) ? true : undefined,
      );
      expect(version.buildOnResult, `${version.id} buildOnResult`).toBe(
        buildOnResultSet.has(version.id) ? true : undefined,
      );
      expect(version.wakeModel, `${version.id} wakeModel`).toBe(
        selectiveWakes.has(version.id) ? "openai/gpt-6.1-terra" : undefined,
      );
      expect(
        version.selectiveOwnerWakes,
        `${version.id} selectiveOwnerWakes`,
      ).toBe(selectiveWakes.has(version.id) ? true : undefined);
      expect(
        version.ownerCloseoutHygiene,
        `${version.id} ownerCloseoutHygiene`,
      ).toBe(v41Only.has(version.id) ? true : undefined);
      expect(
        version.leanCloseoutAndGrounding,
        `${version.id} leanCloseoutAndGrounding`,
      ).toBe(v42Only.has(version.id) ? true : undefined);

      const prompt = composeSystemPrompt(version);
      if (v41Only.has(version.id)) {
        expect(prompt, version.id).toContain(DECLINE_OPTIONS_RULE);
        expect(prompt, version.id).toContain(OWNER_CLOSEOUT_HYGIENE_RULE);
      } else {
        expect(prompt, version.id).not.toContain(DECLINE_OPTIONS_RULE);
        expect(prompt, version.id).not.toContain(OWNER_CLOSEOUT_HYGIENE_RULE);
      }
      if (v42Only.has(version.id)) {
        expect(prompt, version.id).toContain(DECLINE_OPTIONS_V2_RULE);
        expect(prompt, version.id).toContain(LEAN_CLOSEOUT_AND_GROUNDING_RULE);
      } else {
        expect(prompt, version.id).not.toContain(DECLINE_OPTIONS_V2_RULE);
        expect(prompt, version.id).not.toContain(
          LEAN_CLOSEOUT_AND_GROUNDING_RULE,
        );
      }
      if (buildOnResultSet.has(version.id)) {
        expect(prompt, version.id).toContain(BUILD_ON_RESULT_RULE);
      } else {
        expect(prompt, version.id).not.toContain(BUILD_ON_RESULT_RULE);
      }
    }
  });

  it("keeps DECLINE_OPTIONS_RULE, BUILD_ON_RESULT_RULE, and OWNER_CLOSEOUT_HYGIENE_RULE sparkle-free and em-dash-free", () => {
    for (const rule of [
      DECLINE_OPTIONS_RULE,
      BUILD_ON_RESULT_RULE,
      OWNER_CLOSEOUT_HYGIENE_RULE,
    ]) {
      expect(rule).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    }
    expect(DECLINE_OPTIONS_RULE).toContain("find_coworkers");
    expect(DECLINE_OPTIONS_RULE).toContain("create_schedule");
    expect(DECLINE_OPTIONS_RULE).toContain("runAt");
    expect(DECLINE_OPTIONS_RULE).toContain("unrelated Coworker");
    expect(BUILD_ON_RESULT_RULE).toContain("caveat");
    expect(BUILD_ON_RESULT_RULE).toContain("followUp");
    expect(OWNER_CLOSEOUT_HYGIENE_RULE).toContain("description");
    expect(OWNER_CLOSEOUT_HYGIENE_RULE).toContain("nextRunAt");
    expect(OWNER_CLOSEOUT_HYGIENE_RULE).toContain("followUp");
    expect(OWNER_CLOSEOUT_HYGIENE_RULE).toContain("bullet");
    expect(OWNER_CLOSEOUT_HYGIENE_RULE).toContain("approval");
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

  it("appends OWNER_CLOSEOUT_HYGIENE_RULE only when opted in and keeps v40 and cmo-v29 byte-identical and cache-invariant", () => {
    for (const versionId of ["v40", "cmo-v29"] as const) {
      const base = getSokoBotVersion(versionId);
      const optedIn: SokoBotVersion = {
        ...base,
        ownerCloseoutHygiene: true,
      };
      const turnA = {
        clientTurnId: null,
        occasions: ["chat", "MANAGE_WORK"],
      };
      const turnB = {
        clientTurnId: "schedule:daily:1",
        occasions: ["schedule", "DELEGATE_TASK"],
      };
      const basePromptA = composeSystemPrompt(
        base,
        { name: "Ada", ownerName: "Sam" },
        turnA,
      );
      const basePromptB = composeSystemPrompt(
        base,
        { name: "Nova", ownerName: null, shared: true },
        turnB,
      );
      const optedPromptA = composeSystemPrompt(
        optedIn,
        { name: "Ada", ownerName: "Sam" },
        turnA,
      );
      const optedPromptB = composeSystemPrompt(
        optedIn,
        { name: "Nova", ownerName: null, shared: true },
        turnB,
      );

      expect(basePromptA, versionId).not.toContain(OWNER_CLOSEOUT_HYGIENE_RULE);
      expect(basePromptA, versionId).toBe(basePromptB);
      expect(optedPromptA, versionId).toContain(OWNER_CLOSEOUT_HYGIENE_RULE);
      expect(optedPromptA, versionId).toBe(optedPromptB);
      expect(
        optedPromptA.replace(`\n\n${OWNER_CLOSEOUT_HYGIENE_RULE}`, ""),
        versionId,
      ).toBe(basePromptA);
      expect(
        composeTurnPreamble(optedIn, { name: "Ada", ownerName: "Sam" }, turnA),
        versionId,
      ).toBe(
        composeTurnPreamble(base, { name: "Ada", ownerName: "Sam" }, turnA),
      );
    }
  });

  it("validates wakeModel, selectiveOwnerWakes, and ownerCloseoutHygiene in versionIntegrityProblems", () => {
    const v40 = getSokoBotVersion("v40");
    const v40Tools = applyVersionCapabilities(v40, SOKO_BOT_CAPABILITIES);
    expect(
      versionIntegrityProblems(
        {
          ...v40,
          strongOwnerFollowUps: true,
          selectiveOwnerWakes: true,
          wakeModel: "openai/gpt-6.1-terra",
          ownerCloseoutHygiene: true,
        },
        v40Tools,
      ),
    ).toEqual([]);

    const {
      strongModel: _omittedModel,
      strongOwnerChat: _omittedChat,
      ...withoutStrongModel
    } = v40;
    expect(
      versionIntegrityProblems(
        {
          ...withoutStrongModel,
          strongOwnerFollowUps: true,
          selectiveOwnerWakes: true,
          wakeModel: "openai/gpt-6.1-terra",
        },
        v40Tools,
      ),
    ).toEqual([]);

    expect(
      versionIntegrityProblems({ ...v40, selectiveOwnerWakes: true }, v40Tools),
    ).toContain("selectiveOwnerWakes requires strongOwnerFollowUps");

    for (const badWakeModel of [
      "",
      "   ",
      "gpt-6.1-terra",
      "openai/",
      "/gpt-6.1-terra",
      " openai/gpt-6.1-terra",
    ]) {
      expect(
        versionIntegrityProblems(
          {
            ...v40,
            strongOwnerFollowUps: true,
            wakeModel: badWakeModel,
          },
          v40Tools,
        ),
        JSON.stringify(badWakeModel),
      ).toContain("wakeModel must be a non-empty provider/model id");
    }
  });
});
