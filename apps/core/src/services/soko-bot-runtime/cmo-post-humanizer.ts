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
  bareBulletOpenerProblem,
  socialPostFormattingError,
  stackedCaveatsProblem,
  thirdPartyFirstPersonProblem,
} from "@/lib/social-post-writing";
import { urlsIn } from "@/lib/soko-bot/citations";
import type { sokoBotModelRequest } from "@/lib/soko-bot/model-policy";
import { reasoningOptions } from "@/lib/soko-bot/reasoning-effort";
import {
  type CmoHookOpener,
  type CmoPostFormatBlueprint,
  formatBlueprintDirective,
  isCmoNewsSlot,
  X_SINGLE_POST_TARGET,
} from "@/services/cmo-post-formats";
import {
  type cmoEditorialContext,
  EDITORIAL_GROUNDING,
} from "../cmo-editorial-context";
import { CMO_VISUAL_GROUNDING } from "../cmo-visual-mix";

/** Model used for the bounded Editorial Gate / post-humanizer pass. */
export const CMO_POST_HUMANIZER_MODEL = "deepseek/deepseek-v4.1-flash";
/** Skip humanizer pass when less than 25s remains in the writer's wall-clock budget. */
export const CMO_POST_HUMANIZER_MIN_REMAINING_MS = 25_000;
/** Hard timeout for a single chunk humanizer call. */
export const CMO_POST_HUMANIZER_TIMEOUT_MS = 40_000;

const DASH_RE = /[\u2014\u2013]/;

const NON_LATIN_SCRIPT_FAMILIES: readonly RegExp[] = [
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u,
  /\p{Script=Cyrillic}/u,
  /\p{Script=Arabic}/u,
];

function introducesUnexpectedScript(original: string, edited: string): boolean {
  return NON_LATIN_SCRIPT_FAMILIES.some(
    (re) => re.test(edited) && !re.test(original),
  );
}

function addsUrl(original: string, edited: string): boolean {
  const allowed = new Set(urlsIn(original));
  return urlsIn(edited).some((url) => !allowed.has(url));
}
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
  visualPlan?: string;
  /** Content approach (educational, product-led, social-proof, promotional). */
  approach?: string;
  /** Compact excerpt from the crawled site page this piece covers, when available. */
  productContext?: string;
  /** Assigned format blueprint whose visual shape and length target must be preserved. */
  formatBlueprint?: CmoPostFormatBlueprint;
  /** Assigned opening hook phrase that must be preserved verbatim at the start of the post. */
  hookOpener?: CmoHookOpener;
  /** Hook tournament winning line from Step 5A so the gate preserves its tension. */
  winningHook?: string;
  angle?: CmoCalendarEntry["angle"];
  isOffer: boolean;
  isTalkingVideo: boolean;
  subscriptionType?: string | null;
}

/**
 * Editorial Gate & anti-slop polish pass modeled on the `social-media-editor`
 * workflow (Sections 4 & 5): removes AI tells, enforces natural LinkedIn
 * paragraphs, preserves assigned format shapes & winning hook tension, keeps
 * educational posts pitch-free, and enforces strict no-fabrication.
 */
