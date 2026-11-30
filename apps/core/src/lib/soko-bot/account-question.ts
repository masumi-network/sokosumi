import type { Prisma } from "@sokosumi/database";
import prisma from "@/lib/db/prisma";

/** Core's own line, first of the question it adds under a reply. */
export const ACCOUNT_QUESTION_HEADING = "Which account should this go on?";

/** An unanswered account question stays open this long. */
export const ACCOUNT_QUESTION_OPEN_MS = 24 * 60 * 60 * 1_000;

export interface AccountQuestionScope {
  sokoBotId: string;
  requestedByUserId: string | null;
  destinationRoomId: string | null;
  /** The turn now answering: the question must be older, and delivered. */
  turnId: string;
  turnCreatedAt: Date;
}

interface AccountOption {
  id: string;
  externalHandle: string | null;
  projectId: string;
  project: { name: string };
  /** Its number in the shown list, kept when an earlier option drops out. */
  number: number;
}

const OPTION_SELECT = {
  id: true,
  externalHandle: true,
  projectId: true,
  project: { select: { name: true } },
} as const;

interface LiveOptionsClient {
  projectSocialConnection: {
    findMany(args: {
      where: {
        id: { in: string[] };
        status: "active";
        project: { closedAt: null; closingAt: null };
      };
      select: typeof OPTION_SELECT;
    }): PromiseLike<
      Array<{
        id: string;
        externalHandle: string | null;
        projectId: string;
        project: { name: string };
      }>
    >;
  };
}

export interface AccountQuestionDedupeClient extends LiveOptionsClient {
  sokoBotAccountQuestion: {
    findFirst(args: {
      where: {
        turnId: string;
        answeredTurnId?: null;
        shownAt?: { not: null };
      };
      orderBy: [{ createdAt: "asc" }, { id: "asc" }];
      select: {
        id: true;
        optionIds: true;
        answeredTurnId: true;
        shownAt: true;
      };
    }): PromiseLike<{
      id: string;
      optionIds: string[];
      answeredTurnId: string | null;
      shownAt: Date | null;
    } | null>;
    update(args: {
      where: { id: string };
      data: { optionIds: string[] };
    }): PromiseLike<unknown>;
  };
}

/** Options that can still take a post (connected, in an open Project), in stored order. */
async function liveOptions(
  client: LiveOptionsClient,
  optionIds: readonly string[],
): Promise<AccountOption[]> {
  const options = await client.projectSocialConnection.findMany({
    where: {
      id: { in: [...optionIds] },
      status: "active",
      project: { closedAt: null, closingAt: null },
    },
    select: OPTION_SELECT,
  });
  const byId = new Map(options.map((option) => [option.id, option]));
  return optionIds.flatMap((id, index) => {
    const option = byId.get(id);
    return option ? [{ ...option, number: index + 1 }] : [];
  });
}

const handleOf = (option: AccountOption) =>
  option.externalHandle
    ? `@${option.externalHandle.replace(/^@/, "")}`
    : "an account";

/** What the owner reads: handle and Project, numbered, no ids. */
function shownOption(option: AccountOption, index: number): string {
  return `${index + 1}. ${handleOf(option)} (${option.project.name})`;
}

/** Stored order, renumbered: what Core shows when it asks. */
const asShown = (options: AccountOption[]) =>
  options.map((option, index) => ({ ...option, number: index + 1 }));

/**
 * Core asks the question itself, under the reply of the turn whose draft it
 * refused: the owner then sees exactly the stored options in the stored
 * order, and the question counts as shown. A turn that ends silent, or never
 * reaches its reply, leaves it unshown, so no later turn recalls it.
 */
export async function showAccountQuestion(
  tx: Prisma.TransactionClient,
  turnId: string,
  /** False when the reply says nothing to the owner: then it is unshown. */
  visible = true,
): Promise<string | null> {
  const question = await tx.sokoBotAccountQuestion.findFirst({
    where: { turnId, answeredTurnId: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, optionIds: true },
  });
  if (!question) return null;
  const live = visible ? await liveOptions(tx, question.optionIds) : [];
  // Settlement rebuilds the reply: what the last build shows is what the
  // owner reads, so a question it leaves out is unshown again.
  if (live.length < 2) {
    await tx.sokoBotAccountQuestion.update({
      where: { id: question.id },
      data: { shownAt: null },
    });
    return null;
  }
  const options = asShown(live);
  // What was shown is what is stored: the numbers the owner reads.
  await tx.sokoBotAccountQuestion.update({
    where: { id: question.id },
    data: {
      shownAt: new Date(),
      optionIds: options.map((option) => option.id),
    },
  });
  return `${ACCOUNT_QUESTION_HEADING}\n${options.map(shownOption).join("\n")}`;
}

