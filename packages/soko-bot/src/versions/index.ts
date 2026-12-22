import {
  CMO_GTM_CHANNEL_WEIGHTING_GUIDANCE,
  cmoUsesGtmChannelWeighting,
} from "../cmo-gtm.js";
import {
  CMO_CHAT_GUIDANCE,
  CMO_NATURAL_WRITING,
  CMO_REPLY_GUIDANCE,
  CUSO_IDENTITY,
  composeCusoPersona,
  cusoToolDescription,
} from "../cmo-texts.js";
import { MEMORY_WRITE_RULE } from "../dream.js";
import { composeSokoBotPersona, type SokoBotPersona } from "../persona.js";
import {
  isSokoBotCmoBrandPictureCapability,
  isSokoBotCmoCapability,
  isSokoBotCmoProductionPauseCapability,
  isSokoBotCmoReadCapability,
  isSokoBotCmoTrendCapability,
  isSokoBotCmoTrendWatchlistCapability,
  isSokoBotCompetitorCapability,
  SOKO_BOT_CMO_BRAND_PICTURE_CAPABILITIES,
  SOKO_BOT_CMO_CAPABILITIES,
  SOKO_BOT_CMO_PRODUCTION_PAUSE_CAPABILITIES,
  SOKO_BOT_CMO_TREND_CAPABILITIES,
  SOKO_BOT_CMO_TREND_WATCHLIST_CAPABILITIES,
  SOKO_BOT_COMPETITOR_CAPABILITIES,
  type SokoBotCapability,
} from "../policy.js";
import { SOKO_BOT_TOOL_DESCRIPTIONS } from "../tool-contracts.js";
import { cmoUsesTrendRadar, cmoUsesTrendWatchlistChat } from "../trends.js";
import {
  cmoUsesMarketingCouncil,
  renderWritingSkill,
  WEEKLY_ADAPTATION_WRITING_SKILL,
} from "../writing-skills/index.js";
import {
  AUTO_RESULT_CARDS_SKILL_USE_WHEN_OVERRIDES,
  applyAutoResultCardsSkill,
  applyAutoResultCardsToolDescription,
} from "./auto-result-cards.js";
import { cmoAppliesChanges } from "./cmo-apply-changes-skill.js";
import { cmoManagesBrandPictures } from "./cmo-brand-pictures-skill.js";
import { applyLaunchVideoStorytellingSkill } from "./cmo-launch-video-skill.js";
import { CMO_MODEL_TRIALS } from "./cmo-model-trials.js";
import { cmoUsesWeeklyMetricsAdaptation } from "./cmo-playbooks-skill.js";
import { cmoPausesProduction } from "./cmo-production-pause-skill.js";
import { cmoWritesMonthAtOnce, outcomeMeasurement } from "./cmo-skills.js";
import { cmoV1 } from "./cmo-v1.js";
import { cmoV2 } from "./cmo-v2.js";
import { cmoV3 } from "./cmo-v3.js";
import { cmoV4 } from "./cmo-v4.js";
import { cmoV5 } from "./cmo-v5.js";
import { cmoV6 } from "./cmo-v6.js";
import {
  CARD_THEN_ANSWER,
  CARD_THEN_SELF_CONTAINED_ANSWER_RULE,
  CARD_THEN_SHORT_ANSWER_RULE,
  cmoV7,
} from "./cmo-v7.js";
import { cmoV8 } from "./cmo-v8.js";
import { cmoV9 } from "./cmo-v9.js";
import { cmoV10 } from "./cmo-v10.js";
import { cmoV11 } from "./cmo-v11.js";
import { cmoV12 } from "./cmo-v12.js";
import { cmoV13 } from "./cmo-v13.js";
import { cmoV14 } from "./cmo-v14.js";
import { cmoV15 } from "./cmo-v15.js";
import { cmoV20 } from "./cmo-v20.js";
import { cmoTurnSkills } from "./cmo-v20-skills.js";
import { cmoV21 } from "./cmo-v21.js";
import { cmoV22 } from "./cmo-v22.js";
import { cmoV23 } from "./cmo-v23.js";
import { cmoReadsOnDemand } from "./cmo-v23-skills.js";
import { cmoV24 } from "./cmo-v24.js";
import { cmoV25 } from "./cmo-v25.js";
import { cmoWritesStrategyStep } from "./cmo-v25-skills.js";
import { cmoV26 } from "./cmo-v26.js";
import { cmoV28Apply } from "./cmo-v28-apply.js";
import { cmoV29 } from "./cmo-v29.js";
import { cmoV30 } from "./cmo-v30.js";
import { cmoV31 } from "./cmo-v31.js";
import { cmoV32 } from "./cmo-v32.js";
import { cmoV33 } from "./cmo-v33.js";
import { cmoV34 } from "./cmo-v34.js";
import { cmoV35 } from "./cmo-v35.js";
import { cmoV36 } from "./cmo-v36.js";
import { cmoV37 } from "./cmo-v37.js";
import { cmoV38 } from "./cmo-v38.js";
import { cmoV39 } from "./cmo-v39.js";
import { cmoV40 } from "./cmo-v40.js";
import { cmoV41 } from "./cmo-v41.js";
import { cmoV42 } from "./cmo-v42.js";
import { cmoV43 } from "./cmo-v43.js";
import { cmoV44 } from "./cmo-v44.js";
import { cmoV45 } from "./cmo-v45.js";
import { cmoV46 } from "./cmo-v46.js";
import {
  CMO_VERTICAL_VIDEO_SKILL,
  CMO_VIDEO_SHAPES_SKILL,
} from "./cmo-video-shapes-skill.js";
import { readsContextOnDemand } from "./context-on-demand-skills.js";
import {
  BUILD_ON_RESULT_RULE,
  DECLINE_OPTIONS_RULE,
  DECLINE_OPTIONS_V2_RULE,
  LEAN_CLOSEOUT_AND_GROUNDING_RULE,
  OWNER_CLOSEOUT_HYGIENE_RULE,
} from "./handoff-rules.js";
import {
  skillIndexSection,
  splitSkillsForTurn,
  turnSkillsSection,
} from "./skill-index.js";
import {
  getSokoBotSkill,
  SOKO_BOT_SKILLS,
  type SokoBotSkill,
} from "./skills.js";
import type { SokoBotVersion } from "./types.js";
import { v1 } from "./v1.js";
import { v2 } from "./v2.js";
import { v3 } from "./v3.js";
import { v4 } from "./v4.js";
import { v5 } from "./v5.js";
import { v6 } from "./v6.js";
import { v7 } from "./v7.js";
import { v8 } from "./v8.js";
import { v9 } from "./v9.js";
import { v10 } from "./v10.js";
import { v11 } from "./v11.js";
import { v12 } from "./v12.js";
import { v13 } from "./v13.js";
import { v14 } from "./v14.js";
import { v15 } from "./v15.js";
import { v16 } from "./v16.js";
import { v17 } from "./v17.js";
import { v18 } from "./v18.js";
import { v19 } from "./v19.js";
import { v20 } from "./v20.js";
import { v21 } from "./v21.js";
import { v22 } from "./v22.js";
import { v23 } from "./v23.js";
import { v24 } from "./v24.js";
import { v25 } from "./v25.js";
import { v26 } from "./v26.js";
import { v27 } from "./v27.js";
import { v28 } from "./v28.js";
import { v29 } from "./v29.js";
import { v30 } from "./v30.js";
import { v31 } from "./v31.js";
import { v32 } from "./v32.js";
import { v33 } from "./v33.js";
import { v34 } from "./v34.js";
import { v35 } from "./v35.js";
import { v36 } from "./v36.js";
import { v37 } from "./v37.js";
import { v38 } from "./v38.js";
import { v39 } from "./v39.js";
import { applyLeanCloseoutSkill } from "./v39-skills.js";
import { v40 } from "./v40.js";
import { v41 } from "./v41.js";
import { v42 } from "./v42.js";
import { v43 } from "./v43.js";
import { v44 } from "./v44.js";
import { v45 } from "./v45.js";
import { v46 } from "./v46.js";

