import { describe, expect, it } from "vitest";
import { CMO_CHAT_GUIDANCE } from "../cmo-texts.js";
import { SOKO_BOT_CAPABILITIES } from "../policy.js";
import { SOKO_BOT_TOOL_DESCRIPTIONS } from "../tool-contracts.js";
import { CMO_APPLY_CHANGES } from "../versions/cmo-apply-changes-skill.js";
import {
  applyVersionCapabilities,
  composeSystemPrompt,
  getSokoBotVersion,
  SOKO_BOT_PRODUCT_VERSIONS,
  SOKO_BOT_VERSIONS,
  sokoBotToolDescription,
} from "../versions/index.js";
import {
  type TurnToolProfile,
  versionIntegrityProblems,
} from "./support/integrity.js";

const VERSIONS = [...SOKO_BOT_VERSIONS, ...SOKO_BOT_PRODUCT_VERSIONS];

function everyTurn(version: (typeof VERSIONS)[number]) {
  return applyVersionCapabilities(version, SOKO_BOT_CAPABILITIES);
}

describe("version integrity", () => {
  it.each(VERSIONS.map((version) => [version.id, version] as const))(
    "%s is whole: every skill exists, is indexed and has the tools it needs",
    (_id, version) => {
      expect(versionIntegrityProblems(version, everyTurn(version))).toEqual([]);
    },
  );

  it("names a skill a version's text points to but cannot read", () => {
    const v36 = getSokoBotVersion("v36");
    const pointing = {
      ...v36,
      systemPrompt: `${v36.systemPrompt}\nFor a launch, read_skill cmo-launch-video first.`,
    };
    expect(versionIntegrityProblems(pointing, everyTurn(v36))).toContain(
      "system prompt names skill cmo-launch-video, not in this version",
    );
  });

  it("names the skill and the missing tool when a version drops one", () => {
    const v24 = getSokoBotVersion("cmo-v24");
    const tools = everyTurn(v24).filter((tool) => tool !== "read_file");
    expect(versionIntegrityProblems(v24, tools)).toContain(
      "every turn: cmo-site-pages requires read_file, not offered",
    );
  });

  it("checks a narrowed tool set against the skills its turns carry", () => {
    const v24 = getSokoBotVersion("cmo-v24");
    const narrow: TurnToolProfile = {
      id: "production",
      appliesTo: (version) => version.id === "cmo-v24",
      occasion: "production",
      tools: ["write_month_pieces", "report_update"],
    };
    const problems = versionIntegrityProblems(v24, everyTurn(v24), [narrow]);
    expect(problems).toContain(
      "production: cmo-production-picked requires update_social_post, not offered",
    );
    expect(
      problems.some((problem) => problem.includes("cmo-strategy-v22")),
    ).toBe(false);
  });

  it("checks a version that carries every skill up front too", () => {
    const v23 = getSokoBotVersion("cmo-v23");
    const tools = everyTurn(v23).filter((tool) => tool !== "read_file");
    expect(versionIntegrityProblems(v23, tools)).toContain(
      "every turn: cmo-site-pages requires read_file, not offered",
    );
  });

  it("needs read_skill wherever an on-demand version's turns run", () => {
    const v24 = getSokoBotVersion("cmo-v24");
    const withoutRead: TurnToolProfile = {
      id: "production",
      appliesTo: (version) => version.id === "cmo-v24",
      occasion: "production",
      tools: everyTurn(v24).filter((tool) => tool !== "read_skill"),
    };
    expect(
      versionIntegrityProblems(v24, everyTurn(v24), [withoutRead]),
    ).toContain("production: read_skill not offered, the index cannot be read");
  });

  it("finds a skill without its index line and a skill listed twice", () => {
    const v24 = getSokoBotVersion("cmo-v24");
    const broken = {
      ...v24,
      skills: [...v24.skills, "cmo-site-pages", "not-a-skill"],
    };
    const problems = versionIntegrityProblems(broken, everyTurn(broken));
    expect(problems).toContain("cmo-site-pages is listed twice");
    expect(problems).toContain("not-a-skill is not a skill");
    expect(problems).toContain("not-a-skill has no index line");
  });

  it.each(
    VERSIONS.filter((version) => version.skillsOnDemand).map(
      (version) => [version.id, version] as const,
    ),
  )(
    "%s keeps its system prompt the same for every bot and turn",
    (_id, version) => {
      const a = composeSystemPrompt(version, { name: "Nova" } as never, {
        clientTurnId: null,
        occasions: ["strategy"],
      });
      const b = composeSystemPrompt(
        version,
        { name: "Ada", shared: true } as never,
        {
          clientTurnId: "cmo:production:x",
          occasions: ["chat", "MANAGE_WORK"],
        },
      );
      expect(a).toBe(b);
    },
  );

  it("keeps strongOwnerChat off on every frozen version and enforces strongModel on both Soko Bot and CMO when opted in", () => {
    expect(
      VERSIONS.filter((version) => version.strongOwnerChat === true).map(
        (version) => version.id,
      ),
    ).toEqual([
      "v40",
      "v41",
      "v42",
      "v43",
      "v44",
      "v45",
      "v46",
      "cmo-v29",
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

    const v33 = getSokoBotVersion("v33");
    expect(
      versionIntegrityProblems(
        { ...v33, strongOwnerChat: true },
        everyTurn(v33),
      ),
    ).toContain("strongOwnerChat requires strongModel");

    const v36 = getSokoBotVersion("v36");
    expect(
      versionIntegrityProblems(
        { ...v36, strongOwnerChat: true },
        everyTurn(v36),
      ),
    ).toEqual([]);

    const cmoV9 = getSokoBotVersion("cmo-v9");
    expect(
      versionIntegrityProblems(
        { ...cmoV9, strongOwnerChat: true },
        everyTurn(cmoV9),
      ),
    ).toContain("strongOwnerChat requires strongModel");

    const cmoV25 = getSokoBotVersion("cmo-v25");
    expect(
      versionIntegrityProblems(
        { ...cmoV25, strongOwnerChat: true },
        everyTurn(cmoV25),
      ),
    ).toEqual([]);
  });

  it("keeps strongPostWriter off on every frozen registered version and enforces CMO + strongModel when opted in", () => {
    expect(
      VERSIONS.filter((version) => version.strongPostWriter === true).map(
        (version) => version.id,
      ),
    ).toEqual([
      "cmo-v29",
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

    const v36 = getSokoBotVersion("v36");
    expect(
      versionIntegrityProblems(
        { ...v36, strongPostWriter: true },
        everyTurn(v36),
      ),
    ).toContain("strongPostWriter is only supported on CMO versions");

    const cmoV9 = getSokoBotVersion("cmo-v9");
    expect(
      versionIntegrityProblems(
        { ...cmoV9, strongPostWriter: true },
        everyTurn(cmoV9),
      ),
    ).toContain("strongPostWriter requires strongModel");

    const cmoV25 = getSokoBotVersion("cmo-v25");
    expect(
      versionIntegrityProblems(
        { ...cmoV25, strongPostWriter: true },
        everyTurn(cmoV25),
      ),
    ).toEqual([]);
  });

  it("reserves singlePassSocialPosts for cmo-v37 through cmo-v40 and requires a CMO strong model", () => {
    expect(
      VERSIONS.filter((version) => version.singlePassSocialPosts === true).map(
        (version) => version.id,
      ),
    ).toEqual([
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

    const personal = getSokoBotVersion("v36");
    expect(
      versionIntegrityProblems(
        { ...personal, singlePassSocialPosts: true },
        everyTurn(personal),
      ),
    ).toContain("singlePassSocialPosts is only supported on CMO versions");

    const cmo = getSokoBotVersion("cmo-v9");
    expect(
      versionIntegrityProblems(
        { ...cmo, singlePassSocialPosts: true },
        everyTurn(cmo),
      ),
    ).toContain("singlePassSocialPosts requires strongModel");
  });

  it("keeps postWriterModel off on frozen versions before cmo-v32 and enforces CMO + provider/model format", () => {
    expect(
      VERSIONS.filter((version) => version.postWriterModel !== undefined).map(
        (version) => [version.id, version.postWriterModel],
      ),
    ).toEqual([
      ["cmo-v32", "deepseek/deepseek-v4.1-flash"],
      ["cmo-v33", "deepseek/deepseek-v4.1-flash"],
      ["cmo-v34", "deepseek/deepseek-v4.1-flash"],
      ["cmo-v35", "deepseek/deepseek-v4.1-flash"],
      ["cmo-v36", "deepseek/deepseek-v4.1-flash"],
      ["cmo-v37", "deepseek/deepseek-v4.1-flash"],
      ["cmo-v38", "deepseek/deepseek-v4.1-flash"],
      ["cmo-v39", "deepseek/deepseek-v4.1-flash"],
      ["cmo-v40", "deepseek/deepseek-v4.1-flash"],
      ["cmo-v41", "deepseek/deepseek-v4.1-flash"],
      ["cmo-v42", "deepseek/deepseek-v4.1-flash"],
      ["cmo-v43", "deepseek/deepseek-v4.1-flash"],
      ["cmo-v44", "deepseek/deepseek-v4.1-flash"],
      ["cmo-v45", "openai/gpt-6.2-sol"],
      ["cmo-v46", "deepseek/deepseek-v4.1-flash"],
    ]);

    const v36 = getSokoBotVersion("v36");
    expect(
      versionIntegrityProblems(
        { ...v36, postWriterModel: "deepseek/deepseek-v4.1-flash" },
        everyTurn(v36),
      ),
    ).toContain("postWriterModel is only supported on CMO versions");

    const cmoV25 = getSokoBotVersion("cmo-v25");
    expect(
      versionIntegrityProblems(
        { ...cmoV25, postWriterModel: "invalid-model-id" },
        everyTurn(cmoV25),
      ),
    ).toContain("postWriterModel must be a non-empty provider/model id");

    expect(
      versionIntegrityProblems(
        { ...cmoV25, postWriterModel: "deepseek/deepseek-v4.1-flash" },
        everyTurn(cmoV25),
      ),
    ).toEqual([]);
  });

  describe("cmoChatGuidance opt-in flag", () => {
    it("is enabled only on cmo-v29 and cmo-v30 and stays disabled on every frozen version", () => {
      expect(
        VERSIONS.filter((version) => version.cmoChatGuidance === true).map(
          (version) => version.id,
        ),
      ).toEqual([
        "cmo-v29",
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
    });

    it("appends general review and unconnected-channel guidance only on opted-in CMO versions", () => {
      for (const id of ["cmo-v24", "cmo-v25"] as const) {
        const base = getSokoBotVersion(id);
        const flagged = { ...base, cmoChatGuidance: true as const };

        expect(composeSystemPrompt(base)).not.toContain(CMO_CHAT_GUIDANCE);
        const prompt = composeSystemPrompt(flagged);
        expect(prompt).toContain(CMO_CHAT_GUIDANCE);
        expect(prompt).toContain("list_social_post_statistics");
        expect(prompt).toContain("list_project_social_accounts");
        expect(prompt).toContain("preview drafts for it anyway");
        expect(versionIntegrityProblems(flagged, everyTurn(flagged))).toEqual(
          [],
        );
      }

      // Cache invariance: stays identical across personas and turns on skillsOnDemand.
      const flaggedOnDemand = {
        ...getSokoBotVersion("cmo-v24"),
        cmoChatGuidance: true as const,
      };
      expect(
        composeSystemPrompt(flaggedOnDemand, { name: "Cuso" } as never, {
          clientTurnId: null,
          occasions: ["chat"],
        }),
      ).toBe(
        composeSystemPrompt(
          flaggedOnDemand,
          { name: "Ada", shared: true } as never,
          {
            clientTurnId: "cmo:production:x",
            occasions: ["strategy"],
          },
        ),
      );
    });

    it("scopes confirmation to review-only and exploratory-only edits without contradicting mixed or preview requests", () => {
      // Review-only: hold Cuso's own proposed review changes for confirmation,
      // never via a blanket "change nothing yet" that blocks explicit edits.
      expect(CMO_CHAT_GUIDANCE).toContain(
        "Do not apply your own proposed review changes until the owner confirms",
      );
      expect(CMO_CHAT_GUIDANCE).toContain(
        "end with a short question asking whether to apply them",
      );
      expect(CMO_CHAT_GUIDANCE).not.toMatch(/\bchange nothing yet\b/i);

      // Exploratory-only: hold strategy edits only for the undecided channel,
      // never via a blanket ban on editing the strategy in that turn.
      expect(CMO_CHAT_GUIDANCE).toContain(
        "Do not edit the strategy for that undecided channel until the owner answers",
      );
      expect(CMO_CHAT_GUIDANCE).not.toMatch(
        /\bwithout editing the strategy until they answer\b/i,
      );

      // Connected-channel fallback: never offer focusing on connected channels
      // unconditionally when no channel is connected.
      expect(CMO_CHAT_GUIDANCE).toContain(
        "only offer focusing on connected channels instead when at least one channel is actually connected",
      );
      expect(CMO_CHAT_GUIDANCE).toContain(
        "never suggest focusing on connected channels when none are connected",
      );
      expect(CMO_CHAT_GUIDANCE).not.toContain(
        "or focus on connected channels instead",
      );

      // Final chat reply completeness & standalone post discovery:
      // override bare card-pointer replies and require list_social_posts
      // alongside read_calendar when rescheduling, updating, or removing posts.
      expect(CMO_CHAT_GUIDANCE).toContain(
        'never send a bare pointer reply such as "Done, it is in the card below."',
      );
      expect(CMO_CHAT_GUIDANCE).toContain(
        "(a) the exact changes applied (including old vs new values, dates, times, or channels)",
      );
      expect(CMO_CHAT_GUIDANCE).toContain(
        "(b) which posts or drafts changed versus remained untouched",
      );
      expect(CMO_CHAT_GUIDANCE).toContain(
        "(c) anything still in draft, unlaunched, or waiting for the owner's action",
      );
      expect(CMO_CHAT_GUIDANCE).toContain(
        "check list_social_posts in addition to read_calendar",
      );
      expect(CMO_CHAT_GUIDANCE).toContain("standalone or outside-plan drafts");

      // cmo-apply-changes skill carries the same reply-summary and
      // standalone-post discovery rules on apply-enabled versions, and
      // composed prompts replace cmo-v7's card-only rule so there is one rule.
      const applyPrompt = composeSystemPrompt(
        getSokoBotVersion("cmo-v28-apply"),
      );
      expect(applyPrompt).toContain(
        'never send a bare pointer reply such as "Done, it is in the card below."',
      );
      expect(applyPrompt).toContain(
        "check list_social_posts in addition to read_calendar",
      );
      expect(applyPrompt).toContain(
        "direct social post tools (create_social_post, update_social_post, update_social_posts, cancel_social_post)",
      );
      expect(applyPrompt).not.toContain("your answer never says what changed");
      expect(applyPrompt).not.toContain(
        "Never say a post changed if it is not in postsChanged.",
      );

      // Mixed-intent & explicit preview requests remain actionable alongside
      // cmo-v1's same-turn owner rule on opted-in CMO versions, and the
      // card-only rule is replaced without mutating frozen base versions.
      for (const id of ["cmo-v24", "cmo-v25"] as const) {
        const base = getSokoBotVersion(id);
        expect(composeSystemPrompt(base)).toContain(
          "your answer never says what changed",
        );
        const prompt = composeSystemPrompt({
          ...base,
          cmoChatGuidance: true as const,
        });
        expect(prompt).not.toContain("your answer never says what changed");
        expect(prompt).toContain("The owner's words win.");
        expect(prompt).toContain(
          "Still carry out any explicit change the owner already asked for in the same message under your usual authority rules.",
        );
        expect(prompt).toContain(
          "explicit requests to plan or preview drafts for an unconnected channel and any separate explicit owner instructions in the same message remain actionable under your usual authority rules.",
        );
      }

      // Concrete plan-shift on channels with existing drafts, concise strategy-change
      // briefs, channel-shift splits, launch sequencing & truthful attribution,
      // multi-channel transcript/video adaptation, narrow fact fixes, and stopping
      // immediately after report_update appear only on opt-in guidance
      // (CMO_CHAT_GUIDANCE / CMO_APPLY_CHANGES), never on frozen versions.
      for (const text of [CMO_CHAT_GUIDANCE, CMO_APPLY_CHANGES.content]) {
        expect(text).toContain(
          "already has drafts in the calendar or plan (even if that channel is not connected yet)",
        );
        expect(text).toContain("apply a sensible concrete split right away");
        expect(text).toContain(
          "rather than leaving counts unchanged and asking first",
        );
        expect(text).toContain(
          "remind the owner to connect that channel before publishing",
        );
        expect(text).toContain("2 to 4 plain sentences");
        expect(text).toContain("not a long essay");
        expect(text).toContain(
          "pre-launch teaser before launch day, launch-day coverage, and a post-launch follow-up",
        );
        expect(text).toContain(
          "Never label assistant-drafted copy as the owner's verbatim words unless the owner actually provided that exact text.",
        );
        expect(text).toContain(
          "pull concrete verbatim quotes and specific clip moments from the source",
        );
        expect(text).toContain(
          "cover all relevant active channels in the plan",
        );
        expect(text).toContain("leave unrelated briefs and entries untouched");
        expect(text).toContain(
          "unrelated strategy sections such as the funnel and unrelated ad briefs",
        );
        expect(text).toContain(
          "state the old and new values clearly in your final reply",
        );
        expect(text).toContain(
          "at least two active or drafted social networks present in the workspace",
        );
        expect(text).toContain(
          "adapt or replace suitable upcoming general slots on the calendar rather than only stacking extra posts on top",
        );
        expect(text).toContain(
          "reusable asset (such as a video, customer story, or proof document)",
        );
        expect(text).toContain(
          "explicitly stating whether anything still awaits approval (or that the update is applied and nothing awaits approval)",
        );
        expect(text).toContain(
          'Never call a DRAFT post with a populated scheduledAt timestamp "unscheduled"',
        );
        expect(text).toContain("report_update");
        expect(text).toMatch(
          /stop .*after report_update|after report_update.*stop/i,
        );
        expect(text).not.toMatch(
          /Sokosumi|Soko Bot|Project Social|Newsletter UI|Ads page|Content Studio|\bDrive\b|preview_result|—/,
        );
      }

      // CMO_CHAT_GUIDANCE must stay free of write_strategy so cmo-v24 integrity holds;
      // CMO_APPLY_CHANGES and opt-in write_strategy tool descriptions apply the concise brief rule.
      expect(CMO_CHAT_GUIDANCE).not.toContain("write_strategy");
      expect(CMO_APPLY_CHANGES.content).toContain(
        "Keep write_strategy's change concise: 2 to 4 plain sentences",
      );

      const applyWriteStrategyDesc = sokoBotToolDescription(
        "write_strategy",
        getSokoBotVersion("cmo-v28-apply"),
      );
      expect(applyWriteStrategyDesc).toContain(
        "keep it concise: 2 to 4 plain sentences",
      );
      expect(applyWriteStrategyDesc).toContain("not a long essay");
      expect(applyWriteStrategyDesc).not.toMatch(
        /Sokosumi|Soko Bot|Project Social|Newsletter UI|Ads page|Content Studio|\bDrive\b|preview_result|—/,
      );

      const optedInCmo25Desc = sokoBotToolDescription("write_strategy", {
        ...getSokoBotVersion("cmo-v25"),
        cmoChatGuidance: true as const,
      });
      expect(optedInCmo25Desc).toBe(applyWriteStrategyDesc);

      // Every frozen shipped CMO version (cmo-v1..cmo-v26) remains untouched.
      for (const version of SOKO_BOT_PRODUCT_VERSIONS) {
        if (
          version.id === "cmo-v28-apply" ||
          version.id === "cmo-v29" ||
          version.id === "cmo-v30" ||
          version.id === "cmo-v31" ||
          version.id === "cmo-v32" ||
          version.id === "cmo-v33" ||
          version.id === "cmo-v34" ||
          version.id === "cmo-v35" ||
          version.id === "cmo-v36" ||
          version.id === "cmo-v37" ||
          version.id === "cmo-v38" ||
          version.id === "cmo-v39" ||
          version.id === "cmo-v40" ||
          version.id === "cmo-v41" ||
          version.id === "cmo-v42" ||
          version.id === "cmo-v43" ||
          version.id === "cmo-v44" ||
          version.id === "cmo-v45" ||
          version.id === "cmo-v46"
        )
          continue;
        expect(version.skills, version.id).not.toContain(CMO_APPLY_CHANGES.id);
        expect(composeSystemPrompt(version), version.id).not.toContain(
          CMO_CHAT_GUIDANCE,
        );
        expect(
          sokoBotToolDescription("write_strategy", version),
          version.id,
        ).toBe(SOKO_BOT_TOOL_DESCRIPTIONS.write_strategy);
      }
    });

    it("rejects cmoChatGuidance on non-CMO versions and when required tools are missing", () => {
      const v36 = getSokoBotVersion("v36");
      const badPersonal = { ...v36, cmoChatGuidance: true as const };
      expect(composeSystemPrompt(badPersonal)).not.toContain(CMO_CHAT_GUIDANCE);
      expect(
        versionIntegrityProblems(badPersonal, everyTurn(badPersonal)),
      ).toContain('cmoChatGuidance requires profile: "cmo"');

      const cmo = {
        ...getSokoBotVersion("cmo-v25"),
        cmoChatGuidance: true as const,
      };
      const missingStats = everyTurn(cmo).filter(
        (tool) => tool !== "list_social_post_statistics",
      );
      expect(versionIntegrityProblems(cmo, missingStats)).toContain(
        "every turn: cmoChatGuidance names list_social_post_statistics, not offered",
      );

      const missingAccounts = everyTurn(cmo).filter(
        (tool) => tool !== "list_project_social_accounts",
      );
      expect(versionIntegrityProblems(cmo, missingAccounts)).toContain(
        "every turn: cmoChatGuidance names list_project_social_accounts, not offered",
      );

      const missingPosts = everyTurn(cmo).filter(
        (tool) => tool !== "list_social_posts",
      );
      expect(versionIntegrityProblems(cmo, missingPosts)).toContain(
        "every turn: cmoChatGuidance names list_social_posts, not offered",
      );

      const missingCalendar = everyTurn(cmo).filter(
        (tool) => tool !== "read_calendar",
      );
      expect(versionIntegrityProblems(cmo, missingCalendar)).toContain(
        "every turn: cmoChatGuidance names read_calendar, not offered",
      );

      const missingReport = everyTurn(cmo).filter(
        (tool) => tool !== "report_update",
      );
      expect(versionIntegrityProblems(cmo, missingReport)).toContain(
        "every turn: cmoChatGuidance names report_update, not offered",
      );
    });
  });
});