/**
 * The account question still open in this chat: shown to the owner on an
 * earlier turn of this bot for this owner in the same room, delivered (that
 * turn completed with a reply), less than a day old, and not used by
 * another turn.
 */
export async function openAccountQuestion(
  scope: AccountQuestionScope,
  questionId?: string,
) {
  const question = await prisma.sokoBotAccountQuestion.findFirst({
    where: {
      ...(questionId ? { id: questionId } : {}),
      sokoBotId: scope.sokoBotId,
      requestedByUserId: scope.requestedByUserId,
      destinationRoomId: scope.destinationRoomId,
      turnId: { not: scope.turnId },
      shownAt: { not: null },
      createdAt: {
        lt: scope.turnCreatedAt,
        gte: new Date(scope.turnCreatedAt.getTime() - ACCOUNT_QUESTION_OPEN_MS),
      },
      OR: [{ answeredTurnId: null }, { answeredTurnId: scope.turnId }],
      // Delivered: the reply that asked reached the chat. A room turn needs
      // its delivery to that room (one that failed, was held back or never
      // made leaves the question unasked); the Personal Assistant page shows
      // the turn's own answer, so its room delivery is recorded as
      // suppressed for that page. A turn without a room has no delivery.
      turn: {
        status: "COMPLETED",
        finalAnswer: { not: null },
        ...(scope.destinationRoomId
          ? {
              deliveries: {
                some: {
                  roomId: scope.destinationRoomId,
                  OR: [
                    { status: { in: ["PERSISTED", "PUBLISHED"] } },
                    { status: "SUPPRESSED", reason: "ASSISTANT_PAGE" },
                  ],
                },
              },
            }
          : {}),
      },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, optionIds: true },
  });
  if (!question) return null;
  const options = await liveOptions(prisma, question.optionIds);
  // Nothing left to pick from: no question to carry.
  return options.length > 0 ? { id: question.id, options } : null;
}

/** For the next owner turn's packet: what to pass, and never to show. */
export function accountQuestionHint(
  question: NonNullable<Awaited<ReturnType<typeof openAccountQuestion>>>,
): string {
  const options = question.options
    .map(
      (option) =>
        `${option.number}. ${handleOf(option)} (Project "${option.project.name}", projectId ${option.projectId}, socialConnectionId ${option.id})`,
    )
    .join("; ");
  return `Your last reply asked the owner which account a post should go on, and Core listed the options exactly in this order: accountQuestionId ${question.id}, ${options}. If this message picks one, create the post with that accountQuestionId and the option's socialConnectionId and projectId. If it is unclear which one they mean, ask again. These ids are for the tool: never show them to the owner.`;
}

const escapeRegex = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const TRAILING_ACCOUNT_QUESTION = new RegExp(
  `\\n\\n${escapeRegex(ACCOUNT_QUESTION_HEADING)}\\n((?:\\d+\\. [^\\n]+(?:\\n|$))+)$`,
);

/** Core's own heading-stripped trailing numbered options list (e.g. `1. @handle (Project)`). */
const TRAILING_CORE_OPTION_LIST =
  /\n\n(1\. (?:@[^\s()]+|an account) \([^()\n]+\)(?:\n\d+\. (?:@[^\s()]+|an account) \([^()\n]+\))*)$/;

interface ParsedShownOption {
  handle: string | null;
  projectName: string | null;
}

function parseShownOptionLine(line: string): ParsedShownOption {
  const match = /^\d+\.\s+(.+?)\s+\((.+)\)$/.exec(line.trim());
  if (!match) return { handle: null, projectName: null };
  const rawHandle = match[1]?.trim() ?? "";
  const projectName = match[2]?.trim() || null;
  return {
    handle: rawHandle.startsWith("@") ? rawHandle.slice(1) : null,
    projectName,
  };
}

