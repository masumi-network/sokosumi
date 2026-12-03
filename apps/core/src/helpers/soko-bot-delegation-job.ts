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
}

/** Extracts a Preprod-eligible viewer from an authenticated user caller. */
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
  return { userId: auth.userId };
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
    const role = row.viewerRole;
    if (hasAdminRole(role)) {
      if (canUsePreprodInWorkspace({}, role, { organization: null })) {
        allowed.add(row.id);
      }
      continue;
    }
    if (row.organizationId === null) {
      if (
        row.workspaceUserId === viewer.userId &&
        canUsePreprodInWorkspace(
          { preprodEnabled: row.viewerPreprod ?? false },
          role,
          { organization: null },
        )
      ) {
        allowed.add(row.id);
      }
    } else if (
      row.isMember &&
      canUsePreprodInWorkspace({}, role, {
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

const JOB_DECISION_TOOLS = new Set(["hire_agent", "provide_job_input"]);
const NETWORK_ONLY_CAPABILITIES = new Set([
  "find_agents",
  "get_agent_input_schema",
  "hire_agent",
  "get_job_status",
  "provide_job_input",
  "create_schedule",
  "update_schedule",
  "delete_schedule",
]);

function isPreprodPreviewCall(call: unknown): boolean {
  return (
    isRecord(call) &&
    (call.capability === undefined || call.capability === "preview_result") &&
    isRecord(call.result) &&
    call.result.network === "preprod"
  );
}

function parseJsonValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function collectPreprodJobIdsFromTool(
  capability: string,
  targetId: unknown,
  input: unknown,
  result: unknown,
  sink: Set<string>,
): void {
  const add = (candidate: unknown) => {
    if (typeof candidate === "string" && candidate.length > 0) {
      sink.add(candidate);
    }
  };
  if (capability === "hire_agent") {
    add(targetId);
    if (isRecord(result)) {
      add(result.resultingEntityId);
      add(result.id);
    }
  } else if (
    capability === "get_job_status" ||
    capability === "provide_job_input"
  ) {
    if (isRecord(input)) add(input.jobId);
    if (capability === "get_job_status" && isRecord(result)) add(result.id);
  } else if (
    capability === "create_schedule" ||
    capability === "update_schedule" ||
    capability === "delete_schedule"
  ) {
    if (isRecord(input)) {
      add(input.jobId);
      if (isRecord(input.stopRule) && input.stopRule.targetKind === "job") {
        add(input.stopRule.targetId);
      }
    }
    if (isRecord(result)) {
      add(result.jobId);
      if (
        isRecord(result.authority) &&
        isRecord(result.authority.stopRule) &&
        result.authority.stopRule.targetKind === "job"
      ) {
        add(result.authority.stopRule.targetId);
      }
    }
  } else if (capability === "preview_result" || capability === "") {
    if (isRecord(input) && isRecord(input.reference)) {
      if (input.reference.kind === "job") add(input.reference.id);
    }
    if (isRecord(result) && isRecord(result.reference)) {
      if (result.reference.kind === "job") add(result.reference.id);
    }
  }
}

function callReferencesPreprodJob(
  capability: string,
  targetId: unknown,
  input: unknown,
  result: unknown,
  errorDetail: unknown,
  isPreprodJobId: (value: unknown) => boolean,
  containsPreprodJobId: (text: string) => boolean,
): boolean {
  if (capability === "hire_agent" && isPreprodJobId(targetId)) return true;
  if (isRecord(input)) {
    if (isPreprodJobId(input.jobId)) return true;
    if (
      isRecord(input.reference) &&
      input.reference.kind === "job" &&
      isPreprodJobId(input.reference.id)
    ) {
      return true;
    }
    if (
      isRecord(input.stopRule) &&
      input.stopRule.targetKind === "job" &&
      isPreprodJobId(input.stopRule.targetId)
    ) {
      return true;
    }
  }
  if (isRecord(result)) {
    if (
      (capability === "hire_agent" || capability === "get_job_status") &&
      isPreprodJobId(result.id)
    ) {
      return true;
    }
    if (capability === "hire_agent" && isPreprodJobId(result.resultingEntityId))
      return true;
    if (isPreprodJobId(result.jobId)) return true;
    if (
      isRecord(result.reference) &&
      result.reference.kind === "job" &&
      isPreprodJobId(result.reference.id)
    ) {
      return true;
    }
    if (
      isRecord(result.authority) &&
      isRecord(result.authority.stopRule) &&
      result.authority.stopRule.targetKind === "job" &&
      isPreprodJobId(result.authority.stopRule.targetId)
    ) {
      return true;
    }
    if (typeof result.url === "string" && containsPreprodJobId(result.url)) {
      return true;
    }
  }
  return typeof errorDetail === "string" && containsPreprodJobId(errorDetail);
}

function isPreprodPreviewArtifact(
  input: unknown,
  result: unknown,
  turnIsPreprod: boolean,
  isPreprodJobId: (value: unknown) => boolean,
  containsPreprodJobId: (text: string) => boolean,
  preprodDecisionIds: ReadonlySet<string>,
  mainnetDecisionIds: ReadonlySet<string>,
): boolean {
  if (isRecord(result) && result.network === "preprod") return true;
  const inputRef =
    isRecord(input) && isRecord(input.reference) ? input.reference : null;
  const resultRef =
    isRecord(result) && isRecord(result.reference) ? result.reference : null;
  const ref = resultRef ?? inputRef;
  const data = isRecord(result) && isRecord(result.data) ? result.data : null;

  if (ref?.kind === "job" || data?.kind === "job") {
    if (turnIsPreprod) return true;
    if (isPreprodJobId(inputRef?.id) || isPreprodJobId(resultRef?.id)) {
      return true;
    }
    if (
      typeof data?.sourceHref === "string" &&
      containsPreprodJobId(data.sourceHref)
    ) {
      return true;
    }
    return false;
  }

  if (ref?.kind === "decision" || data?.kind === "decision") {
    const refId = typeof ref?.id === "string" ? ref.id : null;
    if (refId && mainnetDecisionIds.has(refId)) return false;
    if (refId && preprodDecisionIds.has(refId)) return true;
    const dec = isRecord(data?.decision) ? data.decision : null;
    if (dec) {
      const decId = typeof dec.id === "string" ? dec.id : null;
      if (decId && mainnetDecisionIds.has(decId)) return false;
      if (decId && preprodDecisionIds.has(decId)) return true;
      const toolName = typeof dec.toolName === "string" ? dec.toolName : "";
      if (turnIsPreprod && JOB_DECISION_TOOLS.has(toolName)) return true;
      if (toolName === "hire_agent" && isPreprodJobId(dec.resultingEntityId)) {
        return true;
      }
      if (
        toolName === "provide_job_input" &&
        ((isRecord(dec.proposal) && isPreprodJobId(dec.proposal.jobId)) ||
          (typeof dec.reason === "string" && containsPreprodJobId(dec.reason)))
      ) {
        return true;
      }
    }
  }
  return false;
}

function isPreprodDecisionItem(
  item: unknown,
  turnIsPreprod: boolean,
  isPreprodJobId: (value: unknown) => boolean,
  containsPreprodJobId: (text: string) => boolean,
  preprodDecisionIds: ReadonlySet<string>,
  mainnetDecisionIds: ReadonlySet<string>,
): boolean {
  if (!isRecord(item)) return false;
  const id = typeof item.id === "string" ? item.id : null;
  if (id && mainnetDecisionIds.has(id)) return false;
  if (id && preprodDecisionIds.has(id)) return true;
  const toolName = typeof item.toolName === "string" ? item.toolName : "";
  if (!JOB_DECISION_TOOLS.has(toolName)) return false;
  if (turnIsPreprod) return true;
  if (toolName === "hire_agent" && isPreprodJobId(item.resultingEntityId)) {
    return true;
  }
  if (toolName === "provide_job_input") {
    if (isRecord(item.proposal) && isPreprodJobId(item.proposal.jobId)) {
      return true;
    }
    if (typeof item.reason === "string" && containsPreprodJobId(item.reason)) {
      return true;
    }
  }
  return false;
}

function filterContextResult(
  input: unknown,
  result: unknown,
  turnIsPreprod: boolean,
  isPreprodJobId: (value: unknown) => boolean,
  containsPreprodJobId: (text: string) => boolean,
  preprodDecisionIds: ReadonlySet<string>,
  mainnetDecisionIds: ReadonlySet<string>,
): unknown {
  if (!isRecord(result)) return result;
  let changed = false;
  const nextObj: Record<string, unknown> = { ...result };

  if (Array.isArray(result.jobs)) {
    const filtered = turnIsPreprod
      ? []
      : result.jobs.filter((j) => !(isRecord(j) && isPreprodJobId(j.id)));
    if (filtered.length !== result.jobs.length) {
      nextObj.jobs = filtered;
      changed = true;
    }
  }
  if (
    turnIsPreprod &&
    Array.isArray(result.agents) &&
    result.agents.length > 0
  ) {
    nextObj.agents = [];
    changed = true;
  }
  if (Array.isArray(result.pendingDecisions)) {
    const filtered = result.pendingDecisions.filter(
      (pd) =>
        !isPreprodDecisionItem(
          pd,
          turnIsPreprod,
          isPreprodJobId,
          containsPreprodJobId,
          preprodDecisionIds,
          mainnetDecisionIds,
        ),
    );
    if (filtered.length !== result.pendingDecisions.length) {
      nextObj.pendingDecisions = filtered;
      changed = true;
    }
  }
  const section = isRecord(input) ? input.section : undefined;
  if (
    typeof result.next === "string" &&
    ((turnIsPreprod && result.next.includes("|") && section !== "tasks") ||
      containsPreprodJobId(result.next))
  ) {
    delete nextObj.next;
    changed = true;
  }
  return changed ? nextObj : result;
}

function filterListSchedulesResult(
  result: unknown,
  isPreprodJobId: (value: unknown) => boolean,
): unknown {
  if (!isRecord(result)) return result;
  let changed = false;
  const nextObj: Record<string, unknown> = { ...result };
  for (const key of ["schedules", "botSchedules"]) {
    const list = result[key];
    if (!Array.isArray(list)) continue;
    const filtered = list.filter(
      (s) => !(isRecord(s) && isPreprodJobId(s.watchesJobId)),
    );
    if (filtered.length !== list.length) {
      nextObj[key] = filtered;
      changed = true;
    }
  }
  return changed ? nextObj : result;
}

interface ExtraToolCallRow {
  turnId: string;
  toolCallId: string;
  capability: string;
  targetId: string | null;
  input: unknown;
  result: unknown;
}

function projectTurnWithoutPreprod<T>(
  turn: T,
  delegations: readonly DisplayDelegation[],
  mainnetLinks: ReadonlyMap<string, string>,
  extraToolCalls: readonly ExtraToolCallRow[],
): T {
  if (!isRecord(turn)) return turn;
  const turnIsPreprod = turn.network === "preprod";
  const byToolCallId = new Map<string, string | null>();
  const mainnetJobIds = new Set<string>();
  const preprodJobIds = new Set<string>();
  const preprodDecisionIds = new Set<string>();
  const mainnetDecisionIds = new Set<string>();

  for (const d of delegations) {
    if (typeof d.toolCallId === "string") {
      byToolCallId.set(d.toolCallId, d.network);
    }
    if (d.network === "mainnet") {
      const mJobId = d.jobLink?.jobId ?? mainnetLinks.get(d.id);
      if (mJobId) mainnetJobIds.add(mJobId);
    } else if (d.network === "preprod" && d.jobLink?.jobId) {
      preprodJobIds.add(d.jobLink.jobId);
    }
  }

  for (const extra of extraToolCalls) {
    if (byToolCallId.get(extra.toolCallId) === "preprod") {
      collectPreprodJobIdsFromTool(
        extra.capability,
        extra.targetId,
        extra.input,
        extra.result,
        preprodJobIds,
      );
    }
  }

  if (Array.isArray(turn.pendingDecisions)) {
    for (const pd of turn.pendingDecisions) {
      if (!isRecord(pd) || typeof pd.id !== "string") continue;
      const toolName = typeof pd.toolName === "string" ? pd.toolName : "";
      const delNet = byToolCallId.get(`decision:${pd.id}`);
      if (delNet === "mainnet") {
        mainnetDecisionIds.add(pd.id);
        continue;
      }
      if (
        JOB_DECISION_TOOLS.has(toolName) &&
        (delNet === "preprod" || turnIsPreprod)
      ) {
        preprodDecisionIds.add(pd.id);
        if (
          toolName === "hire_agent" &&
          typeof pd.resultingEntityId === "string" &&
          pd.resultingEntityId.length > 0
        ) {
          preprodJobIds.add(pd.resultingEntityId);
        }
        if (
          toolName === "provide_job_input" &&
          isRecord(pd.proposal) &&
          typeof pd.proposal.jobId === "string" &&
          pd.proposal.jobId.length > 0
        ) {
          preprodJobIds.add(pd.proposal.jobId);
        }
      }
    }
  }

  if (Array.isArray(turn.toolCalls)) {
    for (const call of turn.toolCalls) {
      if (!isRecord(call)) continue;
      const cap = typeof call.capability === "string" ? call.capability : "";
      const tcId =
        typeof call.toolCallId === "string" ? call.toolCallId : undefined;
      const delNet = tcId ? byToolCallId.get(tcId) : undefined;
      if (delNet === "mainnet") continue;
      if (
        isPreprodPreviewCall(call) ||
        delNet === "preprod" ||
        (turnIsPreprod && NETWORK_ONLY_CAPABILITIES.has(cap))
      ) {
        collectPreprodJobIdsFromTool(
          cap,
          call.targetId,
          call.input,
          call.result,
          preprodJobIds,
        );
      }
    }
  }

  if (Array.isArray(turn.events)) {
    for (const ev of turn.events) {
      if (!isRecord(ev)) continue;
      const tcId =
        typeof ev.toolCallId === "string" ? ev.toolCallId : undefined;
      const delNet = tcId ? byToolCallId.get(tcId) : undefined;
      if (delNet === "mainnet") continue;
      const toolName = typeof ev.toolName === "string" ? ev.toolName : "";
      if (
        delNet === "preprod" ||
        (turnIsPreprod && NETWORK_ONLY_CAPABILITIES.has(toolName))
      ) {
        const payload = isRecord(ev.payload) ? ev.payload : null;
        collectPreprodJobIdsFromTool(
          toolName,
          undefined,
          payload ? parseJsonValue(payload.input) : undefined,
          payload ? parseJsonValue(payload.output) : undefined,
          preprodJobIds,
        );
      }
    }
  }

  const isPreprodJobId = (value: unknown): value is string =>
    typeof value === "string" &&
    value.length > 0 &&
    preprodJobIds.has(value) &&
    !mainnetJobIds.has(value);

  const preprodOnlyList = [...preprodJobIds].filter(
    (id) => !mainnetJobIds.has(id),
  );
  const containsPreprodJobId = (text: string): boolean =>
    preprodOnlyList.length > 0 &&
    preprodOnlyList.some((id) => text.includes(id));

  // Catch pending decisions on a Mainnet turn whose target Job is Preprod-only.
  if (Array.isArray(turn.pendingDecisions) && preprodOnlyList.length > 0) {
    for (const pd of turn.pendingDecisions) {
      if (
        isRecord(pd) &&
        typeof pd.id === "string" &&
        !mainnetDecisionIds.has(pd.id) &&
        isPreprodDecisionItem(
          pd,
          turnIsPreprod,
          isPreprodJobId,
          containsPreprodJobId,
          preprodDecisionIds,
          mainnetDecisionIds,
        )
      ) {
        preprodDecisionIds.add(pd.id);
      }
    }
  }

  let updated: Record<string, unknown> = turn;

  if (
    typeof turn.errorDetail === "string" &&
    (turnIsPreprod || containsPreprodJobId(turn.errorDetail))
  ) {
    updated = { ...updated, errorDetail: null };
  }

  if (Array.isArray(turn.pendingDecisions)) {
    const filteredDecisions = turn.pendingDecisions.filter(
      (pd) =>
        !isPreprodDecisionItem(
          pd,
          turnIsPreprod,
          isPreprodJobId,
          containsPreprodJobId,
          preprodDecisionIds,
          mainnetDecisionIds,
        ),
    );
    if (filteredDecisions.length !== turn.pendingDecisions.length) {
      updated = { ...updated, pendingDecisions: filteredDecisions };
    }
  }

  const omittedToolCallIds = new Set<string>();
  if (Array.isArray(turn.toolCalls)) {
    let toolCallsChanged = false;
    const nextToolCalls: unknown[] = [];
    for (const call of turn.toolCalls) {
      if (!isRecord(call)) {
        nextToolCalls.push(call);
        continue;
      }
      const cap = typeof call.capability === "string" ? call.capability : "";
      const tcId =
        typeof call.toolCallId === "string" ? call.toolCallId : undefined;
      const delNet = tcId ? byToolCallId.get(tcId) : undefined;
      if (delNet === "mainnet") {
        nextToolCalls.push(call);
        continue;
      }
      const omit =
        delNet === "preprod" ||
        isPreprodPreviewCall(call) ||
        (cap === "preview_result" &&
          isPreprodPreviewArtifact(
            call.input,
            call.result,
            turnIsPreprod,
            isPreprodJobId,
            containsPreprodJobId,
            preprodDecisionIds,
            mainnetDecisionIds,
          )) ||
        (turnIsPreprod &&
          (NETWORK_ONLY_CAPABILITIES.has(cap) ||
            cap === "list_schedules" ||
            (cap === "read_context" &&
              isRecord(call.input) &&
              (call.input.section === "jobs" ||
                call.input.section === "agents")))) ||
        (!turnIsPreprod &&
          NETWORK_ONLY_CAPABILITIES.has(cap) &&
          callReferencesPreprodJob(
            cap,
            call.targetId,
            call.input,
            call.result,
            call.errorDetail,
            isPreprodJobId,
            containsPreprodJobId,
          ));
      if (omit) {
        if (tcId) omittedToolCallIds.add(tcId);
        toolCallsChanged = true;
        continue;
      }
      if (cap === "read_context" || cap === "refresh_context") {
        const nextResult = filterContextResult(
          call.input,
          call.result,
          turnIsPreprod,
          isPreprodJobId,
          containsPreprodJobId,
          preprodDecisionIds,
          mainnetDecisionIds,
        );
        if (nextResult !== call.result) {
          nextToolCalls.push({ ...call, result: nextResult });
          toolCallsChanged = true;
          continue;
        }
      } else if (cap === "list_schedules" && !turnIsPreprod) {
        const nextResult = filterListSchedulesResult(
          call.result,
          isPreprodJobId,
        );
        if (nextResult !== call.result) {
          nextToolCalls.push({ ...call, result: nextResult });
          toolCallsChanged = true;
          continue;
        }
      }
      nextToolCalls.push(call);
    }
    if (toolCallsChanged) {
      updated = { ...updated, toolCalls: nextToolCalls };
    }
  }

  if (Array.isArray(turn.events)) {
    let eventsChanged = false;
    const nextEvents: unknown[] = [];
    for (const ev of turn.events) {
      if (!isRecord(ev)) {
        nextEvents.push(ev);
        continue;
      }
      const tcId =
        typeof ev.toolCallId === "string" ? ev.toolCallId : undefined;
      const delNet = tcId ? byToolCallId.get(tcId) : undefined;
      if (delNet === "mainnet") {
        nextEvents.push(ev);
        continue;
      }
      const toolName = typeof ev.toolName === "string" ? ev.toolName : "";
      const payload = isRecord(ev.payload) ? ev.payload : null;
      const evInput = payload ? parseJsonValue(payload.input) : undefined;
      const evOutput = payload ? parseJsonValue(payload.output) : undefined;
      const omit =
        delNet === "preprod" ||
        (tcId !== undefined && omittedToolCallIds.has(tcId)) ||
        (toolName === "preview_result" &&
          isPreprodPreviewArtifact(
            evInput,
            evOutput,
            turnIsPreprod,
            isPreprodJobId,
            containsPreprodJobId,
            preprodDecisionIds,
            mainnetDecisionIds,
          )) ||
        (turnIsPreprod &&
          (NETWORK_ONLY_CAPABILITIES.has(toolName) ||
            toolName === "list_schedules" ||
            (toolName === "read_context" &&
              isRecord(evInput) &&
              (evInput.section === "jobs" || evInput.section === "agents")))) ||
        (!turnIsPreprod &&
          NETWORK_ONLY_CAPABILITIES.has(toolName) &&
          callReferencesPreprodJob(
            toolName,
            undefined,
            evInput,
            evOutput,
            ev.summary,
            isPreprodJobId,
            containsPreprodJobId,
          )) ||
        (typeof ev.summary === "string" && containsPreprodJobId(ev.summary));
      if (omit) {
        eventsChanged = true;
        continue;
      }
      if (
        payload &&
        typeof payload.output === "string" &&
        (toolName === "read_context" ||
          toolName === "refresh_context" ||
          toolName === "list_schedules")
      ) {
        const filteredOutput =
          toolName === "list_schedules"
            ? filterListSchedulesResult(evOutput, isPreprodJobId)
            : filterContextResult(
                evInput,
                evOutput,
                turnIsPreprod,
                isPreprodJobId,
                containsPreprodJobId,
                preprodDecisionIds,
                mainnetDecisionIds,
              );
        if (filteredOutput !== evOutput) {
          nextEvents.push({
            ...ev,
            payload: { ...payload, output: JSON.stringify(filteredOutput) },
          });
          eventsChanged = true;
          continue;
        }
      }
      nextEvents.push(ev);
    }
    if (eventsChanged) {
      updated = { ...updated, events: nextEvents };
    }
  }

  if (isRecord(turn.contextSnapshot)) {
    let nextSnapshot: Record<string, unknown> = turn.contextSnapshot;
    let snapshotChanged = false;
    let removedJobs = 0;
    let removedDecisions = 0;

    if (isRecord(turn.contextSnapshot.packet)) {
      let packet: Record<string, unknown> = turn.contextSnapshot.packet;
      let packetChanged = false;
      if (Array.isArray(packet.jobs)) {
        const nextJobs = turnIsPreprod
          ? []
          : packet.jobs.filter((j) => !(isRecord(j) && isPreprodJobId(j.id)));
        if (nextJobs.length !== packet.jobs.length) {
          removedJobs = packet.jobs.length - nextJobs.length;
          packet = { ...packet, jobs: nextJobs };
          packetChanged = true;
        }
      }
      if (
        turnIsPreprod &&
        Array.isArray(packet.agents) &&
        packet.agents.length > 0
      ) {
        packet = { ...packet, agents: [] };
        packetChanged = true;
      }
      if (Array.isArray(packet.pendingDecisions)) {
        const nextDecisions = packet.pendingDecisions.filter(
          (pd) =>
            !isPreprodDecisionItem(
              pd,
              turnIsPreprod,
              isPreprodJobId,
              containsPreprodJobId,
              preprodDecisionIds,
              mainnetDecisionIds,
            ),
        );
        if (nextDecisions.length !== packet.pendingDecisions.length) {
          removedDecisions =
            packet.pendingDecisions.length - nextDecisions.length;
          packet = { ...packet, pendingDecisions: nextDecisions };
          packetChanged = true;
        }
      }
      for (const metaKey of ["counts", "map"] as const) {
        const meta = packet[metaKey];
        if (!isRecord(meta)) continue;
        let nextMeta = meta;
        if (turnIsPreprod) {
          if ("jobs" in nextMeta && nextMeta.jobs !== 0) {
            nextMeta = { ...nextMeta, jobs: 0 };
          }
          if ("agents" in nextMeta && nextMeta.agents !== 0) {
            nextMeta = { ...nextMeta, agents: 0 };
          }
        } else if (removedJobs > 0 && typeof nextMeta.jobs === "number") {
          nextMeta = {
            ...nextMeta,
            jobs: Math.max(0, nextMeta.jobs - removedJobs),
          };
        }
        if (
          removedDecisions > 0 &&
          typeof nextMeta.pendingDecisions === "number"
        ) {
          nextMeta = {
            ...nextMeta,
            pendingDecisions: Math.max(
              0,
              nextMeta.pendingDecisions - removedDecisions,
            ),
          };
        }
        if (nextMeta !== meta) {
          packet = { ...packet, [metaKey]: nextMeta };
          packetChanged = true;
        }
      }
      if (packetChanged) {
        nextSnapshot = { ...nextSnapshot, packet };
        snapshotChanged = true;
      }
    }

    if (isRecord(turn.contextSnapshot.counts)) {
      const counts = turn.contextSnapshot.counts;
      let nextCounts = counts;
      if (turnIsPreprod) {
        if ("jobs" in nextCounts && nextCounts.jobs !== 0) {
          nextCounts = { ...nextCounts, jobs: 0 };
        }
        if ("agents" in nextCounts && nextCounts.agents !== 0) {
          nextCounts = { ...nextCounts, agents: 0 };
        }
      } else if (removedJobs > 0 && typeof nextCounts.jobs === "number") {
        nextCounts = {
          ...nextCounts,
          jobs: Math.max(0, nextCounts.jobs - removedJobs),
        };
      }
      if (
        removedDecisions > 0 &&
        typeof nextCounts.pendingDecisions === "number"
      ) {
        nextCounts = {
          ...nextCounts,
          pendingDecisions: Math.max(
            0,
            nextCounts.pendingDecisions - removedDecisions,
          ),
        };
      }
      if (nextCounts !== counts) {
        nextSnapshot = { ...nextSnapshot, counts: nextCounts };
        snapshotChanged = true;
      }
    }

    if (snapshotChanged) {
      updated = { ...updated, contextSnapshot: nextSnapshot };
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

export async function filterBotPendingDecisions<
  P extends {
    id: string;
    turnId: string;
    toolName: string;
    resultingEntityId?: string | null;
    proposal?: unknown;
  },
>(
  decisions: P[],
  workspaceId: string,
  options?: {
    viewer?: PreprodTurnViewer | null;
    allowedPreprodWorkspaces?: ReadonlySet<string>;
    knownTurns?: readonly {
      id: string;
      network?: string | null;
      delegations?: readonly {
        toolCallId?: string;
        network: string | null;
        jobLink?: { jobId: string } | null;
      }[];
      toolCalls?: readonly unknown[];
    }[];
  },
): Promise<P[]> {
  const jobDecisions = decisions.filter((pd) =>
    JOB_DECISION_TOOLS.has(pd.toolName),
  );
  if (jobDecisions.length === 0) return decisions;
  if (!isPreprodOn() && networkUsesSharedSchema() && !options?.knownTurns) {
    return decisions;
  }

  const allowed =
    options?.allowedPreprodWorkspaces ??
    (isPreprodOn()
      ? await authorizedPreprodWorkspaces(options?.viewer, [workspaceId])
      : new Set<string>());
  if (isPreprodOn() && allowed.has(workspaceId)) return decisions;

  const turnById = new Map(
    (options?.knownTurns ?? []).map((t) => [t.id, t] as const),
  );
  const missingTurnIds =
    !isPreprodOn() && networkUsesSharedSchema()
      ? []
      : [
          ...new Set(
            jobDecisions
              .map((pd) => pd.turnId)
              .filter((id) => !turnById.has(id)),
          ),
        ];

  if (missingTurnIds.length > 0) {
    const rows = await prisma.sokoBotTurn.findMany({
      where: { id: { in: missingTurnIds } },
      select: {
        id: true,
        network: true,
        delegations: {
          where: { network: { in: ["mainnet", "preprod"] } },
          select: {
            toolCallId: true,
            network: true,
            ...delegationJobReadInclude(),
          },
        },
        toolCalls: {
          where: { capability: "hire_agent" },
          select: {
            toolCallId: true,
            capability: true,
            targetId: true,
            input: true,
            result: true,
          },
        },
      },
    });
    for (const row of rows) turnById.set(row.id, row);
  }

  const preprodJobIds = new Set<string>();
  const mainnetJobIds = new Set<string>();
  for (const t of turnById.values()) {
    const preprodCallIds = new Set<string>();
    for (const d of t.delegations ?? []) {
      if (d.network === "preprod") {
        if (typeof d.toolCallId === "string") preprodCallIds.add(d.toolCallId);
        if (d.jobLink?.jobId) preprodJobIds.add(d.jobLink.jobId);
      } else if (d.network === "mainnet" && d.jobLink?.jobId) {
        mainnetJobIds.add(d.jobLink.jobId);
      }
    }
    for (const call of t.toolCalls ?? []) {
      if (!isRecord(call)) continue;
      const cap = typeof call.capability === "string" ? call.capability : "";
      const tcId =
        typeof call.toolCallId === "string" ? call.toolCallId : undefined;
      if (
        (tcId && preprodCallIds.has(tcId)) ||
        (t.network === "preprod" && cap === "hire_agent")
      ) {
        collectPreprodJobIdsFromTool(
          cap,
          call.targetId,
          call.input,
          call.result,
          preprodJobIds,
        );
      }
    }
  }
  for (const pd of jobDecisions) {
    const t = turnById.get(pd.turnId);
    const delNet = t?.delegations?.find(
      (d) => d.toolCallId === `decision:${pd.id}`,
    )?.network;
    if (
      pd.toolName === "hire_agent" &&
      (delNet === "preprod" ||
        (delNet !== "mainnet" && t?.network === "preprod")) &&
      typeof pd.resultingEntityId === "string" &&
      pd.resultingEntityId.length > 0
    ) {
      preprodJobIds.add(pd.resultingEntityId);
    }
  }

  const isPreprodJobId = (value: unknown): boolean =>
    typeof value === "string" &&
    value.length > 0 &&
    preprodJobIds.has(value) &&
    !mainnetJobIds.has(value);

  return decisions.filter((pd) => {
    if (!JOB_DECISION_TOOLS.has(pd.toolName)) return true;
    const t = turnById.get(pd.turnId);
    const delNet = t?.delegations?.find(
      (d) => d.toolCallId === `decision:${pd.id}`,
    )?.network;
    if (delNet === "mainnet") return true;
    if (delNet === "preprod" || t?.network === "preprod") return false;
    if (pd.toolName === "hire_agent" && isPreprodJobId(pd.resultingEntityId)) {
      return false;
    }
    if (
      pd.toolName === "provide_job_input" &&
      isRecord(pd.proposal) &&
      isPreprodJobId(pd.proposal.jobId)
    ) {
      return false;
    }
    return true;
  });
}

export async function withDelegationJobIds<
  D extends DisplayDelegation,
  T extends {
    id?: string;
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
  const extraToolCallsByTurn = new Map<string, ExtraToolCallRow[]>();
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

    const extraTurnIds: string[] = [];
    const extraToolCallIds = new Set<string>();
    for (const turn of turns) {
      if (canReadPreprod(turn) || turn.network === "preprod" || !turn.id) {
        continue;
      }
      const loadedCallIds = new Set(
        (turn.toolCalls ?? []).flatMap((c) =>
          isRecord(c) && typeof c.toolCallId === "string" ? [c.toolCallId] : [],
        ),
      );
      let needed = false;
      for (const d of turn.delegations ?? []) {
        if (
          d.network === "preprod" &&
          typeof d.toolCallId === "string" &&
          !loadedCallIds.has(d.toolCallId)
        ) {
          extraToolCallIds.add(d.toolCallId);
          needed = true;
        }
      }
      if (needed) extraTurnIds.push(turn.id);
    }
    if (extraTurnIds.length > 0 && extraToolCallIds.size > 0) {
      const rows = await prisma.$queryRaw<ExtraToolCallRow[]>`
        SELECT "turnId", "toolCallId", "capability", "targetId", "input", "result"
        FROM ${sharedTable("soko_bot_tool_call")}
        WHERE "turnId" = ANY(${extraTurnIds}::uuid[])
          AND "toolCallId" = ANY(${[...extraToolCallIds]}::text[])
      `;
      for (const row of rows) {
        const list = extraToolCallsByTurn.get(row.turnId) ?? [];
        list.push(row);
        extraToolCallsByTurn.set(row.turnId, list);
      }
    }
  }

  return turns.map((turn) => {
    const allowPreprod = canReadPreprod(turn);
    const cleanedTurn =
      allowPreprod || !turnNeedsPreprodCheck(turn)
        ? turn
        : projectTurnWithoutPreprod(
            turn,
            turn.delegations ?? [],
            links,
            turn.id ? (extraToolCallsByTurn.get(turn.id) ?? []) : [],
          );
    const visibleDelegations = allowPreprod
      ? cleanedTurn.delegations
      : cleanedTurn.delegations?.filter((row) => row.network !== "preprod");
    const display = ({ jobLink, ...delegation }: D) => {
      // Replace the scalar in its original JSON field position.
      const jobId = jobLink?.jobId ?? links.get(delegation.id) ?? null;
      const entries = Object.entries(delegation);
      entries.splice(entries.findIndex(([key]) => key === "taskId") + 1, 0, [
        "jobId",
        jobId,
      ]);
      return Object.fromEntries(entries) as ProjectedDelegation<D>;
    };
    return {
      ...cleanedTurn,
      delegations: visibleDelegations?.map(display),
    };
  });
}
