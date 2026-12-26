import type { Prisma } from "@sokosumi/database";
import { isPrismaUniqueViolation } from "@sokosumi/database/prisma-unique-violation";
import { getSokoBotVersion } from "@sokosumi/soko-bot";
import prisma from "@/lib/db/prisma";
import { openAccountQuestion } from "@/lib/soko-bot/account-question";
import { resolveSocialWriteOriginSource } from "@/lib/soko-bot/owner-authority";
import {
  type AuthorizedSokoBotRuntime,
  SokoBotRefusedUnsentError,
} from "../soko-bot-runtime.service";

/**
 * An ambiguous destination is asked, not guessed. When the owner asks for a
 * post and more than one connected account could take it, a draft goes
 * through on an account the owner named exactly in their request (its
 * @handle or id, or a Project holding only that account, outside quoted
 * copy), or on an answer to a recorded account question: Core stores the
 * question with its options when it refuses, and a later owner chat turn
 * passes its id with the option the owner picked. What the owner's words
 * mean is the model's call; Core checks only ids.
 */

/** Starts the refusal that records a question. */
export const ASK_WHICH_ACCOUNT = "Several accounts could take this post";
const SHOWN = 10;

interface Candidate {
  id: string;
  provider?: string;
  externalHandle: string | null;
  displayName?: string | null;
  project: { id: string; name: string };
}

const handleOf = (candidate: Candidate) => {
  const raw = candidate.externalHandle?.trim().replace(/^@+/, "");
  return raw && raw.length > 0 ? raw : null;
};

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const ATTACHMENT_NOTE_MARKER =
  "\n\nAttached to this message (save one to Files with upload_file and its link as attachmentUrl):\n";