function mentionIndex(text: string, token: string): number {
  const regex = new RegExp(
    `(^|[^\\p{L}\\p{N}_@])(${escapeRegex(token)})(?![\\p{L}\\p{N}_])`,
    "iu",
  );
  const match = regex.exec(text);
  if (!match) return -1;
  return match.index + (match[1]?.length ?? 0);
}

const ACCOUNT_ASK_WHICH =
  /\b(?:which|what)\s+(?:of\s+(?:these|the|your|those)\s+)?(?:(?:x|twitter|linkedin|instagram|facebook|tiktok|youtube|social)\s+){0,2}(?:accounts?|handles?|profiles?|channels?|pages?)\b/i;

const ACCOUNT_ASK_IMPERATIVE =
  /\b(?:pick|choose|select|confirm|tell\s+me|let\s+me\s+know|specify|reply\s+with)\s+(?:which\s+)?(?:(?:x|twitter|linkedin|instagram|facebook|tiktok|youtube|social)\s+)?(?:accounts?|handles?|profiles?|channels?)\b/i;

const ASK_CUE =
  /\?|\b(?:let\s+me\s+know|tell\s+me|please\s+(?:confirm|pick|choose|select|reply|specify)|confirm\s+which|reply\s+with)\b/i;

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function explicitHandleCountInSentence(
  sentence: string,
  options: readonly ParsedShownOption[],
): number {
  let count = 0;
  for (const option of options) {
    if (option.handle && mentionIndex(sentence, `@${option.handle}`) >= 0) {
      count += 1;
    }
  }
  return count;
}

function isAccountChoiceSentence(
  sentence: string,
  options: readonly ParsedShownOption[],
): boolean {
  if (ACCOUNT_ASK_IMPERATIVE.test(sentence)) return true;
  if (ACCOUNT_ASK_WHICH.test(sentence) && ASK_CUE.test(sentence)) return true;
  if (
    options.length >= 2 &&
    ASK_CUE.test(sentence) &&
    explicitHandleCountInSentence(sentence, options) >= 2
  ) {
    return true;
  }
  return false;
}

function matchOptionInChoiceLine(
  line: string,
  options: readonly ParsedShownOption[],
): number | null {
  const matched: number[] = [];
  for (let i = 0; i < options.length; i += 1) {
    const option = options[i]!;
    if (option.handle) {
      const hasAt = mentionIndex(line, `@${option.handle}`) >= 0;
      const uniqueHandle =
        options.filter(
          (other) =>
            other.handle?.toLowerCase() === option.handle?.toLowerCase(),
        ).length === 1;
      const hasBare = uniqueHandle && mentionIndex(line, option.handle) >= 0;
      if (hasAt || hasBare) {
        matched.push(i);
      }
    } else if (option.projectName) {
      const uniqueProject =
        options.filter(
          (other) =>
            other.projectName?.toLowerCase() ===
            option.projectName?.toLowerCase(),
        ).length === 1;
      if (uniqueProject && mentionIndex(line, option.projectName) >= 0) {
        matched.push(i);
      }
    }
  }
  return matched.length === 1 ? matched[0]! : null;
}

function matchChoiceLines(
  lines: readonly string[],
  options: readonly ParsedShownOption[],
): number[] | null {
  if (lines.length !== options.length) return null;
  const order: number[] = [];
  const seen = new Set<number>();
  for (const line of lines) {
    const matched = matchOptionInChoiceLine(line, options);
    if (matched === null || seen.has(matched)) return null;
    seen.add(matched);
    order.push(matched);
  }
  return order.length === options.length ? order : null;
}

/**
 * Resolves the exact displayed option order ONLY when `text` explicitly lists
 * every option as choices (a numbered list `1. ...`, a bulleted list `- ...`,
 * or inline `@handle` choices inside the account-question sentence itself).
 * Earlier prose mentions (e.g. "I checked @pat.") and bare project names in
 * narrative prose never determine choice order or strip Core's numbered picker.
 */
