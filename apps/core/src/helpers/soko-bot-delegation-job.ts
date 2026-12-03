import type { SokoBotDelegation } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { hasAdminRole } from "@sokosumi/utils";
import {
  createNetworkScope,
  type NetworkScope,
  networkUsesSharedSchema,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import {
  canUsePreprodInWorkspace,
  isPreprodOn,
  networksThatAreOn,
} from "@/lib/network";
import type { UserAuthenticationContext } from "@/middleware/auth";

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

export interface PreprodTurnViewer {
  userId: string;
  role?: string | null;
}

/** Extracts a Preprod-eligible viewer from an authenticated user caller, excluding MCP tokens without oauthClientId. */
export function preprodViewerFromAuth(
  auth: UserAuthenticationContext | undefined,
): PreprodTurnViewer | null {
  if (!auth || auth.actor !== "user") return null;
  const { authenticationMethod, oauthClientId } = auth;
  if (
    authenticationMethod !== undefined &&
    authenticationMethod !== "session" &&
    authenticationMethod !== "api_key" &&
    !(authenticationMethod === "oauth" && oauthClientId)
  ) {
    return null;
  }
  return { userId: auth.userId, role: auth.role };
}

interface WorkspacePreprodAuthRow {
  id: string;
  workspaceUserId: string | null;
  organizationId: string | null;
  viewerExists: string | null;
  viewerRole: string | null;
  viewerPreprod: boolean | null;
  organizationPreprod: boolean | null;
  isMember: boolean;
}

export async function authorizedPreprodWorkspaces(
  viewer: PreprodTurnViewer | null | undefined,
  workspaceIds: readonly string[],
): Promise<Set<string>> {
  const allowed = new Set<string>();
  if (!isPreprodOn() || !viewer || workspaceIds.length === 0) return allowed;
  const uniqueIds = [...new Set(workspaceIds)];
  const rows = await prisma.$queryRaw<WorkspacePreprodAuthRow[]>`
    SELECT
      w."id",
      w."userId" AS "workspaceUserId",
      w."organizationId",
      u."id" AS "viewerExists",
      u."role" AS "viewerRole",
      u."preprodEnabled" AS "viewerPreprod",
      o."preprodEnabled" AS "organizationPreprod",
      (w."organizationId" IS NOT NULL AND EXISTS (
        SELECT 1 FROM ${sharedTable("member")} m
        WHERE m."organizationId" = w."organizationId"
          AND m."userId" = ${viewer.userId}
      )) AS "isMember"
    FROM ${sharedTable("workspace")} w
    LEFT JOIN ${sharedTable("user")} u ON u."id" = ${viewer.userId}
    LEFT JOIN ${sharedTable("organization")} o ON o."id" = w."organizationId"
    WHERE w."id" = ANY(${uniqueIds}::uuid[])
  `;
  for (const row of rows) {
    if (!row.viewerExists) continue;
    // Honor impersonation (where auth.role is the non-admin target user's role) and live DB role revocations.
    const effectiveRole =
      viewer.role !== undefined && !hasAdminRole(viewer.role)
        ? viewer.role
        : row.viewerRole;
    if (hasAdminRole(effectiveRole)) {
      if (canUsePreprodInWorkspace({}, effectiveRole, { organization: null })) {
        allowed.add(row.id);
      }
      continue;
    }
    if (row.organizationId === null) {
      if (
        row.workspaceUserId === viewer.userId &&
        canUsePreprodInWorkspace(
          { preprodEnabled: row.viewerPreprod ?? false },
          effectiveRole,
          { organization: null },
        )
      ) {
        allowed.add(row.id);
      }
    } else if (
      row.isMember &&
      canUsePreprodInWorkspace({}, effectiveRole, {
        organization: { preprodEnabled: row.organizationPreprod ?? false },
      })
    ) {
      allowed.add(row.id);
    }
  }
  return allowed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function replaceOwnField(
  obj: Record<string, unknown>,
  key: string,
  replacement: unknown,
): Record<string, unknown> {
  if (!(key in obj)) return obj;
  return { ...obj, [key]: replacement };
}

export function redactPreprodPendingDecision<D>(
  decision: D,
  decisionNetwork: string | null | undefined,
): D {
  if (decisionNetwork !== "preprod" || !isRecord(decision)) return decision;
  const toolName = decision.toolName;
  if (toolName === "hire_agent" && "resultingEntityId" in decision) {
    return { ...decision, resultingEntityId: null } as D;
  }
  if (
    toolName === "provide_job_input" &&
    "proposal" in decision &&
    isRecord(decision.proposal) &&
    "jobId" in decision.proposal
  ) {
    const rawJobId =
      typeof decision.proposal.jobId === "string"
        ? decision.proposal.jobId
        : null;
    const redactedReason =
      rawJobId !== null &&
      decision.reason === `Send approved input to Agent Job ${rawJobId}`
        ? "Send approved input to Agent Job"
        : decision.reason;
    return {
      ...decision,
      ...(redactedReason !== decision.reason ? { reason: redactedReason } : {}),
      proposal: replaceOwnField(decision.proposal, "jobId", null),
    } as D;
  }
  return decision;
}

function redactPreprodToolInput(capability: string, input: unknown): unknown {
  if (!isRecord(input)) return input;
  if (capability === "provide_job_input" || capability === "get_job_status") {
    return replaceOwnField(input, "jobId", null);
  }
  if (
    capability === "preview_result" &&
    isRecord(input.reference) &&
    input.reference.kind === "job"
  ) {
    return {
      ...input,
      reference: replaceOwnField(input.reference, "id", null),
    };
  }
  if (
    capability === "create_schedule" ||
    capability === "update_schedule" ||
    capability === "delete_schedule"
  ) {
    let next = replaceOwnField(input, "jobId", null);
    if (isRecord(next.stopRule) && next.stopRule.targetKind === "job") {
      next = {
        ...next,
        stopRule: replaceOwnField(next.stopRule, "targetId", null),
      };
    }
    return next;
  }
  return input;
}

function redactPreprodToolResult(capability: string, result: unknown): unknown {
  if (!isRecord(result)) return result;
  if (capability === "hire_agent") {
    let next = replaceOwnField(result, "resultingEntityId", null);
    next = replaceOwnField(next, "id", null);
    return next;
  }
  if (capability === "get_job_status") {
    let next = replaceOwnField(result, "id", null);
    if (typeof next.url === "string") next = { ...next, url: null };
    return next;
  }
  if (capability === "read_context" || capability === "refresh_context") {
    let next = result;
    if (Array.isArray(next.jobs)) {
      next = {
        ...next,
        jobs: next.jobs.map((item) =>
          isRecord(item) ? replaceOwnField(item, "id", null) : item,
        ),
      };
    }
    if (typeof next.next === "string" && next.next.includes("|")) {
      next = { ...next, next: null };
    }
    return next;
  }
  if (capability === "preview_result") {
    let next = result;
    if (isRecord(next.reference) && next.reference.kind === "job") {
      next = {
        ...next,
        reference: replaceOwnField(next.reference, "id", null),
      };
    }
    if (isRecord(next.data)) {
      let data = next.data;
      if (data.kind === "job") {
        if (typeof data.sourceHref === "string") {
          data = { ...data, sourceHref: "/agents" };
        }
        if (Array.isArray(data.outputs)) {
          data = {
            ...data,
            outputs: data.outputs.map((out) => {
              if (!isRecord(out)) return out;
              let o = out;
              for (const k of ["openHref", "previewHref", "downloadHref"]) {
                if (typeof o[k] === "string") o = { ...o, [k]: null };
              }
              return o;
            }),
          };
        }
      } else if (data.kind === "decision" && isRecord(data.decision)) {
        const beforeReason =
          typeof data.decision.reason === "string"
            ? data.decision.reason
            : null;
        const redactedDecision = redactPreprodPendingDecision(
          data.decision,
          "preprod",
        );
        const afterReason =
          typeof redactedDecision.reason === "string"
            ? redactedDecision.reason
            : null;
        data = {
          ...data,
          ...(beforeReason !== null &&
          afterReason !== null &&
          beforeReason !== afterReason
            ? {
                ...(data.title === beforeReason ? { title: afterReason } : {}),
                ...(data.summary === beforeReason
                  ? { summary: afterReason }
                  : {}),
              }
            : {}),
          decision: redactedDecision,
        };
      }
      next = { ...next, data };
    }
    return next;
  }
  if (capability === "list_schedules") {
    let next = result;
    for (const k of ["schedules", "botSchedules"]) {
      if (Array.isArray(next[k])) {
        next = {
          ...next,
          [k]: (next[k] as unknown[]).map((s) =>
            isRecord(s) ? replaceOwnField(s, "watchesJobId", null) : s,
          ),
        };
      }
    }
    return next;
  }
  if (
    capability === "create_schedule" ||
    capability === "update_schedule" ||
    capability === "delete_schedule"
  ) {
    let next = replaceOwnField(result, "jobId", null);
    if (
      isRecord(next.authority) &&
      isRecord(next.authority.stopRule) &&
      next.authority.stopRule.targetKind === "job"
    ) {
      next = {
        ...next,
        authority: {
          ...next.authority,
          stopRule: replaceOwnField(next.authority.stopRule, "targetId", null),
        },
      };
    }
    return next;
  }
  return result;
}

function isPreprodPreviewCall(call: unknown): boolean {
  return (
    isRecord(call) &&
    call.capability === "preview_result" &&
    isRecord(call.result) &&
    call.result.network === "preprod"
  );
}

function redactTurnStructuredCopies<T>(
  turn: T,
  delegations: readonly { toolCallId?: string; network: string | null }[],
): T {
  if (!isRecord(turn)) return turn;
  const turnNetwork =
    typeof turn.network === "string" ? turn.network : undefined;
  const byToolCallId = new Map<string, string | null>();
  for (const d of delegations) {
    if (typeof d.toolCallId === "string") {
      byToolCallId.set(d.toolCallId, d.network);
    }
  }

  let updated: Record<string, unknown> = turn;

  if (Array.isArray(turn.pendingDecisions)) {
    updated = {
      ...updated,
      pendingDecisions: turn.pendingDecisions.map((pd) => {
        if (!isRecord(pd)) return pd;
        const net =
          (typeof pd.id === "string"
            ? byToolCallId.get(`decision:${pd.id}`)
            : undefined) ?? turnNetwork;
        return redactPreprodPendingDecision(pd, net);
      }),
    };
  }

  if (Array.isArray(turn.toolCalls)) {
    updated = {
      ...updated,
      toolCalls: turn.toolCalls.map((call) => {
        if (!isRecord(call)) return call;
        const cap = typeof call.capability === "string" ? call.capability : "";
        const net = isPreprodPreviewCall(call)
          ? "preprod"
          : ((typeof call.toolCallId === "string"
              ? byToolCallId.get(call.toolCallId)
              : undefined) ?? turnNetwork);
        if (net !== "preprod") return call;
        let nextCall: Record<string, unknown> = call;
        if ("targetId" in nextCall && cap === "hire_agent") {
          nextCall = { ...nextCall, targetId: null };
        }
        if ("input" in nextCall) {
          nextCall = {
            ...nextCall,
            input: redactPreprodToolInput(cap, nextCall.input),
          };
        }
        if ("result" in nextCall && nextCall.result !== null) {
          nextCall = {
            ...nextCall,
            result: redactPreprodToolResult(cap, nextCall.result),
          };
        }
        return nextCall;
      }),
    };
  }

  if (turnNetwork === "preprod" && Array.isArray(turn.events)) {
    updated = {
      ...updated,
      events: turn.events.map((ev) => {
        if (!isRecord(ev) || !isRecord(ev.payload)) return ev;
        const toolName =
          typeof ev.toolName === "string" ? ev.toolName : undefined;
        if (!toolName) return ev;
        let payload = ev.payload;
        if (typeof payload.input === "string") {
          try {
            const parsed = JSON.parse(payload.input);
            payload = {
              ...payload,
              input: JSON.stringify(redactPreprodToolInput(toolName, parsed)),
            };
          } catch {}
        }
        if (typeof payload.output === "string") {
          try {
            const parsed = JSON.parse(payload.output);
            payload = {
              ...payload,
              output: JSON.stringify(redactPreprodToolResult(toolName, parsed)),
            };
          } catch {}
        }
        return payload === ev.payload ? ev : { ...ev, payload };
      }),
    };
  }

  if (
    turnNetwork === "preprod" &&
    isRecord(turn.contextSnapshot) &&
    isRecord(turn.contextSnapshot.packet)
  ) {
    let packet = turn.contextSnapshot.packet;
    if (Array.isArray(packet.jobs)) {
      packet = {
        ...packet,
        jobs: packet.jobs.map((j) =>
          isRecord(j) ? replaceOwnField(j, "id", null) : j,
        ),
      };
    }
    if (Array.isArray(packet.pendingDecisions)) {
      packet = {
        ...packet,
        pendingDecisions: packet.pendingDecisions.map((pd) =>
          isRecord(pd) &&
          pd.toolName === "provide_job_input" &&
          typeof pd.reason === "string" &&
          pd.reason.startsWith("Send approved input to Agent Job ")
            ? { ...pd, reason: "Send approved input to Agent Job" }
            : pd,
        ),
      };
    }
    if (packet !== turn.contextSnapshot.packet) {
      updated = {
        ...updated,
        contextSnapshot: {
          ...turn.contextSnapshot,
          packet,
        },
      };
    }
  }

  return updated as T;
}

interface DisplayDelegation
  extends Pick<SokoBotDelegation, "id" | "network" | "taskId"> {
  toolCallId?: string;
  jobLink?: { jobId: string } | null;
}

type ProjectedDelegation<D> = Omit<D, "jobLink" | "jobId"> & {
  jobId: string | null;
};

export function turnNeedsPreprodCheck<
  D extends Pick<SokoBotDelegation, "network">,
>(turn: {
  network?: string | null;
  delegations?: readonly D[];
  toolCalls?: readonly unknown[];
}): boolean {
  if (turn.network === "preprod") return true;
  if ((turn.delegations ?? []).some((row) => row.network === "preprod")) {
    return true;
  }
  return (turn.toolCalls ?? []).some(isPreprodPreviewCall);
}

export async function withDelegationJobIds<
  D extends DisplayDelegation,
  T extends {
    workspaceId?: string;
    network?: string | null;
    toolCalls?: unknown[];
  },
>(
  turns: (T & { delegations: D[] })[],
  options?: {
    viewer?: PreprodTurnViewer | null;
    allowedPreprodWorkspaces?: ReadonlySet<string>;
  },
): Promise<
  (Omit<T, "delegations"> & { delegations: ProjectedDelegation<D>[] })[]
> {
  const preprodOn = isPreprodOn();
  const neededWorkspaces =
    preprodOn && !options?.allowedPreprodWorkspaces
      ? turns
          .filter(turnNeedsPreprodCheck)
          .map((turn) => turn.workspaceId)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      : [];
  const allowedPreprodWorkspaces =
    options?.allowedPreprodWorkspaces ??
    (await authorizedPreprodWorkspaces(options?.viewer, neededWorkspaces));
  const canReadPreprod = (turn: T) =>
    preprodOn &&
    typeof turn.workspaceId === "string" &&
    allowedPreprodWorkspaces.has(turn.workspaceId);

  const links = new Map<string, string>();
  if (!networkUsesSharedSchema()) {
    for (const network of networksThatAreOn()) {
      const ids = turns.flatMap((turn) =>
        network === "preprod" && !canReadPreprod(turn)
          ? []
          : (turn.delegations ?? [])
              .filter((row) => row.network === network)
              .map((row) => row.id),
      );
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

  return turns.map((turn) => {
    const allowPreprod = canReadPreprod(turn);
    const cleanedTurn = allowPreprod
      ? turn
      : redactTurnStructuredCopies(turn, turn.delegations ?? []);
    const display = ({ jobLink, ...delegation }: D) => {
      const suppressed = delegation.network === "preprod" && !allowPreprod;
      // Replace the scalar in its original JSON field position.
      const jobId = suppressed
        ? null
        : (jobLink?.jobId ?? links.get(delegation.id) ?? null);
      const entries = Object.entries(delegation);
      entries.splice(entries.findIndex(([key]) => key === "taskId") + 1, 0, [
        "jobId",
        jobId,
      ]);
      return Object.fromEntries(entries) as ProjectedDelegation<D>;
    };
    return {
      ...cleanedTurn,
      delegations: cleanedTurn.delegations?.map(display),
    };
  });
}
