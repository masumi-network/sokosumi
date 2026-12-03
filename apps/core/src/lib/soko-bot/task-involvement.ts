import type { Prisma } from "@sokosumi/database";
import { admittedPreprodGeneration } from "@/helpers/preprod-control";
import { networkUsesSharedSchema } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { isPreprodOn } from "@/lib/network";

/**
 * Delegations that make a bot part of a Task: it created, assigned, edited or
 * works it. A comment alone does not. When it did, every bot that ever replied
 * on a Task followed it for a month, woke on each later comment (other bots'
 * included), nudged it when it stalled, and answered the others.
 */
export const INVOLVING_DELEGATION = {
  action: { not: "reply_to_task" },
} as const;

export interface AdmittedTaskPreprodFilter {
  delegationWhere: Prisma.SokoBotDelegationWhereInput;
  taskWhere?: Prisma.TaskWhereInput;
}

/**
 * On the split layout while Preprod is on, Task wakes and summaries admit
 * Mainnet/untagged delegations and Preprod delegations at the open generation,
 * and withhold Tasks whose delegations are all non-admitted Preprod rows.
 */
export async function admittedTaskPreprodFilter(
  operation: string,
): Promise<AdmittedTaskPreprodFilter> {
  if (!isPreprodOn() || networkUsesSharedSchema()) {
    return { delegationWhere: {} };
  }
  const openGeneration = await admittedPreprodGeneration(prisma, {
    warnOperation: operation,
  });
  const delegationWhere: Prisma.SokoBotDelegationWhereInput = {
    OR: [
      { network: "mainnet" },
      { network: null },
      ...(openGeneration !== null
        ? [{ network: "preprod", preprodGeneration: openGeneration }]
        : []),
    ],
  };
  return {
    delegationWhere,
    taskWhere: {
      NOT: {
        AND: [
          { sokoBotDelegations: { some: { network: "preprod" } } },
          { sokoBotDelegations: { none: delegationWhere } },
        ],
      },
    },
  };
}

/** The bot's name as a whole word, case-insensitive; an unnamed bot is never named. */
export function commentNamesBot(
  comment: string,
  botName: string | null,
): boolean {
  const name = botName?.trim();
  if (!name) return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`,
    "iu",
  ).test(comment);
}