function displayedOptionOrder(
  text: string,
  options: readonly ParsedShownOption[],
): number[] | null {
  if (options.length < 2) return null;
  const rawLines = text.split("\n");

  // 1. Explicit numbered list (1. ... / 1) ...), taking the last complete run.
  const numberedRuns: string[][] = [];
  let currentNumbered: string[] = [];
  let expectedNumber = 1;
  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const match = /^(\d+)[.)]\s+(.+)$/.exec(trimmed);
    const num = match ? Number(match[1]) : NaN;
    if (match?.[2] && num === expectedNumber) {
      currentNumbered.push(match[2]);
      expectedNumber += 1;
    } else if (match?.[2] && num === 1) {
      if (currentNumbered.length > 0) numberedRuns.push(currentNumbered);
      currentNumbered = [match[2]];
      expectedNumber = 2;
    } else {
      if (currentNumbered.length > 0) numberedRuns.push(currentNumbered);
      currentNumbered = [];
      expectedNumber = 1;
    }
  }
  if (currentNumbered.length > 0) numberedRuns.push(currentNumbered);
  for (let i = numberedRuns.length - 1; i >= 0; i -= 1) {
    const matched = matchChoiceLines(numberedRuns[i]!, options);
    if (matched) return matched;
  }

  // 2. Explicit bulleted list (- / * / •), taking the last complete run.
  const bulletRuns: string[][] = [];
  let currentBullets: string[] = [];
  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      if (currentBullets.length > 0) {
        bulletRuns.push(currentBullets);
        currentBullets = [];
      }
      continue;
    }
    const match = /^[-*•]\s+(.+)$/.exec(trimmed);
    if (match?.[1]) {
      currentBullets.push(match[1]);
    } else if (currentBullets.length > 0) {
      bulletRuns.push(currentBullets);
      currentBullets = [];
    }
  }
  if (currentBullets.length > 0) bulletRuns.push(currentBullets);
  for (let i = bulletRuns.length - 1; i >= 0; i -= 1) {
    const matched = matchChoiceLines(bulletRuns[i]!, options);
    if (matched) return matched;
  }

  // 3. Inline @handle choices inside the account-question sentence itself.
  const sentences = splitSentences(text);
  for (let i = sentences.length - 1; i >= 0; i -= 1) {
    const sentence = sentences[i]!;
    if (!isAccountChoiceSentence(sentence, options)) continue;
    const positioned: Array<{ optionIndex: number; charIndex: number }> = [];
    let allFound = true;
    for (let idx = 0; idx < options.length; idx += 1) {
      const option = options[idx]!;
      let charIndex = -1;
      if (option.handle) {
        charIndex = mentionIndex(sentence, `@${option.handle}`);
      } else if (option.projectName) {
        const uniqueProject =
          options.filter(
            (other) =>
              other.projectName?.toLowerCase() ===
              option.projectName?.toLowerCase(),
          ).length === 1;
        if (uniqueProject) {
          charIndex = mentionIndex(sentence, option.projectName);
        }
      }
      if (charIndex < 0) {
        allFound = false;
        break;
      }
      positioned.push({ optionIndex: idx, charIndex });
    }
    if (allFound) {
      const distinctPositions = new Set(
        positioned.map((item) => item.charIndex),
      );
      if (distinctPositions.size === options.length) {
        return [...positioned]
          .sort((a, b) => a.charIndex - b.charIndex)
          .map((item) => item.optionIndex);
      }
    }
  }

  return null;
}

/**
 * Whether the bot's own reply text already asks the owner which social
 * account to use (so appending Core's heading + list verbatim would double-ask).
 */
export function replyAlreadyAsksWhichAccount(
  text: string,
  options: readonly ParsedShownOption[] = [],
): boolean {
  if (ACCOUNT_ASK_IMPERATIVE.test(text)) return true;
  if (ACCOUNT_ASK_WHICH.test(text) && ASK_CUE.test(text)) return true;
  if (options.length >= 2) {
    return splitSentences(text).some(
      (sentence) =>
        ASK_CUE.test(sentence) &&
        explicitHandleCountInSentence(sentence, options) >= 2,
    );
  }
  return false;
}

const QUESTION_DEDUPE_SELECT = {
  id: true,
  optionIds: true,
  answeredTurnId: true,
  shownAt: true,
} as const;

