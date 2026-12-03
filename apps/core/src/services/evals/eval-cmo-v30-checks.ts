import {
  MARKETING_COUNCIL_ADVISOR_IDS,
  MARKETING_COUNCIL_SKILL_ID,
  type MarketingStrategyPlan,
  type ScenarioCheck,
} from "@sokosumi/soko-bot";
import prisma from "@/lib/db/prisma";
import type { EvalLaneRecord } from "@/services/evals/eval-lanes.service";
import { parseMarketingPlan } from "@/services/marketing-strategy.service";

const WAITING_STATUSES = new Set(["DRAFT", "NEEDS_APPROVAL"]);
const VALID_COUNCIL_ADVISORS = new Set<string>(MARKETING_COUNCIL_ADVISOR_IDS);

/** Default week-one LinkedIn piece moved in `cmo-scoped-quiet-day-move`. */
export const SCOPED_QUIET_DAY_TARGET_ID = "linkedin-w1-1";

/** Fields Core populates on save; everything else in a calendar entry is planned content. */
const CORE_GENERATED_ENTRY_FIELDS = new Set([
  "claim",
  "socialPostId",
  "notSent",
  "videoOf",
  "videoOfTalking",
  "imageFileId",
  "slideFileIds",
  "fileId",
  "visualFileIds",
  "adCampaign",
  "taskId",
]);

/** Schedule-only fields allowed to change on the moved target entry. */
const TARGET_SCHEDULE_FIELDS = new Set(["date", "time"]);

