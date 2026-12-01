import {
  type Agent,
  HistoryKind,
  type Prisma,
  TaskStatus,
  TaskVisibility,
} from "@sokosumi/database";
import { computeJobStatus } from "@sokosumi/database/helpers";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
import { jobForStatusComputeSelect } from "@sokosumi/database/types/job";
import {
  convertCentsToCredits,
  hideSeoAuditRequest,
  SokosumiJobStatus,
} from "@sokosumi/utils";
import { getAgentIcon, getAgentName } from "@/helpers/agent";
import { historyDescriptionMatch } from "@/helpers/seo-audit-search-hits";
import {
  ownsUntaggedSharedRows,
  taskEventCountsOn,
} from "@/lib/credits/policy";
import {
  createNetworkScope,
  type NetworkDb,
  type NetworkScope,
} from "@/lib/db/network-scope";
import type prisma from "@/lib/db/prisma";
import { recordCoreWarning } from "@/lib/evlog";
import { findImageModelForEndpoint } from "@/lib/image-studio/catalog";
import { NETWORKS, type Network } from "@/lib/network";
import type { UserContext } from "@/middleware/auth";
import type { WorkspaceContext } from "@/middleware/workspace";
import type { HistoryItem } from "@/schemas/history.schema";

export interface HistoryRowForApi {
  id: string;
  agentId: string | null;
  archivedAt: Date | null;
  bucketSlug: string | null;
  coworkerId: string | null;
  sokoBotId: string | null;
  amount: bigint | null;
  description: string | null;
  entityId: string;
  kind: HistoryKind;
  projectId: string | null;
  sortAt: Date;
  status: string;
  title: string;
  /** Null when the work has no Owner. */
  userId: string | null;
}

export interface BuildHistoryWhereParams {
  projectId?: string | null;
  q?: string;
  scope: "owned" | "workspace";
  statuses?: string[];
  types: HistoryKind[];
  userContext: UserContext;
  workspaceContext: WorkspaceContext;
  /**
   * On the split layout, the request's Job scope (`requestJobScope`); absent
   * on today's layout, where Jobs are read through the shared client.
   */
  jobScope?: NetworkScope | null;
}

type HistoryPrismaClient = Pick<
  typeof prisma,
  "$queryRaw" | "history" | "job" | "task"
>;

const ARCHIVED_STATUS = "archived";
const ACTIVE_STATUS = "active";

const TASK_STATUS_FROM_JOB_STATUS: Partial<
  Record<SokosumiJobStatus, TaskStatus>
> = {
  [SokosumiJobStatus.COMPLETED]: TaskStatus.COMPLETED,
  [SokosumiJobStatus.FAILED]: TaskStatus.FAILED,
  [SokosumiJobStatus.INPUT_REQUIRED]: TaskStatus.INPUT_REQUIRED,
  [SokosumiJobStatus.PROCESSING]: TaskStatus.RUNNING,
};

const JOB_STATUS_FROM_TASK_STATUS: Partial<
  Record<TaskStatus, SokosumiJobStatus>
> = {
  [TaskStatus.COMPLETED]: SokosumiJobStatus.COMPLETED,
  [TaskStatus.FAILED]: SokosumiJobStatus.FAILED,
  [TaskStatus.INPUT_REQUIRED]: SokosumiJobStatus.INPUT_REQUIRED,
  [TaskStatus.RUNNING]: SokosumiJobStatus.PROCESSING,
};

function resolveTaskStatusesForFilter(statuses: string[]): TaskStatus[] {
  const resolved = new Set<TaskStatus>();

  for (const status of statuses) {
    if (Object.values(TaskStatus).includes(status as TaskStatus)) {
      resolved.add(status as TaskStatus);
      continue;
    }

    const uppercased = status.toUpperCase();
    if (Object.values(TaskStatus).includes(uppercased as TaskStatus)) {
      resolved.add(uppercased as TaskStatus);
      continue;
    }

    const jobStatus = Object.values(SokosumiJobStatus).find(
      (value) => value === status || value === status.toLowerCase(),
    );
    if (jobStatus) {
      const mapped = TASK_STATUS_FROM_JOB_STATUS[jobStatus];
      if (mapped) {
        resolved.add(mapped);
      }
    }
  }

  return [...resolved];
}