/** Newest last. To iterate, add `vN.ts` and append it here. */
export const SOKO_BOT_VERSIONS: readonly SokoBotVersion[] = [
  v1,
  v2,
  v3,
  v4,
  v5,
  v6,
  v7,
  v8,
  v9,
  v10,
  v11,
  v12,
  v13,
  v14,
  v15,
  v16,
  v17,
  v18,
  v19,
  v20,
  v21,
  v22,
  v23,
  v24,
  v25,
  v26,
  v27,
  v28,
  v29,
  v30,
  v31,
  v32,
  v33,
  v34,
  v35,
  v36,
  v37,
  v38,
  v39,
  v40,
  v41,
  v42,
  v43,
  v44,
  v45,
  v46,
];
export const DEFAULT_SOKO_BOT_VERSION_ID = "v42";

/**
 * Versions of other products built on Soko Bots (CMO's Cuso). Kept out of
 * `SOKO_BOT_VERSIONS` so the personal-assistant fleet can never be promoted
 * or migrated onto them; a bot is pinned to one at creation.
 */
export const SOKO_BOT_PRODUCT_VERSIONS: readonly SokoBotVersion[] = [
  cmoV1,
  cmoV2,
  cmoV3,
  cmoV4,
  cmoV5,
  cmoV6,
  cmoV7,
  cmoV8,
  cmoV9,
  cmoV10,
  cmoV11,
  cmoV12,
  cmoV13,
  cmoV14,
  cmoV15,
  cmoV20,
  cmoV21,
  cmoV22,
  cmoV23,
  cmoV24,
  cmoV25,
  cmoV26,
  cmoV28Apply,
  cmoV29,
  cmoV30,
  cmoV31,
  cmoV32,
  cmoV33,
  cmoV34,
  cmoV35,
  cmoV36,
  cmoV37,
  cmoV38,
  cmoV39,
  cmoV40,
  cmoV41,
  cmoV42,
  cmoV43,
  cmoV44,
  cmoV45,
  cmoV46,
  ...CMO_MODEL_TRIALS,
];
/** The Cuso version a new hire starts on; cmo-v43 to cmo-v46 wait for their rollout. */
export const CMO_SOKO_BOT_VERSION_ID = cmoV42.id;
/**
 * Every Cuso version. A Cuso stays on the version he was hired on until he is
 * moved, so finding one means any of these, never only the newest.
 */
