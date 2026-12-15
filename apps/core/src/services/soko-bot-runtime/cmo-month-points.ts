import {
  type BrandBrain,
  type CmoCalendarEntry,
  getSokoBotVersion,
  type MarketingStrategyPlan,
  cmoMarksPoints as versionMarksPoints,
} from "@sokosumi/soko-bot";
import { generateText, Output } from "ai";
import { z } from "zod";
import { rethrowAiGatewayFailure } from "@/lib/ai-gateway-budget";
import { modelCallTelemetryFor } from "@/lib/soko-bot/model-call-roles";
import { type sokoBotModelRequest } from "@/lib/soko-bot/model-policy";
import { reasoningOptions } from "@/lib/soko-bot/reasoning-effort";
import { compactBrandBrainForWriter } from "@/services/brand-brain.service";
import { cmoPieceIsTalking } from "@/services/cmo-media-maker.service";
import {
  isCmoNewsSlot,
  weeklyFeedChannel,
  withinCopyWeek,
} from "@/services/cmo-post-formats";

/**
 * cmo-v20: Core gives every piece of the month the one point it argues before
 * the writer's chunks run, and marks the offer pieces the funnel promises.
 * entry.fyi's cmo-v15 month (2026-11-22): 112 of 151 entries had no claim,
 * the chunks ran at once without seeing each other, and "you approve what
 * goes live" carried 18 of 96 X posts while 2 carried the offer's link.
 */

/** Whether a Cuso version's writer gives each piece its point (cmo-v20). */
export function cmoMarksPoints(versionId: string | null | undefined): boolean {
  return versionMarksPoints(getSokoBotVersion(versionId).skills);
}

/** Offer pieces a week on each network the funnel's action stage names. */
export const CMO_OFFER_PIECES_PER_WEEK = 1;

/** Networks whose post carries its link in the first comment. */
const LINK_IN_COMMENT = new Set(["x", "linkedin", "facebook"]);
/** Networks whose post points to the link in the profile's bio. */
const LINK_IN_BIO = new Set(["instagram", "tiktok"]);

const ACTION_STAGES = new Set(["action", "conversion"]);
const OFFER_APPROACHES = ["promotional", "product-led"];
const SCOPED_OFFER_SIGNAL_RE =
  /\b(?:(?:free|\d+-day)\s+trial|start\s+(?:a|your)\s+(?:free\s+)?(?:trial|account|plan)|sign[\s-]*up|signup|cta|call\s+to\s+action|(?:the|our|this|new|launch|special|pricing|limited[\s-]*time|intro(?:ductory)?)\s+offer|offer\s+(?:cta|link|page|code)|discount|promo(?:\s+code)?|waitlist|register\s+now)\b/gi;
const VERB_NEGATION_PREFIX_RE =
  /\b(?:don'?t|do\s+not|doesn'?t|does\s+not|never|avoid(?:ing)?|skip(?:ping)?|omit(?:ting)?|drop(?:ping)?)\b[^.!?\n;]{0,60}$/i;
const PHRASE_NEGATION_PREFIX_RE = /\b(?:no|not|without)\b[^.!?\n;,]{0,45}$/i;

type Entry = CmoCalendarEntry;

/**
 * On a scoped mid-month patch, only promotional entries or entries whose own
 * brief/claim explicitly asks for an offer/trial/signup/CTA (and not under
 * a negated instruction) carry the offer CTA.
 */
export function cmoEntryRequestsOffer(
  entry: Pick<Entry, "approach" | "brief" | "claim">,
): boolean {
  if (entry.approach === "promotional") return true;
  const text = [entry.brief, entry.claim]
    .filter(
      (part): part is string =>
        typeof part === "string" && part.trim().length > 0,
    )
    .join("\n");
  if (text.length === 0) return false;
  for (const match of text.matchAll(SCOPED_OFFER_SIGNAL_RE)) {
    const prefix = text.slice(0, match.index ?? 0);
    if (
      VERB_NEGATION_PREFIX_RE.test(prefix) ||
      PHRASE_NEGATION_PREFIX_RE.test(prefix)
    ) {
      continue;
    }
    return true;
  }
  return false;
}

function live(entry: Entry): boolean {
  return entry.status !== "skipped" && entry.status !== "published";
}

