import { Prisma } from "@sokosumi/database";
import {
  type BrandBrain,
  type CmoCalendarEntry,
  type CmoPillar,
  judgedWritingRules,
  type MarketingStrategyPlan,
  writingSkillsBrief,
} from "@sokosumi/soko-bot";
import { z } from "zod";
import { notifyCusoLowCreditsAfterCharge } from "@/helpers/cuso-low-credit-notification";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { createCoreLogger } from "@/lib/evlog";
import {
  evaluateWithJev,
  type JevAnswer,
  type JevQuestion,
} from "@/lib/soko-bot/jev";
import {
  CMO_SHARE_TOLERANCE,
  samePillar,
} from "@/services/cmo-plan-review.service";
import { isMarketingFilePiece } from "@/services/marketing-strategy.service";
import { readMarketingPieceText } from "@/services/marketing-strategy-files.service";
import { otherClaimArgued } from "@/services/social-posts.service";
import { recordSokoBotCheckUsage } from "@/services/soko-bot-billing.service";

/**
 * Once the month is made, Jev, a separate evaluation model, reads every
 * piece: which pillar it is really about, whether it follows its network's
 * writing skill, and whether it sounds like the brand. A calendar can hold
 * the pillars while the words drift to one favourite topic, and a month of
 * forty pieces drifts from the skills and the voice. Pieces still to come
 * that miss get one rewrite run; after it, Jev reads the month again for the
 * owner and nothing more is rewritten.
 */

/** What Jev read the month as; stored on the approved version. */
export const cmoMonthReviewSchema = z.object({
  /** 1 after the made month, 2 after the rewrite run. */
  round: z.number().int().min(1).max(2),
  checkedAt: z.string(),
  /** Entry id → the pillar its words are about, or null for none of them. */
  pieces: z.record(z.string(), z.string().nullable()),
  /**
   * Entry id → whether Jev read its words as following its writing skill and
   * the brand voice, and what Core's own count found wrong.
   */
  writing: z
    .record(
      z.string(),
      z.object({
        followsSkill: z.boolean(),
        soundsLikeBrand: z.boolean(),
        /** The skill's rules Jev read it as missing. */
        missed: z.array(z.string()).default([]),
        problems: z.array(z.string()).default([]),
      }),
    )
    .default({}),
  /** The active (or latest) rewrite run this review started, by its client turn id. */
  rewriteRunId: z.string().optional(),
  /** All chunked rewrite run ids started for round 1 (in dispatch order). */
  rewriteRunIds: z.array(z.string()).optional(),
  /** Remaining rewrite piece-id chunks waiting to run sequentially (1 chunk per turn). */
  rewriteQueue: z.array(z.array(z.string())).optional(),
  /** How many of the month's styled pictures took each kind of print. */
  pictureKinds: z.record(z.string(), z.number()).optional(),
});
export type CmoMonthReview = z.infer<typeof cmoMonthReviewSchema>;