export const CMO_SOKO_BOT_VERSION_IDS: readonly string[] =
  SOKO_BOT_PRODUCT_VERSIONS.filter((version) => version.profile === "cmo").map(
    (version) => version.id,
  );

/** A Cuso version's number (cmo-v15 is 15); null for a model trial. */
function cmoVersionNumber(id: string | null | undefined): number | null {
  const match = /^cmo-v(\d+)$/.exec(id ?? "");
  return match ? Number(match[1]) : null;
}

/**
 * What an owner reads after their Cuso moved from one version to a newer
 * one: the `whatsNew` lines of every version the move skipped over, newest
 * first, at most four. Empty for a move that is not an upgrade.
 */
export function cmoWhatsNew(
  fromVersionId: string | null | undefined,
  toVersionId: string | null | undefined,
): string[] {
  const from = cmoVersionNumber(fromVersionId);
  const to = cmoVersionNumber(toVersionId);
  if (from === null || to === null || to <= from) return [];
  return SOKO_BOT_PRODUCT_VERSIONS.filter((version) => {
    const n = cmoVersionNumber(version.id);
    return n !== null && n > from && n <= to;
  })
    .reverse()
    .flatMap((version) => version.whatsNew ?? [])
    .slice(0, 4);
}

export type { SokoBotSkill, SokoBotVersion };
export {
  applyAutoResultCardsSkill,
  applyLaunchVideoStorytellingSkill,
  applyLeanCloseoutSkill,
  getSokoBotSkill,
  SOKO_BOT_SKILLS,
};

/** One version skill as this version's bot reads it. */
export function getSokoBotSkillForVersion(
  id: string,
  version: Pick<
    SokoBotVersion,
    | "autoResultCards"
    | "messaging"
    | "profile"
    | "launchVideoStorytelling"
    | "referenceShortVideos"
  > &
    Partial<
      Pick<SokoBotVersion, "leanCloseoutAndGrounding" | "outcomeMeasurement">
    >,
): SokoBotSkill {
  if (version.referenceShortVideos && id === CMO_VIDEO_SHAPES_SKILL)
    return CMO_VERTICAL_VIDEO_SKILL;
  const skill = getSokoBotSkill(id);
  if (id === "cmo-measurement" && version.outcomeMeasurement)
    return outcomeMeasurement(skill);
  return applyLeanCloseoutSkill(
    applyLaunchVideoStorytellingSkill(
      applyAutoResultCardsSkill(skill, version),
      version,
    ),
    version,
  );
}

