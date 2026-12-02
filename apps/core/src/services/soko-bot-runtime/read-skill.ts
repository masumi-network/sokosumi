import {
  applyAutoResultCardsSkill,
  applyLaunchVideoStorytellingSkill,
  applyLeanCloseoutSkill,
  availableWritingSkills,
  cmoRevisedWritingSkills,
  cmoUsesGtmChannelWeighting,
  cmoUsesLaunchVideoStorytelling,
  cmoUsesMarketingCouncil,
  cmoUsesTrendRadar,
  cmoUsesWeeklyMetricsAdaptation,
  isWritingSkillEnabled,
  MARKETING_COUNCIL_ADVISOR_IDS,
  MARKETING_COUNCIL_SKILL_ID,
  type MarketingCouncilAdvisorId,
  renderMarketingCouncilSkill,
  renderWritingSkill,
  SOKO_BOT_SKILLS,
  sokoBotReadsPlaybooks,
  sokoBotToolInputSchema,
  WRITING_SKILLS,
  type WritingSkillOptInOptions,
} from "@sokosumi/soko-bot";
import { z } from "zod";
import prisma from "@/lib/db/prisma";
import { resolveSokoBotVersion } from "@/services/soko-bot-version.service";
import {
  type AuthorizedSokoBotRuntime,
  SokoBotRuntimeValidationError,
} from "../soko-bot-runtime.service";

const ALREADY_LOADED_NOTE = "Already loaded earlier in this turn.";

export interface ReadSkillResult {
  skill: string;
  name?: string;
  content?: string;
  advisors?: MarketingCouncilAdvisorId[];
  alreadyLoaded?: true;
  note?: string;
}

const parsedSkillInputSchema = z.object({
  skill: z.string(),
  advisors: z
    .array(z.enum(MARKETING_COUNCIL_ADVISOR_IDS))
    .min(1)
    .max(12)
    .optional(),
});

function dedupeAdvisors(
  advisors: readonly MarketingCouncilAdvisorId[] | undefined,
): MarketingCouncilAdvisorId[] {
  if (!advisors?.length) return [];
  return [...new Set(advisors)];
}

/** Parses `read_writing_skill` input against the version's allowed skill enum. */
export function parseReadWritingSkillInput(
  input: unknown,
  options: WritingSkillOptInOptions = {},
): { skill: string; advisors?: MarketingCouncilAdvisorId[] } {
  const validated = sokoBotToolInputSchema("read_writing_skill", options).parse(
    input,
  );
  return parsedSkillInputSchema.parse(validated);
}

/** One writing skill in full: how to write a network or kind of piece. */
export function readWritingSkill(
  id: string,
  versionSkills?: readonly string[],
  options: WritingSkillOptInOptions = {},
  advisors?: readonly MarketingCouncilAdvisorId[],
) {
  const selectedAdvisors = dedupeAdvisors(advisors);
  if (selectedAdvisors.length > 0 && id !== MARKETING_COUNCIL_SKILL_ID) {
    throw new SokoBotRuntimeValidationError(
      'The advisors parameter is only supported when reading "marketing-council".',
    );
  }
  const revised = versionSkills
    ? cmoRevisedWritingSkills(versionSkills, WRITING_SKILLS)
    : [];
  const skill =
    revised.find((candidate) => candidate.id === id) ??
    WRITING_SKILLS.find((candidate) => candidate.id === id);
  if (!skill || !isWritingSkillEnabled(skill, options)) return null;
  if (skill.id === MARKETING_COUNCIL_SKILL_ID && selectedAdvisors.length > 0) {
    return {
      skill: skill.id,
      name: skill.name,
      content: renderMarketingCouncilSkill(selectedAdvisors, skill),
      advisors: selectedAdvisors,
    };
  }
  return {
    skill: skill.id,
    name: skill.name,
    content: renderWritingSkill(skill),
  };
}

/** The reads that return a whole skill: trusted Core text, never cut. */
export const SKILL_READS: ReadonlySet<string> = new Set([
  "read_skill",
  "read_writing_skill",
]);

export function isSkillRead(capability: string): boolean {
  return SKILL_READS.has(capability);
}

type SkillReadContext = {
  turn: Pick<AuthorizedSokoBotRuntime["turn"], "versionId"> & {
    id?: string;
  };
};

async function findAlreadyLoadedSkill(
  turnId: string | undefined,
  skillId: string,
  selectedAdvisors: readonly MarketingCouncilAdvisorId[],
): Promise<ReadSkillResult | null> {
  if (!turnId || typeof prisma?.sokoBotToolCall?.findMany !== "function") {
    return null;
  }
  let priorRows: Array<{ input: unknown }>;
  try {
    const result = await prisma.sokoBotToolCall.findMany({
      where: {
        turnId,
        capability: { in: [...SKILL_READS] },
        status: "COMPLETED",
      },
      select: { input: true },
    });
    priorRows = Array.isArray(result) ? result : [];
  } catch {
    return null;
  }
  const matchingInputs = priorRows.flatMap((row) => {
    const parsed = parsedSkillInputSchema.safeParse(row.input);
    return parsed.success && parsed.data.skill === skillId ? [parsed.data] : [];
  });
  if (matchingInputs.length === 0) return null;
  if (skillId === MARKETING_COUNCIL_SKILL_ID && selectedAdvisors.length > 0) {
    const loadedAdvisors = new Set(
      matchingInputs.flatMap((prior) => prior.advisors ?? []),
    );
    if (!selectedAdvisors.every((advisor) => loadedAdvisors.has(advisor))) {
      return null;
    }
    return {
      skill: skillId,
      advisors: [...selectedAdvisors],
      alreadyLoaded: true,
      note: ALREADY_LOADED_NOTE,
    };
  }
  return {
    skill: skillId,
    alreadyLoaded: true,
    note: ALREADY_LOADED_NOTE,
  };
}

