import {
  SOCIAL_POST_TEXT_LIMITS,
  type SocialPostProvider,
  socialPostTextLength,
  socialPostTextLimit,
} from "@sokosumi/utils";
import { generateText, Output } from "ai";
import { z } from "zod";
import { rethrowAiGatewayFailure } from "@/lib/ai-gateway-budget";
import { emitCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { urlsIn } from "@/lib/soko-bot/citations";
import type { sokoBotModelRequest } from "@/lib/soko-bot/model-policy";
import { reasoningOptions } from "@/lib/soko-bot/reasoning-effort";

/**
 * cmo-v45: one call per chunk that fixes only the faulty words of each draft.
 * In a blind test of 30 real posts, Sol low plus this check took "the founder
 * would post it as is" from 47% to 63% and faults from 0.77 to 0.40 a post.
 */
export const CMO_POST_SELF_CHECK_SYSTEM = `You check social posts a marketing assistant drafted for a small business, right before the founder sees them. Fix only real faults. Do not rewrite, restyle or improve anything else.

Faults to fix (and nothing else):
- unsourced_claim: a fact, number, customer, result, feature, price or quote the SOURCES do not support, or a claim about most or many people or a share of a market without its source named. Remove or soften only those words.
- internal_leak: text meant for the team: prompt or template labels ("Hook:", "CTA:", "You decide:", "We handle:"), notes about sources, strategy or pillar names, placeholders, instructions, file names, "[link]", internal plans (who the business wants to meet, fundraising, unreleased plans), the brand described in third person as if briefing.
- wrong_name: a misspelled or wrong brand, product, person or company name, or a typo or grammar error.
- unexplained_name: an internal product, feature or term a stranger would not know, named without saying what it is.
- over_length: over the network's limit. The length line gives the count as the network counts it; on X every link counts 23.
- unclear_sentence: a sentence a reader has to read twice.
- contradicts_brief: misses or contradicts the planned topic, claim, offer or visual, or is in the wrong language.

Rules:
- Change only the faulty words. Keep every other word, line break and the order.
- The result is never longer than the draft. Never add a call to action, link, hashtag, question, number, price or claim.
- If a post has no fault, return its draft exactly as given and an empty faults list.

Return every post by its id.`;

/** Skip the check when less than this is left of the writer's budget. */
export const CMO_POST_SELF_CHECK_MIN_REMAINING_MS = 25_000;
const CMO_POST_SELF_CHECK_TIMEOUT_MS = 60_000;
/** An edit may be this much longer than the draft (a swapped word). */
const LENGTH_TOLERANCE = 1.05;
/** New words beyond this share of the draft's are a rewrite, not a fix. */
const MAX_ADDED_WORDS = 0.3;
/** A fix keeps at least this share of the draft's words, in order. */
const MIN_KEPT_WORDS = 0.5;

export const cmoSelfCheckSchema = z.object({
  posts: z.array(
    z.object({
      id: z.string(),
      faults: z.array(z.object({ type: z.string(), quote: z.string() })),
      draft: z.string(),
    }),
  ),
});

const CTA =
  /\b(?:sign up|book|try|start|join|get started|download|subscribe|visit|order|buy|shop|dm us|link in (?:the )?(?:bio|comments?|reply))\b/gi;
const NUMBER = /\d[\d.,]*/g;

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}'’]+/gu) ?? [];
}

/**
 * How much of the draft an edit keeps in order and how much it adds, each as
 * a share of the draft's words. Cutting an unsourced clause only lowers
 * kept; a rewrite raises added.
 */
export function wordEdit(
  draft: string,
  edited: string,
): { kept: number; added: number } {
  const a = words(draft);
  const b = words(edited);
  if (a.length === 0) return { kept: 1, added: b.length ? 1 : 0 };
  let previous = new Array<number>(b.length + 1).fill(0);
  for (const word of a) {
    const row = [0];
    for (let j = 0; j < b.length; j++)
      row.push(
        word === b[j] ? previous[j]! + 1 : Math.max(previous[j + 1]!, row[j]!),
      );
    previous = row;
  }
  const common = previous[b.length]!;
  return { kept: common / a.length, added: (b.length - common) / a.length };
}