export function getSokoBotVersion(
  id: string | null | undefined,
): SokoBotVersion {
  const version = [...SOKO_BOT_VERSIONS, ...SOKO_BOT_PRODUCT_VERSIONS].find(
    (candidate) => candidate.id === id,
  );
  if (version) return version;
  const fallback = SOKO_BOT_VERSIONS.find(
    (candidate) => candidate.id === DEFAULT_SOKO_BOT_VERSION_ID,
  );
  if (!fallback) throw new Error("Default Soko Bot version is missing");
  return fallback;
}

/**
 * Versions and skills are written for a personal assistant and stay frozen
 * once they have lab history, so a shared bot reads them through this.
 */
export const SHARED_SOKO_BOT_GUIDANCE = [
  "# You are a shared assistant",
  'You have no owner: every member of the team can ask you for help. Wherever these instructions, tool results or packets say "the owner" or "your owner", that means the member who asked you in a turn a member started, and the team in a turn you started yourself (a schedule, a Task event or mail). There is no owner\'s chat: you speak in your shared room, where every member can read what you write.',
].join("\n");

/**
 * Added to the static system prompt only when `version.parallelReads` is set
 * (`R7-A` / `E16`). Same wording for Soko Bot and Cuso; zero tool names so
 * every version's tool allowlist stays clean and the prompt prefix stays cached.
 */
export const PARALLEL_READS_GUIDANCE = [
  "# Parallel reads",
  "When several reads or lookups do not depend on each other, call them together in the same step instead of one by one. Keep writes and external actions one at a time unless the owner asked for several of the same kind, and never call a read in the same step as a call whose result it needs.",
].join("\n");

/** Description rewrites for `messaging: "send_message"` versions that drop `post_chat` and `ask_coworker`. */
const SEND_MESSAGE_DESCRIPTION_REWRITES: Readonly<
  Partial<Record<SokoBotCapability, readonly (readonly [string, string])[]>>
> = {
  create_schedule: [
    ["posting in a chat (post_chat)", "messaging a chat (send_message)"],
  ],
  preview_result: [
    [
      "Use post_chat resultReferences for another authorized chat.",
      "Use send_message resultReferences for another authorized chat.",
    ],
  ],
  wait_for: [
    [
      "the next answer in a chat room (chat_reply, its roomId, for example after ask_coworker)",
      "the next answer in a chat room (chat_reply, its roomId)",
    ],
    [
      "never post_chat it into another room",
      "never send_message it into another room",
    ],
  ],
};

const CMO_CONCISE_WRITE_STRATEGY_CHANGE_REWRITE: readonly [string, string] = [
  "with change (the owner's request in their own words, plus what the chat says it needs)",
  "with change (keep it concise: 2 to 4 plain sentences in the owner's words stating what the owner asked to change and the key verified facts or dates, not a long essay)",
];

