import type { CmoCalendarEntry } from "@sokosumi/soko-bot";
import {
  type SocialPostProvider,
  socialPostTextLength,
  socialPostTextLimit,
  TALKING_VIDEO_SCRIPT_MAX_LENGTH,
  TALKING_VIDEO_SCRIPT_MIN_LENGTH,
} from "@sokosumi/utils";
import { generateText, Output } from "ai";
import { z } from "zod";
import { rethrowAiGatewayFailure } from "@/lib/ai-gateway-budget";
import { emitCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  bannedCopyProblems,
  socialPostFormattingError,
  stackedCaveatsProblem,
} from "@/lib/social-post-writing";
import type { sokoBotModelRequest } from "@/lib/soko-bot/model-policy";

/** Fast, low-cost model used for the bounded post-humanizer editorial pass. */
export const CMO_POST_HUMANIZER_MODEL = "openai/gpt-6-luna";
/** Skip humanizer pass when less than 45s remains in the writer's wall-clock budget. */
export const CMO_POST_HUMANIZER_MIN_REMAINING_MS = 45_000;
/** Hard timeout for a single chunk humanizer call. */
export const CMO_POST_HUMANIZER_TIMEOUT_MS = 35_000;

const DASH_RE = /[\u2014\u2013]/;
const URL_RE = /https?:\/\/\S+/i;
const VALID_PROVIDERS = new Set<SocialPostProvider>([
  "x",
  "linkedin",
  "instagram",
  "facebook",
  "tiktok",
  "youtube",
]);

/**
 * Every property is required (using `.nullable()` instead of `.optional()`)
 * so OpenAI strict structured output accepts the generated JSON Schema.
 */
export const cmoHumanizedBatchSchema = z.object({
  posts: z.array(
    z.object({
      id: z.string(),
      /** Step 5 self-audit: one short line naming what still read as AI before the final pass. */
      selfAudit: z.string(),
      draft: z.string().nullable(),
      script: z.string().nullable(),
    }),
  ),
});

export interface HumanizablePiece {
  id: string;
  draft: string | null;
  firstComment: string | null;
  script: string | null;
}

export interface HumanizerPieceContext {
  id: string;
  channel: string;
  format: string;
  title: string;
  brief: string;
  /** Compact excerpt from the crawled site page this piece covers, when available. */
  productContext?: string;
  angle?: CmoCalendarEntry["angle"];
  isOffer: boolean;
  isTalkingVideo: boolean;
}

/**
 * Faithful, compact distillation of `Aboudjem/humanizer-skill` tailored for
 * CMO social post batches: 55-pattern anti-slop cleanup, burstiness,
 * position engine, strict no-fabrication, and Step 5 self-audit.
 */
export const CMO_POST_HUMANIZER_SYSTEM = [
  "You are a ruthless human editor who removes AI writing tells from finished social posts while preserving every verified fact verbatim.",
  "North star: LLMs regress to the statistical mean. Humans are concrete, varied, and opinionated. If the reader cannot picture a real founder or operator writing the post, tighten it.",
  "Strict NO FABRICATION: never invent numbers, customer names, features, dates, quotes, or URLs that are not already in the input draft or brief. Keep every exact price, metric, brand name, and product term accurate.",
  "Kill AI patterns:",
  "- Cut AI vocabulary (delve, leverage, tapestry, testament, underscore, multifaceted, realm, seamless, robust, pivotal, crucial, foster, showcase, 'it is worth noting', 'in today's landscape').",
  "- Cut negative parallelisms ('not just X, it is Y'), reflexive rule-of-three lists, false ranges ('from X to Y'), fake-profound aphorisms ('X is the new Y'), infomercial hooks ('The catch?', 'Here is the thing.'), and filler ('when it comes to', 'in order to').",
  "- Cut leftover hedge debris ('We'd...', 'could potentially', 'to some extent', 'arguably') and agentless passive voice. Name the actor and state the point plainly.",
  "- Cut redundant recap or wrap-up sentences that merely explain what the numbers or concrete moment already showed. End cleanly without wrapping up.",
  "- Zero em dashes, zero en dashes, zero Markdown (**bold**, bullet symbols), zero sparkles.",
  "Rewrite craft:",
  "- Burstiness: mix short 3-8 word punches with longer thoughts; fragments work; never write 3+ uniform-length sentences in a row.",
  "- Position engine: keep one clear defensible stance. On news or competitor mentions, keep the brand's buyer POV rather than praising a competitor's features.",
  "- Obvious point: use plain everyday words so the reader gets the exact takeaway in two seconds.",
  "- Voice profiles: use `blunt` on X (shortest sentences, active voice, zero hedging) and `casual` on LinkedIn, Instagram, Facebook, YouTube, and TikTok (contractions, first person, natural spoken rhythm).",
  "- Respect hard channel limits: X drafts must stay under 270 characters; YouTube drafts must keep a searchable 40-70 character first-line title followed by a blank line and description; never put raw URLs in the post body if the original draft had none.",
  "- If `offer: yes`, keep the offer and call to action intact (do not drop the signup/link reference).",
  "Step 5 self-audit: for every piece, write one honest line in `selfAudit` answering 'What still made this read as AI?', then apply that exact fix to the returned `draft` (and `script` when present).",
].join("\n");