/**
 * Prevents double-asking when Core appended its numbered account-picker block
 * onto a reply that already asks which account to use:
 * - If the reply explicitly displays every live option as choices (numbered
 *   list, bulleted list, or inline `@handle`s in the account-question
 *   sentence), drops Core's duplicate block and aligns stored `optionIds` with
 *   the displayed order so a later numeric answer ("1" / "the first one")
 *   matches what the owner read.
 * - If the reply asks which account without displaying all options, drops only
 *   the duplicate heading line and keeps Core's numbered options once.
 * - On non-narrative settlement rebuilds where live options changed or dropped
 *   below 2, replaces or strips stale heading-stripped Core option lists so
 *   owners never see outdated or duplicate numbered lists.
 * - Otherwise leaves the answer unchanged.
 */
export async function deduplicateAccountQuestionInAnswer(
  tx: AccountQuestionDedupeClient,
  turnId: string,
  answerText: string,
): Promise<string> {
  const match = TRAILING_ACCOUNT_QUESTION.exec(answerText);
  if (!match) {
    // Non-narrative settlement rebuild when showAccountQuestion returned null
    // (live options dropped below 2 or the question was answered): strip any
    // stale heading-stripped Core option list left from finishTurn.
    const staleTrailing = TRAILING_CORE_OPTION_LIST.exec(answerText);
    if (!staleTrailing) return answerText;
    const question = await tx.sokoBotAccountQuestion.findFirst({
      where: { turnId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: QUESTION_DEDUPE_SELECT,
    });
    if (
      question &&
      (question.shownAt === null || question.answeredTurnId !== null)
    ) {
      return answerText.slice(0, staleTrailing.index);
    }
    return answerText;
  }

  const base = answerText.slice(0, match.index);
  const optionsBlock = (match[1] ?? "").trimEnd();
  if (base.endsWith(`\n\n${optionsBlock}`)) return base;

  const parsedOptions = optionsBlock.split("\n").map(parseShownOptionLine);
  const staleTrailing = TRAILING_CORE_OPTION_LIST.exec(base);
  const baseAsks = replyAlreadyAsksWhichAccount(base, parsedOptions);
  if (!baseAsks && !staleTrailing) {
    return answerText;
  }

  const question = await tx.sokoBotAccountQuestion.findFirst({
    where: { turnId, answeredTurnId: null, shownAt: { not: null } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: QUESTION_DEDUPE_SELECT,
  });
  if (question) {
    const live = await liveOptions(tx, question.optionIds);
    if (live.length >= 2) {
      const liveParsed: ParsedShownOption[] = live.map((option) => ({
        handle: option.externalHandle?.replace(/^@/, "") ?? null,
        projectName: option.project.name.trim() || null,
      }));
      if (baseAsks) {
        const order = displayedOptionOrder(base, liveParsed);
        if (order) {
          const orderedIds = order.map((idx) => live[idx]!.id);
          if (orderedIds.some((id, idx) => id !== question.optionIds[idx])) {
            await tx.sokoBotAccountQuestion.update({
              where: { id: question.id },
              data: { optionIds: orderedIds },
            });
          }
          return base;
        }
      }
      if (staleTrailing) {
        const cleanBase = base.slice(0, staleTrailing.index);
        return replyAlreadyAsksWhichAccount(cleanBase, liveParsed)
          ? `${cleanBase}\n\n${optionsBlock}`
          : `${cleanBase}\n\n${ACCOUNT_QUESTION_HEADING}\n${optionsBlock}`;
      }
      return baseAsks ? `${base}\n\n${optionsBlock}` : answerText;
    }
  }

  if (baseAsks && displayedOptionOrder(base, parsedOptions)) {
    return base;
  }
  if (staleTrailing) {
    const cleanBase = base.slice(0, staleTrailing.index);
    return replyAlreadyAsksWhichAccount(cleanBase, parsedOptions)
      ? `${cleanBase}\n\n${optionsBlock}`
      : `${cleanBase}\n\n${ACCOUNT_QUESTION_HEADING}\n${optionsBlock}`;
  }
  return baseAsks ? `${base}\n\n${optionsBlock}` : answerText;
}