/** A tool's description as this version's bot reads it. */
export function sokoBotToolDescription(
  capability: SokoBotCapability,
  version: Pick<SokoBotVersion, "texts" | "autoResultCards" | "messaging"> &
    Partial<
      Pick<
        SokoBotVersion,
        | "capabilities"
        | "skills"
        | "cmoChatGuidance"
        | "profile"
        | "marketingCouncil"
        | "leanCloseoutAndGrounding"
      >
    >,
): string {
  const base =
    version.texts === "cmo"
      ? cusoToolDescription(capability)
      : SOKO_BOT_TOOL_DESCRIPTIONS[capability];
  const swaps =
    version.messaging === "send_message"
      ? SEND_MESSAGE_DESCRIPTION_REWRITES[capability]
      : undefined;
  let rewritten = swaps
    ? swaps.reduce((text, [from, to]) => {
        if (!text.includes(from))
          throw new Error(
            `send_message description rewrite for ${capability} no longer finds: ${from}`,
          );
        return text.replaceAll(from, to);
      }, base)
    : base;
  if (version.capabilities?.includes("generate_edited_video")) {
    if (capability === "generate_video") {
      rewritten = `Generate one clip. For a commercial or a narrated TikTok, use generate_edited_video. ${rewritten}`;
    }
    if (capability === "get_video") {
      rewritten = rewritten.replace(
        "generate_video or generate_talking_video",
        "generate_video, generate_edited_video or generate_talking_video",
      );
    }
  }
  if (
    capability === "write_strategy" &&
    version.texts === "cmo" &&
    (version.cmoChatGuidance === true ||
      (version.skills !== undefined && cmoAppliesChanges(version.skills)))
  ) {
    const [from, to] = CMO_CONCISE_WRITE_STRATEGY_CHANGE_REWRITE;
    if (!rewritten.includes(from)) {
      throw new Error(
        `cmo concise write_strategy description rewrite no longer finds: ${from}`,
      );
    }
    rewritten = rewritten.replaceAll(from, to);
  }
  if (
    (capability === "read_writing_skill" || capability === "read_skill") &&
    cmoUsesMarketingCouncil(version)
  ) {
    rewritten = `${rewritten} When reading marketing-council, pass advisors (1 to 12 advisor ids) to load only the seated advisors' dossiers.`;
  }
  if (
    capability === "create_newsletter_issue" &&
    version.leanCloseoutAndGrounding === true &&
    version.texts !== "cmo"
  ) {
    rewritten = `${rewritten} Tell the owner where to review and approve the draft, state plainly that sending requires their approval, and keep all claims and examples strictly grounded in the provided sources.`;
  }
  return applyAutoResultCardsToolDescription(capability, rewritten, version);
}

/** Whether a version opts into R11-B tainted direct-owner unsent post ops. */
export function sokoBotAllowsTaintedOwnerPostOps(
  version: Pick<SokoBotVersion, "taintedOwnerPostOps">,
): boolean {
  return version.taintedOwnerPostOps === true;
}

/** Who the bot is told it is, ahead of its operating instructions. */
export function sokoBotIdentity(
  version: Pick<SokoBotVersion, "texts">,
): string {
  return version.texts === "cmo"
    ? CUSO_IDENTITY
    : "You are Soko Bot, the owner's autonomous Sokosumi project manager. Your operating instructions arrive each turn as the versioned OPERATING INSTRUCTIONS block; follow them exactly.";
}

const CMO_STRATEGY_STEP_USE_WHEN =
  "write_strategy failed and Core fell back to manual strategy saves, or explaining strategy design (do NOT load when write_strategy handles the change or for routine chat calendar or post edits).";

const CMO_STRATEGY_STEP_SKILL_USE_WHEN_OVERRIDES: Readonly<
  Record<string, string>
> = {
  "cmo-strategy-v22": CMO_STRATEGY_STEP_USE_WHEN,
  "cmo-strategy-archetype": CMO_STRATEGY_STEP_USE_WHEN,
};

/**
 * The skills in the system prompt: every one in full, or for a version that
 * loads skills on demand, the every-turn ones and the index. That prompt is
 * then the same on every turn of the version, so the provider caches it.
 */
function systemSkillsPrompt(
  version: SokoBotVersion,
  turn: SokoBotPromptTurn | undefined,
): string[] {
  if (!version.skillsOnDemand)
    return cmoTurnSkills(version.skills, turn?.clientTurnId).map((id) =>
      getSokoBotSkillForVersion(id, version).content.trim(),
    );
  const { always, indexed } = splitSkillsForTurn(version, []);
  const useWhenOverrides = {
    ...(version.autoResultCards
      ? AUTO_RESULT_CARDS_SKILL_USE_WHEN_OVERRIDES
      : undefined),
    ...(version.selectiveOwnerWakes === true &&
    version.profile === "cmo" &&
    cmoWritesStrategyStep(version.skills)
      ? CMO_STRATEGY_STEP_SKILL_USE_WHEN_OVERRIDES
      : undefined),
  };
  const index = skillIndexSection(
    indexed.map((id) => getSokoBotSkillForVersion(id, version)),
    version.profile === "cmo",
    Object.keys(useWhenOverrides).length > 0 ? useWhenOverrides : undefined,
  );
  return [
    ...always.map((id) =>
      getSokoBotSkillForVersion(id, version).content.trim(),
    ),
    ...(index ? [index] : []),
  ];
}