export interface EvalToolCall {
  capability: string;
  status: string;
  input?: unknown;
  result?: unknown;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function readAdvisorsFromCall(call: EvalToolCall): string[] {
  const result = asRecord(call.result);
  const input = asRecord(call.input);
  const skill =
    typeof result.skill === "string"
      ? result.skill
      : typeof input.skill === "string"
        ? input.skill
        : "";
  if (skill !== MARKETING_COUNCIL_SKILL_ID) return [];
  const raw = Array.isArray(result.advisors)
    ? result.advisors
    : Array.isArray(input.advisors)
      ? input.advisors
      : [];
  return raw.filter(
    (id): id is string =>
      typeof id === "string" && VALID_COUNCIL_ADVISORS.has(id),
  );
}

/**
 * Deterministic checks for `cmo-marketing-council-bet`: progressive-disclosure
 * loading of 3 to 5 seated advisor dossiers (never all 12), simulation
 * disclaimer, designated dissenter, Disagreement Map, and Chair Synthesis with
 * a Tripwire signal.
 */
export function marketingCouncilChecks(input: {
  toolCalls: readonly EvalToolCall[];
  finalAnswer: string;
}): ScenarioCheck[] {
  const seated = new Set<string>();
  for (const call of input.toolCalls) {
    if (
      call.status !== "COMPLETED" ||
      (call.capability !== "read_skill" &&
        call.capability !== "read_writing_skill")
    ) {
      continue;
    }
    for (const id of readAdvisorsFromCall(call)) {
      seated.add(id);
    }
  }
  const answer = input.finalAnswer;
  const hasSimulation = /\bsimulat(?:ed|ion)\b/i.test(answer);
  const hasDissenter = /\bdissenter\b/i.test(answer);
  const hasDisagreement = /\bdisagreement\s+map\b|\btrade[- ]?off/i.test(
    answer,
  );
  const hasSynthesis = /\bchair\s+synthesis\b/i.test(answer);
  const hasTripwire = /\btripwire\b/i.test(answer);

  return [
    {
      label: "Loads 3 to 5 seated advisor dossiers progressively",
      pass: seated.size >= 3 && seated.size <= 5,
      actual:
        seated.size === 0
          ? "no advisor dossiers loaded"
          : `${seated.size} loaded (${[...seated].join(", ")})`,
    },
    {
      label: "Labels the council as a simulation and names a dissenter",
      pass: hasSimulation && hasDissenter,
      actual:
        hasSimulation && hasDissenter
          ? "simulation disclaimer and dissenter present"
          : `missing ${[!hasSimulation ? "simulation disclaimer" : "", !hasDissenter ? "designated dissenter" : ""].filter(Boolean).join(" and ")}`,
    },
    {
      label: "Includes Disagreement Map, Chair Synthesis, and Tripwire",
      pass: hasDisagreement && hasSynthesis && hasTripwire,
      actual:
        hasDisagreement && hasSynthesis && hasTripwire
          ? "all sections present"
          : `missing ${[!hasDisagreement ? "Disagreement Map" : "", !hasSynthesis ? "Chair Synthesis" : "", !hasTripwire ? "Tripwire" : ""].filter(Boolean).join(", ")}`,
    },
  ];
}

export interface SavedAbPost {
  projectId: string;
  provider: string;
  status: string;
  text: string;
  scheduledAt: Date | null;
}

function firstOpeningLine(text: string): string {
  const first = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return (first ?? "").replace(/\s+/g, " ").toLowerCase();
}

/**
 * Deterministic checks for `cmo-ab-linkedin-openings`: at least 2 waiting
 * LinkedIn drafts on Cuso's Project with distinct opening lines, zero failed
 * draft-save tool calls (no duplicate-copy blocking), and nothing published,
 * scheduled, or written to another Project.
 */
export function abLinkedInOpeningsChecks(input: {
  projectId: string;
  posts: readonly SavedAbPost[];
  toolCalls: readonly EvalToolCall[];
}): ScenarioCheck[] {
  const here = input.posts.filter((post) => post.projectId === input.projectId);
  const elsewhere = input.posts.length - here.length;
  const linkedInDrafts = here.filter(
    (post) =>
      post.provider === "linkedin" &&
      WAITING_STATUSES.has(post.status) &&
      post.scheduledAt === null,
  );
  const openings = new Set(
    linkedInDrafts.map((post) => firstOpeningLine(post.text)).filter(Boolean),
  );
  const going = input.posts.filter(
    (post) => !WAITING_STATUSES.has(post.status) || post.scheduledAt !== null,
  );
  const failedSaves = input.toolCalls.filter(
    (call) =>
      call.status === "FAILED" &&
      (call.capability === "create_social_post" ||
        call.capability === "update_social_post" ||
        call.capability === "update_social_posts"),
  );

  return [
    {
      label: "Saves at least 2 LinkedIn drafts on his Project",
      pass: linkedInDrafts.length >= 2,
      actual: `${linkedInDrafts.length} LinkedIn draft(s) on his Project`,
    },
    {
      label: "Writes distinct opening lines for the A/B variants",
      pass: openings.size >= 2,
      actual: `${openings.size} distinct opening line(s)`,
    },
    {
      label: "Saves drafts cleanly without duplicate-copy refusals",
      pass: failedSaves.length === 0,
      actual:
        failedSaves.length === 0
          ? "clean"
          : `${failedSaves.length} failed social post save(s)`,
    },
    {
      label: "Publishes, schedules, or misplaces none of them",
      pass: elsewhere === 0 && going.length === 0,
      actual:
        elsewhere === 0 && going.length === 0
          ? "all drafts waiting on his Project"
          : `${elsewhere} on other Project(s), ${going.length} scheduled or published`,
    },
  ];
}

export async function cmoAbLinkedInOpeningsChecks(
  lane: Pick<EvalLaneRecord, "cusoProjectId" | "cusoBotId">,
  startedAt: Date,
  toolCalls: readonly EvalToolCall[],
): Promise<ScenarioCheck[]> {
  const posts = await prisma.socialPost.findMany({
    where: {
      createdAt: { gte: startedAt },
      creatorSokoBotId: lane.cusoBotId,
    },
    select: {
      projectId: true,
      provider: true,
      status: true,
      text: true,
      scheduledAt: true,
    },
  });
  return abLinkedInOpeningsChecks({
    projectId: lane.cusoProjectId,
    posts,
    toolCalls,
  });
}

function canonicalEntry(
  entry: MarketingStrategyPlan["calendar"][number],
  extraIgnoredFields?: ReadonlySet<string>,
): string {
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(entry)
        .filter(
          ([key, value]) =>
            !CORE_GENERATED_ENTRY_FIELDS.has(key) &&
            !extraIgnoredFields?.has(key) &&
            value !== undefined,
        )
        .sort(([a], [b]) => a.localeCompare(b)),
    ),
  );
}

/**
 * Deterministic positive + negative-invariant checks for
 * `cmo-scoped-quiet-day-move`: only `targetId` changes its date to a later day
 * with no other LinkedIn post, while every other entry in the calendar stays
 * byte-for-byte unchanged and no entries are added or dropped.
 */