function resolveJobStatusesForFilter(statuses: string[]): string[] {
  const resolved = new Set<string>();

  for (const status of statuses) {
    const jobStatus = Object.values(SokosumiJobStatus).find(
      (value) => value === status || value === status.toLowerCase(),
    );
    if (jobStatus) {
      resolved.add(jobStatus);
      continue;
    }

    if (Object.values(TaskStatus).includes(status as TaskStatus)) {
      const mapped = JOB_STATUS_FROM_TASK_STATUS[status as TaskStatus];
      if (mapped) {
        resolved.add(mapped);
      }
      continue;
    }

    const uppercased = status.toUpperCase();
    if (Object.values(TaskStatus).includes(uppercased as TaskStatus)) {
      const mapped = JOB_STATUS_FROM_TASK_STATUS[uppercased as TaskStatus];
      if (mapped) {
        resolved.add(mapped);
      }
    }
  }

  return [...resolved];
}

export function buildHistoryArchivedFilter(
  statuses: string[] | undefined,
): Prisma.HistoryWhereInput | null {
  if (statuses?.includes(ARCHIVED_STATUS)) {
    return null;
  }

  return { archivedAt: null };
}

function appendKindBranches(
  branches: Prisma.HistoryWhereInput[],
  kindBranches: Prisma.HistoryWhereInput[],
) {
  if (kindBranches.length === 1) {
    branches.push(kindBranches[0]);
    return;
  }

  if (kindBranches.length > 1) {
    branches.push({ OR: kindBranches });
  }
}

export function buildHistoryStatusFilter(
  statuses: string[],
  types: HistoryKind[],
  jobEntityIds: string[] | undefined,
): Prisma.HistoryWhereInput {
  const includesArchived = statuses.includes(ARCHIVED_STATUS);
  const includesActive = statuses.includes(ACTIVE_STATUS);
  const kindStatuses = statuses.filter(
    (status) => status !== ARCHIVED_STATUS && status !== ACTIVE_STATUS,
  );
  const taskStatuses = resolveTaskStatusesForFilter(kindStatuses);
  const branches: Prisma.HistoryWhereInput[] = [];

  if (types.includes(HistoryKind.TASK)) {
    const taskBranches: Prisma.HistoryWhereInput[] = [];

    if (taskStatuses.length > 0) {
      taskBranches.push({
        kind: HistoryKind.TASK,
        status: { in: taskStatuses },
        archivedAt: null,
      });
    } else if (includesActive) {
      taskBranches.push({
        kind: HistoryKind.TASK,
        archivedAt: null,
      });
    }

    if (includesArchived) {
      taskBranches.push({
        kind: HistoryKind.TASK,
        archivedAt: { not: null },
      });
    }

    appendKindBranches(branches, taskBranches);
  }

  if (types.includes(HistoryKind.IMAGE)) {
    // Images have no status of their own: the row exists because an image
    // exists. A status filter naming task or job states therefore excludes them,
    // and `active` — or no status filter at all — includes them.
    const imageBranches: Prisma.HistoryWhereInput[] = [];
    if (
      includesActive ||
      (taskStatuses.length === 0 && kindStatuses.length === 0)
    ) {
      imageBranches.push({ kind: HistoryKind.IMAGE, archivedAt: null });
    }
    if (includesArchived) {
      imageBranches.push({
        kind: HistoryKind.IMAGE,
        archivedAt: { not: null },
      });
    }
    appendKindBranches(branches, imageBranches);
  }

  if (types.includes(HistoryKind.JOB)) {
    const jobBranches: Prisma.HistoryWhereInput[] = [];

    if (jobEntityIds !== undefined) {
      jobBranches.push({
        kind: HistoryKind.JOB,
        entityId: { in: jobEntityIds },
      });
    } else if (includesActive) {
      jobBranches.push({
        kind: HistoryKind.JOB,
        archivedAt: null,
      });
    }

    appendKindBranches(branches, jobBranches);
  }

  if (branches.length === 0) {
    return { id: { in: [] } };
  }

  return { OR: branches };
}

export async function findJobHistoryEntityIdsMatchingStatuses(
  {
    projectId,
    scope,
    statuses,
    userContext,
    workspaceContext,
  }: BuildHistoryWhereParams,
  prismaClient: HistoryPrismaClient,
): Promise<string[]> {
  const owned = scope === "owned";
  const hasProjectFilter = projectId !== undefined;

  const rows = await prismaClient.$queryRaw<Array<{ entityId: string }>>`
    SELECT h."entityId"
    FROM ${sharedTable("history")} h
    WHERE h."archivedAt" IS NULL
      AND h."kind" = 'JOB'::${sharedType("HistoryKind")}
      AND h."workspaceId" = ${workspaceContext.workspaceId}::uuid
      AND (${owned} = false OR h."userId" = ${userContext.userId})
      AND (
        ${hasProjectFilter} = false
        OR h."projectId" IS NOT DISTINCT FROM ${projectId ?? null}
      )
      AND compute_history_job_status(h."entityId") = ANY(${statuses}::text[])
  `;

  return rows.map((row) => row.entityId);
}