/** What Core knows about a turn before the model starts. */
export interface SokoBotPromptTurn {
  clientTurnId: string | null;
  /** The turn's kind, route and source, as `SkillOccasion`s. */
  occasions?: readonly string[];
}

/**
 * Whether a CMO version opts into self-contained chat replies (summarizing
 * confirmed changes directly in chat instead of pointing only to the card).
 */
export function cmoSelfContainedChatReply(
  version: Pick<SokoBotVersion, "profile" | "cmoChatGuidance" | "skills">,
): boolean {
  return (
    version.profile === "cmo" &&
    (version.cmoChatGuidance === true || cmoAppliesChanges(version.skills))
  );
}

export {
  BUILD_ON_RESULT_RULE,
  DECLINE_OPTIONS_RULE,
  DECLINE_OPTIONS_V2_RULE,
  LEAN_CLOSEOUT_AND_GROUNDING_RULE,
  OWNER_CLOSEOUT_HYGIENE_RULE,
};

/**
 * Base prompt followed by the turn's skills: every skill in full, or for a
 * version that loads skills on demand, the ones the turn always needs and
 * an index of the rest.
 */
export function composeSystemPrompt(
  version: SokoBotVersion,
  persona?: SokoBotPersona,
  turn?: SokoBotPromptTurn,
): string {
  const perBot = version.skillsOnDemand ? [] : personaPrompt(version, persona);
  const rawPrompt = version.systemPrompt.trim();
  const basePrompt = cmoSelfContainedChatReply(version)
    ? rawPrompt.includes(CARD_THEN_SHORT_ANSWER_RULE)
      ? rawPrompt.replace(
          CARD_THEN_SHORT_ANSWER_RULE,
          CARD_THEN_SELF_CONTAINED_ANSWER_RULE,
        )
      : rawPrompt.replace(
          CARD_THEN_ANSWER,
          CARD_THEN_SELF_CONTAINED_ANSWER_RULE,
        )
    : rawPrompt;
  return [
    ...perBot.slice(0, 1),
    basePrompt,
    ...(version.profile === "cmo"
      ? [CMO_NATURAL_WRITING, CMO_REPLY_GUIDANCE]
      : []),
    ...(version.parallelReads ? [PARALLEL_READS_GUIDANCE] : []),
    ...(version.profile === "cmo" && version.cmoChatGuidance
      ? [CMO_CHAT_GUIDANCE]
      : []),
    ...(cmoUsesGtmChannelWeighting(version)
      ? [CMO_GTM_CHANNEL_WEIGHTING_GUIDANCE]
      : []),
    ...(version.declineOptions ? [DECLINE_OPTIONS_RULE] : []),
    ...(version.declineOptionsV2 ? [DECLINE_OPTIONS_V2_RULE] : []),
    ...(version.buildOnResult ? [BUILD_ON_RESULT_RULE] : []),
    ...(version.ownerCloseoutHygiene ? [OWNER_CLOSEOUT_HYGIENE_RULE] : []),
    ...(version.dreamChecks ? [MEMORY_WRITE_RULE] : []),
    ...(version.leanCloseoutAndGrounding
      ? [LEAN_CLOSEOUT_AND_GROUNDING_RULE]
      : []),
    ...systemSkillsPrompt(version, turn),
    ...perBot.slice(1),
  ].join("\n\n");
}

/** Who this bot is: its persona, and the shared-bot guidance for a team's. */
function personaPrompt(
  version: SokoBotVersion,
  persona: SokoBotPersona | undefined,
): string[] {
  if (!persona) return [];
  return [
    version.texts === "cmo"
      ? composeCusoPersona(persona.name?.trim() || "Cuso")
      : composeSokoBotPersona(persona),
    ...(persona.shared ? [SHARED_SOKO_BOT_GUIDANCE] : []),
  ];
}

/**
 * For a version that loads skills on demand, what its system prompt leaves
 * to the turn's first message: the skills this kind of turn always needs,
 * then this bot's persona. Empty for every other version.
 */
