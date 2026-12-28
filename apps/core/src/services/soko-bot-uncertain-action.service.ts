import type { Prisma } from "@sokosumi/database";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import {
  releaseAuthoritySpendOnOwnerWord,
  settleAuthoritySpend,
} from "@/lib/soko-bot/authority-spend";
import { assessSokoBotIntentOutcome } from "@/services/soko-bot-outcome.service";

/** What the owner says happened on the MCP server. */
export const SOKO_BOT_UNCERTAIN_ACTION_OUTCOMES = [
  "RAN",
  "DID_NOT_RUN",
] as const;
export type SokoBotUncertainActionOutcome =
  (typeof SOKO_BOT_UNCERTAIN_ACTION_OUTCOMES)[number];

/**
 * An MCP write that was sent, never confirmed, and whose dispatch finished.
 * Only these have a person to ask: the server is the owner's own, and only
 * they can check it. The dispatch itself records FAILED/UNKNOWN with an
 * `errorKind` when it ends. A PENDING row may still send, and so may a row
 * the retry path aged into FAILED without one; a COMPLETED row got an answer.
 * Settling any of those could free a write that then lands.
 */
const SETTLEABLE_UNCERTAIN_MCP_WRITE = {
  capability: "run_mcp_tool",
  status: "FAILED",
  disposition: "UNKNOWN",
  errorKind: { not: null },
} satisfies Prisma.SokoBotToolCallWhereInput;

const LIST_LIMIT = 20;
// shortcut: no index covers UNKNOWN receipts by bot, so the bot-wide list reads
// the last two weeks of turns only; older ones stay reachable by turn.
const LIST_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

const ACTION_SELECT = {
  id: true,
  turnId: true,
  toolCallId: true,
  input: true,
  createdAt: true,
} satisfies Prisma.SokoBotToolCallSelect;

type ActionRow = Prisma.SokoBotToolCallGetPayload<{
  select: typeof ACTION_SELECT;
}>;

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function toAction(row: ActionRow) {
  const input = (row.input ?? {}) as { server?: unknown; tool?: unknown };
  return {
    id: row.id,
    turnId: row.turnId,
    server: text(input.server),
    tool: text(input.tool),
    createdAt: row.createdAt,
  };
}

/** Open writes of one turn when `turnId` is given, else of the last weeks. */
export async function listUncertainSokoBotActions(
  sokoBotId: string,
  turnId?: string,
) {
  const rows = await prisma.sokoBotToolCall.findMany({
    where: {
      ...SETTLEABLE_UNCERTAIN_MCP_WRITE,
      ...(turnId
        ? { turnId, turn: { sokoBotId } }
        : {
            turn: {
              sokoBotId,
              createdAt: { gte: new Date(Date.now() - LIST_WINDOW_MS) },
            },
          }),
    },
    orderBy: { createdAt: "desc" },
    take: LIST_LIMIT,
    select: ACTION_SELECT,
  });
  return rows.map(toAction);
}

/**
 * Settles an uncertain MCP write on the owner's word. "It ran" keeps the
 * operation key, so the same call replays the owner's answer instead of
 * running again; "it did not run" frees the key, so it can run again.
 */
export function resolveUncertainSokoBotAction(
  sokoBotId: string,
  actionId: string,
  outcome: SokoBotUncertainActionOutcome,
) {
  return serializableTransaction(async (tx) => {
    const open = {
      id: actionId,
      ...SETTLEABLE_UNCERTAIN_MCP_WRITE,
      turn: { sokoBotId },
    } satisfies Prisma.SokoBotToolCallWhereInput;
    const row = await tx.sokoBotToolCall.findFirst({
      where: open,
      select: ACTION_SELECT,
    });
    if (!row) return null;
    const action = toAction(row);
    const ran = outcome === "RAN";
    // The same predicate again, so the check and the change are one write.
    const settled = await tx.sokoBotToolCall.updateMany({
      where: open,
      data: ran
        ? {
            status: "COMPLETED",
            disposition: "APPLIED",
            committedAt: new Date(),
            result: {
              server: action.server,
              tool: action.tool,
              ownerConfirmed: true,
              result:
                "The owner checked the server and confirmed this call ran. Do not run it again.",
            },
          }
        : { status: "FAILED", disposition: "REJECTED", operationKey: null },
    });
    if (settled.count !== 1) return null;
    const key = { turnId: row.turnId, toolCallId: row.toolCallId };
    if (ran) await settleAuthoritySpend(tx, key, "SETTLED");
    else await releaseAuthoritySpendOnOwnerWord(tx, key);
    await assessSokoBotIntentOutcome(tx, row.turnId);
    return { ...action, outcome };
  }, "Uncertain action was settled concurrently");
}
