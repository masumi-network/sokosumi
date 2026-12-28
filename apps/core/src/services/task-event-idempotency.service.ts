import { createHash } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { canonicalJsonKey } from "@sokosumi/masumi/schemas";

import { conflict, unprocessableEntity } from "@/helpers/error";
import { createNetworkScope } from "@/lib/db/network-scope";
import { NETWORKS, type Network } from "@/lib/network";
import {
  type AuthenticationContext,
  isCoworkerAuthContext,
} from "@/middleware/auth";
import { mapCreatedTaskEventForResponse } from "@/routes/v1/tasks/[id]/events/map-created-event";

export interface TaskEventIdempotency {
  coworkerId: string;
  idempotencyKey: string;
  idempotencyRequestHash: string;
}

/** The key the request sent, with its scope and what it was sent for. */
export function readTaskEventIdempotency(
  authContext: AuthenticationContext,
  network: Network,
  payload: { idempotencyKey?: string },
): TaskEventIdempotency | null {
  const { idempotencyKey, ...request } = payload;
  if (idempotencyKey === undefined) return null;
  // Never ignored: the caller would take its retries for safe.
  if (!isCoworkerAuthContext(authContext)) {
    throw unprocessableEntity(
      "Only a coworker can set idempotencyKey on task events",
    );
  }
  const sent = { network, request };
  return {
    coworkerId: authContext.coworkerId,
    idempotencyKey,
    idempotencyRequestHash: createHash("sha256")
      .update(canonicalJsonKey(sent) ?? JSON.stringify(sent))
      .digest("hex"),
  };
}

/**
 * The event this Coworker already wrote on the Task under the key, as its
 * first answer showed it. It moves no credits and shows only the Coworker's
 * own event, so it is read before every check a first request must pass: a
 * caller that lost the answer learns that its charge landed even when the Task
 * or its access changed since.
 */
export async function findRepeatedTaskEvent(
  tx: Prisma.TransactionClient,
  taskId: string,
  idempotency: TaskEventIdempotency,
) {
  const { idempotencyRequestHash, ...key } = idempotency;
  const existing = await tx.taskEvent.findFirst({
    where: { taskId, ...key },
    select: { id: true, network: true, idempotencyRequestHash: true },
  });
  if (!existing) return null;
  if (existing.idempotencyRequestHash !== idempotencyRequestHash) {
    throw conflict("Idempotency key already used with different parameters");
  }
  const network = NETWORKS.find((name) => name === existing.network);
  return mapCreatedTaskEventForResponse(
    tx,
    existing.id,
    false,
    network && createNetworkScope(network),
  );
}
