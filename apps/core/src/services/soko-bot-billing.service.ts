import type { Prisma } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { hasAssignedOrganizationSeat } from "@sokosumi/database/helpers";
import { CMO_SOKO_BOT_VERSION_IDS } from "@sokosumi/soko-bot";
import { convertCreditsToCents } from "@sokosumi/utils";
import { v7 as uuidv7 } from "uuid";
import { getEnv } from "@/config/env";
import { isPersonalSokoBot, isSharedSokoBot } from "@/helpers/soko-bot-kind";
import { getBalance, getOrganizationPoolBalance } from "@/lib/credits/balance";
import { spend } from "@/lib/credits/spend";
import {
  CMO_RECOVERY_EMAIL_EVENT,
  parseCmoRecoveryAskKey,
} from "@/lib/cuso-email/recovery";
import { createNetworkScope, type MainnetScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import {
  dailyCreditCapRefusal,
  dailyCreditCapRefusalNow,
} from "@/lib/soko-bot/daily-credit-cap";

const SOKO_BOT_TURN_COST_HISTORY_SIZE = 3;
const SOKO_BOT_BILLING_SHORTFALL_ERROR_KIND = "insufficient_credits";

/** A turn cannot start: the member has no Seat, or there are not enough credits. */
export class SokoBotBillingAccessError extends Error {
  constructor(
    message: string,
    /** `cmo_paused`: a Cuso without a paid CMO plan (ADR 0068). */
    /** `daily_cap`: the bot spent its owner's daily credit limit. */
    readonly reason:
      | "seat"
      | "credits"
      | "cmo_paused"
      | "daily_cap" = "credits",
  ) {
    super(message);
  }
}

export interface SokoBotUsageChargeResult {
  chargedCents: bigint;
  expectedCents: bigint;
  shortfall: boolean;
  /** The wallet the charge drew on: its organization, null for a personal
   * one. Null too when the turn had nothing to charge. */
  organizationId: string | null;
  /**
   * A Cuso's Project, whose Project credits (plan, top-up, Tester) pay his
   * charges first (ADR 0067): the pool's low-credit notice, which links to
   * Sokosumi's pool top-up, is not his. Null for every other bot.
   */
  cusoProjectId: string | null;
}

function sokoBotTurnUsageIdempotencyKey(turnId: string): string {
  return `soko-bot-turn:${turnId}`;
}

/**
 * The owner's balance for a Soko Bot charge, so a runtime caller that also
 * checks the Network reads credits through this service, not the module.
 */
export async function sokoBotOwnerBalance(
  ...args: Parameters<typeof getBalance>
): Promise<bigint> {
  return await getBalance(...args);
}

/**
 * A turn that ran the model bills at least the per-turn minimum, even when
 * the provider reported no cost for it; otherwise those turns were free and
 * left no trace in the owner's credit history.
 */
export function sokoBotUsageCents(
  costUsdMicros: bigint,
  ranModel = false,
): bigint {
  if (costUsdMicros <= 0n) {
    return ranModel
      ? convertCreditsToCents(getEnv().SOKO_BOT_MIN_TURN_CREDITS)
      : 0n;
  }
  const env = getEnv();
  const costUsd = Number(costUsdMicros) / 1_000_000;
  const meteredCredits = costUsd * env.SOKO_BOT_CREDITS_PER_USD;
  return convertCreditsToCents(
    Math.max(meteredCredits, env.SOKO_BOT_MIN_TURN_CREDITS),
  );
}

export interface SokoBotPayer {
  /** Personal owner; null for a shared bot, which only the organization pays for. */
  userId: string | null;
  organizationId: string | null;
  /** The bot's Project (Cuso's): its Project credits pay first (ADR 0067). */
  projectId?: string | null;
  /**
   * Cuso in free hiring (ADR 0068): his turns are not charged and start
   * without credits.
   */
  freeHiring?: boolean;
  /** A Cuso: the CMO subscription gate applies to his turns. */
  cuso?: boolean;
}

/** The credit scope a bot's charges and gates read: its Project, or none. */
function payerProjectScope(payer: SokoBotPayer | null): {
  projectId: string | null;
} {
  return { projectId: payer?.projectId ?? null };
}

/**
 * Bots in an organization workspace bill the organization, like its Tasks.
 * A member's turn spends through that member, whose Seat gates it; a turn
 * nobody asked for draws on the pool with no Seat check (ADR 0057). This is
 * where a charge's Project is resolved from Cuso, so free hiring is decided
 * here too.
 */
async function sokoBotPayer(
  scope: MainnetScope,
  sokoBotId: string,
  client: Pick<Prisma.TransactionClient, "sokoBot" | "$queryRaw">,
): Promise<SokoBotPayer | null> {
  const bot = await client.sokoBot.findUnique({
    where: { id: sokoBotId },
    select: {
      userId: true,
      projectId: true,
      versionId: true,
      workspace: { select: { organizationId: true } },
    },
  });
  if (!bot) return null;
  const mayBeCuso =
    bot.userId === null &&
    bot.projectId !== null &&
    CMO_SOKO_BOT_VERSION_IDS.includes(bot.versionId ?? "");
  return {
    userId: bot.userId,
    organizationId: bot.workspace.organizationId,
    projectId: bot.projectId,
    freeHiring: mayBeCuso && (await cusoInFreeHiring(scope, sokoBotId, client)),
    cuso: mayBeCuso,
  };
}

async function cusoInFreeHiring(
  scope: MainnetScope,
  sokoBotId: string,
  client: Pick<Prisma.TransactionClient, "sokoBot" | "$queryRaw">,
): Promise<boolean> {
  const { isCusoInFreeHiring } = await import("@/services/cmo-billing.service");
  return isCusoInFreeHiring(scope, sokoBotId, client);
}

async function cusoMayWork(
  scope: MainnetScope,
  projectId: string,
): Promise<boolean> {
  const { cmoSubscriptionAllowsWork } = await import(
    "@/services/cmo-billing.service"
  );
  return cmoSubscriptionAllowsWork(scope, projectId, new Date());
}

/** Cuso's free answers to replies on one email D thread (decision 9). */
const CMO_CHECKOUT_FREE_REPLIES = 3;

type CheckoutReplyDb = Pick<
  Prisma.TransactionClient,
  "chatRoomMention" | "cusoEmailThread" | "sokoBotTurn"
>;

/**
 * The email D thread a chat mention replies on, for this Cuso: the owner's
 * reply to recovery email D, which Cuso answers free while he waits at
 * checkout (decision 9). Null for any other email thread, or chat.
 */
async function cmoCheckoutReplyThread(
  db: CheckoutReplyDb,
  chatMentionId: string,
  sokoBotId: string,
): Promise<string | null> {
  const { cusoEmailThreadForTurn } = await import(
    "@/services/cuso-email-reply.service"
  );
  const threadId = await cusoEmailThreadForTurn(db, {
    source: "CHAT",
    chatMentionId,
  });
  if (!threadId) return null;
  const thread = await db.cusoEmailThread.findUnique({
    where: { id: threadId },
    select: { askKey: true, sokoBotId: true },
  });
  return thread?.sokoBotId === sokoBotId &&
    parseCmoRecoveryAskKey(thread.askKey ?? "")?.stage === "d"
    ? threadId
    : null;
}

/**
 * Whether the thread has a free answer left: fewer than
 * {@link CMO_CHECKOUT_FREE_REPLIES} earlier answers on it. A turn that failed
 * or was cancelled answered nothing, so it does not count. `before` is the
 * turn's own start at the charge; `otherThan` leaves out the turn being
 * reserved.
 */
async function checkoutReplyLeft(
  db: CheckoutReplyDb,
  sokoBotId: string,
  threadId: string,
  bounds: { before?: Date; otherThan?: string } = {},
): Promise<boolean> {
  const earlier = await db.sokoBotTurn.count({
    where: {
      sokoBotId,
      source: "CHAT",
      status: { notIn: ["FAILED", "CANCELLED"] },
      chatMention: {
        message: { metadata: { path: ["email_thread_id"], equals: threadId } },
      },
      ...(bounds.before ? { createdAt: { lt: bounds.before } } : {}),
      ...(bounds.otherThan ? { id: { not: bounds.otherThan } } : {}),
    },
  });
  return earlier < CMO_CHECKOUT_FREE_REPLIES;
}

/**
 * Under the bot's lock, where foreground turns are serialized: two replies
 * that passed {@link requireSokoBotTurnFunding} together recount here, so
 * only the free answers left run past the pause.
 */
export async function requireCmoCheckoutReplyLeft(
  tx: Prisma.TransactionClient,
  sokoBotId: string,
  threadId: string,
  reservedTurnId?: string,
): Promise<void> {
  if (
    !(await checkoutReplyLeft(tx, sokoBotId, threadId, {
      otherThan: reservedTurnId,
    }))
  )
    throw new SokoBotBillingAccessError(
      "Cuso is paused: his free answers on this email are used up.",
      "cmo_paused",
    );
}

/**
 * A recovery email turn, or Cuso's answer to a reply on email D, of a Cuso
 * at checkout counts as free hiring (docs/features/cmo-recovery-emails.md,
 * decisions 6 and 9). Only Core writes the brief event and the thread's
 * ask key, so no request can claim either.
 */
async function isCmoRecoveryTurnAtCheckout(
  scope: MainnetScope,
  turnId: string,
  sokoBotId: string,
  projectId: string,
  tx: Prisma.TransactionClient,
): Promise<boolean> {
  const [brief, turn] = await Promise.all([
    tx.sokoBotRuntimeEvent.findFirst({
      where: { turnId, type: CMO_RECOVERY_EMAIL_EVENT },
      select: { id: true },
    }),
    tx.sokoBotTurn.findUnique({
      where: { id: turnId },
      select: { source: true, chatMentionId: true, createdAt: true },
    }),
  ]);
  const replyThread =
    brief === null && turn?.source === "CHAT" && turn.chatMentionId !== null
      ? await cmoCheckoutReplyThread(tx, turn.chatMentionId, sokoBotId)
      : null;
  const recovery =
    brief !== null ||
    (replyThread !== null &&
      turn !== null &&
      (await checkoutReplyLeft(tx, sokoBotId, replyThread, {
        before: turn.createdAt,
      })));
  if (!recovery) return false;
  const { isCmoAtCheckout } = await import("@/services/cmo-billing.service");
  return isCmoAtCheckout(scope, projectId, tx);
}

/** A shared bot's payer is its organization alone, whoever asked. */
export function sokoBotPayerKey(payer: SokoBotPayer): string {
  return isPersonalSokoBot(payer)
    ? `${payer.userId}:${payer.organizationId ?? ""}`
    : `org:${payer.organizationId ?? ""}${payer.projectId ? `:${payer.projectId}` : ""}`;
}

/**
 * A shared bot has no member to read through, so it reads the pool without
 * a seat check. That answers "is the pool empty?" for the notice only.
 */
async function sokoBotPayerBalance(
  scope: MainnetScope,
  payer: SokoBotPayer,
): Promise<bigint> {
  if (isPersonalSokoBot(payer)) {
    return await getBalance(
      scope,
      payer.userId,
      payer.organizationId,
      scope.sharedDb,
      payerProjectScope(payer),
    );
  }
  if (payer.organizationId === null) return 0n;
  return await getOrganizationPoolBalance(
    scope,
    payer.organizationId,
    scope.sharedDb,
    payerProjectScope(payer),
  );
}

function payerLabel(organizationId: string | null): string {
  return organizationId ? "organization" : "personal";
}

/**
 * Tells the owner once a day that self-started turns stopped for credits.
 * A shared bot's refusal can be the attributed member's missing seat while the
 * pool still has credits; that is not "out of credits", so it stays silent.
 */
export async function notifySokoBotOutOfCredits(
  sokoBotId: string,
  now: Date = new Date(),
): Promise<void> {
  const bot = await prisma.sokoBot.findUnique({
    where: { id: sokoBotId },
    select: {
      userId: true,
      projectId: true,
      workspace: {
        select: {
          organizationId: true,
          organization: { select: { name: true } },
        },
      },
    },
  });
  if (!bot) return;
  const payer: SokoBotPayer = {
    userId: bot.userId,
    organizationId: bot.workspace.organizationId,
    projectId: bot.projectId,
  };
  if (isSharedSokoBot(payer)) {
    const outOfCredits = await sokoBotIdsOutOfCredits([
      { id: sokoBotId, ...payer },
    ]);
    if (!outOfCredits.has(sokoBotId)) return;
  }
  const payerName = bot.workspace.organization?.name;
  const { postSokoBotOwnerNotice } = await import(
    "@/services/soko-bot-chat.service"
  );
  await postSokoBotOwnerNotice({
    sokoBotId,
    content: payerName
      ? `I'm paused: ${payerName} is out of credits.`
      : "I'm paused: you're out of credits.",
    key: `out-of-credits:${sokoBotId}:${now.toISOString().slice(0, 10)}`,
  });
}

/** Ids of the bots whose payer cannot fund even a minimum turn right now. */
export async function sokoBotIdsOutOfCredits(
  bots: (SokoBotPayer & { id: string })[],
): Promise<Set<string>> {
  const minimumCents = convertCreditsToCents(
    getEnv().SOKO_BOT_MIN_TURN_CREDITS,
  );
  const payers = [
    ...new Map(bots.map((bot) => [sokoBotPayerKey(bot), bot])).values(),
  ];
  const scope = createNetworkScope("mainnet");
  const balances = new Map(
    await Promise.all(
      payers.map(
        async (bot) =>
          [
            sokoBotPayerKey(bot),
            await sokoBotPayerBalance(scope, bot),
          ] as const,
      ),
    ),
  );
  return new Set(
    bots
      .filter(
        (bot) => (balances.get(sokoBotPayerKey(bot)) ?? 0n) < minimumCents,
      )
      .map((bot) => bot.id),
  );
}

/**
 * `userId` is the member the turn runs as: their balance view (and so their
 * Seat) gates the turn. Null reads the Organization pool with no Seat. A
 * shared bot's cost history is bot-wide, because the
 * organization pays every member's turns.
 */
export async function requireSokoBotTurnFunding(
  /** Null: a shared bot acting on its own, paid by the Organization pool. */
  userId: string | null,
  sokoBotId: string,
  options: {
    /**
     * Core's recovery email turn: at checkout it runs past the pause and
     * counts as free hiring (docs/features/cmo-recovery-emails.md).
     */
    cmoRecoveryEmail?: boolean;
    /** The chat mention the turn answers: a reply on email D runs free too. */
    chatMentionId?: string;
  } = {},
): Promise<{
  /** Admitted as a free answer on this email D thread: recount it under the bot lock. */
  checkoutReplyThreadId?: string;
} | void> {
  const scope = createNetworkScope("mainnet");
  // The owner's daily limit, before the balance: a turn that starts past it
  // would spend more. The turn that crosses it still finishes.
  const capped = await dailyCreditCapRefusalNow(sokoBotId, 0n);
  if (capped) throw new SokoBotBillingAccessError(capped, "daily_cap");
  const payer = await sokoBotPayer(scope, sokoBotId, scope.sharedDb);
  /** False, or what admitted the turn: the recovery brief or a D reply. */
  const freeAtCheckout = async (
    projectId: string,
  ): Promise<false | { checkoutReplyThreadId?: string }> => {
    let checkoutReplyThreadId: string | undefined;
    if (options.cmoRecoveryEmail !== true) {
      const thread =
        options.chatMentionId === undefined
          ? null
          : await cmoCheckoutReplyThread(
              scope.sharedDb,
              options.chatMentionId,
              sokoBotId,
            );
      if (
        !thread ||
        !(await checkoutReplyLeft(scope.sharedDb, sokoBotId, thread))
      )
        return false;
      checkoutReplyThreadId = thread;
    }
    const { isCmoAtCheckout } = await import("@/services/cmo-billing.service");
    if (!(await isCmoAtCheckout(scope, projectId))) return false;
    return checkoutReplyThreadId ? { checkoutReplyThreadId } : {};
  };
  // Nothing is charged, so only a member's Seat still gates the turn.
  const requireFreeTurnSeat = async (organizationId: string | null) => {
    if (userId !== null && organizationId !== null) {
      await requireMemberSeat(userId, organizationId);
    }
  };
  if (payer?.freeHiring) {
    await requireFreeTurnSeat(payer.organizationId);
    return;
  }
  // Pool credits alone never pay for a Cuso's turn (ADR 0068).
  if (
    payer?.cuso &&
    payer.projectId &&
    !(await cusoMayWork(scope, payer.projectId))
  ) {
    const free = await freeAtCheckout(payer.projectId);
    if (free) {
      await requireFreeTurnSeat(payer.organizationId);
      return free;
    }
    throw new SokoBotBillingAccessError(
      "Cuso is paused: his Project has no active CMO subscription.",
      "cmo_paused",
    );
  }
  const shared = payer !== null && isSharedSokoBot(payer);
  // Turns record the Requester; usage records the member who paid.
  const historyMember = shared ? {} : { requestedByUserId: userId };
  const usageMember = shared ? {} : { userId };
  const [completedTurns, shortfallTurn] = await Promise.all([
    prisma.sokoBotTurn.findMany({
      where: {
        sokoBotId,
        ...historyMember,
        status: "COMPLETED",
        // A six-hour background run costs what a hundred chat turns do; as
        // the yardstick it paused the bot with credits left.
        parentTurnId: null,
      },
      select: { id: true },
      orderBy: { completedAt: "desc" },
      take: SOKO_BOT_TURN_COST_HISTORY_SIZE,
    }),
    prisma.sokoBotTurn.findFirst({
      where: {
        sokoBotId,
        ...historyMember,
        errorKind: SOKO_BOT_BILLING_SHORTFALL_ERROR_KIND,
        completedAt: { not: null },
      },
      select: { id: true, costUsdMicros: true },
      orderBy: { completedAt: "desc" },
    }),
  ]);
  const [recentUsage, shortfallUsage] = await Promise.all([
    completedTurns.length > 0
      ? scope.networkDb.sokoBotUsage.findMany({
          where: {
            sokoBotId,
            ...usageMember,
            idempotencyKey: {
              in: completedTurns.map(({ id }) =>
                sokoBotTurnUsageIdempotencyKey(id),
              ),
            },
          },
          select: { cents: true },
        })
      : [],
    shortfallTurn
      ? scope.networkDb.sokoBotUsage.findUnique({
          where: {
            sokoBotId_idempotencyKey: {
              sokoBotId,
              idempotencyKey: sokoBotTurnUsageIdempotencyKey(shortfallTurn.id),
            },
          },
          select: { cents: true },
        })
      : null,
  ]);
  const recentTurnCents = recentUsage.reduce(
    (maximum, usage) => (usage.cents > maximum ? usage.cents : maximum),
    0n,
  );
  const shortfallExpectedCents = shortfallTurn
    ? sokoBotUsageCents(shortfallTurn.costUsdMicros ?? 0n)
    : 0n;
  const shortfallCents =
    shortfallExpectedCents > (shortfallUsage?.cents ?? 0n)
      ? shortfallExpectedCents - (shortfallUsage?.cents ?? 0n)
      : 0n;
  const organizationId = payer?.organizationId ?? null;
  const balance = await getBalance(
    scope,
    userId,
    organizationId,
    scope.sharedDb,
    payerProjectScope(payer),
  );
  if (balance < shortfallCents) {
    throw new SokoBotBillingAccessError(
      `Insufficient ${payerLabel(organizationId)} credits to cover the unpaid remainder from a prior Soko Bot turn.`,
    );
  }
  requireTurnMinimum(balance, organizationId, recentTurnCents);
}

function requireTurnMinimum(
  balance: bigint,
  organizationId: string | null,
  recentTurnCents = 0n,
): void {
  const minimumCents = convertCreditsToCents(
    getEnv().SOKO_BOT_MIN_TURN_CREDITS,
  );
  if (balance < minimumCents || balance < recentTurnCents) {
    throw new SokoBotBillingAccessError(
      `Insufficient ${payerLabel(organizationId)} credits to start a Soko Bot turn.`,
    );
  }
}

/** A member's turn in a paid organization needs their Seat (ADR 0057). */
export async function requireMemberSeat(
  userId: string,
  organizationId: string,
): Promise<void> {
  if (!(await hasAssignedOrganizationSeat(userId, organizationId, prisma))) {
    throw new SokoBotBillingAccessError(
      "An assigned seat is required to use this organization",
      "seat",
    );
  }
}

export async function recordSokoBotTurnUsage(
  input: {
    turnId: string;
    sokoBotId: string;
    /** Null: a shared bot acting on its own, paid by the Organization pool. */
    userId: string | null;
    costUsdMicros: bigint | null;
    /** The turn spent tokens; bills the minimum when no cost was reported. */
    ranModel?: boolean;
  },
  tx: Prisma.TransactionClient,
  scope: MainnetScope,
): Promise<SokoBotUsageChargeResult> {
  return chargeSokoBotUsage(
    scope,
    {
      sokoBotId: input.sokoBotId,
      turnId: input.turnId,
      userId: input.userId,
      idempotencyKey: sokoBotTurnUsageIdempotencyKey(input.turnId),
      referenceId: input.turnId,
      expectedCents: sokoBotUsageCents(
        input.costUsdMicros ?? 0n,
        input.ranModel,
      ),
    },
    tx,
  );
}

/**
 * A model call Core makes for a bot outside any turn, such as Jev reading
 * Cuso's month: metered like a turn, without the turn minimum, and charged
 * once per `key`. The bot's payer pays, as for a turn nobody asked for.
 */
export async function recordSokoBotCheckUsage(input: {
  sokoBotId: string;
  key: string;
  costUsd: number;
}): Promise<SokoBotUsageChargeResult> {
  return chargeSokoBotCredits({
    sokoBotId: input.sokoBotId,
    key: input.key,
    credits: input.costUsd * getEnv().SOKO_BOT_CREDITS_PER_USD,
  });
}

/**
 * A price in credits for work Core does for a bot outside any turn, charged
 * once per `key` to the bot's payer. A payer with less than the price pays
 * what is left (`shortfall`); one with nothing pays nothing. Nor does one
 * whose bot has no room under its daily limit, when `withinDailyLimit`: for
 * work that has not been done yet.
 */
export async function chargeSokoBotCredits(input: {
  sokoBotId: string;
  key: string;
  credits: number;
  withinDailyLimit?: boolean;
  /** Marks what was paid for, in the debit's transaction; a throw undoes both. */
  onCharged?: (
    tx: Prisma.TransactionClient,
    chargedCents: bigint,
  ) => Promise<unknown>;
}): Promise<SokoBotUsageChargeResult> {
  const scope = createNetworkScope("mainnet");
  const expectedCents = convertCreditsToCents(input.credits);
  return serializableTransaction(async (tx) => {
    const payer = await sokoBotPayer(scope, input.sokoBotId, tx);
    const charge = await chargeSokoBotUsage(
      scope,
      {
        sokoBotId: input.sokoBotId,
        userId: payer?.userId ?? null,
        idempotencyKey: input.key,
        referenceId: null,
        expectedCents,
        withinDailyLimit: input.withinDailyLimit,
      },
      tx,
    );
    if (charge.chargedCents > 0n)
      await input.onCharged?.(tx, charge.chargedCents);
    return charge;
  }, "Credits changed while charging this check; try again.");
}

async function chargeSokoBotUsage(
  scope: MainnetScope,
  input: {
    /** The turn this charge pays for; none for work outside a turn. */
    turnId?: string;
    sokoBotId: string;
    userId: string | null;
    idempotencyKey: string;
    referenceId: string | null;
    expectedCents: bigint;
    withinDailyLimit?: boolean;
  },
  tx: Prisma.TransactionClient,
): Promise<SokoBotUsageChargeResult> {
  const { expectedCents, idempotencyKey } = input;
  const payer = await sokoBotPayer(scope, input.sokoBotId, tx);
  const cusoProjectId = payer?.cuso ? (payer.projectId ?? null) : null;
  if (expectedCents <= 0n) {
    return {
      chargedCents: 0n,
      expectedCents,
      shortfall: false,
      organizationId: null,
      cusoProjectId,
    };
  }

  // Both receipt statements retain the original public-layout SQL on this transaction.
  const usage = scope.networkTable("soko_bot_usage");
  const [existing] = await tx.$queryRaw<
    { cents: bigint; organizationId: string | null }[]
  >`SELECT ${usage}."id", ${usage}."cents", ${usage}."organizationId" FROM ${usage} WHERE ((${usage}."sokoBotId" = ${input.sokoBotId} AND ${usage}."idempotencyKey" = ${idempotencyKey}) AND 1=1) LIMIT ${1n} OFFSET ${0n}`;
  if (existing) {
    return {
      chargedCents: existing.cents,
      expectedCents,
      shortfall: existing.cents < expectedCents,
      organizationId: existing.organizationId,
      cusoProjectId,
    };
  }

  // No usage row: a shortfall would make the next turn pay the remainder.
  if (
    payer?.freeHiring ||
    (payer?.cuso &&
      payer.projectId &&
      input.turnId &&
      (await isCmoRecoveryTurnAtCheckout(
        scope,
        input.turnId,
        input.sokoBotId,
        payer.projectId,
        tx,
      )))
  ) {
    // Nothing drawn, so no wallet for the low-balance check.
    return {
      chargedCents: 0n,
      expectedCents,
      shortfall: false,
      organizationId: null,
      cusoProjectId,
    };
  }
  const organizationId = payer?.organizationId ?? null;
  if (
    input.withinDailyLimit &&
    (await dailyCreditCapRefusal(tx, input.sokoBotId, expectedCents))
  ) {
    return {
      chargedCents: 0n,
      expectedCents,
      shortfall: true,
      organizationId,
      cusoProjectId,
    };
  }
  // An empty wallet pays nothing; credits gone after the balance covered the
  // charge throw, and the caller's transaction rolls back.
  const spent = await spend({
    // A turn's model usage always bills Mainnet, a Preprod turn's too.
    scope,
    tx,
    kind: "soko_bot_turn",
    payer: {
      userId: input.userId,
      organizationId,
      projectId: payerProjectScope(payer).projectId,
    },
    quotedCents: expectedCents,
    mode: "up_to_balance",
  });
  if (spent.outcome === "not_charged") {
    return {
      chargedCents: 0n,
      expectedCents,
      shortfall: true,
      organizationId,
      cusoProjectId,
    };
  }
  const { chargedCents } = spent;
  await insertSokoBotUsage(scope, tx, {
    idempotencyKey,
    referenceId: input.referenceId,
    sokoBotId: input.sokoBotId,
    userId: input.userId,
    organizationId,
    cents: chargedCents,
    transactionId: spent.transactionId,
  });
  return {
    chargedCents,
    expectedCents,
    shortfall: spent.shortfall,
    organizationId,
    cusoProjectId,
  };
}

/** The receipt of a bot's spend, in the transaction of its debit. */
export async function insertSokoBotUsage(
  scope: MainnetScope,
  tx: Prisma.TransactionClient,
  receipt: {
    idempotencyKey: string;
    referenceId: string | null;
    sokoBotId: string;
    userId: string | null;
    organizationId: string | null;
    cents: bigint;
    transactionId: string;
  },
): Promise<void> {
  const usage = scope.networkTable("soko_bot_usage");
  // Match Prisma's uuid(7): IDs increase within a millisecond and precede the row time.
  const id = uuidv7();
  const now = new Date();
  const columns = [
    "id",
    "createdAt",
    "updatedAt",
    "idempotencyKey",
    "referenceId",
    "sokoBotId",
    "userId",
    "organizationId",
    "cents",
    "transactionId",
  ].map((name) => PrismaRaw.raw(`"${name}"`));
  const values = [
    id,
    now,
    now,
    receipt.idempotencyKey,
    receipt.referenceId,
    receipt.sokoBotId,
    receipt.userId,
    receipt.organizationId,
    receipt.cents,
    receipt.transactionId,
  ];
  await tx.$executeRaw`INSERT INTO ${usage} (${PrismaRaw.join(columns)}) VALUES (${PrismaRaw.join(values)}) RETURNING ${PrismaRaw.join(
    columns.map((column) => PrismaRaw.sql`${usage}.${column}`),
    ", ",
  )}`;
}