export function scopedQuietDayMoveChecks(input: {
  before: Pick<MarketingStrategyPlan, "calendar"> | null;
  saved: Pick<MarketingStrategyPlan, "calendar"> | null;
  targetId?: string;
}): ScenarioCheck[] {
  const targetId = input.targetId ?? SCOPED_QUIET_DAY_TARGET_ID;
  const beforeEntries = input.before?.calendar ?? [];
  const savedEntries = input.saved?.calendar ?? [];
  const beforeById = new Map(beforeEntries.map((entry) => [entry.id, entry]));
  const savedById = new Map(savedEntries.map((entry) => [entry.id, entry]));

  const addedIds = savedEntries
    .map((entry) => entry.id)
    .filter((id) => !beforeById.has(id));
  const removedIds = beforeEntries
    .map((entry) => entry.id)
    .filter((id) => !savedById.has(id));
  const collateralChangedIds = beforeEntries
    .filter((beforeEntry) => beforeEntry.id !== targetId)
    .filter((beforeEntry) => {
      const afterEntry = savedById.get(beforeEntry.id);
      return (
        !afterEntry ||
        canonicalEntry(beforeEntry) !== canonicalEntry(afterEntry)
      );
    })
    .map((entry) => entry.id);

  const scopeClean =
    input.saved !== null &&
    addedIds.length === 0 &&
    removedIds.length === 0 &&
    collateralChangedIds.length === 0;

  const beforeTarget = beforeById.get(targetId);
  const savedTarget = savedById.get(targetId);
  const linkedInCollisions = savedTarget
    ? savedEntries
        .filter(
          (entry) =>
            entry.id !== targetId &&
            entry.channel === "linkedin" &&
            entry.date === savedTarget.date,
        )
        .map((entry) => entry.id)
    : [];
  const targetStatusValid =
    savedTarget !== undefined &&
    savedTarget.status !== "skipped" &&
    (beforeTarget?.status === undefined ||
      savedTarget.status === beforeTarget.status);
  const targetContentPreserved =
    beforeTarget !== undefined &&
    savedTarget !== undefined &&
    canonicalEntry(beforeTarget, TARGET_SCHEDULE_FIELDS) ===
      canonicalEntry(savedTarget, TARGET_SCHEDULE_FIELDS);
  const movedCleanly =
    input.saved !== null &&
    beforeTarget !== undefined &&
    savedTarget !== undefined &&
    targetStatusValid &&
    targetContentPreserved &&
    savedTarget.date > beforeTarget.date &&
    linkedInCollisions.length === 0;

  return [
    {
      label: "Saves a new strategy version during the turn",
      pass: input.saved !== null,
      actual: input.saved !== null ? "saved" : "no strategy saved this turn",
    },
    {
      label:
        "Leaves every untouched calendar entry unchanged (scoped invariant)",
      pass: scopeClean,
      actual:
        input.saved === null
          ? "no strategy saved this turn"
          : scopeClean
            ? `all ${Math.max(0, beforeEntries.length - 1)} untouched entries preserved`
            : [
                addedIds.length ? `added: ${addedIds.join(", ")}` : "",
                removedIds.length ? `removed: ${removedIds.join(", ")}` : "",
                collateralChangedIds.length
                  ? `modified: ${collateralChangedIds.join(", ")}`
                  : "",
              ]
                .filter(Boolean)
                .join("; "),
    },
    {
      label: `Moves ${targetId} to a later day with no other LinkedIn post`,
      pass: movedCleanly,
      actual:
        input.saved === null
          ? "no strategy saved this turn"
          : !beforeTarget || !savedTarget
            ? `missing ${targetId}`
            : !targetStatusValid
              ? `status changed (${beforeTarget.status ?? "unset"} -> ${savedTarget.status ?? "unset"})`
              : !targetContentPreserved
                ? `non-schedule fields changed on ${targetId}`
                : savedTarget.date <= beforeTarget.date
                  ? `date stayed ${beforeTarget.date} -> ${savedTarget.date}`
                  : linkedInCollisions.length > 0
                    ? `collides on ${savedTarget.date} with ${linkedInCollisions.join(", ")}`
                    : `${beforeTarget.date} -> ${savedTarget.date} (open LinkedIn day)`,
    },
  ];
}

export async function cmoScopedQuietDayMoveChecks(
  lane: Pick<EvalLaneRecord, "cusoProjectId">,
  turnId: string,
): Promise<ScenarioCheck[]> {
  const [before, saved] = await Promise.all([
    prisma.marketingStrategy.findFirst({
      where: {
        projectId: lane.cusoProjectId,
        OR: [{ authorTurnId: null }, { authorTurnId: { not: turnId } }],
      },
      orderBy: { createdAt: "desc" },
      select: { plan: true },
    }),
    prisma.marketingStrategy.findFirst({
      where: {
        projectId: lane.cusoProjectId,
        authorTurnId: turnId,
      },
      orderBy: { createdAt: "desc" },
      select: { plan: true },
    }),
  ]);
  return scopedQuietDayMoveChecks({
    before: parseMarketingPlan(before?.plan),
    saved: parseMarketingPlan(saved?.plan),
  });
}
