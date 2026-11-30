import type { Prisma } from "@sokosumi/database";
import { internalServerError } from "@/helpers/error";
import { mapTaskEvent } from "@/helpers/task";
import { taskEventReadInclude } from "@/helpers/task-event-transactions";
import {
  type NetworkScope,
  networkUsesSharedSchema,
} from "@/lib/db/network-scope";
import { taskEventApiInclude } from "@/types/task";

const { charge, ...actorInclude } = taskEventApiInclude;

export async function mapCreatedTaskEventForResponse(
  tx: Prisma.TransactionClient,
  eventId: string,
  includeTransaction: boolean,
  chargedScope?: NetworkScope,
): Promise<ReturnType<typeof mapTaskEvent>> {
  const row = await tx.taskEvent.findUnique({
    where: { id: eventId },
    // A request without a charge only needs shared data for its response.
    include:
      chargedScope || includeTransaction
        ? taskEventReadInclude({
            ...actorInclude,
            charge:
              chargedScope && includeTransaction
                ? charge
                : { select: { transactionId: true } },
          })
        : actorInclude,
  });
  if (!row) {
    throw internalServerError(`Task event not found after create: ${eventId}`);
  }
  if (chargedScope && !networkUsesSharedSchema()) {
    const [link] = await tx.$queryRaw<{ transactionId: string }[]>`
      SELECT "transactionId" FROM ${chargedScope.networkTable("task_event_charge")}
      WHERE "taskEventId" = ${eventId}`;
    return mapTaskEvent({ ...row, charge: link });
  }
  return mapTaskEvent(row);
}
