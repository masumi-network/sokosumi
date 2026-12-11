import { randomUUID } from "node:crypto";
import {
  type Job,
  type Blob as JobBlob,
  type JobEvent,
  type JobInput,
  type JobPurchase,
  jobInclude,
  type Link,
  type Prisma,
  type Transaction,
} from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { mapJobWithStatus } from "@sokosumi/database/helpers";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { type ChatResultReference } from "@sokosumi/soko-bot";
import {
  formatTaskIdentifier,
  removeSeoTaskRequest,
  type SocialPostMediaRef,
} from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";
import { socialProviderProjectSelect } from "@/config/social-providers";
import {
  requireJobRead,
  requireTaskReadForWorkspace,
} from "@/helpers/access-control";
import { readPreparedResultSnapshots } from "@/helpers/chat-result-metadata";
import {
  CMO_REPORT_MESSAGE_PREFIX,
  cmoReportCard,
  readCmoReport,
} from "@/helpers/cmo-report-card";
import { notFound, unprocessableEntity } from "@/helpers/error";
import { digestJob, plainExcerpt } from "@/helpers/job-digest";
import { parseSocialPostMedia } from "@/helpers/social-post-media";
import { sokoBotWorkspaceAccessWhere } from "@/helpers/soko-bot-workspace-access";
import { mapTaskTags } from "@/helpers/task-tags";
import { buildHumanParentTaskVisibilityWhere } from "@/helpers/task-visibility";
import { sokoBotFace } from "@/lib/cuso-face";
import {
  createNetworkScope,
  type NetworkDb,
  type NetworkScope,
  networkUsesSharedSchema,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { FileActor } from "@/lib/files/actor";
import { requireProjectAccess } from "@/lib/image-studio/access";
import {
  savedScheduleSummaryForUser,
  seoMonitorDescriptionForUser,
} from "@/lib/seo/monitor-plan";
import { persistedToolResult } from "@/lib/soko-bot/persisted-value";
import {
  type ChatResultAvailable,
  type ChatResultPreview,
  type ChatResultSnapshot,
  chatResultAvailableSchema,
  chatResultSnapshotSchema,
} from "@/schemas/chat-result-preview.schema";
import { loadLiveResources } from "@/services/file-search.service";
import { getAsset, getJob } from "@/services/image-studio-assets.service";
import {
  getSocialPost,
  isSocialPostProviderEnabled,
} from "@/services/social-posts.service";
import { taskScheduleVisibilityWhere } from "@/services/task-schedule-read.service";

export interface ChatResultActor {
  userId: string;
  workspaceId: string;
  kind?: FileActor["kind"];
}

/** Bounded display data for the existing Task/Project avatar components. */
function previewProject(
  project:
    | {
        id: string;
        name: string;
        identifier?: string | null;
        logo?: string | null;
      }
    | null
    | undefined,
) {
  return project
    ? {
        id: project.id,
        name: project.name.slice(0, 500),
        identifier: project.identifier ?? null,
        logo: project.logo ?? null,
      }
    : null;
}
function previewAssignee(source: {
  assignee?: {
    id: string;
    name: string;
    image: string | null;
    slug?: string;
  } | null;
  assigneeUser?: { id: string; name: string; image: string | null } | null;
  assigneeSokoBot?: {
    id: string;
    name: string | null;
    avatarImageUrl: string | null;
    avatarSeed: string | null;
    versionId: string | null;
  } | null;
}) {
  if (source.assignee)
    return {
      ...source.assignee,
      name: source.assignee.name.slice(0, 500),
      kind: "coworker" as const,
    };
  if (source.assigneeUser)
    return {
      ...source.assigneeUser,
      name: source.assigneeUser.name.slice(0, 500),
      kind: "user" as const,
    };
  const bot = source.assigneeSokoBot;
  return bot
    ? {
        id: bot.id,
        name: (bot.name ?? "Soko Bot").slice(0, 500),
        image: sokoBotFace(bot).avatarImageUrl,
        avatarSeed: bot.avatarSeed,
        kind: "sokoBot" as const,
      }
    : null;
}

interface ResolvedWorkspace {
  workspaceId: string;
  userId: string | null;
  organizationId: string | null;
}

interface ResultOutput {
  transformation?: SocialPostMediaRef["transformation"];
  name: string;
  contentType: string | null;
  sizeBytes: number | null;
  openHref: string;
  previewHref: string;
  downloadHref?: string | null;
}

function driveFileOutputs(
  organizationId: string | null,
  resources: Array<{
    id: string;
    displayName: string;
    mimeType: string | null;
    sizeBytes: number | null;
    sourceId?: string;
  }>,
  media: readonly SocialPostMediaRef[] = [],
): ResultOutput[] {
  const scope = organizationId
    ? `scope=org&organizationId=${encodeURIComponent(organizationId)}`
    : "scope=me";
  return resources.map((file) => {
    const href = `/api/drive/files/${encodeURIComponent(file.id)}/content?${scope}`;
    const transformation = media.find(
      (item) => item.pathname === file.sourceId,
    )?.transformation;
    return {
      ...(transformation ? { transformation } : {}),
      name: file.displayName.slice(0, 500),
      contentType: file.mimeType,
      sizeBytes: file.sizeBytes,
      openHref: `/drive/files/${encodeURIComponent(file.id)}?${scope}`,
      previewHref: href,
      downloadHref: `${href}&download=true`,
    };
  });
}

function projectKey(workspaceId: string, projectId: string) {
  return `${workspaceId}\0${projectId}`;
}

function entityKey(workspaceId: string, projectId: string, id: string) {
  return `${workspaceId}\0${projectId}\0${id}`;
}

interface SocialHydration {
  text: string;
  provider: string;
  status: string;
  revision: number;
  canApprove: boolean;
  canReject: boolean;
  scheduledAt: Date | null;
  publishedAt: Date | null;
  timezone: string | null;
  socialConnection: {
    externalHandle: string | null;
    displayName: string | null;
    avatarUrl: string | null;
  } | null;
  outputs: ResultOutput[];
}

interface StudioHydration {
  status: string;
  prompt: string;
  error: string | null;
  asset: {
    id: string;
    prompt: string;
    contentType: string;
    bytes: number;
  } | null;
}

export interface ChatResultHydrationScope {
  workspaces: Map<string, ResolvedWorkspace>;
  social: Map<string, SocialHydration>;
  studio: Map<string, StudioHydration>;
  /** The saved Preprod Job cards' parent Tasks the viewer may see now. */
  savedParents: Set<string>;
}

function emptyHydrationScope(): ChatResultHydrationScope {
  return {
    workspaces: new Map(),
    social: new Map(),
    studio: new Map(),
    savedParents: new Set(),
  };
}

/** Org membership is already proven by the workspace query's `members.some`. */
function canReadProject(workspace: ResolvedWorkspace, viewerUserId: string) {
  if (workspace.userId) return workspace.userId === viewerUserId;
  return workspace.organizationId !== null;
}

/**
 * One read per resource kind for a whole result page.
 *
 * An empty id list is not a query: Prisma renders it as `AND 1=0`.
 *
 * `liveScope` is the scope the page's Preprod Job cards read live on (the
 * request's own Preprod scope, or a turn's): without one they show saved, so
 * the parent Tasks they recorded are read (shared rows only), once for the
 * page.
 */
export async function preloadChatResultHydration(
  snapshots: ChatResultSnapshot[],
  viewerUserId: string,
  client: Prisma.TransactionClient = prisma,
  liveScope?: NetworkScope,
): Promise<ChatResultHydrationScope> {
  if (snapshots.length === 0) return emptyHydrationScope();

  const workspaceRows = await client.workspace.findMany({
    where: {
      id: {
        in: [...new Set(snapshots.map((snapshot) => snapshot.workspaceId))],
      },
      OR: [
        { userId: viewerUserId },
        { organization: { members: { some: { userId: viewerUserId } } } },
      ],
    },
    select: { id: true, userId: true, organizationId: true },
  });
  const workspaces = new Map<string, ResolvedWorkspace>(
    workspaceRows.map((row) => [
      row.id,
      {
        workspaceId: row.id,
        userId: row.userId,
        organizationId: row.organizationId,
      },
    ]),
  );
  const projectIdsByWorkspace = new Map<string, Set<string>>();
  for (const snapshot of snapshots) {
    const ref = snapshot.reference;
    if (ref.kind !== "social_post" && ref.kind !== "studio_job") continue;
    const workspace = workspaces.get(snapshot.workspaceId);
    if (!workspace || !canReadProject(workspace, viewerUserId)) {
      continue;
    }
    const ids = projectIdsByWorkspace.get(snapshot.workspaceId) ?? new Set();
    ids.add(ref.projectId);
    projectIdsByWorkspace.set(snapshot.workspaceId, ids);
  }
  const allowedProjects = new Set<string>();
  if (projectIdsByWorkspace.size > 0) {
    const projects = await client.project.findMany({
      where: {
        OR: [...projectIdsByWorkspace].map(([workspaceId, ids]) => ({
          workspaceId,
          id: { in: [...ids] },
        })),
      },
      select: { id: true, workspaceId: true },
    });
    for (const project of projects) {
      allowedProjects.add(projectKey(project.workspaceId, project.id));
    }
  }

  const socialRefs = new Map<
    string,
    { id: string; projectId: string; workspaceId: string }
  >();
  const studioRefs = new Map<
    string,
    { id: string; projectId: string; workspaceId: string }
  >();
  for (const snapshot of snapshots) {
    const ref = snapshot.reference;
    if (ref.kind !== "social_post" && ref.kind !== "studio_job") continue;
    if (!allowedProjects.has(projectKey(snapshot.workspaceId, ref.projectId))) {
      continue;
    }
    const key = entityKey(snapshot.workspaceId, ref.projectId, ref.id);
    const target = ref.kind === "social_post" ? socialRefs : studioRefs;
    target.set(key, {
      id: ref.id,
      projectId: ref.projectId,
      workspaceId: snapshot.workspaceId,
    });
  }

  const social = new Map<string, SocialHydration>();
  if (socialRefs.size > 0) {
    const posts = await client.socialPost.findMany({
      where: {
        OR: [...socialRefs.values()].map((ref) => ({
          id: ref.id,
          projectId: ref.projectId,
          workspaceId: ref.workspaceId,
        })),
      },
      select: {
        id: true,
        projectId: true,
        workspaceId: true,
        text: true,
        provider: true,
        status: true,
        revision: true,
        scheduledAt: true,
        publishedAt: true,
        timezone: true,
        media: true,
        threadParts: { select: { media: true }, orderBy: { position: "asc" } },
        project: { select: socialProviderProjectSelect },
        socialConnection: {
          select: {
            provider: true,
            externalHandle: true,
            displayName: true,
            avatarUrl: true,
          },
        },
      },
    });
    const pathnamesByPost = new Map<string, string[]>();
    const mediaByPost = new Map<string, SocialPostMediaRef[]>();
    const pathnamesByWorkspace = new Map<string, Set<string>>();
    for (const post of posts) {
      const media = [
        ...parseSocialPostMedia(post.media, post.id),
        ...(post.threadParts ?? []).flatMap((part) =>
          parseSocialPostMedia(part.media, post.id),
        ),
      ];
      mediaByPost.set(
        entityKey(post.workspaceId, post.projectId, post.id),
        media,
      );
      const pathnames = media.map((item) => item.pathname);
      pathnamesByPost.set(
        entityKey(post.workspaceId, post.projectId, post.id),
        pathnames,
      );
      if (pathnames.length === 0) continue;
      const paths = pathnamesByWorkspace.get(post.workspaceId) ?? new Set();
      for (const pathname of pathnames) paths.add(pathname);
      pathnamesByWorkspace.set(post.workspaceId, paths);
    }
    const fileRows =
      pathnamesByWorkspace.size === 0
        ? []
        : await client.fileResource.findMany({
            where: {
              OR: [...pathnamesByWorkspace].map(([workspaceId, sourceIds]) => ({
                workspaceId,
                sourceKind: "DRIVE_UPLOAD" as const,
                sourceId: { in: [...sourceIds] },
              })),
            },
            select: { id: true, workspaceId: true, sourceId: true },
            orderBy: { id: "asc" },
          });
    const fileIdsByPost = new Map<string, string[]>();
    const fileIdsByWorkspace = new Map<string, string[]>();
    for (const post of posts) {
      const key = entityKey(post.workspaceId, post.projectId, post.id);
      const wanted = new Set(pathnamesByPost.get(key) ?? []);
      const ids: string[] = [];
      if (wanted.size > 0) {
        for (const file of fileRows) {
          if (
            file.workspaceId !== post.workspaceId ||
            !wanted.has(file.sourceId)
          ) {
            continue;
          }
          ids.push(file.id);
          if (ids.length === 12) break;
        }
      }
      fileIdsByPost.set(key, ids);
      if (ids.length === 0) continue;
      const list = fileIdsByWorkspace.get(post.workspaceId) ?? [];
      list.push(...ids);
      fileIdsByWorkspace.set(post.workspaceId, list);
    }
    const liveByWorkspace = new Map<
      string,
      Map<
        string,
        {
          id: string;
          displayName: string;
          mimeType: string | null;
          sizeBytes: number | null;
          sourceId?: string;
        }
      >
    >();
    for (const [workspaceId, ids] of fileIdsByWorkspace) {
      const workspace = workspaces.get(workspaceId);
      if (!workspace) continue;
      const resources = await loadLiveResources({
        workspaceId,
        actor: {
          userId: viewerUserId,
          organizationId: workspace.organizationId,
          kind: "interactive",
        },
        resourceIds: [...new Set(ids)],
      });
      liveByWorkspace.set(
        workspaceId,
        new Map(resources.map((resource) => [resource.id, resource])),
      );
    }
    for (const post of posts) {
      const key = entityKey(post.workspaceId, post.projectId, post.id);
      const workspace = workspaces.get(post.workspaceId);
      if (!workspace) continue;
      const live = liveByWorkspace.get(post.workspaceId);
      const resources = (fileIdsByPost.get(key) ?? []).flatMap((id) => {
        const resource = live?.get(id);
        return resource ? [resource] : [];
      });
      const media = mediaByPost.get(key) ?? [];
      social.set(key, {
        text: post.text,
        provider: post.provider,
        status: post.status,
        revision: post.revision,
        canApprove:
          post.status === "NEEDS_APPROVAL" && isSocialPostProviderEnabled(post),
        canReject: post.status === "NEEDS_APPROVAL",
        scheduledAt: post.scheduledAt,
        publishedAt: post.publishedAt,
        timezone: post.timezone,
        socialConnection: post.socialConnection,
        outputs: driveFileOutputs(workspace.organizationId, resources, media),
      });
    }
  }

  const studio = new Map<string, StudioHydration>();
  if (studioRefs.size > 0) {
    const jobs = await client.projectImageJob.findMany({
      where: {
        OR: [...studioRefs.values()].map((ref) => ({
          id: ref.id,
          projectId: ref.projectId,
        })),
      },
      select: {
        id: true,
        projectId: true,
        status: true,
        prompt: true,
        error: true,
        asset: {
          select: { id: true, prompt: true, contentType: true, bytes: true },
        },
      },
    });
    const jobsById = new Map(
      jobs.map((job) => [`${job.projectId}\0${job.id}`, job]),
    );
    for (const [key, ref] of studioRefs) {
      const job = jobsById.get(`${ref.projectId}\0${ref.id}`);
      if (!job) continue;
      studio.set(key, {
        status: job.status,
        prompt: job.prompt,
        error: job.error,
        asset: job.asset,
      });
    }
  }

  const savedParentIds = liveScope
    ? []
    : [
        ...new Set(
          snapshots.flatMap((snapshot) =>
            snapshot.network === "preprod" &&
            typeof snapshot.parentTaskId === "string" &&
            workspaces.has(snapshot.workspaceId)
              ? [snapshot.parentTaskId]
              : [],
          ),
        ),
      ];
  return {
    workspaces,
    social,
    studio,
    savedParents:
      savedParentIds.length > 0
        ? new Set(
            (
              await client.task.findMany({
                // Visible to the viewer now, in a Workspace the viewer
                // can read now (where the Task is, not where it was).
                where: {
                  id: { in: savedParentIds },
                  ...buildHumanParentTaskVisibilityWhere(viewerUserId),
                  workspace: {
                    OR: [
                      { userId: viewerUserId },
                      {
                        organization: {
                          members: { some: { userId: viewerUserId } },
                        },
                      },
                    ],
                  },
                },
                select: { id: true },
              })
            ).map((task) => task.id),
          )
        : new Set(),
  };
}

/** Membership is checked afresh; a stored workspace id is never an access grant. */
async function readWorkspace(
  actor: ChatResultActor,
  client: Prisma.TransactionClient,
) {
  const workspace = await client.workspace.findFirst({
    where: sokoBotWorkspaceAccessWhere(actor.userId, actor.workspaceId),
    select: { id: true, userId: true, organizationId: true },
  });
  if (!workspace) throw notFound("Result unavailable");
  return {
    workspaceId: workspace.id,
    userId: workspace.userId,
    organizationId: workspace.organizationId,
  };
}

type JobJsonRow<T> = Omit<T, "createdAt" | "updatedAt"> & {
  createdAt: string;
  updatedAt: string;
};

type JobJsonEvent = JobJsonRow<JobEvent> & {
  input: JobJsonRow<JobInput> | null;
  blobs: JobJsonRow<Omit<JobBlob, "size"> & { size: string | null }>[];
  links: JobJsonRow<Link>[];
};

type SplitBotJobRow = Job & {
  agentName: string;
  agentIcon: string | null;
  events: JobJsonEvent[];
  purchase: JobJsonRow<JobPurchase> | null;
  charge: JobJsonRow<Omit<Transaction, "amount"> & { amount: string }> | null;
};

/** PostgreSQL embeds Prisma's timestamp-without-time-zone fields as UTC text. */
function jobJsonDates<T extends { createdAt: string; updatedAt: string }>(
  row: T,
) {
  const { createdAt, updatedAt, ...fields } = row;
  return {
    ...fields,
    createdAt: new Date(`${createdAt}Z`),
    updatedAt: new Date(`${updatedAt}Z`),
  };
}

/** Split detail reads only the relations used by the Job card and status tool. */
export async function readSplitBotJob(
  scope: NetworkScope,
  db: NetworkDb | Prisma.TransactionClient,
  jobId: string,
  workspaceId: string,
  visibility: PrismaRaw.Sql = PrismaRaw.empty,
) {
  const [row] = await db.$queryRaw<SplitBotJobRow[]>`
    SELECT j.*, a.name AS "agentName", a.icon AS "agentIcon", to_jsonb(p) AS purchase,
           CASE WHEN tx.id IS NOT NULL
                THEN to_jsonb(tx) || jsonb_build_object('amount', tx.amount::text)
           END AS charge,
           COALESCE((
             SELECT jsonb_agg(
               to_jsonb(e) || jsonb_build_object(
                 'input', to_jsonb(i),
                 'blobs', ARRAY(
                   SELECT to_jsonb(b) || jsonb_build_object('size', b.size::text)
                   FROM ${scope.networkTable("blob")} b WHERE b."eventId" = e.id
                 ),
                 'links', ARRAY(
                   SELECT to_jsonb(l)
                   FROM ${scope.networkTable("link")} l WHERE l."eventId" = e.id
                 )
               ) ORDER BY e."createdAt" DESC
             )
             FROM ${scope.networkTable("jobEvent")} e
             LEFT JOIN ${scope.networkTable("jobInput")} i ON i."eventId" = e.id
             WHERE e."jobId" = j.id
           ), '[]'::jsonb) AS events
    FROM ${scope.networkTable("Job")} j
    JOIN ${scope.networkTable("Agent")} a ON a.id = j."agentId"
    LEFT JOIN ${scope.networkTable("jobPurchase")} p ON p."jobId" = j.id
    LEFT JOIN ${scope.networkTable("Transaction")} tx ON tx.id = j."transactionId"
    WHERE j.id = ${jobId} AND j."workspaceId" = ${workspaceId}::uuid
    ${visibility}
  `;
  if (!row) return null;
  const { agentName, agentIcon, purchase, charge, events, ...job } = row;
  return {
    ...job,
    agent: { name: agentName, icon: agentIcon },
    purchase: purchase && jobJsonDates(purchase),
    transaction: charge && {
      ...jobJsonDates(charge),
      amount: BigInt(charge.amount),
    },
    events: events.map(({ input, blobs, links, ...event }) => ({
      ...jobJsonDates(event),
      input: input && jobJsonDates(input),
      blobs: blobs.map((blob) => ({
        ...jobJsonDates(blob),
        size: blob.size === null ? null : BigInt(blob.size),
      })),
      links: links.map(jobJsonDates),
    })),
  };
}

/** What a schedule card shows: the schedule and its bot's face. */
interface BotScheduleCard {
  id: string;
  name: string;
  enabled: boolean;
  prompt: string;
  nextRunAt: Date;
  timezone: string;
  runOnce: boolean;
  cronExpression: string;
  sokoBot: {
    id: string;
    name: string | null;
    avatarImageUrl: string | null;
    avatarSeed: string | null;
    versionId: string | null;
  };
}

/**
 * Split layout: the schedule from the scope's table joined to its bot on the
 * shared side, on the caller's client (a shared transaction when it has one),
 * with the visibility of the relation read today's layout sends.
 */
async function readBotScheduleOnSplit(
  scope: NetworkScope,
  client: Prisma.TransactionClient,
  key: {
    id: string;
    workspaceId: string;
    userId: string;
    organizationId: string | null;
  },
): Promise<BotScheduleCard | null> {
  const [row] = await client.$queryRaw<
    (Omit<BotScheduleCard, "sokoBot"> & {
      botId: string;
      botName: string | null;
      botAvatarImageUrl: string | null;
      botAvatarSeed: string | null;
      botVersionId: string | null;
    })[]
  >`
    SELECT s."id", s."name", s."enabled", s."prompt", s."nextRunAt",
           s."timezone", s."runOnce", s."cronExpression",
           b."id" AS "botId", b."name" AS "botName",
           b."avatarImageUrl" AS "botAvatarImageUrl",
           b."avatarSeed" AS "botAvatarSeed", b."versionId" AS "botVersionId"
    FROM ${scope.networkTable("soko_bot_schedule")} s
    JOIN ${sharedTable("soko_bot")} b ON b."id" = s."sokoBotId"
    WHERE s."id" = ${key.id}
      AND s."workspaceId" = ${key.workspaceId}
      AND (
        s."requestedByUserId" = ${key.userId}
        OR b."userId" = ${key.userId}
        OR (${key.organizationId}::text IS NOT NULL
          AND b."userId" IS NULL AND b."deletedAt" IS NULL)
      )
    LIMIT 1
  `;
  if (!row) return null;
  const {
    botId,
    botName,
    botAvatarImageUrl,
    botAvatarSeed,
    botVersionId,
    ...schedule
  } = row;
  return {
    ...schedule,
    sokoBot: {
      id: botId,
      name: botName,
      avatarImageUrl: botAvatarImageUrl,
      avatarSeed: botAvatarSeed,
      versionId: botVersionId,
    },
  };
}

export async function resolveChatResultReference(
  input: {
    networkScope: NetworkScope;
    reference: ChatResultReference;
    actor: ChatResultActor;
    previewId?: string;
    capturedAt?: Date;
    scope?: ChatResultHydrationScope;
  },
  client: Prisma.TransactionClient = prisma,
): Promise<Omit<ChatResultSnapshot, "data"> & { data: ChatResultAvailable }> {
  const { reference: ref, actor, scope } = input;
  const workspace = scope
    ? scope.workspaces.get(actor.workspaceId)
    : await readWorkspace(actor, client);
  if (!workspace) throw notFound("Result unavailable");
  const base = {
    id: input.previewId ?? randomUUID(),
    state: "available" as const,
    capturedAt: (input.capturedAt ?? new Date()).toISOString(),
    kind: ref.kind,
  };
  const organizationId = workspace.organizationId;
  const fileActor: FileActor = {
    userId: actor.userId,
    organizationId,
    kind: actor.kind ?? "interactive",
  };
  async function files(
    ids: string[],
    media: readonly SocialPostMediaRef[] = [],
  ) {
    const resources = await loadLiveResources({
      workspaceId: actor.workspaceId,
      actor: fileActor,
      resourceIds: ids.slice(0, 12),
    });
    return driveFileOutputs(organizationId, resources, media);
  }
  let data: ChatResultAvailable;
  /** A Job card's parent Task when captured, for its saved snapshot. */
  let jobParentTaskId: string | null = null;
  switch (ref.kind) {
    case "cmo_report": {
      // Any member of the Workspace reads Cuso's shared room.
      const message = await client.chatRoomMessage.findFirst({
        where: {
          id: ref.id,
          deletedAt: null,
          clientMessageId: { startsWith: CMO_REPORT_MESSAGE_PREFIX },
          room: { sharedSokoBot: { workspaceId: actor.workspaceId } },
        },
        select: {
          metadata: true,
          room: { select: { sharedSokoBot: { select: { projectId: true } } } },
        },
      });
      const report = readCmoReport(message?.metadata);
      const projectId = message?.room.sharedSokoBot?.projectId;
      if (!report || !projectId) throw notFound("Result unavailable");
      data = chatResultAvailableSchema.parse({
        ...base,
        ...cmoReportCard(report, projectId),
      });
      break;
    }
    case "project_selection": {
      const validProjectIds = ref.projectIds.filter((projectId) =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          projectId,
        ),
      );
      const projects =
        validProjectIds.length === 0
          ? []
          : await client.project.findMany({
              where: {
                workspaceId: actor.workspaceId,
                id: { in: validProjectIds },
              },
              select: { id: true, name: true, identifier: true, logo: true },
              orderBy: { name: "asc" },
              take: 12,
            });
      data = chatResultAvailableSchema.parse({
        ...base,
        title: "Choose a project",
        status: null,
        sourceHref: "/projects",
        projectOptions: projects.map((project) => previewProject(project)),
      });
      break;
    }
    case "task": {
      const task = await requireTaskReadForWorkspace(
        workspace,
        ref.id,
        client,
        actor.userId,
        {
          assignee: {
            select: { id: true, name: true, image: true, slug: true },
          },
          assigneeUser: { select: { id: true, name: true, image: true } },
          assigneeSokoBot: {
            select: {
              id: true,
              name: true,
              avatarImageUrl: true,
              avatarSeed: true,
              versionId: true,
            },
          },
          project: {
            select: { id: true, name: true, identifier: true, logo: true },
          },
          participants: {
            take: 6,
            orderBy: { createdAt: "asc" },
            include: {
              user: { select: { id: true, name: true, image: true } },
            },
          },
          _count: { select: { events: { where: { comment: { not: null } } } } },
          schedule: true,
          events: {
            where: { status: "INPUT_REQUIRED" },
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { comment: true },
          },
        },
      );
      data = chatResultAvailableSchema.parse({
        ...base,
        title: task.name.slice(0, 500),
        task: {
          id: task.id,
          name: task.name.slice(0, 500),
          identifier: formatTaskIdentifier(
            task.project?.identifier,
            task.number,
          ),
          status: task.status,
          priority: task.priority ?? "NONE",
          visibility: task.visibility ?? "PUBLIC",
          createdAt: task.createdAt ?? null,
          runAt: task.runAt ?? null,
          project: previewProject(task.project),
          assignee: previewAssignee(task),
          participants: (task.participants ?? []).map(({ user }) => ({
            ...user,
            kind: "user",
          })),
          commentsCount: task._count?.events ?? 0,
          tags: mapTaskTags(task),
        },
        status: task.status,
        summary: task.description
          ? removeSeoTaskRequest(task.description).slice(0, 4000) || null
          : null,
        sourceHref: `/tasks/${encodeURIComponent(task.id)}`,
        assignee:
          task.assignee?.name ??
          task.assigneeUser?.name ??
          task.assigneeSokoBot?.name ??
          null,
        project: task.project?.name ?? null,
        question:
          task.status === "INPUT_REQUIRED"
            ? (task.events[0]?.comment?.slice(0, 4000) ?? null)
            : null,
        scheduledAt: task.schedule?.nextRunAt ?? null,
        timezone: task.schedule?.timezone ?? null,
        recurrence: task.schedule?.expr ?? null,
      });
      break;
    }
    case "task_schedule": {
      const schedule = await client.taskSchedule.findFirst({
        where: {
          id: ref.id,
          workspaceId: actor.workspaceId,
          ...taskScheduleVisibilityWhere({
            kind: "user",
            userId: actor.userId,
          }),
        },
        include: {
          project: {
            select: { id: true, name: true, identifier: true, logo: true },
          },
          assignee: {
            select: { id: true, name: true, image: true, slug: true },
          },
          assigneeUser: { select: { id: true, name: true, image: true } },
          assigneeSokoBot: {
            select: {
              id: true,
              name: true,
              avatarImageUrl: true,
              avatarSeed: true,
              versionId: true,
            },
          },
        },
      });
      if (!schedule) throw notFound("Result unavailable");
      data = chatResultAvailableSchema.parse({
        ...base,
        title: schedule.name.slice(0, 500),
        actor: previewAssignee(schedule),
        projectInfo: previewProject(schedule.project),
        status: schedule.state,
        summary:
          seoMonitorDescriptionForUser(schedule.description)?.slice(0, 4000) ??
          null,
        sourceHref: `/schedules/${encodeURIComponent(schedule.id)}`,
        scheduledAt: schedule.nextRunAt,
        timezone: schedule.timezone,
        recurrence: schedule.expr,
        project: schedule.project?.name ?? null,
        assignee:
          schedule.assignee?.name ??
          schedule.assigneeUser?.name ??
          schedule.assigneeSokoBot?.name ??
          null,
      });
      break;
    }
    case "bot_schedule": {
      const schedule: BotScheduleCard | null = !networkUsesSharedSchema()
        ? await readBotScheduleOnSplit(input.networkScope, client, {
            id: ref.id,
            workspaceId: actor.workspaceId,
            userId: actor.userId,
            organizationId,
          })
        : await client.sokoBotSchedule.findFirst({
            where: {
              id: ref.id,
              workspaceId: actor.workspaceId,
              // The schedule tools reach the member's personal bot and the
              // Organization's shared bots whoever asked (`memberSokoBot`), so an
              // update to such a schedule needs its card too.
              OR: [
                { requestedByUserId: actor.userId },
                { sokoBot: { userId: actor.userId } },
                ...(organizationId
                  ? [{ sokoBot: { userId: null, deletedAt: null } }]
                  : []),
              ],
            },
            include: {
              sokoBot: {
                select: {
                  id: true,
                  name: true,
                  avatarImageUrl: true,
                  avatarSeed: true,
                  versionId: true,
                },
              },
            },
          });
      if (!schedule) throw notFound("Result unavailable");
      data = chatResultAvailableSchema.parse({
        ...base,
        title: schedule.name.slice(0, 500),
        actor: schedule.sokoBot
          ? previewAssignee({ assigneeSokoBot: schedule.sokoBot })
          : null,
        status: schedule.enabled ? "ACTIVE" : "PAUSED",
        summary: schedule.prompt.slice(0, 4000),
        // The bot's page scrolls to this schedule and highlights it.
        sourceHref: `/personal-assistant?schedule=${encodeURIComponent(schedule.id)}`,
        scheduledAt: schedule.nextRunAt,
        timezone: schedule.timezone,
        recurrence: schedule.runOnce ? null : schedule.cronExpression,
      });
      break;
    }
    case "social_post": {
      const cached = scope?.social.get(
        entityKey(actor.workspaceId, ref.projectId, ref.id),
      );
      const post = cached
        ? cached
        : await (async () => {
            if (scope) throw notFound("Result unavailable");
            await requireProjectAccess(
              { ...actor, projectId: ref.projectId },
              client,
            );
            const loaded = await getSocialPost(
              {
                projectId: ref.projectId,
                postId: ref.id,
                workspaceId: actor.workspaceId,
              },
              client,
            );
            const media = [
              ...loaded.media,
              ...(loaded.threadParts ?? []).flatMap((part) => part.media),
            ];
            const pathnames = media.map((item) => item.pathname);
            return {
              text: loaded.text,
              provider: loaded.provider,
              status: loaded.status,
              revision: loaded.revision,
              canApprove: loaded.canApprove,
              canReject: loaded.canReject,
              scheduledAt: loaded.scheduledAt,
              publishedAt: loaded.publishedAt,
              timezone: loaded.timezone,
              socialConnection: loaded.socialConnection,
              outputs: await files(
                pathnames.length === 0
                  ? []
                  : (
                      await client.fileResource.findMany({
                        where: {
                          workspaceId: actor.workspaceId,
                          sourceKind: "DRIVE_UPLOAD",
                          sourceId: { in: pathnames },
                        },
                        select: { id: true },
                        orderBy: { id: "asc" },
                        take: 12,
                      })
                    ).map((file) => file.id),
                media,
              ),
            };
          })();
      data = chatResultAvailableSchema.parse({
        ...base,
        title: post.text.slice(0, 160),
        social: {
          provider: post.provider,
          account: post.socialConnection
            ? {
                handle: post.socialConnection.externalHandle ?? null,
                displayName: post.socialConnection.displayName ?? null,
                avatarUrl: post.socialConnection.avatarUrl ?? null,
              }
            : null,
          timestamp: post.publishedAt ?? post.scheduledAt ?? null,
          projectId: ref.projectId,
          postId: ref.id,
          revision: post.revision,
          canApprove: post.canApprove,
          canReject: post.canReject,
        },
        status: post.status,
        summary: post.text.slice(0, 4000),
        sourceHref: `/social?projectId=${encodeURIComponent(ref.projectId)}&postId=${encodeURIComponent(ref.id)}`,
        destination: [
          post.provider,
          post.socialConnection?.externalHandle ??
            post.socialConnection?.displayName,
        ]
          .filter(Boolean)
          .join(" · "),
        scheduledAt: post.scheduledAt,
        timezone: post.timezone,
        outputs: post.outputs,
      });
      break;
    }
    case "studio_job": {
      const projectScope = {
        userId: actor.userId,
        workspaceId: actor.workspaceId,
        projectId: ref.projectId,
      };
      // Reading a preview never reconciles a provider or starts a generation.
      const cached = scope?.studio.get(
        entityKey(actor.workspaceId, ref.projectId, ref.id),
      );
      const job = cached
        ? cached
        : await (async () => {
            if (scope) throw notFound("Result unavailable");
            const loaded = await getJob({ ...projectScope, jobId: ref.id });
            if (!loaded) throw notFound("Result unavailable");
            const asset = loaded.assetId
              ? await getAsset({ ...projectScope, assetId: loaded.assetId })
              : null;
            return {
              status: loaded.status,
              prompt: loaded.prompt,
              error: loaded.error,
              asset,
            };
          })();
      const href = `/studio?projectId=${encodeURIComponent(ref.projectId)}${job.asset ? `&v=${encodeURIComponent(job.asset.id)}` : ""}`;
      data = chatResultAvailableSchema.parse({
        ...base,
        title: job.prompt.slice(0, 160),
        status: job.status,
        summary: (job.error ?? job.prompt).slice(0, 4000),
        sourceHref: href,
        outputs: job.asset
          ? [
              {
                name: job.asset.prompt.slice(0, 160),
                contentType: job.asset.contentType,
                sizeBytes: job.asset.bytes,
                openHref: href,
                previewHref: `/api/projects/${encodeURIComponent(ref.projectId)}/image-studio/assets/${encodeURIComponent(job.asset.id)}/content`,
              },
            ]
          : [],
      });
      break;
    }
    case "job": {
      const { networkScope } = input;
      const legacyTx = client === prisma ? undefined : client;
      await requireJobRead(
        workspace,
        ref.id,
        networkScope,
        actor.userId,
        legacyTx,
      );
      const db = legacyTx ?? networkScope.networkDb;
      const row = networkUsesSharedSchema()
        ? await db.job.findFirst({
            where: { id: ref.id, workspaceId: actor.workspaceId },
            include: jobInclude,
          })
        : await readSplitBotJob(networkScope, db, ref.id, actor.workspaceId);
      if (!row) throw notFound("Result unavailable");
      jobParentTaskId = row.taskId ?? null;
      const job = mapJobWithStatus(row);
      const digest = digestJob(job);
      const href = `/agents/${encodeURIComponent(job.agentId)}/jobs/${encodeURIComponent(job.id)}`;
      const outputs = job.events
        .flatMap((event) => event.blobs)
        .filter((blob) => blob.status === "READY" && blob.fileUrl)
        .slice(0, 12);
      const finished = digest.result ?? digest.error;
      data = chatResultAvailableSchema.parse({
        ...base,
        title: (job.name ?? job.agent.name).slice(0, 500),
        status: job.status,
        summary: finished ? plainExcerpt(finished, 600) : null,
        details: finished ? [] : digest.input,
        assignee: job.agent.name,
        agent: { name: job.agent.name, icon: job.agent.icon ?? null },
        sourceHref: href,
        outputs: outputs.map((blob) => {
          const content = `/api/jobs/${encodeURIComponent(job.id)}/files/${encodeURIComponent(blob.id)}/content`;
          return {
            name: (blob.name ?? "Output").slice(0, 500),
            contentType: blob.mimeType,
            sizeBytes: blob.size == null ? null : Number(blob.size),
            openHref: content,
            previewHref: content,
            downloadHref: `${content}?download=true`,
          };
        }),
      });
      break;
    }
    case "file": {
      const outputs = await files([ref.id]);
      if (!outputs[0]) throw notFound("Result unavailable");
      data = chatResultAvailableSchema.parse({
        ...base,
        title: outputs[0].name,
        status: null,
        sourceHref: outputs[0].openHref,
        outputs,
      });
      break;
    }
    case "decision": {
      const decision = await client.sokoBotPendingDecision.findFirst({
        where: {
          id: ref.id,
          requestedByUserId: actor.userId,
          workspaceId: actor.workspaceId,
        },
      });
      if (!decision) throw notFound("Result unavailable");
      const status =
        decision.status === "PENDING" && decision.expiresAt <= new Date()
          ? "EXPIRED"
          : decision.status;
      data = chatResultAvailableSchema.parse({
        ...base,
        title: decision.reason.slice(0, 500),
        status,
        summary: decision.reason.slice(0, 4000),
        sourceHref: "/personal-assistant",
        decision: { ...decision, status },
      });
      break;
    }
  }
  const snapshot = {
    workspaceId: actor.workspaceId,
    // Only a Job card lives on a Network; every other kind is a shared row.
    // Its parent Task decides who may see it saved later.
    ...(ref.kind === "job" && input.networkScope.network === "preprod"
      ? { network: "preprod" as const, parentTaskId: jobParentTaskId }
      : {}),
    reference: ref,
    data,
  };
  // The existing tool ledger stores at most 16 KB. Keep the card intact rather
  // than letting its JSON become the generic truncated-text result wrapper.
  for (const field of ["summary", "question"] as const) {
    if (
      Buffer.byteLength(JSON.stringify(snapshot), "utf8") > 14_000 &&
      data[field]
    )
      data[field] = data[field].slice(0, 1000);
  }
  while (
    Buffer.byteLength(JSON.stringify(snapshot), "utf8") > 14_000 &&
    data.outputs.length > 1
  )
    data.outputs.pop();
  const persisted = chatResultSnapshotSchema.safeParse(
    persistedToolResult(snapshot),
  );
  if (!persisted.success)
    throw unprocessableEntity(
      "Result is too large to preview; open its source",
    );
  return snapshot;
}