/** A piece the writer writes words for itself: not a video's copy. */
function ownPiece(entry: Entry): boolean {
  return live(entry) && !entry.videoOf && !cmoPieceIsTalking(entry);
}

function weekOf(date: string, start: string): number {
  const days =
    (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) /
    86_400_000;
  return Math.floor(days / 7);
}

/**
 * The pieces that carry the offer, the same set on every call: on each
 * network of the funnel's action stage, CMO_OFFER_PIECES_PER_WEEK a week,
 * promotional and product-led pieces first, on different days.
 * When `scoped` is true (mid-month patch), restricts selection to entries
 * that explicitly ask for an offer CTA (`cmoEntryRequestsOffer`).
 */
export function cmoOfferPieceIds(
  strategy: Pick<MarketingStrategyPlan, "funnel" | "calendar">,
  options?: { scoped?: boolean; onlyIds?: ReadonlySet<string> },
): Set<string> {
  const channels = new Set(
    (strategy.funnel ?? [])
      .filter((stage) => ACTION_STAGES.has(stage.stage))
      .flatMap((stage) => stage.channels ?? [])
      .filter(
        (channel) => LINK_IN_COMMENT.has(channel) || LINK_IN_BIO.has(channel),
      ),
  );
  const pieces = strategy.calendar.filter(
    (entry) =>
      ownPiece(entry) &&
      !isCmoNewsSlot(entry) &&
      channels.has(entry.channel) &&
      (!options?.onlyIds || options.onlyIds.has(entry.id)) &&
      (!options?.scoped || cmoEntryRequestsOffer(entry)),
  );
  const start = pieces.map((entry) => entry.date).sort()[0];
  if (!start) return new Set();
  const groups = new Map<string, Entry[]>();
  for (const entry of pieces) {
    const key = `${entry.channel}:${weekOf(entry.date, start)}`;
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  const rank = (entry: Entry) => {
    const at = OFFER_APPROACHES.indexOf(entry.approach ?? "");
    return at === -1 ? OFFER_APPROACHES.length : at;
  };
  const picked = new Set<string>();
  for (const group of groups.values()) {
    const ordered = [...group].sort(
      (a, b) =>
        rank(a) - rank(b) ||
        `${a.date}${a.time ?? ""}${a.id}`.localeCompare(
          `${b.date}${b.time ?? ""}${b.id}`,
        ),
    );
    const days = new Set<string>();
    for (const pass of [true, false])
      for (const entry of ordered) {
        if (days.size >= CMO_OFFER_PIECES_PER_WEEK) break;
        if (picked.has(entry.id) || (pass && days.has(entry.date))) continue;
        picked.add(entry.id);
        days.add(entry.date);
      }
  }
  return picked;
}

/** What an offer piece is told: the action, and where its link goes. */
export function cmoOfferLine(
  channel: string,
  offer: MarketingStrategyPlan["offer"],
): string {
  const net = channel.trim().toLowerCase();
  const action = offer?.action?.trim() || "the offer's action";
  if (LINK_IN_COMMENT.has(net)) {
    const location =
      net === "x"
        ? "in the reply (NEVER say 'first comment' on X)"
        : net === "facebook"
          ? "in the comments"
          : "in the first comment";
    return `offer piece: choose offerDestination from the numbered destinations FIRST. Core puts its exact URL ${location}. Write one invitation that matches that page. Aim for "${action}" only if the page delivers it. Leave firstComment null.`;
  }
  if (LINK_IN_BIO.has(net))
    return `offer piece: weave in one natural call to action for "${action}" pointing to the link in bio (do not repeat the CTA twice or narrate homepage button clicks)`;
  return `offer piece: weave in one natural call to action for "${action}" (do not repeat the CTA twice or narrate homepage button clicks)`;
}

export function cmoOfferDestination(
  channel: string,
  selection: number | null,
  destinations: readonly { url: string; kind: string }[],
  firstComment: string | null,
): string | null {
  if (!LINK_IN_COMMENT.has(channel.toLowerCase())) return firstComment;
  if (selection !== null) return destinations[selection - 1]?.url ?? null;
  const href = firstComment && URL.parse(firstComment.trim())?.href;
  if (!href) return null;
  return destinations.find((d) => URL.parse(d.url)?.href === href)?.url ?? null;
}

/** Why an offer piece as written misses its link, or null. */
export function cmoOfferLinkProblem(
  channel: string,
  written: { draft: string | null; firstComment: string | null },
): string | null {
  if (!written.draft?.trim()) return null;
  const net = channel.trim().toLowerCase();
  if (
    LINK_IN_COMMENT.has(net) &&
    !/https?:\/\//.test(written.firstComment ?? "")
  )
    return "It is an offer piece: put the link in firstComment by choosing the matching offerDestination number. Match the invitation to that page.";
  if (LINK_IN_BIO.has(net) && !/\bbio\b/i.test(written.draft))
    return "It is an offer piece: end with the offer's action and say the link is in the bio.";
  return null;
}

/** How often one point may lead pieces on one network in the month. */
export function cmoPointCap(networkPieces: number): number {
  return Math.min(3, Math.max(2, Math.ceil(networkPieces / 24)));
}

function key(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const pointsSchema = z.object({
  facts: z.array(z.object({ id: z.string(), fact: z.string() })),
  points: z.array(
    z.object({
      id: z.string(),
      pillar: z.string(),
      factId: z.string(),
      point: z.string(),
    }),
  ),
  pieces: z.array(z.object({ id: z.string(), point: z.string() })),
});

/** An industry research item a point may rest on (cmo-v21). */
export interface CmoIndustryFact {
  id: string;
  point: string;
  sourceUrl: string;
}

/** Longest a claim may be (the calendar's short text). */
const CLAIM_MAX = 400;

/**
 * cmo-v21: a point resting on an industry item carries its source, so the
 * writer and the review see where it comes from: its address when it fits,
 * its id otherwise.
 */
export function cmoSourcedPoints(
  points: readonly CmoPoint[],
  industry: readonly CmoIndustryFact[],
): CmoPoint[] {
  const byId = new Map(industry.map((item) => [item.id, item]));
  return points.map((point) => {
    const item = byId.get(point.factId.trim());
    if (!item) return point;
    const withUrl = `${point.point} (source: ${item.sourceUrl})`;
    return {
      ...point,
      point:
        withUrl.length <= CLAIM_MAX
          ? withUrl
          : `${point.point} (source: ${item.id})`,
    };
  });
}

/** A point of the month and the id of the one fact it rests on. */
export interface CmoPoint {
  id: string;
  pillar: string;
  factId: string;
  point: string;
}

/**
 * Each piece's point from the model's picks, held to cmoPointCap per
 * network by the fact it rests on: the model words one fact as several
 * points ("You approve what goes live", "Nothing changes until you say
 * yes") and quotes it from several Brand Brain sentences, so it first lists
 * each fact once and every point names its fact's id. A piece over the cap
 * moves to the least used point of its pillar, then of the month.
 */
export function cmoCapPoints(input: {
  calendar: readonly Entry[];
  points: readonly CmoPoint[];
  picks: ReadonlyMap<string, string>;
}): Map<string, string> {
  const byId = new Map(input.points.map((point) => [point.id, point]));
  const count = new Map<string, number>();
  const globalCount = new Map<string, number>();
  const weekUsed = new Set<string>();
  const feedDates = new Map<string, string[]>();
  const alreadyUsed = (entry: Entry, point: CmoPoint) =>
    weeklyFeedChannel(entry.channel) &&
    [point.factId, point.point].some((value) =>
      feedDates
        .get(key(value))
        ?.some((date) => withinCopyWeek(entry.date, date)),
    );
  const pieces = input.calendar.filter(ownPiece);
  const start = pieces.map((entry) => entry.date).sort()[0];
  const weekKeyOf = (channel: string, date: string, fact: string) =>
    `${channel}|${start ? weekOf(date, start) : 0}|${key(fact)}`;
  const used = (channel: string, fact: string) =>
    count.get(`${channel}|${key(fact)}`) ?? 0;
  const globalUsed = (fact: string) => globalCount.get(key(fact)) ?? 0;
  const bump = (channel: string, date: string, fact: string, claim: string) => {
    if (weeklyFeedChannel(channel)) {
      for (const value of new Set([key(fact), key(claim)]))
        feedDates.set(value, [...(feedDates.get(value) ?? []), date]);
    }
    const fk = key(fact);
    count.set(`${channel}|${fk}`, used(channel, fact) + 1);
    globalCount.set(fk, globalUsed(fact) + 1);
    weekUsed.add(weekKeyOf(channel, date, fact));
  };
  const onNetwork = new Map<string, number>();
  for (const entry of pieces)
    onNetwork.set(entry.channel, (onNetwork.get(entry.channel) ?? 0) + 1);
  // A claim already taken counts by its own words, or its point's fact.
  const factOf = new Map(
    input.points.map((point) => [key(point.point), point.factId]),
  );
  for (const entry of pieces)
    if (entry.claim?.trim())
      bump(
        entry.channel,
        entry.date,
        factOf.get(key(entry.claim)) ?? entry.claim,
        entry.claim,
      );
  const claims = new Map<string, string>();
  for (const entry of pieces) {
    if (entry.claim?.trim()) continue;
    const picked = byId.get(input.picks.get(entry.id) ?? "");
    if (!picked) continue;
    const cap = cmoPointCap(onNetwork.get(entry.channel) ?? 0);
    const pickedInWeek = weekUsed.has(
      weekKeyOf(entry.channel, entry.date, picked.factId),
    );
    const open = input.points
      .filter(
        (point) =>
          used(entry.channel, point.factId) < cap && !alreadyUsed(entry, point),
      )
      .sort(
        (a, b) =>
          Number(b.pillar === picked.pillar) -
            Number(a.pillar === picked.pillar) ||
          Number(weekUsed.has(weekKeyOf(entry.channel, entry.date, a.factId))) -
            Number(
              weekUsed.has(weekKeyOf(entry.channel, entry.date, b.factId)),
            ) ||
          globalUsed(a.factId) - globalUsed(b.factId) ||
          used(entry.channel, a.factId) - used(entry.channel, b.factId),
      );
    const pickedOk =
      !alreadyUsed(entry, picked) &&
      used(entry.channel, picked.factId) < cap &&
      (!pickedInWeek ||
        open.every((candidate) =>
          weekUsed.has(weekKeyOf(entry.channel, entry.date, candidate.factId)),
        ));
    const point = pickedOk ? picked : open[0];
    if (!point) continue;
    claims.set(entry.id, point.point);
    bump(entry.channel, entry.date, point.factId, point.point);
  }
  return claims;
}

/** The pieces that still need a point: social pieces without a claim. */
export function cmoUnclaimed(calendar: readonly Entry[]): Entry[] {
  return calendar.filter((entry) => ownPiece(entry) && !entry.claim?.trim());
}

/** The points call's instructions and the month it plans. */
export function cmoPointsPrompt(
  strategy: MarketingStrategyPlan,
  brain: BrandBrain | null,
  proof: readonly string[],
  only: ReadonlySet<string>,
  /** cmo-v21: the industry research's items, facts a point may rest on with their source. */
  industry: readonly CmoIndustryFact[] = [],
): { system: string; prompt: string } {
  const open = cmoUnclaimed(strategy.calendar).filter((entry) =>
    only.has(entry.id),
  );
  const taken = strategy.calendar
    .filter((entry) => ownPiece(entry) && entry.claim?.trim())
    .map(
      (entry) => `- ${entry.channel} · ${entry.pillar ?? ""}: ${entry.claim}`,
    );
  const networks = new Map<string, number>();
  for (const entry of strategy.calendar.filter(ownPiece))
    networks.set(entry.channel, (networks.get(entry.channel) ?? 0) + 1);
  return {
    system: [
      "You plan what each piece of a month of marketing argues, before anyone writes it.",
      "A point is one sentence a reader can agree or disagree with, built on one fact from the Brand Brain or the offer: a feature by its name, a price, a number, a customer, a date, a decision the business made. Never a topic and never the title again. Never invent a fact.",
      "First list the facts: every distinct fact the Brand Brain and the offer hold that a piece could rest on, each once with an id. The Brand Brain often says one thing in several places ('You approve what goes live', 'Suggested changes wait for your approval'): that is one fact, listed once.",
      "Then list the points pillar by pillar, as many different ones as each pillar's pieces need, each naming the id of the one fact it rests on. Points on one fact are one message in other words, so a pillar needs as many facts as messages. The offer's proof lines are facts like any other, not a message for every piece.",
      `Then give every listed piece the id of its point. One fact leads at most ${[
        ...networks,
      ]
        .map(([channel, n]) => `${cmoPointCap(n)} pieces on ${channel}`)
        .join(
          ", ",
        )} in the month, counting the claims already taken, and never two pieces of one network in the same week. Across X, Instagram and LinkedIn combined, use a fact only once in seven days. Choose a different documented event, number or workflow step for each piece. A piece's point belongs to its pillar and suits its title and approach.`,
      ...(industry.length > 0
        ? [
            "The industry research's items (i1, i2, …) are facts about the buyers' world, each from its source: list them among the facts under their own ids. Most points of helpful pieces (educational and the like) rest on one of them: what a buyer can do in their own work, what a piece of news or a trend means for them, a common mistake and its lesson. A point about the industry rests only on an item and never adds a number, a study or a date the item does not give; a point about the product rests only on the Brand Brain.",
          ]
        : []),
      "A LinkedIn piece's point rests on a story (a named customer, the founder or the team did something and something came of it), a result, or a decision the business made and why; a feature alone is not enough there. When those run out, a number from the business worked out for the reader.",
    ].join("\n\n"),
    prompt: [
      "Brand Brain:",
      JSON.stringify(
        compactBrandBrainForWriter(brain, undefined, {
          approvedProofPoints: new Set(proof),
        }),
      ),
      proof.length > 0
        ? ["Named proof:", ...proof.map((point) => `- ${point}`)].join("\n")
        : "",
      industry.length > 0
        ? [
            "Industry research:",
            ...industry.map((item) => `- ${item.id}: ${item.point}`),
          ].join("\n")
        : "",
      "Strategy:",
      JSON.stringify({
        idea: strategy.idea,
        offer: strategy.offer,
        pillars: strategy.pillars,
        contentLanguage: strategy.contentLanguage,
      }),
      taken.length > 0 ? ["Claims already taken:", ...taken].join("\n") : "",
      "Pieces that need a point:",
      ...open.map(
        (entry) =>
          `- ${entry.id} · ${entry.date} ${entry.channel}/${entry.format} · ${entry.approach ?? ""} · ${entry.pillar ?? ""} · "${entry.title}"${entry.brief ? ` · brief: ${entry.brief}` : ""}`,
      ),
      `Write the points in ${strategy.contentLanguage ?? "the strategy's language"}.`,
    ]
      .filter((line) => line !== "")
      .join("\n"),
  };
}

/**
 * Asks the model for the month's points and each unclaimed piece's pick,
 * then caps them. Returns nothing when the call fails or runs out of time:
 * the writer then works as before.
 */
export async function assignCmoPoints(input: {
  request: ReturnType<typeof sokoBotModelRequest>;
  strategy: MarketingStrategyPlan;
  brain: BrandBrain | null;
  proof: readonly string[];
  /** The pieces this call writes; the month's other claims stay as taken. */
  only: ReadonlySet<string>;
  timeoutMs: number;
  /** cmo-v21: the industry research's items. */
  industry?: readonly CmoIndustryFact[];
  modelId: string;
  /** Opt-in reasoning effort when `strongPostWriter` runs on `strongModel`. */
  reasoningEffort: "low" | "medium";
}): Promise<{
  claims: Map<string, string>;
  call: Awaited<ReturnType<typeof generateText>> | null;
}> {
  const { strategy } = input;
  const open = cmoUnclaimed(strategy.calendar).filter((entry) =>
    input.only.has(entry.id),
  );
  if (open.length === 0 || input.timeoutMs <= 0)
    return { claims: new Map(), call: null };
  const { system, prompt } = cmoPointsPrompt(
    strategy,
    input.brain,
    input.proof,
    input.only,
    input.industry,
  );
  const result = await generateText({
    ...input.request,
    providerOptions: reasoningOptions(
      input.modelId,
      input.reasoningEffort,
      input.request.providerOptions,
    ),
    system,
    prompt,
    output: Output.object({ schema: pointsSchema }),
    maxOutputTokens: 12_000,
    abortSignal: AbortSignal.timeout(input.timeoutMs),
    telemetry: modelCallTelemetryFor("cmo-month-writer"),
  }).catch((error) => rethrowAiGatewayFailure(error, "cmo"));
  const answer = pointsSchema.parse(result.output);
  return {
    claims: cmoCapPoints({
      calendar: strategy.calendar,
      points: cmoSourcedPoints(answer.points, input.industry ?? []),
      picks: new Map(answer.pieces.map((piece) => [piece.id, piece.point])),
    }),
    call: result,
  };
}