/** Most result-matched jobs one search can pull in; the palette shows 50. */
const RESULT_SEARCH_JOB_LIMIT = 200;

/**
 * Jobs whose result text contains `q`. The result lives on `jobEvent.result`,
 * not on the history row, so it is read from the source table rather than
 * copied into the projection. The caller's visibility filter still applies to
 * the ids returned here.
 *
 * ponytail: ILIKE scan over the workspace's job events, add a pg_trgm GIN
 * index on `jobEvent.result` if this shows up in query times.
 */
async function findJobIdsWithResultMatching(
  { q, scope, userContext, workspaceContext }: BuildHistoryWhereParams,
  prismaClient: Pick<HistoryPrismaClient, "job">,
): Promise<string[]> {
  if (!q) return [];

  const jobs = await prismaClient.job.findMany({
    where: {
      workspaceId: workspaceContext.workspaceId,
      ...(scope === "owned" ? { ownerId: userContext.userId } : {}),
      events: { some: { result: { contains: q, mode: "insensitive" } } },
    },
    select: { id: true },
    orderBy: { createdAt: "desc" },
    take: RESULT_SEARCH_JOB_LIMIT,
  });

  return jobs.map((job) => job.id);
}

async function buildHumanHistoryVisibilityWhere(
  workspaceId: string,
  userId: string,
  prismaClient: Pick<HistoryPrismaClient, "task" | "job">,
  jobScope: NetworkScope | null | undefined,
): Promise<Prisma.HistoryWhereInput> {
  const hiddenTasks = await prismaClient.task.findMany({
    where: {
      workspaceId,
      visibility: TaskVisibility.PRIVATE,
      ownerId: { not: userId },
    },
    select: { id: true },
  });
  const hiddenTaskIds = hiddenTasks.map((task) => task.id);
  const findHiddenJobIds = async (client: Pick<HistoryPrismaClient, "job">) =>
    (
      await client.job.findMany({
        where: {
          workspaceId,
          taskId: { in: hiddenTaskIds },
        },
        select: { id: true },
      })
    ).map((job) => job.id);

  if (jobScope !== undefined) {
    const scopes = historyNetworkScopes(jobScope);
    const hiddenJobRows =
      hiddenTaskIds.length === 0
        ? []
        : (
            await Promise.all(
              scopes.map(async ({ network, scope }) =>
                jobRowsWithIds(
                  await findHiddenJobIds(scope.networkDb),
                  historyRowsOn(network),
                ),
              ),
            )
          ).flat();
    // Until the listing slice decides which Networks' rows a request lists, a
    // Job row whose privacy needs a read this request does not make is not listed.
    const unreadJobRows = NETWORKS.filter(
      (network) => !scopes.some((read) => read.network === network),
    ).map((network) => ({ kind: HistoryKind.JOB, ...historyRowsOn(network) }));
    const hidden = [
      ...(hiddenTaskIds.length > 0
        ? [{ kind: HistoryKind.TASK, entityId: { in: hiddenTaskIds } }]
        : []),
      ...hiddenJobRows,
      ...unreadJobRows,
    ];
    return hidden.length > 0 ? { NOT: { OR: hidden } } : {};
  }

  if (hiddenTaskIds.length === 0) {
    return {};
  }

  const hiddenJobIds = await findHiddenJobIds(prismaClient);

  return {
    NOT: {
      OR: [
        {
          kind: HistoryKind.TASK,
          entityId: { in: hiddenTaskIds },
        },
        ...(hiddenJobIds.length > 0
          ? [
              {
                kind: HistoryKind.JOB,
                entityId: { in: hiddenJobIds },
              },
            ]
          : []),
      ],
    },
  };
}

