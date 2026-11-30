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

/** Options that can still take a post (connected, in an open Project), in stored order. */
async function liveOptions(
  client: Prisma.TransactionClient,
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

function optionMentionIndex(
  text: string,
  option: ParsedShownOption,
  all: readonly ParsedShownOption[],
): number {
  const indices: number[] = [];
  if (option.handle) {
    const atIndex = mentionIndex(text, `@${option.handle}`);
    if (atIndex >= 0) indices.push(atIndex);
    const uniqueHandle =
      all.filter(
        (other) => other.handle?.toLowerCase() === option.handle?.toLowerCase(),
      ).length === 1;
    if (uniqueHandle) {
      const bareIndex = mentionIndex(text, option.handle);
      if (bareIndex >= 0) indices.push(bareIndex);
    }
  }
  if (option.projectName) {
    const uniqueProject =
      all.filter(
        (other) =>
          other.projectName?.toLowerCase() ===
          option.projectName?.toLowerCase(),
      ).length === 1;
    if (uniqueProject) {
      const projectIndex = mentionIndex(text, option.projectName);
      if (projectIndex >= 0) indices.push(projectIndex);
    }
  }
  return indices.length > 0 ? Math.min(...indices) : -1;
}

const ACCOUNT_ASK_WHICH =
  /\b(?:which|what)\s+(?:of\s+(?:these|the|your|those)\s+)?(?:(?:x|twitter|linkedin|instagram|facebook|tiktok|youtube|social)\s+){0,2}(?:accounts?|handles?|profiles?|channels?|pages?)\b/i;

const ACCOUNT_ASK_IMPERATIVE =
  /\b(?:pick|choose|select|confirm|tell\s+me|let\s+me\s+know|specify|reply\s+with)\s+(?:which\s+)?(?:(?:x|twitter|linkedin|instagram|facebook|tiktok|youtube|social)\s+)?(?:accounts?|handles?|profiles?|channels?)\b/i;

const ASK_CUE =
  /\?|\b(?:let\s+me\s+know|tell\s+me|please\s+(?:confirm|pick|choose|select|reply|specify)|confirm\s+which|reply\s+with)\b/i;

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
    const namedCount = options.filter(
      (option) => optionMentionIndex(text, option, options) >= 0,
    ).length;
    if (namedCount >= 2 && text.includes("?")) {
      return true;
    }
  }
  return false;
}

/**
 * Prevents double-asking when Core appended its numbered account-picker block
 * onto a reply that already asks which account to use:
 * - If the reply already names every live option, drops Core's duplicate block
 *   and aligns the stored `optionIds` order with their appearance in the reply
 *   so a later numeric answer ("1" / "the first one") matches what the owner read.
 * - If the reply asks which account without naming all options, drops only the
 *   duplicate heading line and keeps the numbered options once.
 * - Otherwise leaves the answer unchanged.
 */
export async function deduplicateAccountQuestionInAnswer(
  tx: Prisma.TransactionClient,
  turnId: string,
  answerText: string,
): Promise<string> {
  const match = TRAILING_ACCOUNT_QUESTION.exec(answerText);
  if (!match) return answerText;

  const base = answerText.slice(0, match.index);
  const optionsBlock = (match[1] ?? "").trimEnd();
  if (base.endsWith(`\n\n${optionsBlock}`)) return base;

  const parsedOptions = optionsBlock.split("\n").map(parseShownOptionLine);
  if (!replyAlreadyAsksWhichAccount(base, parsedOptions)) {
    return answerText;
  }

  const question = await tx.sokoBotAccountQuestion.findFirst({
    where: { turnId, answeredTurnId: null, shownAt: { not: null } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, optionIds: true },
  });
  if (question) {
    const live = await liveOptions(tx, question.optionIds);
    if (live.length >= 2) {
      const liveParsed: ParsedShownOption[] = live.map((option) => ({
        handle: option.externalHandle?.replace(/^@/, "") ?? null,
        projectName: option.project.name.trim() || null,
      }));
      const positioned = live.map((option, idx) => ({
        option,
        index: optionMentionIndex(base, liveParsed[idx]!, liveParsed),
      }));
      if (positioned.every((item) => item.index >= 0)) {
        const orderedIds = [...positioned]
          .sort(
            (a, b) => a.index - b.index || a.option.number - b.option.number,
          )
          .map((item) => item.option.id);
        if (orderedIds.some((id, idx) => id !== question.optionIds[idx])) {
          await tx.sokoBotAccountQuestion.update({
            where: { id: question.id },
            data: { optionIds: orderedIds },
          });
        }
        return base;
      }
      return `${base}\n\n${optionsBlock}`;
    }
  }

  const allParsedNamed =
    parsedOptions.length >= 2 &&
    parsedOptions.every(
      (option) => optionMentionIndex(base, option, parsedOptions) >= 0,
    );
  return allParsedNamed ? base : `${base}\n\n${optionsBlock}`;
}