export function composeTurnPreamble(
  version: SokoBotVersion,
  persona?: SokoBotPersona,
  turn?: SokoBotPromptTurn,
): string {
  if (!version.skillsOnDemand) return "";
  const occasions = turn?.occasions ?? [];
  const { forTurn } = splitSkillsForTurn(version, occasions);
  const turnSkills: SokoBotSkill[] = forTurn.map((id) =>
    getSokoBotSkillForVersion(id, version),
  );
  if (cmoUsesWeeklyMetricsAdaptation(version) && occasions.includes("weekly")) {
    turnSkills.push({
      id: WEEKLY_ADAPTATION_WRITING_SKILL.id,
      name: WEEKLY_ADAPTATION_WRITING_SKILL.name,
      description: WEEKLY_ADAPTATION_WRITING_SKILL.description,
      content: renderWritingSkill(WEEKLY_ADAPTATION_WRITING_SKILL),
    });
  }
  return [turnSkillsSection(turnSkills), ...personaPrompt(version, persona)]
    .filter(Boolean)
    .join("\n\n");
}

const RESULT_CARD_SKILLS = new Set([
  "chat-result-previews",
  "result-cards",
  "result-cards-messaging",
  "result-cards-send-message",
]);

/** Whether the version teaches the bot to attach result cards. */
export function versionShowsResultCards(
  version: Pick<SokoBotVersion, "skills">,
): boolean {
  return version.skills.some((id) => RESULT_CARD_SKILLS.has(id));
}

/**
 * Route ceiling ∩ version allowlist; a version narrows, it never widens. The
 * one exception is a product's own tools: a CMO bot always carries its Brand
 * Brain and strategy tools, and no other bot ever does. It always carries
 * the competitor tools too, which other bots get from their route.
 */
export function applyVersionCapabilities(
  version: SokoBotVersion,
  capabilities: readonly SokoBotCapability[],
): SokoBotCapability[] {
  const cmo = version.profile === "cmo";
  const messagingTools: readonly SokoBotCapability[] =
    version.messaging === "send_message"
      ? ["post_chat", "open_direct_chat", "ask_coworker"]
      : ["send_message", "list_recipients"];
  const routed = capabilities.filter(
    (capability) =>
      capability !== "read_skill" &&
      (capability !== "generate_edited_video" ||
        version.capabilities?.includes(capability)) &&
      !isSokoBotCmoCapability(capability) &&
      !isSokoBotCmoTrendCapability(capability) &&
      !isSokoBotCmoTrendWatchlistCapability(capability) &&
      !isSokoBotCmoBrandPictureCapability(capability) &&
      !isSokoBotCmoProductionPauseCapability(capability) &&
      !(cmo && isSokoBotCompetitorCapability(capability)) &&
      !messagingTools.includes(capability) &&
      // Only a small packet (v38) has a map for read_context to read from.
      (capability !== "read_context" ||
        (!cmo && readsContextOnDemand(version.skills))),
  );
  const allowed = version.capabilities
    ? routed.filter((capability) =>
        (version.capabilities as readonly string[]).includes(capability),
      )
    : routed;
  // A version that loads skills on demand reads them, writing skills too.
  const skillReads: SokoBotCapability[] = version.skillsOnDemand
    ? ["read_skill"]
    : [];
  return cmo
    ? [
        ...allowed,
        ...skillReads,
        // Core's month writer belongs to the production skill that calls it.
        ...SOKO_BOT_CMO_CAPABILITIES.filter(
          (capability) =>
            !(version.skillsOnDemand && capability === "read_writing_skill") &&
            (capability !== "write_month_pieces" ||
              cmoWritesMonthAtOnce(version.skills)) &&
            (capability !== "write_strategy" ||
              cmoWritesStrategyStep(version.skills)) &&
            (!isSokoBotCmoReadCapability(capability) ||
              cmoReadsOnDemand(version.skills)),
        ),
        ...(cmoUsesTrendRadar(version) ? SOKO_BOT_CMO_TREND_CAPABILITIES : []),
        ...(cmoUsesTrendWatchlistChat(version)
          ? SOKO_BOT_CMO_TREND_WATCHLIST_CAPABILITIES
          : []),
        ...(cmoManagesBrandPictures(version)
          ? SOKO_BOT_CMO_BRAND_PICTURE_CAPABILITIES
          : []),
        ...(cmoPausesProduction(version)
          ? SOKO_BOT_CMO_PRODUCTION_PAUSE_CAPABILITIES
          : []),
        ...SOKO_BOT_COMPETITOR_CAPABILITIES,
      ]
    : [...allowed, ...skillReads];
}