export async function buildHistoryWhere(
  params: BuildHistoryWhereParams,
  prismaClient: HistoryPrismaClient,
): Promise<Prisma.HistoryWhereInput> {
  // Every kind in this feed is workspace-scoped. Images included: a generation
  // belongs to a project, which belongs to a workspace, and the `owned` scope
  // narrows it to the person who asked for it.
  const workspaceKinds = params.types.filter(
    (kind) =>
      kind === HistoryKind.TASK ||
      kind === HistoryKind.JOB ||
      kind === HistoryKind.IMAGE,
  );

  const visibilityBranches: Prisma.HistoryWhereInput[] = [
    ...(workspaceKinds.length > 0
      ? [
          {
            kind: { in: workspaceKinds },
            workspaceId: params.workspaceContext.workspaceId,
            ...(params.scope === "owned"
              ? { userId: params.userContext.userId }
              : {}),
            ...(params.projectId !== undefined
              ? { projectId: params.projectId }
              : {}),
          },
        ]
      : []),
  ];

  if (visibilityBranches.length === 0) {
    const andClauses: Prisma.HistoryWhereInput[] = [{ id: { in: [] } }];
    const archivedFilter = buildHistoryArchivedFilter(params.statuses);
    if (archivedFilter) {
      andClauses.unshift(archivedFilter);
    }
    return { AND: andClauses };
  }

  const andClauses: Prisma.HistoryWhereInput[] = [{ OR: visibilityBranches }];
  const archivedFilter = buildHistoryArchivedFilter(params.statuses);
  if (archivedFilter) {
    andClauses.unshift(archivedFilter);
  }

  if (params.statuses?.length) {
    const kindStatuses = params.statuses.filter(
      (status) => status !== ARCHIVED_STATUS && status !== ACTIVE_STATUS,
    );
    const jobStatuses = resolveJobStatusesForFilter(kindStatuses);
    const jobEntityIds =
      params.types.includes(HistoryKind.JOB) && jobStatuses.length > 0
        ? await findJobHistoryEntityIdsMatchingStatuses(
            { ...params, statuses: jobStatuses },
            prismaClient,
          )
        : undefined;

    andClauses.push(
      buildHistoryStatusFilter(params.statuses, params.types, jobEntityIds),
    );
  }

  if (params.scope === "workspace") {
    andClauses.push(
      await buildHumanHistoryVisibilityWhere(
        params.workspaceContext.workspaceId,
        params.userContext.userId,
        prismaClient,
        params.jobScope,
      ),
    );
  }

  if (params.q) {
    const { jobScope } = params;
    const resultJobRows = !params.types.includes(HistoryKind.JOB)
      ? []
      : jobScope === undefined
        ? jobRowsWithIds(
            await findJobIdsWithResultMatching(params, prismaClient),
          )
        : (
            await Promise.all(
              historyNetworkScopes(jobScope).map(async ({ network, scope }) =>
                jobRowsWithIds(
                  await findJobIdsWithResultMatching(params, scope.networkDb),
                  historyRowsOn(network),
                ),
              ),
            )
          ).flat();

    // A hit inside a full audit's hidden `seo_audit` line is no hit.
    const descriptionMatch = await historyDescriptionMatch(
      params.q,
      { AND: [...andClauses] },
      prismaClient,
    );
    andClauses.push({
      OR: [
        { title: { contains: params.q, mode: "insensitive" } },
        descriptionMatch,
        ...resultJobRows,
      ],
    });
  }

  return { AND: andClauses };
}

export async function loadComputedJobStatusByEntityId(
  entityIds: string[],
  prismaClient: Pick<HistoryPrismaClient, "job">,
): Promise<Map<string, SokosumiJobStatus>> {
  if (entityIds.length === 0) {
    return new Map();
  }

  const jobs = await prismaClient.job.findMany({
    where: { id: { in: entityIds } },
    select: {
      id: true,
      ...jobForStatusComputeSelect,
    },
  });

  return new Map(jobs.map((job) => [job.id, computeJobStatus(job)]));
}

/**
 * On the split layout, the Networks a request reads History rows' Network
 * tables from: Mainnet always, Preprod only through the request's own scope
 * when that is a working Preprod scope (`requestJobScope`).
 */
function historyNetworkScopes(requestScope: NetworkScope | null) {
  return NETWORKS.flatMap((network) => {
    if (requestScope?.network === network) {
      return [{ network, scope: requestScope }];
    }
    // The Network that owns untagged rows (Mainnet) is read for every request.
    return ownsUntaggedSharedRows(network)
      ? [{ network, scope: createNetworkScope(network) }]
      : [];
  });
}