/** A skill read replayed for a retried call: the whole skill again. */
export async function readSkillAgain(
  authorized: SkillReadContext,
  capability: string,
  input: unknown,
): Promise<ReadSkillResult> {
  if (capability === "read_skill") {
    return readSkill(authorized, input, { dedup: false });
  }
  const version = await resolveSokoBotVersion(authorized.turn.versionId);
  const optIns: WritingSkillOptInOptions = {
    gtmChannelWeighting: cmoUsesGtmChannelWeighting(version),
    weeklyMetricsAdaptation: cmoUsesWeeklyMetricsAdaptation(version),
    trendRadar: cmoUsesTrendRadar(version),
    launchVideoStorytelling: cmoUsesLaunchVideoStorytelling(version),
    marketingCouncil: cmoUsesMarketingCouncil(version),
  };
  const { skill: id, advisors } = parseReadWritingSkillInput(input, optIns);
  const skill = readWritingSkill(
    id,
    version.profile === "cmo" ? version.skills : undefined,
    optIns,
    advisors,
  );
  if (!skill) throw new SokoBotRuntimeValidationError("No such writing skill.");
  return skill;
}

/**
 * read_skill: one of the turn's version skills in full, or for Cuso a
 * writing skill, for versions whose prompt carries only a skill index.
 * Repeat reads of the same skill within the same turn return a compact marker
 * instead of re-sending 10k-51k chars of skill text.
 */
export async function readSkill(
  authorized: SkillReadContext,
  input: unknown,
  options: { dedup?: boolean } = {},
): Promise<ReadSkillResult> {
  const version = await resolveSokoBotVersion(authorized.turn.versionId);
  const optIns: WritingSkillOptInOptions = {
    gtmChannelWeighting: cmoUsesGtmChannelWeighting(version),
    weeklyMetricsAdaptation: cmoUsesWeeklyMetricsAdaptation(version),
    trendRadar: cmoUsesTrendRadar(version),
    launchVideoStorytelling: cmoUsesLaunchVideoStorytelling(version),
    marketingCouncil: cmoUsesMarketingCouncil(version),
  };
  const validated = sokoBotToolInputSchema("read_skill", optIns).parse(input);
  const { skill: id, advisors } = parsedSkillInputSchema.parse(validated);
  const selectedAdvisors = dedupeAdvisors(advisors);
  if (selectedAdvisors.length > 0 && id !== MARKETING_COUNCIL_SKILL_ID) {
    throw new SokoBotRuntimeValidationError(
      'The advisors parameter is only supported when reading "marketing-council".',
    );
  }
  let resolvedSkill: ReadSkillResult | null = null;
  if (version.skills.includes(id)) {
    const skill = SOKO_BOT_SKILLS.find((candidate) => candidate.id === id);
    if (skill) {
      const resolved = applyLeanCloseoutSkill(
        applyLaunchVideoStorytellingSkill(
          applyAutoResultCardsSkill(skill, version),
          version,
        ),
        version,
      );
      resolvedSkill = {
        skill: resolved.id,
        name: resolved.name,
        content: resolved.content,
      };
    }
  }
  if (!resolvedSkill) {
    // Cuso reads every writing skill (with its version's revisions); a Soko Bot
    // with the playbooks (v39) reads only those, never the per-network post skills.
    const visibleWritingSkills = availableWritingSkills(optIns);
    resolvedSkill =
      version.profile === "cmo"
        ? readWritingSkill(id, version.skills, optIns, advisors)
        : sokoBotReadsPlaybooks(version.skills) &&
            visibleWritingSkills.some(
              (skill) => skill.id === id && skill.group === "playbooks",
            )
          ? readWritingSkill(id)
          : null;
  }
  if (resolvedSkill) {
    if (options.dedup !== false) {
      const duplicate = await findAlreadyLoadedSkill(
        authorized.turn.id,
        id,
        selectedAdvisors,
      );
      if (duplicate) return duplicate;
    }
    return resolvedSkill;
  }
  const visibleWritingSkills = availableWritingSkills(optIns);
  const writingIds =
    version.profile === "cmo"
      ? visibleWritingSkills.map((skill) => skill.id)
      : sokoBotReadsPlaybooks(version.skills)
        ? visibleWritingSkills
            .filter((skill) => skill.group === "playbooks")
            .map((skill) => skill.id)
        : [];
  const closest = closestSkillIds(id, [...version.skills, ...writingIds]);
  throw new SokoBotRuntimeValidationError(
    `No skill "${id}". ${closest.length ? `Closest: ${closest.join(", ")}. ` : ""}Your skills: ${version.skills.join(", ")}.${writingIds.length ? ` Writing skills, read the same way: ${writingIds.join(", ")}.` : ""}`,
  );
}

/** Known ids that share a word with an unknown one, such as `launch`. */
function closestSkillIds(id: string, known: readonly string[]): string[] {
  const words = new Set(
    id
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length >= 3 && word !== "cmo"),
  );
  return known
    .filter((candidate) => candidate.split("-").some((word) => words.has(word)))
    .slice(0, 3);
}
