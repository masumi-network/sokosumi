import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { expect } from "vitest";
import { delegationJobLink } from "@/helpers/soko-bot-delegation-job";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { Network } from "./delegation-job";

type FixtureReservation = Prisma.SokoBotDelegationUncheckedCreateInput;

// Use the event or created Job as the independent source of the link.
export function createFixtureDelegation(
  data: FixtureReservation,
  jobId?: string,
) {
  return prisma.$transaction(async (tx) => {
    const row = await tx.sokoBotDelegation.create({ data });
    if (jobId !== undefined) {
      if (row.network !== "mainnet" && row.network !== "preprod")
        throw new Error("Linked reservation needs a Network");
      expect(
        await tx.$executeRaw(
          delegationJobLink({
            scope: createNetworkScope(row.network),
            turnId: row.turnId,
            toolCallId: row.toolCallId,
            jobId,
            existing: "refuse",
          }),
        ),
      ).toBe(1);
    }
    return row;
  });
}

export async function createLinkedFixtureDelegations(
  network: Network,
  rows: (FixtureReservation & { jobId: string })[],
) {
  const scope = createNetworkScope(network);
  const [, ...inserted] = await prisma.$transaction([
    prisma.sokoBotDelegation.createMany({
      data: rows.map(({ jobId: _jobId, ...row }) => row),
    }),
    ...rows.map(({ turnId, toolCallId, jobId }) =>
      prisma.$executeRaw(
        delegationJobLink({
          scope,
          turnId,
          toolCallId,
          jobId,
          existing: "refuse",
        }),
      ),
    ),
  ]);
  expect(inserted.every((count) => count === 1)).toBe(true);
}

// Historical release fixtures can still exercise the physical nullable FK.
export function setHistoricalDelegationJob(id: string, jobId: string | null) {
  return prisma.$executeRaw`UPDATE ${sharedTable("soko_bot_delegation")} SET "jobId" = ${jobId} WHERE id = ${id}::uuid`;
}