/** The History Job rows of these ids, when there are any, narrowed by `on`. */
function jobRowsWithIds(ids: string[], on?: Prisma.HistoryWhereInput) {
  return ids.length > 0
    ? [{ kind: HistoryKind.JOB, entityId: { in: ids }, ...on }]
    : [];
}

/** The History rows of a Network's Jobs: tagged with it, or untagged when it owns those. */
function historyRowsOn(network: Network): Prisma.HistoryWhereInput {
  return ownsUntaggedSharedRows(network)
    ? { OR: [{ network: null }, { network }] }
    : { network };
}

/**
 * On the split layout, loads what a History row shows from a Network table,
 * once per Network, and returns each row's result. A row is read from the
 * Network it is tagged with, an untagged row being Mainnet's. A Preprod-tagged
 * row is read only through the request's own scope when that is a working
 * Preprod scope (`requestJobScope`); otherwise it gets nothing and shows the
 * values stored on it.
 */
export async function loadPerHistoryRowNetwork<
  R extends { network: string | null },
  T,
>(
  rows: R[],
  requestScope: NetworkScope | null,
  load: (rows: R[], db: NetworkDb) => Promise<T>,
): Promise<(row: R) => T | undefined> {
  const scopes = historyNetworkScopes(requestScope);
  const scopeOf = (row: R) =>
    scopes.find(({ network }) => taskEventCountsOn(row.network, network))
      ?.scope ?? null;
  const rowsByScope = new Map<NetworkScope, R[]>();
  for (const row of rows) {
    const scope = scopeOf(row);
    if (scope) rowsByScope.set(scope, [...(rowsByScope.get(scope) ?? []), row]);
  }
  const loaded = new Map(
    await Promise.all(
      [...rowsByScope].map(
        async ([scope, scopeRows]) =>
          [scope, await load(scopeRows, scope.networkDb)] as const,
      ),
    ),
  );
  return (row) => {
    const scope = scopeOf(row);
    return scope ? loaded.get(scope) : undefined;
  };
}

export interface AgentPreview {
  name: string;
  icon: string | null;
}

export interface UserPreview {
  userId: string;
  name: string;
  image: string | null;
}

/**
 * Resolves an agent icon to a renderable URL. Reuses the shared getAgentIcon
 * resolution and additionally drops values that are not valid URLs, mirroring
 * the web client's previous history rendering (which fell back to no icon for
 * unparseable values).
 */
function resolveAgentIcon(agent: Pick<Agent, "icon">): string | null {
  const resolvedUrl = getAgentIcon(agent);
  if (!resolvedUrl) {
    return null;
  }
  try {
    new URL(resolvedUrl);
    return resolvedUrl;
  } catch {
    return null;
  }
}

/**
 * Batch-loads display name and resolved icon for the given agent ids. Used to
 * enrich job history rows so the web client no longer needs direct DB access.
 * Failures degrade to an empty map so callers can render null fields instead
 * of failing the request.
 */
export async function loadAgentPreviewsByIds(
  agentIds: string[],
  prismaClient: Pick<typeof prisma, "agent">,
): Promise<Map<string, AgentPreview>> {
  if (agentIds.length === 0) {
    return new Map();
  }

  const agents = await prismaClient.agent
    .findMany({
      where: { id: { in: agentIds } },
      select: {
        id: true,
        name: true,
        icon: true,
        metadataOverride: { select: { name: true } },
      },
    })
    .catch((error) => {
      // Best-effort enrichment: degrade to null name/icon rather than failing
      // the history request, but log so a real DB failure stays observable.
      // A read by agent ids.
      recordCoreWarning(
        { operation: "history_previews" },
        {
          message: "Failed to load agent previews for history feed",
          why: "Reading the agents behind the history rows failed",
          fix: "The rows show without agent names or icons. If it repeats, check the database.",
          cause: error,
        },
        { agentIdCount: agentIds.length },
      );
      return [];
    });

  return new Map(
    agents.map((agent) => [
      agent.id,
      {
        name: getAgentName(agent),
        icon: resolveAgentIcon(agent),
      },
    ]),
  );
}

/**
 * Batch-loads display name and image for the given user ids. Used to enrich
 * history rows with owner information so the web client can display owner
 * avatars in org contexts. Failures degrade to an empty map so callers can
 * render null owner fields instead of failing the request.
 */
