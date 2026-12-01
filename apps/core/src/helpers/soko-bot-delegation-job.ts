import type { SokoBotDelegation } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  createNetworkScope,
  type NetworkScope,
  networkUsesSharedSchema,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { networksThatAreOn } from "@/lib/network";

// Match Job deletion's lock order: create or lock the Job before writing its delegation.
export function lockDelegationJob(
  scope: NetworkScope,
  jobId: string,
): PrismaRaw.Sql {
  return PrismaRaw.sql`SELECT "id" FROM ${scope.networkTable("Job")} WHERE "id" = ${jobId} FOR KEY SHARE`;
}

export function delegationJobLink({
  scope,
  turnId,
  toolCallId,
  jobId,
  existing,
}: {
  scope: NetworkScope;
  turnId: string;
  toolCallId: string;
  jobId: string;
  existing: "refuse" | "keep";
}): PrismaRaw.Sql {
  const insert = PrismaRaw.sql`
    INSERT INTO ${scope.networkTable("soko_bot_delegation_job")} ("delegationId", "network", "jobId")
    SELECT d."id", ${scope.network}, ${jobId}
    FROM ${sharedTable("soko_bot_delegation")} d
    WHERE d."turnId" = ${turnId}::uuid AND d."toolCallId" = ${toolCallId}`;
  return existing === "keep"
    ? PrismaRaw.sql`${insert} ON CONFLICT ("delegationId", "network") DO NOTHING`
    : insert;
}

type ReservationKey = { turnId: string; toolCallId: string };
interface Reservation {
  network: string | null;
  outcome: string | null;
  jobId: string | null;
  error?: string | null;
  preprodGeneration?: number | null;
  taskId?: string | null;
}

/** A reservation may exist on a different Network even when this Network has no link. */
export async function readDelegationReservation(
  scope: NetworkScope,
  key: ReservationKey,
  purpose: "replay" | "hireRecovery" | "otherRecovery",
): Promise<Reservation | null> {
  const needsLink = purpose !== "otherRecovery" || scope.network === "preprod";
  if (networkUsesSharedSchema()) {
    const row = await prisma.sokoBotDelegation.findUnique({
      where: { turnId_toolCallId: key },
      select: {
        outcome: true,
        network: true,
        ...(purpose === "replay"
          ? { error: true }
          : { action: true, taskId: true, preprodGeneration: true }),
        ...(needsLink && { jobLink: { select: { jobId: true } } }),
      },
    });
    return row && { ...row, jobId: row.jobLink?.jobId ?? null };
  }
  const [row] = await prisma.$queryRaw<Reservation[]>`
    SELECT d.outcome, d.error, d.network, d."preprodGeneration", d."taskId", ${needsLink ? PrismaRaw.sql`l."jobId"` : PrismaRaw.sql`NULL::text AS "jobId"`}
    FROM ${sharedTable("soko_bot_delegation")} d
    ${needsLink ? PrismaRaw.sql`LEFT JOIN ${scope.networkTable("soko_bot_delegation_job")} l ON l."delegationId" = d.id AND l.network = d.network` : PrismaRaw.empty}
    WHERE d."turnId" = ${key.turnId}::uuid AND d."toolCallId" = ${key.toolCallId}
  `;
  return row ?? null;
}

export function delegationJobReadInclude() {
  return networkUsesSharedSchema()
    ? { jobLink: { select: { jobId: true as const } } }
    : {};
}

interface DisplayDelegation
  extends Pick<SokoBotDelegation, "id" | "network" | "taskId"> {
  jobLink?: { jobId: string } | null;
}

type ProjectedDelegation<D> = Omit<D, "jobLink" | "jobId"> & {
  jobId: string | null;
};

export async function withDelegationJobIds<D extends DisplayDelegation, T>(
  turns: (T & { delegations: D[] })[],
): Promise<
  (Omit<T, "delegations"> & { delegations: ProjectedDelegation<D>[] })[]
> {
  const links = new Map<string, string>();
  if (!networkUsesSharedSchema()) {
    const delegations = turns.flatMap((turn) => turn.delegations ?? []);
    for (const network of networksThatAreOn()) {
      const ids = delegations
        .filter((row) => row.network === network)
        .map((row) => row.id);
      if (ids.length === 0) continue;
      const scope = createNetworkScope(network);
      const rows = await scope.networkDb.$queryRaw<
        { delegationId: string; jobId: string }[]
      >`
        SELECT l."delegationId", l."jobId" FROM ${scope.networkTable("soko_bot_delegation_job")} l
        WHERE l.network = ${network} AND l."delegationId" = ANY(${ids}::uuid[])`;
      for (const row of rows) links.set(row.delegationId, row.jobId);
    }
  }
  function display({ jobLink, ...delegation }: D) {
    // Replace the scalar in its original JSON field position.
    const jobId = jobLink?.jobId ?? links.get(delegation.id) ?? null;
    const entries = Object.entries(delegation);
    entries.splice(entries.findIndex(([key]) => key === "taskId") + 1, 0, [
      "jobId",
      jobId,
    ]);
    return Object.fromEntries(entries) as ProjectedDelegation<D>;
  }
  return turns.map((turn) => ({
    ...turn,
    delegations: turn.delegations?.map(display),
  }));
}