/** Selects the Humanizer voice profile for a channel (`blunt` for X, `casual` elsewhere). */
export function cmoHumanizerVoiceForChannel(
  channel: string,
): "blunt" | "casual" {
  return channel.trim().toLowerCase() === "x" ? "blunt" : "casual";
}

function asProvider(channel: string): SocialPostProvider | null {
  const normalized = channel.trim().toLowerCase() as SocialPostProvider;
  return VALID_PROVIDERS.has(normalized) ? normalized : null;
}

/**
 * Validates a single humanized piece against channel formatting, length,
 * banned-copy, dash, URL-injection, and talking-script guards.
 * Returns null when valid, or a short reason string so the caller falls back
 * cleanly to the original piece.
 */
export function validateHumanizedPiece(input: {
  original: HumanizablePiece;
  rewritten: { draft: string | null; script: string | null };
  context: HumanizerPieceContext;
}): string | null {
  const { original, rewritten, context } = input;
  const provider = asProvider(context.channel);

  if (original.draft?.trim()) {
    const nextDraft = rewritten.draft?.trim() ?? "";
    if (!nextDraft) return "empty_draft";
    if (DASH_RE.test(nextDraft)) return "dash_in_draft";
    if (bannedCopyProblems(nextDraft).length > 0) return "banned_copy";
    if (stackedCaveatsProblem(nextDraft)) return "stacked_caveats";
    if (!URL_RE.test(original.draft) && URL_RE.test(nextDraft)) {
      return "injected_url_in_body";
    }
    if (provider) {
      const limit = socialPostTextLimit(provider, null);
      if (socialPostTextLength(provider, nextDraft) > limit) {
        return "over_channel_limit";
      }
      const fmtErr = socialPostFormattingError(provider, {
        texts: [nextDraft],
        body: nextDraft,
        firstComment: original.firstComment,
        format: context.format,
      });
      if (fmtErr) return `formatting:${fmtErr}`;
    }
  }

  if (original.script?.trim() && rewritten.script !== null) {
    const origScript = original.script.trim();
    const nextScript = rewritten.script.trim();
    if (!nextScript) return "empty_script";
    if (DASH_RE.test(nextScript)) return "dash_in_script";
    if (bannedCopyProblems(nextScript).length > 0) return "banned_script";
    const enforcesSpokenBounds =
      context.isTalkingVideo ||
      (origScript.length >= TALKING_VIDEO_SCRIPT_MIN_LENGTH &&
        origScript.length <= TALKING_VIDEO_SCRIPT_MAX_LENGTH);
    if (
      enforcesSpokenBounds &&
      (nextScript.length < TALKING_VIDEO_SCRIPT_MIN_LENGTH ||
        nextScript.length > TALKING_VIDEO_SCRIPT_MAX_LENGTH)
    ) {
      return "talking_script_length";
    }
  }

  return null;
}

export interface HumanizeCmoWrittenPiecesOptions<T extends HumanizablePiece> {
  pieces: readonly T[];
  contexts: readonly HumanizerPieceContext[];
  businessName: string;
  voice?: string | null;
  request: ReturnType<typeof sokoBotModelRequest>;
  deadline: number;
  turnId?: string;
  /** Optional seam for tests and billing hooks. */
  generate?: typeof generateText;
  onCall?: (call: unknown) => Promise<void> | void;
}

/**
 * Runs a bounded, fail-open `Aboudjem/humanizer-skill` editorial polish pass
 * over a chunk of written CMO pieces before saving and Jev review.
 * Only `draft` and `script` can be refined; every other field (visuals, slides,
 * firstComment, style refs) stays untouched, and any piece failing validation
 * silently keeps its original text.
 */