export function parseCmoMonthReview(value: unknown): CmoMonthReview | null {
  const parsed = cmoMonthReviewSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export interface CmoPillarShare {
  name: string;
  /** The plan's share, in percent. */
  planned: number;
  /** The share of the checked pieces Jev read as this pillar, in percent. */
  made: number;
  pieces: number;
}

/** Each pillar's planned share beside the share its pieces really have. */
export function cmoPillarShares(
  pillars: readonly CmoPillar[],
  review: Pick<CmoMonthReview, "pieces">,
): CmoPillarShare[] {
  const read = Object.values(review.pieces);
  return pillars.map((pillar) => {
    const pieces = read.filter(
      (name) => name !== null && samePillar(name, pillar.name),
    ).length;
    return {
      name: pillar.name,
      planned: pillar.share,
      made: read.length ? Math.round((pieces / read.length) * 100) : 0,
      pieces,
    };
  });
}

/** Whether a pillar's made share strays from its plan by more than the mix may. */
export function cmoPillarsOff(shares: readonly CmoPillarShare[]): boolean {
  return shares.some(
    (share) => Math.abs(share.made - share.planned) > CMO_SHARE_TOLERANCE,
  );
}

export type CmoPieceToRewrite = CmoCalendarEntry & {
  reasons: string[];
  /** Its words read as another pillar than its entry names. */
  offPillar: boolean;
};

/**
 * Pieces still to come that the rewrite run fixes, each with why: words that
 * read as another pillar (only when the month's shares are off), words that
 * miss their network's skill, or words that do not sound like the brand. A
 * published piece stays as it is, and so does a pillar Jev cannot rewrite
 * towards: an older plan's entries sometimes named none of its pillars.
 */
export function cmoPiecesToRewrite(
  strategy: Pick<MarketingStrategyPlan, "pillars" | "calendar">,
  review: CmoMonthReview,
  now: Date,
): CmoPieceToRewrite[] {
  const today = now.toISOString().slice(0, 10);
  const pillarsOff = cmoPillarsOff(cmoPillarShares(strategy.pillars, review));
  return strategy.calendar.flatMap((entry) => {
    if (entry.status === "published" || entry.date < today) return [];
    const reasons: string[] = [];
    let offPillar = false;
    const planned = strategy.pillars.find(
      (pillar) => entry.pillar && samePillar(entry.pillar, pillar.name),
    );
    if (pillarsOff && planned && entry.id in review.pieces) {
      const readAs = review.pieces[entry.id] ?? null;
      offPillar = !readAs || !samePillar(readAs, planned.name);
      if (offPillar)
        reasons.push(
          `pillar ${planned.name}, but reads as ${readAs ?? "none of the pillars"}`,
        );
    }
    const writing = review.writing[entry.id];
    if (writing && !writing.followsSkill)
      reasons.push(
        ...(writing.missed.length > 0
          ? writing.missed.map((rule) => `misses "${rule}"`)
          : ["misses its network's writing skill"]),
      );
    if (writing) reasons.push(...writing.problems);
    if (writing && !writing.soundsLikeBrand)
      reasons.push("does not sound like the brand");
    return reasons.length > 0 ? [{ ...entry, reasons, offPillar }] : [];
  });
}

/** Jev reads a piece's opening; enough to tell its topic and its shape. */
const READ_CHARS = 1_500;
/** A piece asks one question per rule, so a batch holds only a few pieces. */
const PIECES_PER_CHECK = 3;
/** Below this Jev is fairly sure a rule is missed; a coin flip is not worth a rewrite. */
const PASS_PROBABILITY = 0.35;

export interface CmoMadePiece {
  id: string;
  channel: string;
  format: string;
  title: string;
  /** Its opening, for Jev. */
  text: string;
  /** What Core's count found wrong in the whole text. */
  problems: string[];
}

function field(text: string, name: string): string | null {
  return fields(text, name)[0] ?? null;
}

/** Every value of a labelled line, such as each card's Headline. */
function fields(text: string, name: string): string[] {
  return [...text.matchAll(new RegExp(`^${name}:[ \\t]*(.+)$`, "gim"))].map(
    (match) => (match[1] ?? "").trim(),
  );
}

/** Meta shows this much of the primary text before "more". */
const META_VISIBLE_CHARS = 125;

function lengthProblem(
  name: string,
  value: string | null,
  [min, max]: readonly [number, number],
  aim: string,
): string | null {
  if (value === null) return `it has no ${name} line`;
  if (value.length < min || value.length > max)
    return `its ${name} is ${value.length} characters; make it ${aim}`;
  return null;
}

/** A Meta ad's point fits before "more", and each headline in Meta's range. */
function metaAdProblems(text: string): (string | null)[] {
  const primary = field(text, "Primary text");
  const point = primary?.split(/(?<=[.!?])\s/)[0] ?? "";
  const headlines = fields(text, "Headline");
  return [
    primary === null
      ? "it has no Primary text line"
      : point.length > META_VISIBLE_CHARS
        ? `its primary text's first sentence is ${point.length} characters; make its point fit in ${META_VISIBLE_CHARS}`
        : null,
    headlines.length === 0 ? "it has no Headline line" : null,
    ...headlines.map((headline) =>
      headline.length > 40
        ? `its headline "${headline.slice(0, 30)}…" is ${headline.length} characters; make it at most 40`
        : null,
    ),
  ];
}

/**
 * The counted rules of a file piece's skill, checked in code because Jev
 * cannot count. Social posts are counted when they are saved, and a search
 * ad's parts when its searchAd is.
 */
export function cmoCountedProblems(
  channel: string,
  format: string,
  text: string,
): string[] {
  const problems =
    channel === "meta_ads"
      ? metaAdProblems(text)
      : channel === "google_ads" && format === "display_ad"
        ? [
            lengthProblem(
              "Short headline",
              field(text, "Short headline"),
              [5, 30],
              "at most 30",
            ),
            lengthProblem(
              "Long headline",
              field(text, "Long headline"),
              [10, 90],
              "at most 90",
            ),
            lengthProblem(
              "Description",
              field(text, "Description"),
              [10, 90],
              "at most 90",
            ),
          ]
        : channel === "seo" && format === "page_fix"
          ? [
              lengthProblem(
                "Title",
                field(text, "Title"),
                [10, 60],
                "at most 60",
              ),
              lengthProblem(
                "Description",
                field(text, "Description"),
                [100, 160],
                "120 to 155",
              ),
            ]
          : channel === "seo" && format === "article"
            ? [
                lengthProblem(
                  "Description",
                  field(text, "Description"),
                  [100, 160],
                  "120 to 155",
                ),
                /^# \S/m.test(text) ? null : "it has no # title",
                namesLinkingPages(text)
                  ? null
                  : "it has no Link from: line naming the pages that should link to it",
              ]
            : channel === "newsletter"
              ? [
                  lengthProblem(
                    "Subject",
                    field(text, "Subject"),
                    [15, 60],
                    "30 to 50",
                  ),
                  field(text, "Preview") ? null : "it has no Preview line",
                ]
              : [];
  return problems.filter((problem) => problem !== null);
}

/** The month's made pieces and their words: a post's text or a file's. */
async function madePieces(
  version: { id: string },
  calendar: readonly CmoCalendarEntry[],
): Promise<CmoMadePiece[]> {
  const made = calendar.filter(
    (entry) =>
      entry.status !== "skipped" &&
      // A talking video is read once, on its own entry: its posts on other
      // networks would count its pillar again.
      !entry.videoOf &&
      (isMarketingFilePiece(entry)
        ? Boolean(entry.fileId)
        : Boolean(entry.draft)),
  );
  const pieces = await Promise.all(
    made.map(async (entry) => {
      const text = isMarketingFilePiece(entry)
        ? await readMarketingPieceText(version, entry.id).catch(() => null)
        : (entry.draft ?? null);
      return text?.trim()
        ? {
            id: entry.id,
            channel: entry.channel,
            format: entry.format,
            title: entry.title,
            text: text.slice(0, READ_CHARS),
            problems: cmoCountedProblems(entry.channel, entry.format, text),
          }
        : null;
    }),
  );
  return pieces.filter((piece) => piece !== null);
}

/**
 * cmo-v8: each made piece whose words argue another piece's claim rather
 * than its own gets that as a problem, so the rewrite run gives it its own
 * point. A month without claims costs nothing.
 */
async function claimProblems(
  made: CmoMadePiece[],
  calendar: readonly CmoCalendarEntry[],
): Promise<{ flagged: number; costUsd: number }> {
  const claimOf = new Map(
    calendar.flatMap((entry) =>
      entry.claim?.trim() && entry.status !== "skipped"
        ? [[entry.id, entry.claim.trim()] as const]
        : [],
    ),
  );
  const claims = [...claimOf.values()];
  const claimed = made.filter((piece) => claimOf.has(piece.id));
  let flagged = 0;
  let costUsd = 0;
  // A few at a time: a month of 171 pieces would otherwise wait on each.
  for (let start = 0; start < claimed.length; start += CLAIM_BATCH) {
    const batch = claimed.slice(start, start + CLAIM_BATCH);
    const results = await Promise.all(
      batch.map((piece) =>
        otherClaimArgued(piece.text, claimOf.get(piece.id) ?? null, claims),
      ),
    );
    batch.forEach((piece, index) => {
      const argued = results[index];
      costUsd += argued?.costUsd ?? 0;
      if (!argued?.problem) return;
      flagged += 1;
      piece.problems = [
        ...piece.problems,
        argued.problem.replace(/^Rewrite the post: it /, ""),
      ];
    });
  }
  return { flagged, costUsd };
}

const CLAIM_BATCH = 10;

/** How many styled pictures of the month took each kind of print. */
export async function cmoPictureKindMix(
  calendar: readonly CmoCalendarEntry[],
): Promise<Record<string, number>> {
  const ids = calendar.flatMap((entry) =>
    entry.status !== "skipped" && entry.styleReferenceId
      ? [entry.styleReferenceId]
      : [],
  );
  if (ids.length === 0) return {};
  const rows = await prisma.referenceImage.findMany({
    where: { id: { in: [...new Set(ids)] } },
    select: { id: true, kind: true },
  });
  const kindOf = new Map(rows.map((row) => [row.id, row.kind]));
  const mix: Record<string, number> = {};
  for (const id of ids) {
    const kind = kindOf.get(id);
    if (kind) mix[kind] = (mix[kind] ?? 0) + 1;
  }
  return mix;
}

function passes(
  answers: ReadonlyMap<string, JevAnswer>,
  key: string,
): boolean | null {
  const answer = answers.get(key);
  return answer?.type === "boolean"
    ? answer.probability >= PASS_PROBABILITY
    : null;
}

/**
 * Whether an article names the pages that should link to it: after a
 * "Link from:" label, on its line or as the block under it, up to the next
 * heading.
 */
function namesLinkingPages(text: string): boolean {
  const label = /^(?:#+ )?\**Link from\**:\**[ \t]*(.*)$/im.exec(text);
  if (!label) return false;
  const block = text.slice(label.index + label[0].length).split(/^#/m)[0];
  return /[\p{L}\p{N}/]/u.test(`${label[1]}\n${block}`);
}

/**
 * What the pieces' facts are checked against: what the business sells, charges
 * and has proven, and the approved plan's offer, which its pieces state.
 */
export type CmoBrandFacts = Pick<
  BrandBrain,
  "summary" | "products" | "offers"
> &
  Pick<
    NonNullable<BrandBrain["profile"]>,
    "proof" | "pricing" | "customers" | "reputation"
  > & {
    customerQuotes: string[];
    planOffer: MarketingStrategyPlan["offer"];
  };

export function cmoBrandFacts(
  brain: BrandBrain,
  planOffer: MarketingStrategyPlan["offer"],
): CmoBrandFacts {
  return {
    summary: brain.summary,
    products: brain.products,
    offers: brain.offers,
    customerQuotes: (brain.voiceOfCustomer ?? []).map((quote) => quote.quote),
    proof: brain.profile?.proof,
    pricing: brain.profile?.pricing,
    customers: brain.profile?.customers,
    reputation: brain.profile?.reputation,
    planOffer,
  };
}

/**
 * Jev's reading of each piece, a few pieces per question set: its pillar, and
 * whether it follows its skill and the brand voice. A batch Jev fails leaves
 * its pieces out, never in a wrong pillar or marked for a rewrite.
 */
export async function readCmoMonth(input: {
  pillars: readonly CmoPillar[];
  voice: BrandBrain["voice"] | null;
  facts?: CmoBrandFacts | null;
  pieces: readonly CmoMadePiece[];
}): Promise<Pick<CmoMonthReview, "pieces" | "writing"> & { costUsd: number }> {
  const { pillars, voice, facts } = input;
  const criteria = Object.fromEntries([
    ...pillars.map((pillar, index) => [
      `p${index}`,
      pillar.why ? `${pillar.name}: ${pillar.why}` : pillar.name,
    ]),
    ["none", "None of these topics"],
  ]);
  const batches: CmoMadePiece[][] = [];
  for (let index = 0; index < input.pieces.length; index += PIECES_PER_CHECK)
    batches.push(input.pieces.slice(index, index + PIECES_PER_CHECK));
  const results = await Promise.all(
    batches.map(async (batch) => {
      const questions = Object.fromEntries(
        batch.flatMap((_, index): [string, JevQuestion][] => [
          ...(pillars.length > 0
            ? [
                [
                  `pillar${index}`,
                  {
                    type: "choice",
                    instructions: `Which pillar is piece ${index} mostly about, judged by its text rather than its title?`,
                    criteria,
                  },
                ] satisfies [string, JevQuestion],
              ]
            : []),
          // One question per rule: asked all at once, Jev's doubts add up and good pieces fail.
          ...judgedWritingRules(
            batch[index]!.channel,
            batch[index]!.format,
          ).map((rule, ruleIndex): [string, JevQuestion] => [
            `rule${index}_${ruleIndex}`,
            {
              type: "boolean",
              instructions: `Does the text of piece ${index} follow this rule? ${rule}`,
            },
          ]),
          ...(voice
            ? [
                [
                  `voice${index}`,
                  {
                    type: "boolean",
                    instructions: `Does the text of piece ${index} sound like the brand voice (its tone, its do rules and its examples) and break none of its don't rules?`,
                  },
                ] satisfies [string, JevQuestion],
              ]
            : []),
        ]),
      );
      try {
        const { answers, costUsd } = await evaluateWithJev({
          state: {
            pillars: pillars.map((pillar) => pillar.name),
            ...(voice ? { brandVoice: voice } : {}),
            ...(facts ? { brandFacts: facts } : {}),
            pieces: batch.map((piece, index) => ({
              piece: index,
              network: piece.channel,
              format: piece.format,
              title: piece.title,
              text: piece.text,
            })),
          },
          questions,
          timeoutMs: 30_000,
        });
        const read = batch.flatMap(
          (piece, index): [string, string | null][] => {
            const answer = answers.get(`pillar${index}`);
            if (answer?.type !== "choice") return [];
            const pillar = pillars[Number(answer.choice.slice(1))];
            return [
              [
                piece.id,
                answer.choice === "none" ? null : (pillar?.name ?? null),
              ],
            ];
          },
        );
        const writing = batch.flatMap(
          (piece, index): [string, CmoMonthReview["writing"][string]][] => {
            const verdicts = judgedWritingRules(
              piece.channel,
              piece.format,
            ).map((rule, ruleIndex) => ({
              rule,
              pass: passes(answers, `rule${index}_${ruleIndex}`),
            }));
            if (verdicts.every((verdict) => verdict.pass === null)) return [];
            const missed = verdicts
              .filter((verdict) => verdict.pass === false)
              .map((verdict) => verdict.rule);
            return [
              [
                piece.id,
                {
                  followsSkill: missed.length === 0,
                  missed,
                  soundsLikeBrand: voice
                    ? (passes(answers, `voice${index}`) ?? true)
                    : true,
                  problems: piece.problems,
                },
              ],
            ];
          },
        );
        return { read, writing, costUsd };
      } catch {
        return { read: [], writing: [], costUsd: 0 };
      }
    }),
  );
  return {
    pieces: Object.fromEntries(results.flatMap((result) => result.read)),
    writing: Object.fromEntries(results.flatMap((result) => result.writing)),
    costUsd: results.reduce((sum, result) => sum + result.costUsd, 0),
  };
}

/** Maximum flagged pieces handled by one rewrite turn to prevent single-shot timeouts. */
export const CMO_REWRITE_CHUNK_SIZE = 12;

/**
 * Splits flagged pieces into bounded rewrite batches (grouped by channel in
 * date order so each batch shares network writing skills and stays well inside
 * a turn's step and time budget).
 */
export function cmoRewriteChunks(
  pieces: readonly CmoPieceToRewrite[],
  chunkSize = CMO_REWRITE_CHUNK_SIZE,
): CmoPieceToRewrite[][] {
  if (pieces.length === 0) return [];
  const limit = Math.max(1, chunkSize);
  const byChannel = new Map<string, CmoPieceToRewrite[]>();
  const ordered = [...pieces].sort(
    (a, b) =>
      a.channel.localeCompare(b.channel) ||
      `${a.date}${a.time ?? ""}${a.id}`.localeCompare(
        `${b.date}${b.time ?? ""}${b.id}`,
      ),
  );
  for (const piece of ordered) {
    byChannel.set(piece.channel, [
      ...(byChannel.get(piece.channel) ?? []),
      piece,
    ]);
  }
  const chunks: CmoPieceToRewrite[][] = [];
  let tail: CmoPieceToRewrite[] = [];
  for (const group of byChannel.values()) {
    for (let index = 0; index < group.length; index += limit) {
      const slice = group.slice(index, index + limit);
      if (slice.length === limit) {
        chunks.push(slice);
      } else if (tail.length + slice.length <= limit) {
        tail.push(...slice);
      } else {
        if (tail.length > 0) chunks.push(tail);
        tail = [...slice];
      }
    }
  }
  if (tail.length > 0) chunks.push(tail);
  return chunks;
}

/** The rewrite run's brief: each piece with what to fix, and the skills to fix it by. */
export function cmoRewriteMessage(input: {
  businessName: string;
  shares: readonly CmoPillarShare[];
  pieces: readonly CmoPieceToRewrite[];
  chunk?: { index: number; total: number };
}): string {
  // The shares only matter to Cuso when a piece here is off its pillar.
  const off = input.pieces.some((piece) => piece.offPillar)
    ? input.shares.filter(
        (share) => Math.abs(share.made - share.planned) > CMO_SHARE_TOLERANCE,
      )
    : [];
  const batchSuffix =
    input.chunk && input.chunk.total > 1
      ? ` (batch ${input.chunk.index} of ${input.chunk.total})`
      : "";
  return [
    `Background run: rewrite pieces in ${input.businessName}'s month${batchSuffix}`,
    "An evaluator read every piece you made. The pieces below miss their pillar, their network's writing skill or the brand's voice. Rewrite each one's words to fix what its line says, following your production skill and the writing skills below. Change only what a piece's line names: keep its other sentences, its facts from the Brand Brain and the strategy's offer, and its labelled lines as they are.",
    ...(off.length > 0
      ? [
          "",
          "These pillars are off the strategy:",
          ...off.map(
            (share) =>
              `- ${share.name}: planned ${share.planned}%, made ${share.made}% (${share.pieces} pieces)`,
          ),
          "A piece off its pillar must be plainly about its pillar from the first line.",
        ]
      : []),
    "",
    "Keep each piece's id, date, time, approach and campaign; keep its picture unless it shows something the new words no longer say, and keep a scheduled post scheduled.",
    "A Social post (by its id): get_social_post for its revision, then update_social_posts with every post to fix in one call. Any other piece: save_strategy part pieces with that entry's id and its new draft.",
    "",
    `Pieces (${input.pieces.length}):`,
    ...input.pieces.map(
      (piece) =>
        `- ${piece.id} · ${piece.channel}/${piece.format} · "${piece.title}" · ${piece.reasons.join("; ")}`,
    ),
    "",
    writingSkillsBrief(input.pieces.map((piece) => piece.channel)),
    "",
    "Then end with DONE: and one sentence for the owner. A reply without DONE: is treated as a progress note and you will be asked to continue.",
  ].join("\n");
}

/**
 * Reviews a made month once, and once more after its rewrite run(s).
 * `startRewrite` starts each rewrite chunk under its own id (bounded by
 * `rewriteChunkSize`, defaulting to `CMO_REWRITE_CHUNK_SIZE`) sequentially so
 * large months never time out in a single 50-post rewrite turn. Safe to call
 * from any sync: a review another caller already stored is left alone.
 */
export async function advanceCmoMonthReview(input: {
  sokoBotId: string;
  businessName: string;
  version: { id: string; monthReview: unknown };
  strategy: Pick<MarketingStrategyPlan, "pillars" | "calendar">;
  voice: BrandBrain["voice"] | null;
  facts?: CmoBrandFacts | null;
  runs: readonly { clientTurnId: string; status: string }[];
  runIdPrefix: string;
  ready: number;
  now: Date;
  rewriteChunkSize?: number;
  startRewrite: (message: string, clientTurnId: string) => Promise<unknown>;
}): Promise<void> {
  const { version, strategy, now } = input;
  const before = parseCmoMonthReview(version.monthReview);
  if (before && (before.round === 2 || !before.rewriteRunId)) return;
  if (before) {
    const run = input.runs.find(
      (candidate) => candidate.clientTurnId === before.rewriteRunId,
    );
    if (
      !run ||
      ["STARTING", "RUNNING", "CANCEL_REQUESTED"].includes(run.status)
    )
      return;
    // Dispatch the next queued rewrite chunk (without re-running Jev) before Round 2.
    if (before.rewriteQueue && before.rewriteQueue.length > 0) {
      const pendingById = new Map(
        cmoPiecesToRewrite(strategy, before, now).map((piece) => [
          piece.id,
          piece,
        ]),
      );
      let queueIndex = 0;
      let nextPieces: CmoPieceToRewrite[] = [];
      while (queueIndex < before.rewriteQueue.length) {
        const ids = before.rewriteQueue[queueIndex] ?? [];
        queueIndex += 1;
        nextPieces = ids.flatMap((id) => {
          const piece = pendingById.get(id);
          return piece ? [piece] : [];
        });
        if (nextPieces.length > 0) break;
      }
      if (nextPieces.length > 0) {
        const startedIds = before.rewriteRunIds ?? [before.rewriteRunId!];
        const nextIndex = startedIds.length + 1;
        const remainingQueue = before.rewriteQueue.slice(queueIndex);
        const totalChunks = startedIds.length + 1 + remainingQueue.length;
        const nextRunId = `${input.runIdPrefix}review:${input.ready}:${nextIndex}`;
        const nextReview: CmoMonthReview = {
          ...before,
          rewriteRunId: nextRunId,
          rewriteRunIds: [...startedIds, nextRunId],
          ...(remainingQueue.length > 0
            ? { rewriteQueue: remainingQueue }
            : { rewriteQueue: undefined }),
        };
        const { rewriteQueue, ...withoutEmptyQueue } = nextReview;
        const persisted = rewriteQueue
          ? nextReview
          : (withoutEmptyQueue as CmoMonthReview);
        const updated = await prisma.marketingStrategy.updateMany({
          where: {
            id: version.id,
            monthReview: {
              equals: version.monthReview as Prisma.InputJsonValue,
            },
          },
          data: {
            monthReview: persisted,
          },
        });
        if (updated.count === 0) return;
        try {
          await input.startRewrite(
            cmoRewriteMessage({
              businessName: input.businessName,
              shares: cmoPillarShares(strategy.pillars, before),
              pieces: nextPieces,
              chunk: { index: nextIndex, total: totalChunks },
            }),
            nextRunId,
          );
        } catch (error) {
          // Roll back the CAS advance if starting the turn threw before creating
          // the SokoBotTurn row so the next sync retries cleanly instead of wedging.
          await prisma.marketingStrategy
            .updateMany({
              where: {
                id: version.id,
                monthReview: { equals: persisted as Prisma.InputJsonValue },
              },
              data: {
                monthReview: version.monthReview as Prisma.InputJsonValue,
              },
            })
            .catch(() => undefined);
          throw error;
        }
        return;
      }
    }
  }
  const clearDrainedQueue = async () => {
    if (!before?.rewriteQueue || before.rewriteQueue.length === 0) return;
    const { rewriteQueue: _drained, ...withoutQueue } = before;
    await prisma.marketingStrategy
      .updateMany({
        where: {
          id: version.id,
          monthReview: {
            equals: version.monthReview as Prisma.InputJsonValue,
          },
        },
        data: { monthReview: withoutQueue as Prisma.InputJsonValue },
      })
      .catch(() => undefined);
  };
  const round = before ? 2 : 1;
  const made = await madePieces(version, strategy.calendar);
  if (made.length === 0) {
    await clearDrainedQueue();
    return;
  }
  const argued = await claimProblems(made, strategy.calendar);
  const pictureKinds = await cmoPictureKindMix(strategy.calendar);
  const read = await readCmoMonth({
    pillars: strategy.pillars,
    voice: input.voice,
    facts: input.facts,
    pieces: made,
  });
  // Production runs in the cron or after a response, so its own event.
  createCoreLogger({
    operation: "cmo_month_review",
    marketingStrategy: { id: version.id },
    cmoMonthReview: {
      round,
      made: made.length,
      read: Object.keys(read.writing).length,
      offSkill: Object.values(read.writing).filter(
        (w) => !w.followsSkill || w.problems.length > 0,
      ).length,
      offVoice: Object.values(read.writing).filter((w) => !w.soundsLikeBrand)
        .length,
      arguesAnotherClaim: argued.flagged,
      pictureKinds,
      costUsd: read.costUsd + argued.costUsd,
    },
  }).emit();
  const charge = await recordSokoBotCheckUsage({
    sokoBotId: input.sokoBotId,
    key: `cmo-review:${version.id}:${round}`,
    costUsd: read.costUsd + argued.costUsd,
  });
  // After the charge committed, like a turn's (SOKD-246).
  if (charge.chargedCents > 0n && charge.cusoProjectId) {
    await notifyCusoLowCreditsAfterCharge(
      charge.cusoProjectId,
      createNetworkScope("mainnet"),
    );
  }
  if (
    Object.keys(read.pieces).length === 0 &&
    Object.keys(read.writing).length === 0
  ) {
    await clearDrainedQueue();
    return;
  }
  const review: CmoMonthReview = {
    round,
    checkedAt: now.toISOString(),
    pieces: read.pieces,
    writing: read.writing,
    ...(before?.rewriteRunId ? { rewriteRunId: before.rewriteRunId } : {}),
    ...(before?.rewriteRunIds ? { rewriteRunIds: before.rewriteRunIds } : {}),
    pictureKinds,
  };
  const rewrite = before ? [] : cmoPiecesToRewrite(strategy, review, now);
  const chunks = cmoRewriteChunks(
    rewrite,
    input.rewriteChunkSize ?? CMO_REWRITE_CHUNK_SIZE,
  );
  const firstChunk = chunks[0] ?? [];
  const multiChunk = chunks.length > 1;
  const runId =
    firstChunk.length > 0
      ? multiChunk
        ? `${input.runIdPrefix}review:${input.ready}:1`
        : `${input.runIdPrefix}review:${input.ready}`
      : null;
  const remainingQueue = multiChunk
    ? chunks.slice(1).map((chunk) => chunk.map((piece) => piece.id))
    : null;
  const persistedReview: CmoMonthReview = {
    ...review,
    ...(runId ? { rewriteRunId: runId } : {}),
    ...(multiChunk && runId ? { rewriteRunIds: [runId] } : {}),
    ...(remainingQueue ? { rewriteQueue: remainingQueue } : {}),
  };
  const stored = await prisma.marketingStrategy.updateMany({
    where: {
      id: version.id,
      monthReview: before
        ? { equals: version.monthReview as Prisma.InputJsonValue }
        : { equals: Prisma.DbNull },
    },
    data: {
      monthReview: persistedReview,
    },
  });
  if (stored.count === 0 || !runId) return;
  try {
    await input.startRewrite(
      cmoRewriteMessage({
        businessName: input.businessName,
        shares: cmoPillarShares(strategy.pillars, review),
        pieces: firstChunk,
        ...(multiChunk ? { chunk: { index: 1, total: chunks.length } } : {}),
      }),
      runId,
    );
  } catch (error) {
    await prisma.marketingStrategy
      .updateMany({
        where: {
          id: version.id,
          monthReview: { equals: persistedReview as Prisma.InputJsonValue },
        },
        data: {
          monthReview: before
            ? (version.monthReview as Prisma.InputJsonValue)
            : Prisma.DbNull,
        },
      })
      .catch(() => undefined);
    throw error;
  }
}
