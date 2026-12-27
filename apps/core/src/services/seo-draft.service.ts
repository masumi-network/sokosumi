import { createHash, randomBytes } from "node:crypto";
import { get } from "@vercel/blob";
import { z } from "zod";
import { requireTaskCollaboration } from "@/helpers/access-control";
import { parseDriveFilePathname } from "@/helpers/drive-file-pathname";
import {
  conflict,
  forbidden,
  notFound,
  serviceUnavailable,
} from "@/helpers/error";
import { requireTaskWorkerContext } from "@/helpers/task-worker-context";
import { getWorkspaceGrant } from "@/helpers/vendor-grants";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import { driveOwnerOf, privateDriveStore } from "@/lib/drive-blob";
import { getRedisClient } from "@/lib/redis";
import { isConfiguredSeoExecutor } from "@/lib/seo/analysis-executor-config";
import {
  type AuthenticationContext,
  requireCoworkerAuthContext,
  requireFirstPartyUserAuthContext,
} from "@/middleware/auth";
import { draftConsent, type draftRead } from "@/schemas/seo-draft.schema";
import { requireSeoOwner, requireSeoWorkspace } from "./project-seo-store";
import { eligibleDraftClaims } from "./seo-draft-claims";

// The private room holds the durable original. Redis holds only revocable, expiring consent.
// Losing a ticket closes access and never deletes the owner's file.
const ticket = draftConsent.options[0].extend({
  roomId: z.uuid(),
  projectId: z.uuid().nullable(),
  taskId: z.string(),
  assigneeId: z.string(),
  expires: z.number(),
});
const key = (evidence: string) => `seo:section-draft:1:${evidence}`;
function unavailable(): never {
  throw notFound("Draft evidence unavailable");
}
function grants() {
  const client = getRedisClient();
  if (!client) throw serviceUnavailable("Draft permissions unavailable");
  return client;
}
async function roomFor(pathname: string, ownerId: string) {
  const scope = parseDriveFilePathname(pathname, ownerId);
  const owner = driveOwnerOf(pathname);
  if (scope.scope !== "user" || !owner || /[\\%?#\p{Cc}]/u.test(pathname))
    unavailable();
  const folders = owner.path.split("/").slice(0, -1);
  const room = await prisma.dataRoom.findFirst({
    where: {
      ownerId,
      sourceScope: "USER",
      storage: "PRIVATE",
      folderPath: {
        in: folders.map((_, i) => folders.slice(0, i + 1).join("/")),
      },
    },
    select: { id: true },
  });
  return room?.id ?? unavailable();
}

async function readFile(input: z.infer<(typeof draftConsent.options)[0]>) {
  const store = privateDriveStore();
  if (!store) unavailable();
  const roomId = await roomFor(input.pathname, input.expectedContext.ownerId);
  const result = await get(input.pathname, {
    access: "private",
    token: store.token,
    useCache: false,
    abortSignal: AbortSignal.timeout(5000),
    headers: { "accept-encoding": "identity" },
  });
  if (result?.statusCode !== 200 || result.blob.pathname !== input.pathname)
    unavailable();
  const reader = result.stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 512000) {
      await reader.cancel();
      unavailable();
    }
    chunks.push(value);
  }
  const bytes = Buffer.concat(chunks);
  if (createHash("sha256").update(bytes).digest("hex") !== input.sha256)
    unavailable();
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    unavailable();
  }
  return { roomId, ...eligibleDraftClaims(raw, input.page, Date.now()) };
}

async function activeGrant(evidence: string, taskId: string, ownerId: string) {
  const raw = await grants().get(key(evidence));
  if (!raw) unavailable();
  const record = ticket.safeParse(JSON.parse(raw)).data;
  if (
    !record ||
    record.taskId !== taskId ||
    record.expectedContext.ownerId !== ownerId ||
    record.expires <= Date.now()
  )
    unavailable();
  return record;
}