/** Hashtags and @mentions, as a post writes them. */
const TAG = /(?<![\p{L}\p{N}_])[#@][\p{L}\p{N}_]+/gu;

/** Whether the edit lost a link, hashtag or @mention the draft had. */
export function dropsReference(draft: string, edited: string): boolean {
  const kept = new Set([
    ...urlsIn(edited),
    ...(edited.toLowerCase().match(TAG) ?? []),
  ]);
  return [...urlsIn(draft), ...(draft.toLowerCase().match(TAG) ?? [])].some(
    (reference) => !kept.has(reference),
  );
}

/** Whether the check's edit is a fix to keep; otherwise the draft stays. */
export function keepSelfCheckEdit(
  provider: SocialPostProvider,
  draft: string,
  edited: string,
  faults: number,
): boolean {
  const next = edited.trim();
  if (!next || next === draft.trim() || faults === 0) return false;
  const length = socialPostTextLength(provider, draft);
  if (
    socialPostTextLength(provider, next) > Math.ceil(length * LENGTH_TOLERANCE)
  )
    return false;
  const added = (pattern: RegExp) => {
    const before = new Set(draft.toLowerCase().match(pattern) ?? []);
    return (next.toLowerCase().match(pattern) ?? []).some(
      (match) => !before.has(match),
    );
  };
  if (added(CTA) || added(NUMBER)) return false;
  const links = new Set(urlsIn(draft));
  if (urlsIn(next).some((url) => !links.has(url))) return false;
  if (dropsReference(draft, next)) return false;
  if (next.includes("—") && !draft.includes("—")) return false;
  const edit = wordEdit(draft, next);
  return edit.added <= MAX_ADDED_WORDS && edit.kept >= MIN_KEPT_WORDS;
}

export interface SelfCheckPiece {
  id: string;
  draft?: string | null;
}

export interface SelfCheckContext {
  id: string;
  channel: string;
  format: string;
  title?: string | null;
  brief?: string | null;
  claim?: string | null;
  visual?: string | null;
}

function lengthLine(provider: SocialPostProvider, draft: string): string {
  const length = socialPostTextLength(provider, draft);
  const limit = socialPostTextLimit(provider);
  return `length: ${length} of ${limit} as ${provider} counts it (${length > limit ? "OVER the limit" : "within the limit"})`;
}

/**
 * Checks a written chunk against its sources and keeps each fix only when it
 * passes keepSelfCheckEdit. The sources go first in the system text, the same
 * for every chunk of a brand, so later chunks read them from the cache. Fails
 * open: on any error the drafts stay as written.
 */
export async function selfCheckCmoWrittenPieces<
  T extends SelfCheckPiece,
>(options: {
  pieces: readonly T[];
  contexts: readonly SelfCheckContext[];
  /** Everything the writer was given about the business, stable per brand. */
  sources: string;
  /** Chunk-specific findings the writer read, if any. */
  chunkSources?: string;
  model: string;
  request: ReturnType<typeof sokoBotModelRequest>;
  deadline: number;
  turnId?: string;
  generate?: typeof generateText;
  onCall?: (call: unknown) => Promise<void> | void;
}): Promise<{ pieces: T[]; fixed: number; skipped: boolean }> {
  const original = [...options.pieces];
  try {
    const contextById = new Map(options.contexts.map((ctx) => [ctx.id, ctx]));
    const checkable = original.flatMap((piece) => {
      const ctx = contextById.get(piece.id);
      const draft = piece.draft?.trim();
      if (
        !ctx ||
        !draft ||
        !Object.hasOwn(SOCIAL_POST_TEXT_LIMITS, ctx.channel)
      )
        return [];
      return [
        { piece, ctx, draft, provider: ctx.channel as SocialPostProvider },
      ];
    });
    const remainingMs = options.deadline - Date.now();
    if (!checkable.length || remainingMs < CMO_POST_SELF_CHECK_MIN_REMAINING_MS)
      return { pieces: original, fixed: 0, skipped: true };

    const posts = checkable.map(({ ctx, draft, provider }) =>
      [
        `id: ${ctx.id}`,
        `network: ${ctx.channel} (${ctx.format})`,
        ctx.title ? `plan: ${ctx.title}` : "",
        ctx.brief ? `brief: ${ctx.brief}` : "",
        ctx.claim ? `planned claim: ${ctx.claim}` : "",
        ctx.visual ? `visual: ${ctx.visual}` : "",
        lengthLine(provider, draft),
        `draft:\n${draft}`,
      ]
        .filter(Boolean)
        .join("\n"),
    );
    const runGenerate = options.generate ?? generateText;
    const call = await runGenerate({
      ...options.request,
      telemetry: { functionId: "cmo-post-self-check" },
      providerOptions: reasoningOptions(
        options.model,
        "low",
        options.request.providerOptions,
      ),
      system: `${CMO_POST_SELF_CHECK_SYSTEM}\n\nSOURCES (everything the writer was given about the business):\n${options.sources}`,
      prompt: [
        ...(options.chunkSources?.trim()
          ? [`More sources for these posts:\n${options.chunkSources.trim()}`]
          : []),
        posts.join("\n\n---\n\n"),
      ].join("\n\n"),
      output: Output.object({ schema: cmoSelfCheckSchema }),
      maxOutputTokens: 8_000,
      abortSignal: AbortSignal.timeout(
        Math.min(CMO_POST_SELF_CHECK_TIMEOUT_MS, remainingMs - 15_000),
      ),
    }).catch((error) => rethrowAiGatewayFailure(error, "cmo"));
    if (options.onCall) await options.onCall(call);
    const byId = new Map(
      cmoSelfCheckSchema
        .parse(call.output)
        .posts.map((post) => [post.id.trim(), post]),
    );
    let fixed = 0;
    const checkedById = new Map(
      checkable.map(({ piece, draft, provider }) => {
        const answer = byId.get(piece.id);
        if (
          !answer ||
          !keepSelfCheckEdit(
            provider,
            draft,
            answer.draft,
            answer.faults.length,
          )
        )
          return [piece.id, piece];
        fixed += 1;
        return [piece.id, { ...piece, draft: answer.draft.trim() }];
      }),
    );
    return {
      pieces: original.map((piece) => checkedById.get(piece.id) ?? piece),
      fixed,
      skipped: false,
    };
  } catch (error) {
    emitCoreWarning(
      {
        operation: "cmo_post_self_check",
        ...(options.turnId ? { turn: { id: options.turnId } } : {}),
      },
      {
        message: "Skipped the post self-check and kept the writer's drafts",
        why: "The bounded self-check call failed or timed out",
        fix: "The drafts still go through preflight and Jev's review.",
      },
      { failure: messageSafeErrorFields(error) },
    );
    return { pieces: original, fixed: 0, skipped: true };
  }
}
