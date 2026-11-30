import type { Prisma } from "@sokosumi/database";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";
import {
  readAdmittedPreprodControl,
  readPreprodControl,
} from "@/helpers/preprod-control";
import { createNetworkScope } from "@/lib/db/network-scope";
import type { DbClient } from "@/lib/db/prisma";
import { isPreprodOn, type Network, requireNetwork } from "@/lib/network";

import { DetachedNetworkRefusal } from "./detached-network-refusal";

export { DetachedNetworkRefusal } from "./detached-network-refusal";

/**
 * The turns whose history (previous reply, pending offers and decisions,
 * recent turns) a turn on `network` reads: a Preprod turn only Preprod's, a
 * Mainnet turn Mainnet's and legacy NULL ones. None while Preprod is off, so
 * Mainnet sends origin/main's statements: no Preprod turn starts while off.
 */
export function turnHistoryNetworkWhere(
  network: Network,
): Prisma.SokoBotTurnWhereInput | undefined {
  if (network === "preprod") return { network: "preprod" };
  return isPreprodOn()
    ? { OR: [{ network: "mainnet" }, { network: null }] }
    : undefined;
}

export interface DetachedTurnProvenance {
  network: Network;
  expectedPreprodGeneration?: number | null;
  /** An admitted turn's own write: `networkStamp` checks it is one. */
  admittedTurnId?: string;
  /**
   * A write of a Task payment claim its admission wrote at
   * `expectedPreprodGeneration`: a pause passes, as for an admitted turn.
   */
  admittedClaim?: true;
}

export function turnProvenance(row: {
  network: string | null;
  preprodGeneration: number | null;
}): DetachedTurnProvenance {
  const network = requireNetwork(row.network);
  return network === "preprod"
    ? { network, expectedPreprodGeneration: row.preprodGeneration }
    : { network };
}

/**
 * The provenance of a write by a stored turn itself (its tools, its
 * decisions, its promotion): a Preprod turn's write keeps its generation and
 * passes a pause, because the turn was admitted (`networkStamp` reads that).
 */
export function admittedTurnProvenance(turn: {
  id: string;
  network: string | null;
  preprodGeneration: number | null;
}): DetachedTurnProvenance {
  const provenance = turnProvenance(turn);
  return provenance.network === "preprod"
    ? { ...provenance, admittedTurnId: turn.id }
    : provenance;
}

/** A writer can refuse a Preprod turn after pickup. */
export function isTemporaryDetachedRefusal(
  network: string | null,
  error: unknown,
): boolean {
  if (network !== "preprod") return false;
  if (error instanceof DetachedNetworkRefusal) return !error.final;
  if (!(error instanceof HTTPException) || error.status !== 503) return false;
  const { cause } = error;
  if (typeof cause !== "object" || cause === null || !("kind" in cause)) {
    return false;
  }
  return (
    cause.kind === CORE_API_ERROR_KINDS.PREPROD_PAUSED ||
    cause.kind === CORE_API_ERROR_KINDS.PREPROD_CONTROL_UNAVAILABLE
  );
}

export function requireDetachedTurnProvenance(
  expected: DetachedTurnProvenance,
  stored: { network: string | null; preprodGeneration?: number | null },
): void {
  if (
    expected.expectedPreprodGeneration !== undefined &&
    (expected.network !== stored.network ||
      expected.expectedPreprodGeneration !== stored.preprodGeneration)
  ) {
    throw new DetachedNetworkRefusal(
      CORE_API_ERROR_KINDS.SOKO_BOT_NETWORK_STALE,
    );
  }
}

type DetachedNetworkSource = {
  network: string | null;
  preprodGeneration: number | null;
};

async function resumeDetachedNetwork(
  row: DetachedNetworkSource,
  readControl: () => Promise<
    Awaited<ReturnType<typeof readPreprodControl>> & { admitted?: boolean }
  >,
) {
  if (row.network === null) {
    throw new DetachedNetworkRefusal(
      CORE_API_ERROR_KINDS.SOKO_BOT_NETWORK_STALE,
    );
  }
  const network = requireNetwork(row.network);
  if (network === "preprod") {
    if (!isPreprodOn()) {
      throw new DetachedNetworkRefusal(CORE_API_ERROR_KINDS.PREPROD_OFF);
    }
    const control = await readControl();
    if (control.state === "unavailable") {
      throw new DetachedNetworkRefusal(
        CORE_API_ERROR_KINDS.PREPROD_CONTROL_UNAVAILABLE,
      );
    }
    if (control.generation !== row.preprodGeneration) {
      throw new DetachedNetworkRefusal(
        CORE_API_ERROR_KINDS.SOKO_BOT_NETWORK_STALE,
      );
    }
    // An admitted turn runs to the end: a pause stops new admissions only.
    if (control.state === "paused" && !control.admitted) {
      throw new DetachedNetworkRefusal(CORE_API_ERROR_KINDS.PREPROD_PAUSED);
    }
  }
  return createNetworkScope(network);
}

/**
 * A stored turn's scope after its admission: origin/main's
 * `detachedNetworkScope`, except that a pause passes, so the admitted turn
 * finishes. Preprod off, an unreadable control and a raised generation
 * refuse as there. Whether the turn was admitted is read with the control,
 * from its stored row (one statement); Mainnet reads nothing.
 */
export function admittedTurnScope(
  turn: DetachedNetworkSource & { id: string },
  db?: DbClient,
) {
  return turn.network === "preprod"
    ? resumeDetachedNetwork(turn, () => readAdmittedPreprodControl(turn.id, db))
    : detachedNetworkScope(turn, db);
}

/** The read of both control keys is the resume point for Preprod work. */
export function detachedNetworkScope(
  row: DetachedNetworkSource,
  db?: DbClient,
) {
  return resumeDetachedNetwork(row, () => readPreprodControl(db));
}

/** Check control on the first Preprod candidate. Admitted writes still stamp. */
export function detachedNetworkScopeForTick() {
  let control: ReturnType<typeof readPreprodControl> | undefined;
  return {
    resume: (row: DetachedNetworkSource) =>
      resumeDetachedNetwork(row, () => (control ??= readPreprodControl())),
    invalidate() {
      control = undefined;
    },
  };
}