const DIRECT_CONTEXT_PREFIX = /^CONTEXT \(last \d+ messages? in this chat\):\n/;
const ROOM_CONTEXT_PREFIX = /^CONTEXT \(last \d+ messages? in #[^\n]+\):\n/;
const ROOM_MENTION_HEADER =
  /^[^\n]+? (?:mentioned you|wrote to you in a thread) in #[^\n]+:\n\n/;
const ROOM_MENTION_BOUNDARY =
  /\n\n(?=[^\n]+? (?:mentioned you|wrote to you in a thread) in #[^\n]+:\n\n)/;
const TRANSCRIPT_HEADER =
  /^(?:Earlier|Previous|Prior)\s+messages:\s*\n|^Conversation\s+history:\s*\n/i;
const SPEAKER_LINE =
  /^(Owner|User|Human|Assistant|Bot|Soko Bot|Cuso|System)\s*:\s*/i;
const OWNER_SPEAKER = /^(?:owner|user|human)$/i;

/**
 * Extracts only the owner's current instruction from a stored turn message,
 * stripping room/direct CONTEXT history, room mention headers, transcript
 * prefixes ("Earlier messages:\nAssistant: ...\nOwner: ..."), quoted reply
 * lines (`> ...`), and trailing attachment lists so earlier assistant offers
 * or room history never spoof current owner intent or destination selection.
 */
export function currentOwnerInstruction(message: string): string {
  let text = message.replaceAll("\r\n", "\n").trim();

  const attachmentIndex = text.indexOf(ATTACHMENT_NOTE_MARKER);
  if (attachmentIndex >= 0) {
    text = text.slice(0, attachmentIndex).trim();
  }

  if (DIRECT_CONTEXT_PREFIX.test(text)) {
    const marker = "\n\nNew message:\n";
    const at = text.indexOf(marker);
    text = at >= 0 ? text.slice(at + marker.length).trim() : "";
  } else if (ROOM_CONTEXT_PREFIX.test(text)) {
    const boundary = ROOM_MENTION_BOUNDARY.exec(text);
    if (boundary) {
      text = text.slice(boundary.index + 2).trim();
    } else {
      const end = text.indexOf("\n\n");
      text = end >= 0 ? text.slice(end + 2).trim() : "";
    }
  }

  text = text.replace(ROOM_MENTION_HEADER, "").trim();

  if (
    TRANSCRIPT_HEADER.test(text) ||
    (/^(?:Assistant|Bot|Soko Bot|Cuso|System)\s*:/i.test(text) &&
      /\n(?:Owner|User|Human)\s*:/i.test(text))
  ) {
    const body = text.replace(TRANSCRIPT_HEADER, "");
    const turns: Array<{ speaker: string; lines: string[] }> = [];
    for (const line of body.split("\n")) {
      const match = SPEAKER_LINE.exec(line);
      if (match?.[1]) {
        turns.push({
          speaker: match[1],
          lines: [line.slice(match[0].length)],
        });
      } else if (turns.length > 0) {
        turns[turns.length - 1]?.lines.push(line);
      }
    }
    const last = turns[turns.length - 1];
    text =
      last && OWNER_SPEAKER.test(last.speaker)
        ? last.lines.join("\n").trim()
        : "";
  }

  return text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith(">"))
    .join("\n")
    .trim();
}

/** The owner's own words: quoted or fenced text is the post, never where it goes. */
export function withoutQuotedCopy(message: string): string {
  return message
    .replaceAll(/```[\s\S]*?```/g, " ")
    .replaceAll(/"[^"]*"|“[^”]*”|‘[^’]*’|«[^»]*»|„[^“”]*[“”]/g, " ")
    .replaceAll(/(^|[\s(:])'[^'\n]+'(?=[\s.,!?;:)]|$)/g, "$1 ")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith(">"))
    .join("\n");
}

const PREVIEW_CLAUSE_SPLIT =
  /(?:[.!?;]|\n)+|,\s*(?:so|but|instead|just|please)\b|\b(?:so|but)\s+(?=(?:please\s+)?(?:save|draft|create|make|keep|write)\b)/i;

const NEGATION_BEFORE_MATCH =
  /\b(?:do\s+not|don't|dont|never|not|no|avoid|stop|skip|refuse|without\s+saving)\b/i;

const NEGATION_IN_MATCH =
  /\b(?:do\s+not|don't|dont|never|no|avoid|stop|skip|refuse|without\s+saving)\b|\bnot\b(?!\s+connected\b)/i;

const AFFIRMATIVE_PREVIEW_PATTERNS: readonly RegExp[] = [
  /\b(?:save|create|make|write|draft|keep|store|prepare|generate)\b[^,\n]{0,40}\b(?:(?:unconnected|accountless)\s+(?:preview|draft)s?|preview\s+drafts?|(?:preview|draft)s?\s+(?:without\s+(?:connecting|linking|an?\s+(?:connected\s+)?(?:social\s+)?account)|anyway))\b/i,
  /\b(?:draft|save|create|keep)\s+(?:it|this|one|them|a\s+draft|a\s+preview|drafts?|previews?|the\s+post|posts?)\s+(?:anyway|without\s+(?:connecting|linking|an?\s+(?:connected\s+)?(?:social\s+)?account)|as\s+(?:an?\s+)?(?:unconnected|accountless|preview)(?:\s+(?:preview|draft))?)\b/i,
  /\b(?:draft|save|create|keep|write|make)\b[^,\n]{0,50}\beven\s+(?:without\s+(?:an?\s+)?(?:connected\s+)?(?:social\s+)?account|if\s+(?:it'?s|it\s+is|none\s+is|nothing\s+is)\s+not\s+connected|though\s+(?:it'?s|it\s+is|none\s+is|nothing\s+is)\s+not\s+connected)\b/i,
  /\b(?:yes|please|go\s+ahead)\b[^,\n]{0,30}\b(?:(?:unconnected|accountless)\s+(?:preview|draft)s?|preview\s+drafts?)\b/i,
  /^\s*(?:an?\s+)?(?:(?:unconnected|accountless)\s+(?:preview|draft)s?|preview\s+drafts?)(?:\s+(?:please|anyway))?\s*$/i,
];

/** Whether the owner explicitly asked to save an unconnected/accountless preview draft. */
export function ownerAskedForUnconnectedPreview(message: string): boolean {
  const text = withoutQuotedCopy(currentOwnerInstruction(message));
  for (const rawClause of text.split(PREVIEW_CLAUSE_SPLIT)) {
    const clause = rawClause.trim();
    if (!clause) continue;
    for (const pattern of AFFIRMATIVE_PREVIEW_PATTERNS) {
      const match = pattern.exec(clause);
      if (!match) continue;
      const prefix = clause.slice(0, match.index);
      if (
        !NEGATION_BEFORE_MATCH.test(prefix) &&
        !NEGATION_IN_MATCH.test(match[0])
      ) {
        return true;
      }
    }
  }
  return false;
}

const NEGATED_SELECTION_PREFIX =
  /\b(?:not|never|neither|don['’]?t|do\s+not|instead\s+of|rather\s+than|skip|avoid|without|except|other\s+than|excluding)(?:\s+(?:use|using|pick|picking|choose|choosing|select|selecting|post|posting|draft|drafting|publish|publishing|schedule|scheduling|put|putting|it|this|that|them|the|a|an|drafts|posts|on|for|from|to|via|under|x|twitter|linkedin|instagram|tiktok|youtube|threads|facebook|social|account|handle|profile|channel)){0,8}\s*$/i;

const SELECTION_MODIFIER_WORDS = new Set([
  "the",
  "x",
  "twitter",
  "linkedin",
  "instagram",
  "tiktok",
  "youtube",
  "threads",
  "facebook",
  "social",
  "account",
  "handle",
  "profile",
  "channel",
]);

const LIST_SEPARATOR_SUFFIX = /,\s*(?:or|nor|and)$|,$|\b(?:or|nor|and)$/i;
const MAX_STANDALONE_ACCOUNT_ANSWER_CHARS = 200;

const PLATFORM_MODIFIER =
  "(?:(?:x|twitter|linkedin|instagram|tiktok|youtube|threads|facebook|social)\\s+)?";
const ACCOUNT_NOUN = "(?:account|handle|profile|channel)";
const BARE_SELECTION_VERB =
  "(?:use|using|pick|choose|select|switch\\s+to|go\\s+with|post(?:\\s+(?:it|this|that|them|the\\s+post|draft))?\\s+(?:on|to|from|via|under)|draft(?:\\s+(?:it|this|that|them|the\\s+post))?\\s+(?:on|for|to|from|via|under)|publish(?:\\s+(?:it|this|that|them|the\\s+post))?\\s+(?:on|to|from|via|under)|schedule(?:\\s+(?:it|this|that|them|the\\s+post))?\\s+(?:on|for|to|from|via|under)|put(?:\\s+(?:it|this|that|them))?\\s+on|account|handle|profile|channel)";

function currentClauseTail(window: string): string {
  for (let i = window.length - 1; i >= 0; i -= 1) {
    const ch = window[i] ?? "";
    if (ch === "\n" || ch === "!" || ch === "?" || ch === ";" || ch === ":") {
      return window.slice(i + 1);
    }
    if (
      ch === "." &&
      (i === window.length - 1 || /\s/.test(window[i + 1] ?? ""))
    ) {
      return window.slice(i + 1);
    }
  }
  return window;
}

function lastWhitespaceSpan(value: string): {
  beforeEnd: number;
  wordStart: number;
} {
  let i = value.length - 1;
  while (i >= 0 && !/\s/.test(value[i] ?? "")) i -= 1;
  const wordStart = i + 1;
  while (i >= 0 && /\s/.test(value[i] ?? "")) i -= 1;
  return { beforeEnd: i + 1, wordStart };
}

function stripTrailingModifiers(prefix: string): string {
  let trimmed = prefix.trimEnd();
  for (let step = 0; step < 3 && trimmed.length > 0; step += 1) {
    const { beforeEnd, wordStart } = lastWhitespaceSpan(trimmed);
    const word = trimmed.slice(wordStart);
    if (!SELECTION_MODIFIER_WORDS.has(word.toLowerCase())) break;
    trimmed = trimmed.slice(0, beforeEnd);
  }
  return trimmed;
}

function isNegatedSelection(window: string): boolean {
  const clause = currentClauseTail(window);
  if (NEGATED_SELECTION_PREFIX.test(clause)) return true;
  let prefix = stripTrailingModifiers(clause);
  for (let step = 0; step < 5; step += 1) {
    const sep = LIST_SEPARATOR_SUFFIX.exec(prefix);
    if (!sep) break;
    const beforeSep = prefix.slice(0, sep.index).trimEnd();
    if (!beforeSep) break;
    let nextPrefix: string | null = null;
    let remaining = beforeSep;
    for (let words = 0; words < 3 && remaining.length > 0; words += 1) {
      const { beforeEnd, wordStart } = lastWhitespaceSpan(remaining);
      const itemWord = remaining.slice(wordStart);
      if (!itemWord || /[,()]/.test(itemWord)) break;
      const beforeItem = remaining.slice(0, beforeEnd);
      if (NEGATED_SELECTION_PREFIX.test(`${beforeItem} `)) return true;
      if (words === 0 || LIST_SEPARATOR_SUFFIX.test(beforeItem)) {
        nextPrefix = beforeItem;
      }
      remaining = beforeItem;
    }
    if (!nextPrefix) break;
    prefix = stripTrailingModifiers(nextPrefix);
  }
  return false;
}

function hasPositiveMatch(text: string, pattern: RegExp): boolean {
  const global = new RegExp(
    pattern.source,
    `${pattern.flags.replace("g", "")}g`,
  );
  for (const match of text.matchAll(global)) {
    const start = match.index ?? 0;
    const window = text.slice(Math.max(0, start - 60), start);
    if (!isNegatedSelection(window)) return true;
  }
  return false;
}

/** The exact name, never part of a longer one. */
function contains(text: string, name: string): boolean {
  return hasPositiveMatch(
    text,
    new RegExp(`(?<![\\p{L}\\p{N}_@])${escape(name)}(?![\\p{L}\\p{N}_])`, "iu"),
  );
}

/** Exact @handle match that avoids email addresses and hyphen/dot extensions. */
function containsHandle(text: string, handle: string): boolean {
  return hasPositiveMatch(
    text,
    new RegExp(
      `(?<![\\p{L}\\p{N}_@.-])@${escape(handle)}(?![\\p{L}\\p{N}_]|[.-][\\p{L}\\p{N}_])`,
      "iu",
    ),
  );
}

/**
 * Matches a bare handle or single-word display name only when the owner is
 * explicitly naming a destination (a short standalone answer or explicit
 * account-selection phrasing), never ordinary prose like "Write about pat."
 */
function namesBareAccountToken(text: string, token: string): boolean {
  const escaped = escape(token);
  const trimmed = text.trim();
  if (trimmed.length <= MAX_STANDALONE_ACCOUNT_ANSWER_CHARS) {
    const standalone = new RegExp(
      `^(?:@[\\p{L}\\p{N}_.-]+[:,]?\\s+)?(?:(?:yes|yeah|yep|ok|okay|sure|please|go\\s+ahead(?:\\s+with)?|let['’]?s\\s+(?:use|go\\s+with)|use|pick|choose|select|the)(?:[,:]\\s*|\\s+))*${PLATFORM_MODIFIER}(?:${ACCOUNT_NOUN}\\s+)?${escaped}(?:\\s+${PLATFORM_MODIFIER}(?:${ACCOUNT_NOUN}|page|one|please|thanks))*\\s*[.!?]*$`,
      "iu",
    );
    if (standalone.test(trimmed)) {
      return true;
    }
  }
  const tokenBoundary = `(?<![\\p{L}\\p{N}_@.-])${escaped}(?![\\p{L}\\p{N}_]|[.-][\\p{L}\\p{N}_]|['’]s\\b)`;
  const prefixSelected = new RegExp(
    `(?:\\b${BARE_SELECTION_VERB}|(?:^|[,;:.!?]\\s*|\\n)(?:please\\s+)?(?:on|from|via|under|for))\\s+(?:the\\s+)?${PLATFORM_MODIFIER}(?:${ACCOUNT_NOUN}\\s+)?(?:[\\p{L}\\p{N}_@.-]+\\s+(?:and|or)\\s+)?${tokenBoundary}`,
    "iu",
  );
  if (hasPositiveMatch(text, prefixSelected)) return true;
  const suffixSelected = new RegExp(
    `${tokenBoundary}\\s+${PLATFORM_MODIFIER}${ACCOUNT_NOUN}\\b`,
    "iu",
  );
  return hasPositiveMatch(text, suffixSelected);
}

/**
 * The accounts the request names explicitly: an @handle, a bare handle in
 * account-selection phrasing, an id, a unique display name, or a Project name
 * when that Project holds only one of the fitting accounts.
 */
function namedIn(
  message: string,
  candidates: readonly Candidate[],
): Candidate[] {
  // Unescape markdown-escaped handle characters (e.g. @acme\_hq) outside quotes.
  const text = withoutQuotedCopy(currentOwnerInstruction(message)).replace(
    /\\([_.@-])/g,
    "$1",
  );
  return candidates.filter((candidate) => {
    const handle = handleOf(candidate);
    if (handle && containsHandle(text, handle)) return true;
    if (handle && namesBareAccountToken(text, handle)) return true;
    if (text.includes(candidate.id)) return true;
    const displayName = candidate.displayName?.trim() ?? "";
    if (displayName.length > 0) {
      const sameDisplayName = candidates.filter(
        (other) =>
          (other.displayName?.trim().toLowerCase() ?? "") ===
          displayName.toLowerCase(),
      );
      if (sameDisplayName.length === 1) {
        if (/\s/.test(displayName)) {
          if (contains(text, displayName)) return true;
        } else if (namesBareAccountToken(text, displayName)) {
          return true;
        }
      }
    }
    const sameProject = candidates.filter(
      (other) => other.project.id === candidate.project.id,
    );
    return (
      sameProject.length === 1 &&
      candidate.project.name.trim().length > 0 &&
      contains(text, candidate.project.name.trim())
    );
  });
}

function label(candidate: Candidate): string {
  const handle = handleOf(candidate);
  const providerPrefix = candidate.provider ? `${candidate.provider}, ` : "";
  return `${handle ? `@${handle}` : "an account"} (${providerPrefix}Project "${candidate.project.name}", projectId ${candidate.project.id}, socialConnectionId ${candidate.id})`;
}

function labels(candidates: readonly Candidate[]): string {
  return candidates.map(label).join("; ");
}

/** The owner's own chat turn (including an admin retry of one): the only turn that asks the owner anything. */
async function isOwnersOwnChat(
  authorized: AuthorizedSokoBotRuntime,
): Promise<boolean> {
  if (authorized.turn.chainDepth !== 0 || authorized.askedByKind !== "OWNER") {
    return false;
  }
  if (authorized.turn.source === "CHAT") return true;
  if (authorized.turn.source !== "ADMIN_RETRY") return false;
  if (authorized.turn.clientTurnId?.startsWith("admin-schedule-retry:")) {
    return false;
  }
  if (typeof prisma.sokoBotTurn?.findFirst === "function") {
    const current = await prisma.sokoBotTurn.findFirst({
      where: {
        id: authorized.turn.id,
        sokoBotId: authorized.turn.sokoBotId,
      },
      select: { clientTurnId: true },
    });
    const clientTurnId =
      current?.clientTurnId ?? authorized.turn.clientTurnId ?? "";
    if (clientTurnId.startsWith("admin-schedule-retry:")) {
      return false;
    }
    if (clientTurnId.startsWith("admin-retry:")) {
      const originSource = await resolveSocialWriteOriginSource(
        authorized.turn,
        prisma,
      );
      return originSource === "CHAT";
    }
  }
  return true;
}

interface OwnerRequest {
  id: string;
  createdAt: Date;
  userMessage: string;
  destinationRoomId: string | null;
}

/** Background runs nest; deeper than this is no owner request to trust. */
const MAX_RUN_DEPTH = 8;

/**
 * The owner's own chat turn the work comes from: this turn, or for a
 * background run the turn that started it (its userMessage is the bot's
 * brief, never the owner's words). Null when no owner turn starts the chain.
 */
async function ownerRequest(
  authorized: AuthorizedSokoBotRuntime,
): Promise<OwnerRequest | null> {
  const select = {
    id: true,
    createdAt: true,
    userMessage: true,
    destinationRoomId: true,
    parentTurnId: true,
    source: true,
  } as const;
  let turn = await prisma.sokoBotTurn.findUnique({
    where: { id: authorized.turn.id },
    select,
  });
  for (let depth = 0; turn?.parentTurnId; depth += 1) {
    if (depth === MAX_RUN_DEPTH) return null;
    turn = await prisma.sokoBotTurn.findUnique({
      where: { id: turn.parentTurnId },
      select,
    });
  }
  return turn && (turn.source === "CHAT" || turn.source === "ADMIN_RETRY")
    ? turn
    : null;
}

/**
 * Accepts the pick only for a question still open in this chat (delivered
 * on an earlier turn, same room, owner and bot, not used by another turn)
 * whose options hold it. Nothing is claimed here: the draft's own save
 * claims it (claimAccountQuestion), so a draft that fails leaves it open.
 */
async function acceptAnswer(
  authorized: AuthorizedSokoBotRuntime,
  request: OwnerRequest,
  questionId: string,
  pick: string | null | undefined,
): Promise<string> {
  const question = await openAccountQuestion(
    {
      sokoBotId: authorized.turn.sokoBotId,
      requestedByUserId: authorized.turn.requestedByUserId,
      destinationRoomId: request.destinationRoomId,
      turnId: request.id,
      turnCreatedAt: request.createdAt,
    },
    questionId,
  );
  if (!question)
    throw new SokoBotRefusedUnsentError(
      "That account question is not open in this chat: it was not delivered, was asked on this turn, in another room or more than a day ago, or another turn used it. Create the post without accountQuestionId to ask again.",
    );
  if (!pick || !question.options.some((option) => option.id === pick))
    throw new SokoBotRefusedUnsentError(
      `Pass the socialConnectionId of the option the owner picked: one of ${question.options.map((option) => option.id).join(", ")}.`,
    );
  return question.id;
}

/**
 * Inside the transaction that saves the draft: the answering turn takes the
 * question, so a second turn cannot reuse it, and the same turn may draft
 * on several of its options. A draft that rolls back leaves it open.
 */
export async function claimAccountQuestion(
  tx: Prisma.TransactionClient,
  questionId: string,
  turnId: string,
): Promise<void> {
  const claimed = await tx.sokoBotAccountQuestion.updateMany({
    where: {
      id: questionId,
      OR: [{ answeredTurnId: null }, { answeredTurnId: turnId }],
    },
    data: { answeredTurnId: turnId },
  });
  if (claimed.count === 0)
    throw new SokoBotRefusedUnsentError(
      "That account question was just answered on another turn.",
    );
}

async function refuseAccountlessDraft(
  authorized: AuthorizedSokoBotRuntime,
  projectId: string,
  candidates: readonly Candidate[],
  projectName?: string,
): Promise<never> {
  const otherProjectAccounts: Candidate[] =
    await prisma.projectSocialConnection.findMany({
      where: {
        projectId,
        status: "active",
        project: {
          workspaceId: authorized.turn.workspaceId,
          closedAt: null,
          closingAt: null,
        },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        provider: true,
        externalHandle: true,
        project: { select: { id: true, name: true } },
      },
    });
  const otherOnProject =
    otherProjectAccounts.length > 0
      ? ` Connected accounts on this Project: ${labels(otherProjectAccounts)} (pass that socialConnectionId if you meant one of them).`
      : "";
  const otherProjectX =
    candidates.length === 1 && candidates[0]
      ? ` Another open Project has a connected X account: ${label(candidates[0])}.`
      : candidates.length > 1
        ? ` Other open Projects with connected X accounts: ${labels(candidates.slice(0, SHOWN))}.`
        : "";
  const subject = projectName ? `Project "${projectName}"` : "this Project";
  throw new SokoBotRefusedUnsentError(
    `No connected account was passed, and ${subject} has no connected X account, so no draft was saved. Do not create an accountless social post unless the owner explicitly asks for an unconnected preview. Tell the owner no account is connected for that network on ${subject}, guide them to connect an account in Project Social, and offer to share the draft text in chat or save a preview draft if they explicitly ask.${otherOnProject}${otherProjectX}`,
  );
}

export async function requireChosenSocialDestination(
  authorized: AuthorizedSokoBotRuntime,
  params: {
    projectId: string;
    socialConnectionId?: string | null;
    accountQuestionId?: string;
  },
): Promise<{ answersQuestionId?: string; answeringTurnId?: string }> {
  // Cuso posts for his one Project, on the accounts its plan names.
  if (getSokoBotVersion(authorized.turn.versionId).profile === "cmo") return {};
  if (!(await isOwnersOwnChat(authorized))) return {};
  // A background run drafts on what the owner chose in the request that
  // started it, never on an account its own brief names.
  const request = await ownerRequest(authorized);
  const background = request?.id !== authorized.turn.id;
  if (params.accountQuestionId) {
    if (!request)
      throw new SokoBotRefusedUnsentError(
        "No owner chat turn starts this run, so no account question can be answered here.",
      );
    return {
      answersQuestionId: await acceptAnswer(
        authorized,
        request,
        params.accountQuestionId,
        params.socialConnectionId,
      ),
      // The owner's turn takes it, so its runs may draft on the same answer.
      answeringTurnId: request.id,
    };
  }
  const picked = params.socialConnectionId
    ? await prisma.projectSocialConnection.findFirst({
        where: {
          id: params.socialConnectionId,
          projectId: params.projectId,
          project: { workspaceId: authorized.turn.workspaceId },
        },
        select: { provider: true, status: true },
      })
    : null;
  if (
    picked &&
    typeof picked.status === "string" &&
    picked.status !== "active"
  ) {
    throw new SokoBotRefusedUnsentError(
      `That social account is ${picked.status} (not active), so no draft was saved. Tell the owner to reconnect the account in Project Social first, or offer to share the draft copy in chat or save an unconnected preview if they explicitly ask.`,
    );
  }
  // Apply an explicit, affirmative unconnected-preview request consistently
  // regardless of whether the Project/workspace has 0, 1, or 2+ accounts.
  if (
    !params.socialConnectionId &&
    request &&
    ownerAskedForUnconnectedPreview(request.userMessage)
  ) {
    return {};
  }
  // Without an account the post is checked as an X post (social-posts).
  const provider = picked?.provider ?? "x";
  const candidates: Candidate[] = await prisma.projectSocialConnection.findMany(
    {
      where: {
        provider,
        status: "active",
        project: {
          workspaceId: authorized.turn.workspaceId,
          closedAt: null,
          closingAt: null,
        },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        externalHandle: true,
        displayName: true,
        project: { select: { id: true, name: true } },
      },
    },
  );
  if (candidates.length < 2) {
    if (params.socialConnectionId) return {};
    const sameProject = candidates.filter(
      (candidate) => candidate.project.id === params.projectId,
    );
    if (sameProject.length === 1 && sameProject[0]) {
      throw new SokoBotRefusedUnsentError(
        `Pass socialConnectionId from list_project_social_accounts instead of creating an accountless draft. This Project has ${label(sameProject[0])}. If the requested network has no connected account on this Project, do not save an orphan draft: tell the owner to connect an account in Project Social or explicitly ask for an unconnected preview.`,
      );
    }
    await refuseAccountlessDraft(authorized, params.projectId, candidates);
  }
  if (params.socialConnectionId && !picked) {
    throw new SokoBotRefusedUnsentError(
      "That social account was not found on this Project in this workspace, so no draft was saved. Check list_project_social_accounts and pass the matching projectId and active socialConnectionId.",
    );
  }
  const named = request ? namedIn(request.userMessage, candidates) : [];
  if (named.length === 1 && named[0]) {
    if (
      named[0].id === params.socialConnectionId &&
      named[0].project.id === params.projectId
    ) {
      return {};
    }
    throw new SokoBotRefusedUnsentError(
      `The owner named ${label(named[0])}. Create the post there, with that socialConnectionId and projectId.`,
    );
  }
  // When the owner explicitly named a Project that has zero active accounts for
  // this network and no socialConnectionId was passed, refuse cleanly rather
  // than asking them to pick among unrelated Projects' accounts.
  if (
    !params.socialConnectionId &&
    request &&
    !candidates.some((candidate) => candidate.project.id === params.projectId)
  ) {
    const targetProject = await prisma.project.findFirst({
      where: {
        id: params.projectId,
        workspaceId: authorized.turn.workspaceId,
      },
      select: { name: true },
    });
    const targetName = targetProject?.name.trim() ?? "";
    if (
      targetName.length > 0 &&
      contains(
        withoutQuotedCopy(currentOwnerInstruction(request.userMessage)),
        targetName,
      )
    ) {
      await refuseAccountlessDraft(
        authorized,
        params.projectId,
        candidates,
        targetName,
      );
    }
  }
  // Only the owner's own turn can ask: a run reports the choice back.
  if (!request || background)
    throw new SokoBotRefusedUnsentError(
      `${ASK_WHICH_ACCOUNT}, and the owner has not chosen one: ${labels(candidates.slice(0, SHOWN))}. Draft nothing in this run. Say in your report that the owner needs to pick the account; once they answer in chat, the post can be made there.`,
    );
  const question = await askOnce(authorized, {
    provider,
    destinationRoomId: request.destinationRoomId,
    optionIds: candidates.slice(0, SHOWN).map((candidate) => candidate.id),
  });
  const byId = new Map(
    candidates.map((candidate) => [candidate.id, candidate]),
  );
  const options = question.optionIds.flatMap((id) => {
    const option = byId.get(id);
    return option ? [option] : [];
  });
  const more = candidates.length - options.length;
  throw new SokoBotRefusedUnsentError(
    `${ASK_WHICH_ACCOUNT}, and the owner has not named one. Account question ${question.id}, offered accounts: ${labels(options)}${more > 0 ? `; ${more} more are connected (the owner can name one by @handle)` : ""}. Draft nothing on this turn. Core adds the question with these accounts, numbered, under your reply: do not list them yourself, and ask nothing else about the destination. After they answer, create the post with accountQuestionId ${question.id} and the socialConnectionId and projectId of the option they picked.`,
  );
}

/**
 * One question per asking turn and provider (a unique key): a second or
 * concurrent refusal on the turn repeats the stored question and its options.
 */
async function askOnce(
  authorized: AuthorizedSokoBotRuntime,
  input: {
    provider: string;
    destinationRoomId: string | null;
    optionIds: string[];
  },
): Promise<{ id: string; optionIds: string[] }> {
  const key = {
    turnId_provider: { turnId: authorized.turn.id, provider: input.provider },
  };
  const select = { id: true, optionIds: true } as const;
  const asked = await prisma.sokoBotAccountQuestion.findUnique({
    where: key,
    select,
  });
  if (asked) return asked;
  try {
    return await prisma.sokoBotAccountQuestion.create({
      data: {
        sokoBotId: authorized.turn.sokoBotId,
        turnId: authorized.turn.id,
        requestedByUserId: authorized.turn.requestedByUserId,
        ...input,
      },
      select,
    });
  } catch (error) {
    if (!isPrismaUniqueViolation(error)) throw error;
    return prisma.sokoBotAccountQuestion.findUniqueOrThrow({
      where: key,
      select,
    });
  }
}