export async function humanizeCmoWrittenPieces<T extends HumanizablePiece>(
  options: HumanizeCmoWrittenPiecesOptions<T>,
): Promise<{
  pieces: T[];
  humanizedCount: number;
  skipped: boolean;
}> {
  const original = [...options.pieces];
  if (original.length === 0) {
    return { pieces: original, humanizedCount: 0, skipped: true };
  }
  const remainingMs = options.deadline - Date.now();
  if (remainingMs < CMO_POST_HUMANIZER_MIN_REMAINING_MS) {
    return { pieces: original, humanizedCount: 0, skipped: true };
  }

  const contextById = new Map(options.contexts.map((ctx) => [ctx.id, ctx]));
  const targets = original.filter((piece) => {
    const ctx = contextById.get(piece.id);
    return Boolean(ctx && (piece.draft?.trim() || piece.script?.trim()));
  });
  if (targets.length === 0) {
    return { pieces: original, humanizedCount: 0, skipped: true };
  }

  const promptBlocks = targets.map((piece) => {
    const ctx = contextById.get(piece.id)!;
    const voiceProfile = cmoHumanizerVoiceForChannel(ctx.channel);
    const lines = [
      `id: ${piece.id}`,
      `channel: ${ctx.channel} | format: ${ctx.format} | voice: ${voiceProfile} | offer: ${ctx.isOffer ? "yes" : "no"}${ctx.angle ? ` | angle: ${ctx.angle}` : ""}`,
      `source brief (facts only, no fabrication): ${ctx.brief}`,
      ...(ctx.productContext
        ? [
            `product page reference (for fact-checking existing mechanics ONLY; do NOT add new facts from here): ${ctx.productContext}`,
          ]
        : []),
    ];
    if (piece.draft?.trim()) {
      lines.push(`draft:\n${piece.draft.trim()}`);
    } else {
      lines.push("draft: null");
    }
    if (piece.script?.trim()) {
      lines.push(`script:\n${piece.script.trim()}`);
    } else {
      lines.push("script: null");
    }
    if (piece.firstComment?.trim()) {
      lines.push(
        `firstComment (kept unchanged by Core): ${piece.firstComment.trim()}`,
      );
    }
    return lines.join("\n");
  });

  const timeoutMs = Math.min(
    CMO_POST_HUMANIZER_TIMEOUT_MS,
    Math.max(15_000, remainingMs - 15_000),
  );
  const runGenerate = options.generate ?? generateText;

  try {
    const call = await runGenerate({
      ...options.request,
      telemetry: { functionId: "cmo-post-humanizer" },
      providerOptions: {
        ...options.request.providerOptions,
        openai: { reasoningEffort: "low" },
      },
      system: [
        CMO_POST_HUMANIZER_SYSTEM,
        `Brand: ${options.businessName}.${options.voice?.trim() ? ` Brand voice: ${options.voice.trim()}` : ""}`,
      ].join("\n"),
      prompt: [
        "Humanize every piece below and return JSON matching the schema.",
        "Return null for draft or script whenever the input was null.",
        "",
        promptBlocks.join("\n\n---\n\n"),
      ].join("\n"),
      output: Output.object({ schema: cmoHumanizedBatchSchema }),
      maxOutputTokens: 6_000,
      abortSignal: AbortSignal.timeout(timeoutMs),
    }).catch(rethrowAiGatewayFailure);

    if (options.onCall) {
      await options.onCall(call);
    }

    const parsed = cmoHumanizedBatchSchema.parse(call.output);
    const byId = new Map(parsed.posts.map((item) => [item.id.trim(), item]));

    let humanizedCount = 0;
    const merged = original.map((piece) => {
      const candidate = byId.get(piece.id);
      const ctx = contextById.get(piece.id);
      if (!candidate || !ctx) return piece;

      const problem = validateHumanizedPiece({
        original: piece,
        rewritten: {
          draft: piece.draft?.trim() ? candidate.draft : null,
          script: piece.script?.trim() ? candidate.script : null,
        },
        context: ctx,
      });
      if (problem) return piece;

      const nextDraft = piece.draft?.trim()
        ? (candidate.draft?.trim() ?? piece.draft)
        : piece.draft;
      const nextScript = piece.script?.trim()
        ? (candidate.script?.trim() ?? piece.script)
        : piece.script;
      if (nextDraft !== piece.draft || nextScript !== piece.script) {
        humanizedCount += 1;
      }
      return {
        ...piece,
        draft: nextDraft,
        script: nextScript,
      };
    });

    return { pieces: merged, humanizedCount, skipped: false };
  } catch (error) {
    emitCoreWarning(
      {
        operation: "cmo_post_humanizer",
        ...(options.turnId ? { turn: { id: options.turnId } } : {}),
      },
      {
        message: "Skipped post humanizer pass and kept original writer drafts",
        why: "The bounded humanizer call failed or timed out",
        fix: "Original drafts still proceed through preflight and Jev review.",
      },
      { failure: messageSafeErrorFields(error) },
    );
    return { pieces: original, humanizedCount: 0, skipped: false };
  }
}