export async function loadUserPreviewsByIds(
  userIds: string[],
  prismaClient: Pick<typeof prisma, "user">,
): Promise<Map<string, UserPreview>> {
  if (userIds.length === 0) {
    return new Map();
  }

  const users = await prismaClient.user
    .findMany({
      where: { id: { in: userIds } },
      select: { id: true, name: true, image: true },
    })
    .catch((error) => {
      // Best-effort enrichment: degrade to null owner rather than failing
      // the history request, but log so a real DB failure stays observable.
      // A read by user ids.
      recordCoreWarning(
        { operation: "history_previews" },
        {
          message: "Failed to load user previews for history feed",
          why: "Reading the owners behind the history rows failed",
          fix: "The rows show without owner names or images. If it repeats, check the database.",
          cause: error,
        },
        { userIdCount: userIds.length },
      );
      return [];
    });

  return new Map(
    users.map((user) => [
      user.id,
      {
        userId: user.id,
        name: user.name ?? "Unknown User",
        image: user.image,
      },
    ]),
  );
}

/**
 * The provider endpoint the IMAGE trigger wrote into `description`.
 *
 * The trigger writes `<endpoint> · <credits> credits` because SQL cannot see the
 * studio catalog's display labels, and a label frozen into the row would be wrong
 * the moment the provider renamed the model. Parsing it back here is what lets
 * the label be resolved live.
 */
function imageEndpointFromDescription(description: string | null): string {
  return (description ?? "").split(" · ")[0]?.trim() ?? "";
}

export function mapHistoryRow(
  row: HistoryRowForApi,
  options?: {
    jobStatusByEntityId?: Map<string, SokosumiJobStatus>;
    agentPreviewById?: Map<string, AgentPreview>;
    userPreviewById?: Map<string, UserPreview>;
  },
): HistoryItem {
  const jobStatus =
    row.kind === HistoryKind.JOB
      ? options?.jobStatusByEntityId?.get(row.entityId)
      : undefined;
  const status = jobStatus ?? row.status;

  const userPreview =
    row.userId == null ? undefined : options?.userPreviewById?.get(row.userId);
  const owner = userPreview
    ? {
        userId: userPreview.userId,
        name: userPreview.name,
        image: userPreview.image,
      }
    : null;

  const baseItem = {
    id: row.entityId,
    title: row.title,
    description: hideSeoAuditRequest(row.description),
    status,
    createdAt: row.sortAt.toISOString(),
    archivedAt: row.archivedAt?.toISOString() ?? null,
    owner,
  };

  switch (row.kind) {
    case HistoryKind.TASK:
      return {
        ...baseItem,
        kind: "task",
        // Task.status is never CREATED.
        status: status as Exclude<TaskStatus, "CREATED">,
        credits: row.amount != null ? convertCentsToCredits(row.amount) : null,
        projectId: row.projectId,
        coworkerId: row.coworkerId,
        sokoBotId: row.sokoBotId,
      };
    case HistoryKind.JOB: {
      const agentId = row.agentId ?? "";
      const agentPreview = row.agentId
        ? options?.agentPreviewById?.get(row.agentId)
        : undefined;
      return {
        ...baseItem,
        kind: "job",
        status: status as SokosumiJobStatus,
        credits: row.amount != null ? convertCentsToCredits(row.amount) : null,
        projectId: row.projectId,
        agentId,
        agentName: agentPreview?.name ?? null,
        agentIcon: agentPreview?.icon ?? null,
      };
    }
    case HistoryKind.IMAGE: {
      // The catalog is the authority on a model's display name, and it is live,
      // so this resolves at read time rather than being frozen into the row by
      // the trigger. A model fal has since withdrawn falls back to the endpoint
      // the trigger wrote, which is still true about the image.
      const endpoint = imageEndpointFromDescription(row.description);
      return {
        ...baseItem,
        kind: "image",
        status: "active",
        credits: row.amount != null ? convertCentsToCredits(row.amount) : null,
        assetId: row.entityId,
        projectId: row.projectId,
        modelLabel:
          findImageModelForEndpoint(endpoint)?.label ??
          // A model the catalog no longer lists. The endpoint still names what
          // made the image, which is more use than "Unknown model".
          (endpoint.replace(/^[^/]+\//, "") || "Unknown model"),
      };
    }
    default: {
      // Exhaustiveness for HistoryKind (TASK | JOB | IMAGE). Also keeps
      // typecheck green if a local Prisma client still lists removed values
      // (e.g. CONVERSATION) until `pnpm prisma:generate` is re-run.
      throw new Error(`Unsupported history kind: ${String(row.kind)}`);
    }
  }
}