/**
 * A snapshot reads only the Network that recorded it; untagged is Mainnet.
 * `turnScope` reads every card of a turn on that turn's Network. Otherwise a
 * Preprod Job card reads live only on `preprodScope`, the request's own
 * Preprod scope (`requestPreprodScope`). Any other request reads no Preprod
 * table for a card (owner, 2026-11-29: "only the saved snapshot"): it gets the
 * saved snapshot, for a member of the card's Workspace (checked afresh) while
 * the parent Task the card recorded exists and the viewer may see it (no
 * parent at capture passes). A Job moved to another Workspace after capture
 * keeps showing saved to that Workspace's members.
 */
export async function hydrateChatResultSnapshots(
  snapshots: ChatResultSnapshot[],
  viewerUserId: string,
  scope?: ChatResultHydrationScope,
  turnScope?: NetworkScope,
  preprodScope?: NetworkScope,
): Promise<ChatResultPreview[]> {
  // Built when a card needs it: a page of Preprod cards needs none.
  let mainnet: NetworkScope | undefined;
  const mainnetScope = () => (mainnet ??= createNetworkScope("mainnet"));
  const resolved =
    scope ??
    (await preloadChatResultHydration(
      snapshots,
      viewerUserId,
      prisma,
      turnScope ?? preprodScope,
    ));
  return Promise.all(
    snapshots.map(async (snapshot): Promise<ChatResultPreview> => {
      if (!turnScope && snapshot.network === "preprod" && !preprodScope)
        // The documented card: a removed record is `ChatResultUnavailable`.
        return snapshot.data.state === "available" &&
          resolved.workspaces.has(snapshot.workspaceId) &&
          (snapshot.parentTaskId === null ||
            (snapshot.parentTaskId !== undefined &&
              resolved.savedParents.has(snapshot.parentTaskId)))
          ? snapshot.data
          : { id: snapshot.data.id, state: "unavailable" };
      const cardScope =
        turnScope ??
        (snapshot.network === "preprod" && preprodScope
          ? preprodScope
          : mainnetScope());
      if (snapshot.data.state === "unavailable") {
        try {
          const current = await resolveChatResultReference({
            networkScope: cardScope,
            reference: snapshot.reference,
            actor: { userId: viewerUserId, workspaceId: snapshot.workspaceId },
            previewId: snapshot.data.id,
            scope: resolved,
          });
          return current.data;
        } catch (error) {
          if (
            error instanceof HTTPException &&
            (error.status === 403 || error.status === 404)
          )
            return { id: snapshot.data.id, state: "unavailable" };
          throw error;
        }
      }
      try {
        const current = await resolveChatResultReference({
          networkScope: cardScope,
          reference: snapshot.reference,
          actor: { userId: viewerUserId, workspaceId: snapshot.workspaceId },
          previewId: snapshot.data.id,
          scope: resolved,
        });
        // Approval is live, so the card never offers Approve on a stale revision.
        if (snapshot.data.kind === "social_post") {
          return { ...current.data, capturedAt: snapshot.data.capturedAt };
        }
        const allowedOutputs = new Set(
          current.data.outputs.map((output) => output.openHref),
        );
        return {
          ...snapshot.data,
          outputs: snapshot.data.outputs.filter((output) =>
            allowedOutputs.has(output.openHref),
          ),
          decision: current.data.decision,
          // A hired Agent's Job keeps working after the turn; its card is live.
          ...(snapshot.data.kind === "job"
            ? {
                status: current.data.status,
                summary: current.data.summary,
                details: current.data.details,
                outputs: current.data.outputs,
              }
            : {}),
          // Cards recorded before follow-ups linked to their row open it too.
          ...(snapshot.data.kind === "bot_schedule"
            ? { sourceHref: current.data.sourceHref }
            : // Cards saved before the plan sentence held the raw seo_monitor line.
              snapshot.data.kind === "task_schedule"
              ? { summary: savedScheduleSummaryForUser(snapshot.data.summary) }
              : {}),
          // A report hydrates live state (revert, approval, and rich cmoReport fields for older snapshots).
          ...(snapshot.data.kind === "cmo_report"
            ? {
                title: current.data.title,
                status: current.data.status,
                summary: current.data.summary,
                details: current.data.details,
                ...(current.data.cmoReport
                  ? { cmoReport: current.data.cmoReport }
                  : {}),
              }
            : {}),
          // Auto tags, the project and the assignee usually land seconds
          // after the turn; the card keeps the name and status it reported.
          task:
            current.data.task && snapshot.data.task
              ? {
                  ...current.data.task,
                  name: snapshot.data.task.name,
                  status: snapshot.data.task.status,
                }
              : snapshot.data.task,
          // Choices are live: removed projects and old names are never selectable.
          projectOptions: current.data.projectOptions,
        };
      } catch (error) {
        if (
          error instanceof HTTPException &&
          (error.status === 403 || error.status === 404)
        )
          return { id: snapshot.data.id, state: "unavailable" };
        throw error;
      }
    }),
  );
}

export async function collectTurnResultSnapshots(
  turnId: string,
  client: Prisma.TransactionClient = prisma,
): Promise<ChatResultSnapshot[]> {
  const calls = await client.sokoBotToolCall.findMany({
    where: { turnId, capability: "preview_result", status: "COMPLETED" },
    // createdAt ties at millisecond precision; the UUIDv7 id keeps insertion order.
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: 24,
    select: { result: true },
  });
  return readPreparedResultSnapshots(calls.map((call) => call.result));
}