export const CMO_POST_HUMANIZER_SYSTEM = [
  "You are a ruthless human social-media editor running the final Editorial Gate over finished posts while preserving the meaning and scope of verified facts.",
  "Mission: A post is not good because it sounds polished. It is good because it communicates something worth knowing in a memorable, natural way. Read every draft aloud mentally: would a knowledgeable founder or operator actually say this, and defend every claim?",
  EDITORIAL_GROUNDING,
  CMO_VISUAL_GROUNDING,
  "Check the invitation against the fixed firstComment destination. Edit the invitation to match. Keep fact checks in selfAudit only.",
  "Strict NO FABRICATION: never invent numbers, derived arithmetic, customer names, features, dates, quotes, times of day, or URLs not already in the input draft or brief. Keep every exact price, metric, brand name, and product term accurate.",
  "Remove AI slop & theatrics:",
  "- Cut AI vocabulary ('Excited to announce', 'In today's fast-paced world', 'game-changer', 'revolutionize', 'unlock', 'elevate', 'seamless', 'robust', 'tapestry', 'pivotal', 'delve', 'leverage').",
  "- Cut negative parallelisms ('It is not just X, it is Y', 'X is not Y. Z is.'), reflexive rule-of-three lists, fake vulnerability, and generic inspirational endings.",
  "- DO NOT chop normal sentences into staccato 3-word LinkedIn-broetry fragment trios ('Posts written. Visuals matched. Video scripts drafted.').",
  "- Cut leftover hedge debris ('We'd...', 'could potentially', 'arguably'), agentless passive voice and repetition.",
  "- Zero em dashes, zero en dashes, zero Markdown (**bold**, # headings), zero sparkles.",
  "Platform, approach & shape rules:",
  "- PRESERVE ASSIGNED FORMAT SHAPE & HOOK: When a piece lists an assigned format blueprint (`shape=bullets`, `numbered`, `qa`, `labeled-pair`, `one-liner`, `two-line`, `question`), preserve that visual structure and length target instead of flattening it into plain prose, while ALWAYS keeping a punchy 1-line human hook before any bullet list (never start straight on a bare bullet or dry 'Term: definition' glossary bullets). Preserve an `Opening hook:` phrase ONLY when an `Opening hook:` directive is explicitly present on that piece; never lock or invent generic opener labels when none is assigned.",
  "- LinkedIn: put the substance before the fold and use natural, readable paragraphs (2-3 sentences per paragraph where natural) — NO one-sentence-per-line theatrics. Do not force a closing question or CTA unless the format asks for one.",
  `- X: concise, blunt, active voice. Respect micro length targets (55-140 chars, 1-2 crisp lines, zero padding) and keep standard X posts at or below ${X_SINGLE_POST_TARGET} weighted characters. NEVER write 'first comment' on X. Use 'in the reply' or 'reply below' ONLY when offer: yes or firstComment has a URL; otherwise mention NO link at all.`,
  "- Educational & humor purity: when `approach: educational` and `offer: no`, keep the piece as pure standalone audience/industry insight with ZERO brand, product, pricing, or waitlist pitch. When `angle: industry_humor` or `approach: entertainment`, preserve the deadpan comedic timing, satirical dialogue/meme labels, and punchline -- never flatten a joke into polite corporate advice or explain the joke at the end.",
  "- Self-contained news posts: when `angle: news_share`, `angle: breaking_news`, or a piece uses a `news_share` format blueprint, PRESERVE any `NEWS:` or `BREAKING:` lead and ALWAYS keep the concrete 'who announced/launched/changed what' news context in the first 1-2 lines. Never strip out the news summary as throat-clearing and never collapse a news post into a cryptic abstract hot take that assumes the reader already saw the headline.",
  "- First-person voice: on `product-led`, `promotional`, and `social-proof` pieces, keep direct first-person voice ('we'/'our') strictly for the brand's own product, work, and internal facts: NEVER rewrite 'we build/crawl/check' into third-person brochure copy ('Brand offers...', 'At Brand...'), AND NEVER attach 'our clicks/traffic/study/survey/data' to a third-party study or external publisher's metrics.",
  "- Scripts & YouTube: keep talking/short video scripts natural spoken sentences within 150-400 characters; YouTube Short drafts keep a searchable 40-70 character first-line title followed by a blank line and description; never put raw URLs in the post body if the original draft had none.",
  "- If `offer: yes`, keep the offer and call to action intact (do not drop the link/bio invitation matching the destination).",
  "Editorial Gate check (`selfAudit`): for every piece, name its intended reader and, reading as them, write one honest line answering 'Is line 1 the strongest honest entry point, is every claim supported, where does the wording go stiff or lose the meaning, and what can be deleted without losing a useful idea?', then apply that exact tightening to the returned `draft` (and `script` when present).",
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
function validateHumanizedDraft(input: {
  original: HumanizablePiece;
  draft: string | null;
  context: HumanizerPieceContext;
  brandWebsiteUrl?: string | null;
}): string | null {
  const { original, draft, context } = input;
  if (!original.draft?.trim()) return null;
  const provider = asProvider(context.channel);
  const nextDraft = draft?.trim() ?? "";
  if (!nextDraft) return "empty_draft";
  if (introducesUnexpectedScript(original.draft, nextDraft)) {
    return "unexpected_script_switch";
  }
  if (DASH_RE.test(nextDraft)) return "dash_in_draft";
  if (bannedCopyProblems(nextDraft).length > 0) return "banned_copy";
  if (stackedCaveatsProblem(nextDraft)) return "stacked_caveats";
  if (bareBulletOpenerProblem(nextDraft)) return "bare_bullet_opener";
  if (
    thirdPartyFirstPersonProblem({
      text: nextDraft,
      firstComment: original.firstComment,
      brandWebsiteUrl: input.brandWebsiteUrl ?? null,
      angle: context.angle ?? null,
    })
  ) {
    return "third_party_first_person";
  }
  if (addsUrl(original.draft, nextDraft)) {
    return "injected_url_in_body";
  }
  if (provider) {
    const limit = socialPostTextLimit(
      provider,
      context.subscriptionType ?? null,
    );
    const target = provider === "x" ? X_SINGLE_POST_TARGET : limit;
    if (socialPostTextLength(provider, nextDraft) > target) {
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
  return null;
}

function validateHumanizedScript(input: {
  original: HumanizablePiece;
  script: string | null;
  context: HumanizerPieceContext;
}): string | null {
  const { original, script, context } = input;
  if (!original.script?.trim() || script === null) return null;
  const origScript = original.script.trim();
  const nextScript = script.trim();
  if (!nextScript) return "empty_script";
  if (introducesUnexpectedScript(origScript, nextScript)) {
    return "unexpected_script_switch";
  }
  if (addsUrl(origScript, nextScript)) return "injected_url_in_script";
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
  return null;
}

export interface HumanizeCmoWrittenPiecesOptions<T extends HumanizablePiece> {
  pieces: readonly T[];
  contexts: readonly HumanizerPieceContext[];
  businessName: string;
  brandWebsiteUrl?: string | null;
  editorial?: ReturnType<typeof cmoEditorialContext>;
  voice?: string | null;
  editorialSocialV38?: boolean;
  /** The model `request` calls; defaults to CMO_POST_HUMANIZER_MODEL. */
  model?: string;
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

  // Deduplicate identical productContext excerpts across pieces in the same batch
  // so shared pages (e.g. homepage or pricing) are sent once instead of N times.
  const contextCounts = new Map<string, number>();
  for (const piece of targets) {
    const prod = contextById.get(piece.id)?.productContext?.trim();
    if (prod) contextCounts.set(prod, (contextCounts.get(prod) ?? 0) + 1);
  }
  const sharedRefIdByText = new Map<string, string>();
  const sharedRefEntries: string[] = [];
  for (const [text, count] of contextCounts) {
    if (count >= 2) {
      const refId = `ref-${sharedRefEntries.length + 1}`;
      sharedRefIdByText.set(text, refId);
      sharedRefEntries.push(`[${refId}]\n${text}`);
    }
  }

  const promptBlocks = targets.map((piece) => {
    const ctx = contextById.get(piece.id)!;
    const voiceProfile = cmoHumanizerVoiceForChannel(ctx.channel);
    const hasOfferLink = ctx.isOffer || Boolean(piece.firstComment?.trim());
    const trimmedProductContext = ctx.productContext?.trim();
    const sharedRefId = trimmedProductContext
      ? sharedRefIdByText.get(trimmedProductContext)
      : undefined;
    const isNewsPiece =
      ctx.formatBlueprint?.category === "news_share" ||
      isCmoNewsSlot({ angle: ctx.angle, brief: ctx.brief });
    const lines = [
      `id: ${piece.id}`,
      `channel: ${ctx.channel} | format: ${ctx.format}${ctx.approach ? ` | approach: ${ctx.approach}` : ""} | voice: ${voiceProfile} | offer: ${ctx.isOffer ? "yes" : "no"}${ctx.angle ? ` | angle: ${ctx.angle}` : ""}`,
      ...(ctx.formatBlueprint
        ? [
            `assigned format blueprint (preserve its shape, length, and ending): ${formatBlueprintDirective(
              ctx.formatBlueprint,
              {
                channel: ctx.channel,
                approach: ctx.approach,
                hasOfferLink,
                hookOpener: options.editorialSocialV38
                  ? undefined
                  : ctx.hookOpener,
              },
            )}`,
          ]
        : []),
      ...(isNewsPiece
        ? [
            "self-contained news rule (MUST PRESERVE): keep any NEWS:/BREAKING: prefix and the concrete plain-English summary of who announced/launched/changed what in the first 1-2 lines so readers who missed the article understand the news before the takeaway.",
          ]
        : []),
      ...(ctx.winningHook
        ? [
            `winning hook from tournament (preserve its concrete opening tension): ${ctx.winningHook}`,
          ]
        : []),
      ...(ctx.visualPlan ? [`Private visual plan: ${ctx.visualPlan}`] : []),
      `source brief (facts only, no fabrication): ${ctx.brief}`,
      ...(sharedRefId
        ? [
            `product page reference (fact-check existing mechanics ONLY; do NOT add new facts): see [${sharedRefId}] above`,
          ]
        : trimmedProductContext
          ? [
              `product page reference (for fact-checking existing mechanics ONLY; do NOT add new facts from here): ${trimmedProductContext}`,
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
      providerOptions: reasoningOptions(
        options.model ?? CMO_POST_HUMANIZER_MODEL,
        "low",
        options.request.providerOptions,
      ),
      system: [
        CMO_POST_HUMANIZER_SYSTEM,
        ...(options.editorial ? [JSON.stringify(options.editorial)] : []),
        `Brand: ${options.businessName}.${options.voice?.trim() ? ` Brand voice: ${options.voice.trim()}` : ""}`,
      ].join("\n"),
      prompt: [
        "Humanize every piece below and return JSON matching the schema.",
        "Return null for draft or script whenever the input was null.",
        ...(sharedRefEntries.length > 0
          ? [
              "",
              "Shared product page references (for fact-checking existing mechanics ONLY; do NOT add new facts from here):",
              sharedRefEntries.join("\n\n"),
            ]
          : []),
        "",
        promptBlocks.join("\n\n---\n\n"),
      ].join("\n"),
      output: Output.object({ schema: cmoHumanizedBatchSchema }),
      maxOutputTokens: 12_000,
      abortSignal: AbortSignal.timeout(timeoutMs),
    }).catch((error) => rethrowAiGatewayFailure(error, "cmo"));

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

      // Normalize benign numeric en-dashes (e.g. "15–30") to hyphens while
      // still rejecting prose em-dashes and spaced en-dashes.
      const candidateDraft = piece.draft?.trim()
        ? (candidate.draft?.replace(/(\d)\u2013(\d)/g, "$1-$2") ?? null)
        : null;
      const candidateScript = piece.script?.trim()
        ? (candidate.script?.replace(/(\d)\u2013(\d)/g, "$1-$2") ?? null)
        : null;

      // Validate draft and script independently so a script length miss never
      // discards an otherwise clean humanized draft.
      const draftOk =
        candidateDraft !== null &&
        validateHumanizedDraft({
          original: piece,
          draft: candidateDraft,
          context: ctx,
          brandWebsiteUrl: options.brandWebsiteUrl ?? null,
        }) === null;
      const scriptOk =
        candidateScript !== null &&
        validateHumanizedScript({
          original: piece,
          script: candidateScript,
          context: ctx,
        }) === null;

      const nextDraft = draftOk
        ? (candidateDraft?.trim() ?? piece.draft)
        : piece.draft;
      const nextScript = scriptOk
        ? (candidateScript?.trim() ?? piece.script)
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
    return { pieces: original, humanizedCount: 0, skipped: true };
  }
}
