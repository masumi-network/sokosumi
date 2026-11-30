import type { Prisma } from "@sokosumi/database";
import { getSokoBotVersion } from "@sokosumi/soko-bot";
import { isPrismaUniqueViolation } from "@/helpers/prisma";
import prisma from "@/lib/db/prisma";
import { openAccountQuestion } from "@/lib/soko-bot/account-question";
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
  externalHandle: string | null;
  project: { id: string; name: string };
}

const handleOf = (candidate: Candidate) =>
  candidate.externalHandle?.replace(/^@/, "") ?? null;

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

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

const EXPLICIT_UNCONNECTED_PREVIEW =
  /\b(?:preview\s+drafts?|unconnected\s+(?:preview|draft)s?|accountless\s+(?:preview|draft)s?|without\s+(?:an?\s+)?(?:connected\s+)?(?:social\s+)?account|without\s+connecting|draft\s+(?:it|this|one|them|posts?)\s+anyway|save\s+(?:it|this|a\s+draft|a\s+preview|drafts?|previews?)\s+anyway|even\s+(?:without\s+(?:an?\s+)?account|if\s+(?:it'?s|it\s+is|none\s+is)\s+not\s+connected|though\s+(?:it'?s|it\s+is|none\s+is)\s+not\s+connected))\b/i;

/** Whether the owner explicitly asked to save an unconnected/accountless preview draft. */
export function ownerAskedForUnconnectedPreview(message: string): boolean {
  return EXPLICIT_UNCONNECTED_PREVIEW.test(withoutQuotedCopy(message));
}

/** The exact name, never part of a longer one. */
function contains(text: string, name: string): boolean {
  return new RegExp(
    `(^|[^\\p{L}\\p{N}_@])${escape(name)}(?![\\p{L}\\p{N}_])`,
    "iu",
  ).test(text);
}

/**
 * The accounts the request names exactly: an @handle or id, or a Project
 * name when that Project holds only one of the fitting accounts.
 */
function namedIn(
  message: string,
  candidates: readonly Candidate[],
): Candidate[] {
  const text = withoutQuotedCopy(message);
  return candidates.filter((candidate) => {
    const handle = handleOf(candidate);
    if (handle && contains(text, `@${handle}`)) return true;
    if (text.includes(candidate.id)) return true;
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
  return `${handle ? `@${handle}` : "an account"} (Project "${candidate.project.name}", projectId ${candidate.project.id}, socialConnectionId ${candidate.id})`;
}

function labels(candidates: readonly Candidate[]): string {
  return candidates.map(label).join("; ");
}

/** The owner's own chat turn: the only turn that asks the owner anything. */
function ownersOwnChat(authorized: AuthorizedSokoBotRuntime): boolean {
  return (
    authorized.turn.source === "CHAT" &&
    authorized.turn.chainDepth === 0 &&
    authorized.askedByKind === "OWNER"
  );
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
  if (!ownersOwnChat(authorized)) return {};
  // Cuso posts for his one Project, on the accounts its plan names.
  if (getSokoBotVersion(authorized.turn.versionId).profile === "cmo") return {};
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
        where: { id: params.socialConnectionId, projectId: params.projectId },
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
    if (request && ownerAskedForUnconnectedPreview(request.userMessage)) {
      return {};
    }
    await refuseAccountlessDraft(authorized, params.projectId, candidates);
  }
  const named = request ? namedIn(request.userMessage, candidates) : [];
  if (named.length > 0) {
    if (named.some((candidate) => candidate.id === params.socialConnectionId))
      return {};
    throw new SokoBotRefusedUnsentError(
      `The owner named ${labels(named)}. Create the post there, with that socialConnectionId and projectId.`,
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
      contains(withoutQuotedCopy(request.userMessage), targetName)
    ) {
      if (ownerAskedForUnconnectedPreview(request.userMessage)) {
        return {};
      }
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