export async function consentToDrafts(
  auth: AuthenticationContext,
  taskId: string,
  input: z.infer<typeof draftConsent>,
) {
  const user = requireFirstPartyUserAuthContext(auth);
  if (input.action === "withdraw") {
    // The granting person can withdraw after the Task moves or their seat is removed.
    await activeGrant(input.evidence, taskId, user.userId);
    await grants().del(key(input.evidence));
    return { evidence: input.evidence, active: false };
  }
  const task = await requireTaskCollaboration(user, taskId);
  const expected = input.expectedContext;
  if (
    user.userId !== task.ownerId ||
    task.ownerId !== expected.ownerId ||
    task.workspaceId !== expected.workspaceId ||
    task.organizationId !== expected.organizationId ||
    !task.assigneeId ||
    !isConfiguredSeoExecutor({ coworkerId: task.assigneeId }, expected)
  )
    throw forbidden("Only the owner can approve this SEO Task");
  await requireSeoWorkspace({
    userId: user.userId,
    workspaceId: task.workspaceId,
    organizationId: task.organizationId,
  });
  const { roomId, expires, claims } = await readFile(input);
  if (!claims.length) throw conflict("No eligible claims for this page");
  const evidence = randomBytes(32).toString("hex");
  const record = ticket.parse({
    ...input,
    taskId,
    roomId,
    expires,
    projectId: task.projectId,
    assigneeId: task.assigneeId,
  });
  const ttl = expires - Date.now();
  if (
    ttl <= 0 ||
    !(await grants().set(
      key(evidence),
      JSON.stringify(record),
      "PX",
      ttl,
      "NX",
    ))
  )
    unavailable();
  return { evidence, active: true };
}

export async function readDrafts(
  auth: AuthenticationContext,
  taskId: string,
  input: z.infer<typeof draftRead>,
  publication = false,
) {
  const coworker = requireCoworkerAuthContext(auth);
  const { expectedContext: expected, evidence, page } = input;
  if (!isConfiguredSeoExecutor(coworker, expected))
    throw forbidden("Only the configured SEO worker can read draft claims");
  const record = await activeGrant(evidence, taskId, expected.ownerId);
  if (
    record.assigneeId !== coworker.coworkerId ||
    record.page !== page ||
    record.expectedContext.organizationId !== expected.organizationId ||
    record.expectedContext.workspaceId !== expected.workspaceId
  )
    unavailable();
  async function authorize() {
    await serializableTransaction(async (tx) => {
      const task = await requireTaskWorkerContext(
        coworker,
        taskId,
        expected,
        tx,
      );
      const allowed = publication
        ? ["RUNNING", "CREDITS_TOPPED_UP", "COMPLETED"]
        : ["RUNNING"];
      if (!allowed.includes(task.status) || task.projectId !== record.projectId)
        unavailable();
      const grant = await getWorkspaceGrant(
        { vendorId: coworker.vendorId, workspaceId: task.workspaceId },
        tx,
      );
      if (grant && grant.status !== "GRANTED") unavailable();
      const actor = {
        userId: expected.ownerId,
        organizationId: task.organizationId,
        workspaceId: task.workspaceId,
      };
      if (task.projectId)
        await requireSeoOwner(
          { ...actor, owner: { kind: "project", id: task.projectId } },
          tx,
          true,
        );
      else await requireSeoWorkspace(actor, tx);
    }, "Task changed during draft authorization");
  }
  await authorize();
  const { roomId, claims } = await readFile(record);
  if (
    roomId !== record.roomId ||
    roomId !== (await roomFor(record.pathname, expected.ownerId))
  )
    unavailable();
  // Storage I/O is outside DB locks. Recheck assignment, seat and consent after the read.
  await authorize();
  await activeGrant(evidence, taskId, expected.ownerId);
  return { version: 1 as const, taskId, page, evidence, claims };
}
