import { z } from "@hono/zod-openapi";
import {
  FileMetadataState,
  FileResourceLifecycle,
  FileSourceKind,
  FileSourceScope,
  MemberRole,
  type Prisma,
  type SokoBotStatus,
} from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { CMO_SOKO_BOT_VERSION_IDS } from "@sokosumi/soko-bot";
import { CORE_API_ERROR_KINDS, type CoreApiErrorKind } from "@sokosumi/utils";
import { conflict } from "@/helpers/error";
import { postsAsPerson } from "@/helpers/linkedin-person";
import prisma from "@/lib/db/prisma";
import { requireProjectAccessForUser } from "@/lib/image-studio/access";
import type { PresetRoute } from "@/lib/soko-bot/classifier";
import type { SettledTurnStatus } from "@/services/soko-bot-turn-progress.service";

/**
 * CMO.xyz (Cuso) on Soko Bots. Each hire puts Cuso in a new Project of a new
 * or an existing organization (ADR 0065), as an ordinary Soko Bot, so every
 * existing seam — turns, schedules, chat, Social, Content Studio, Tasks —
 * works unchanged. The `cmo-*.service` modules add what CMO needs on
 * top: onboarding, the Brand Brain and strategy records, the subscription
 * gate, and the packets Cuso's rhythms read. This one finds a person's or a
 * bot's Cuso, who pays for him, and starts and reads his turns.
 */

/**
 * A CMO refusal; `kind` is the stable error kind CMO matches on, if any, and
 * `extensions` the data its response carries beside it.
 */
export class CmoError extends Error {
  constructor(
    message: string,
    readonly kind?: CoreApiErrorKind,
    readonly extensions?: Record<string, unknown>,
  ) {
    super(message);
  }
}
export class CmoNotFoundError extends CmoError {}
export class CmoConflictError extends CmoError {}
export class CmoForbiddenError extends CmoError {}

/**
 * Who pays for Cuso and whose plan opens execution: his Project's
 * organization, where every hire goes (ADR 0065).
 */
export async function cmoPayer(
  cuso: Pick<Cuso, "workspaceId">,
): Promise<{ organizationId: string; referenceId: string }> {
  const organizationId = await cmoOrganizationId(cuso);
  if (!organizationId)
    throw new CmoConflictError("Cuso's workspace has no organization");
  return { organizationId, referenceId: organizationId };
}

/** The organization of Cuso's workspace; null for a workspace without one. */
export async function cmoOrganizationId(
  cuso: Pick<Cuso, "workspaceId">,
): Promise<string | null> {
  const row = await prisma.workspace.findUnique({
    where: { id: cuso.workspaceId },
    select: { organizationId: true },
  });
  return row?.organizationId ?? null;
}

/** "https://www.acme.io/about" → "acme.io"; falls back to the raw input. */
export function cmoBusinessNameFromUrl(websiteUrl: string): string {
  try {
    return new URL(websiteUrl).hostname.replace(/^www\./, "");
  } catch {
    return websiteUrl.trim();
  }
}

/**
 * Cuso is found, not linked (ADR 0062): a shared Soko Bot of a Project on
 * CMO's version. Hiring Cuso makes at most one per Project.
 */
export const CUSO_BOT_WHERE = {
  versionId: { in: [...CMO_SOKO_BOT_VERSION_IDS] },
  userId: null,
  projectId: { not: null },
} satisfies Prisma.SokoBotWhereInput;

/** A Cuso nobody deleted or archived: the one people work with. */
// isCusoInFreeHiring in cmo-billing.service.ts mirrors this filter in raw SQL.
export const LIVE_CUSO_WHERE = {
  ...CUSO_BOT_WHERE,
  deletedAt: null,
  archivedAt: null,
} satisfies Prisma.SokoBotWhereInput;

/** True while the Project has a live Cuso: a CMO Project (ADR 0066). */
export async function isCmoProject(projectId: string): Promise<boolean> {
  const bot = await prisma.sokoBot.findFirst({
    where: { ...LIVE_CUSO_WHERE, projectId },
    select: { id: true },
  });
  return bot !== null;
}

/** Which of these Projects are CMO Projects, in one query for a list. */
export async function cmoProjectIds(
  projectIds: readonly string[],
): Promise<Set<string>> {
  if (projectIds.length === 0) return new Set();
  const bots = await prisma.sokoBot.findMany({
    where: { ...LIVE_CUSO_WHERE, projectId: { in: [...projectIds] } },
    select: { projectId: true },
  });
  return new Set(bots.flatMap(({ projectId }) => projectId ?? []));
}

function cmoProjectReadOnly() {
  return conflict("This Project is managed by CMO. Change it in CMO.", {
    kind: CORE_API_ERROR_KINDS.CMO_PROJECT_READ_ONLY,
  });
}

/**
 * Refuses a write to a CMO Project from anywhere but `/v1/cmo/**` (ADR
 * 0066). Core's own CMO services write through Prisma and never call it.
 * Only a Project in the caller's workspace counts: for any other the route
 * answers its own 404, so the refusal never tells a stranger it is CMO's.
 */
export async function requireNotCmoProject(
  projectId: string,
  workspaceId: string,
  client: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<void> {
  // Not a uuid, so no Project: the route itself answers 404 or 422.
  if (!z.uuid().safeParse(projectId).success) return;
  const cuso = await client.sokoBot.findFirst({
    where: { ...LIVE_CUSO_WHERE, projectId, project: { workspaceId } },
    select: { id: true },
  });
  if (cuso) {
    throw cmoProjectReadOnly();
  }
}

/** Refuses changes to organization Drive files confirmed on a CMO Project. */
export async function requireNotCmoDriveFile(
  workspaceId: string,
  sourceId: string | { startsWith: string },
): Promise<void> {
  const file = await prisma.fileResource.findFirst({
    where: {
      workspaceId,
      sourceId:
        typeof sourceId === "string"
          ? sourceId
          : { startsWith: sourceId.startsWith.replace(/[\\%_]/g, "\\$&") },
      sourceKind: FileSourceKind.DRIVE_UPLOAD,
      sourceScope: FileSourceScope.ORGANIZATION,
      lifecycle: { not: FileResourceLifecycle.TOMBSTONED },
      links: {
        some: {
          state: FileMetadataState.CONFIRMED,
          project: { workspaceId, sokoBots: { some: LIVE_CUSO_WHERE } },
        },
      },
    },
    select: { id: true },
  });
  if (file) {
    throw cmoProjectReadOnly();
  }
}

/**
 * Refuses a change to Cuso through the Soko Bot routes (ADR 0066), archived
 * or not: reactivating him from Sokosumi would bring a Project back under
 * CMO without CMO. Like `requireNotCmoProject`, only in the caller's
 * workspace; elsewhere the route answers its own 404.
 */
export async function requireNotCuso(
  sokoBotId: string,
  workspaceId: string,
  client: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<void> {
  const bot = await client.sokoBot.findFirst({
    where: { id: sokoBotId, workspaceId, ...CUSO_BOT_WHERE },
    select: { id: true },
  });
  if (bot) throw cusoReadOnly();
}

/**
 * Refuses an admin's delete or new look for a live Cuso (ADR 0066). Operator
 * actions stay open, and an archived Cuso is no longer CMO's.
 */
export async function requireNotLiveCuso(
  sokoBotId: string,
  client: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<void> {
  const bot = await client.sokoBot.findFirst({
    where: { id: sokoBotId, ...LIVE_CUSO_WHERE },
    select: { id: true },
  });
  if (bot) throw cusoReadOnly();
}

function cusoReadOnly() {
  return conflict("Cuso is managed by CMO. Change him in CMO.", {
    kind: CORE_API_ERROR_KINDS.CMO_PROJECT_READ_ONLY,
  });
}

/** What a Cuso read selects, for `cusoView`. */
const CUSO_SELECT = {
  id: true,
  createdAt: true,
  status: true,
  sharedRoomId: true,
  ingestTimezone: true,
  versionId: true,
  workspaceId: true,
  project: {
    select: {
      id: true,
      workspaceId: true,
      websiteUrl: true,
      cmoPendingAdBudget: true,
      cmoProductionPausedAt: true,
      cmoPostsByHandSince: true,
      workspace: { select: { organizationId: true } },
      name: true,
      logo: true,
      designMdUrl: true,
      sitePlatform: true,
      presenterFileId: true,
      presenterConsentAt: true,
      cmoVideoSettings: true,
      brandBrain: {
        select: { body: true, updatedAt: true, confirmedAt: true },
      },
    },
  },
} as const satisfies Prisma.SokoBotSelect;

type CusoRow = Prisma.SokoBotGetPayload<{ select: typeof CUSO_SELECT }>;

/**
 * Cuso with what he reads off his Project, which keeps no copy: the
 * workspace (the business's organization, which pays), the website, the
 * business name (the website's host), and the Project's Brand Brain under
 * the names CMO's screens read. `createdAt` is when he was hired.
 */
export interface Cuso {
  sokoBotId: string;
  projectId: string;
  createdAt: Date;
  workspaceId: string;
  websiteUrl: string;
  businessName: string;
  brandBrain: Prisma.JsonValue | null;
  brandBrainUpdatedAt: Date | null;
  brandBrainConfirmedAt: Date | null;
  /** An ad budget the owner set while he was busy, still to plan. */
  pendingAdBudget?: CmoPendingAdBudget | null;
  /** When the owner paused the month in chat; null or absent while it is made. */
  productionPausedAt?: Date | null;
  /** When the owner chose to post by hand; null or absent while Cuso posts. */
  postsByHandSince?: Date | null;
}

/** An ad budget set while Cuso was busy: he plans it when his turn ends. */
export interface CmoPendingAdBudget {
  monthly: number;
  currency: string;
  userId: string;
}

function pendingAdBudgetOf(
  value: Prisma.JsonValue | null,
): CmoPendingAdBudget | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { monthly, currency, userId } = value as Record<string, unknown>;
  return typeof monthly === "number" &&
    typeof currency === "string" &&
    typeof userId === "string"
    ? { monthly, currency, userId }
    : null;
}

/** Null for a bot without a Project, which `CUSO_BOT_WHERE` never returns. */
function cusoView({ id, createdAt, project }: CusoRow): Cuso | null {
  if (!project) return null;
  const websiteUrl = project.websiteUrl ?? "";
  return {
    sokoBotId: id,
    projectId: project.id,
    createdAt,
    workspaceId: project.workspaceId,
    websiteUrl,
    businessName: cmoBusinessNameFromUrl(websiteUrl),
    brandBrain: project.brandBrain?.body ?? null,
    brandBrainUpdatedAt: project.brandBrain?.updatedAt ?? null,
    brandBrainConfirmedAt: project.brandBrain?.confirmedAt ?? null,
    pendingAdBudget: pendingAdBudgetOf(project.cmoPendingAdBudget),
    productionPausedAt: project.cmoProductionPausedAt,
    postsByHandSince: project.cmoPostsByHandSince,
  };
}

/** One Cuso a person can work with, as the Cuso picker shows him. */
export interface CusoListItem {
  sokoBotId: string;
  projectId: string;
  businessName: string;
  websiteUrl: string;
  projectLogo: string | null;
  organizationId: string;
  organizationName: string;
  /** No plan of his is approved yet: he is still being hired. */
  hiring: boolean;
  createdAt: Date;
}

/**
 * Every live Cuso in the person's organizations, newest first (ADR 0065):
 * CMO picks among them.
 */
export async function listCusosForUser(
  userId: string,
): Promise<CusoListItem[]> {
  const bots = await prisma.sokoBot.findMany({
    where: {
      ...LIVE_CUSO_WHERE,
      project: {
        workspace: { organization: { members: { some: { userId } } } },
      },
    },
    select: {
      id: true,
      createdAt: true,
      project: {
        select: {
          id: true,
          websiteUrl: true,
          logo: true,
          workspace: {
            select: { organization: { select: { id: true, name: true } } },
          },
          marketingStrategies: {
            where: { approvedAt: { not: null } },
            select: { id: true },
            take: 1,
          },
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });
  return bots.flatMap(({ id, createdAt, project }) => {
    const organization = project?.workspace.organization;
    if (!project || !organization) return [];
    const websiteUrl = project.websiteUrl ?? "";
    return [
      {
        sokoBotId: id,
        projectId: project.id,
        businessName: cmoBusinessNameFromUrl(websiteUrl),
        websiteUrl,
        projectLogo: project.logo,
        organizationId: organization.id,
        organizationName: organization.name,
        hiring: project.marketingStrategies.length === 0,
        createdAt,
      },
    ];
  });
}

/**
 * The Cuso of the Project a member named, as CMO's Project-scoped routes
 * act on him: 404 (as the Project routes answer) unless the Project exists
 * and the caller is still a member of its organization; null when the
 * Project has no live Cuso.
 */
export async function findCusoForProject(
  where: { userId: string; projectId: string },
  db: Prisma.TransactionClient = prisma,
): Promise<Cuso | null> {
  const found = await findCusoProjectForMember(where, db);
  return found?.cuso ?? null;
}

export async function findCusoProjectForMember(
  where: { userId: string; projectId: string },
  db: Prisma.TransactionClient = prisma,
) {
  const bot = await db.sokoBot.findFirst({
    where: {
      ...LIVE_CUSO_WHERE,
      projectId: where.projectId,
      project: {
        workspace: {
          userId: null,
          organization: { members: { some: { userId: where.userId } } },
        },
      },
    },
    select: CUSO_SELECT,
  });
  if (bot?.project) {
    const cuso = cusoView(bot);
    if (cuso) return { cuso, bot, project: bot.project };
  }
  // An accessible Project without a Cuso still gets the caller's no-Cuso
  // response. A missing Project or a non-member gets Project not found.
  await requireProjectAccessForUser(where, db);
  return null;
}

interface CusoOverviewLookupRow {
  botId: string;
  botCreatedAt: Date;
  botStatus: SokoBotStatus;
  sharedRoomId: string | null;
  ingestTimezone: string;
  versionId: string | null;
  botWorkspaceId: string;
  projectId: string;
  projectWorkspaceId: string;
  websiteUrl: string | null;
  cmoPendingAdBudget: Prisma.JsonValue | null;
  cmoProductionPausedAt: Date | null;
  cmoPostsByHandSince: Date | null;
  projectName: string;
  projectLogo: string | null;
  designMdUrl: string | null;
  sitePlatform: string | null;
  presenterFileId: string | null;
  presenterConsentAt: Date | null;
  cmoVideoSettings: Prisma.JsonValue | null;
  cmoChannelReviews: Prisma.JsonValue | null;
  testCopyOfProjectId: string | null;
  organizationId: string;
  organizationSlug: string;
  memberRole: string;
  brandBrainBody: Prisma.JsonValue | null;
  brandBrainUpdatedAt: Date | null;
  brandBrainConfirmedAt: Date | null;
}

/**
 * Single-query member-scoped lookup for `GET /v1/cmo/projects/{projectId}`:
 * reads Cuso, Project, Workspace, Organization slug, caller membership role,
 * and Brand Brain in one round trip.
 */
export async function findCusoOverviewForMember(
  where: { userId: string; projectId: string },
  db: Prisma.TransactionClient = prisma,
) {
  const versionIds = [...LIVE_CUSO_WHERE.versionId.in];
  const rows = await db.$queryRaw<CusoOverviewLookupRow[]>`
    SELECT
      b."id" AS "botId",
      b."createdAt" AS "botCreatedAt",
      b."status"::text AS "botStatus",
      b."sharedRoomId",
      b."ingestTimezone",
      b."versionId",
      b."workspaceId" AS "botWorkspaceId",
      p."id" AS "projectId",
      p."workspaceId" AS "projectWorkspaceId",
      p."websiteUrl",
      p."cmoPendingAdBudget",
      p."cmoProductionPausedAt",
      p."cmoPostsByHandSince",
      p."name" AS "projectName",
      p."logo" AS "projectLogo",
      p."designMdUrl",
      p."sitePlatform",
      p."presenterFileId",
      p."presenterConsentAt",
      p."cmoVideoSettings",
      p."cmoChannelReviews",
      p."testCopyOfProjectId",
      w."organizationId",
      o."slug" AS "organizationSlug",
      m."role" AS "memberRole",
      bb."body" AS "brandBrainBody",
      bb."updatedAt" AS "brandBrainUpdatedAt",
      bb."confirmedAt" AS "brandBrainConfirmedAt"
    FROM ${sharedTable("soko_bot")} AS b
    INNER JOIN ${sharedTable("project")} AS p ON p."id" = b."projectId"
    INNER JOIN ${sharedTable("workspace")} AS w ON w."id" = p."workspaceId"
    INNER JOIN ${sharedTable("organization")} AS o ON o."id" = w."organizationId"
    INNER JOIN ${sharedTable("member")} AS m
      ON m."organizationId" = o."id" AND m."userId" = ${where.userId}
    LEFT JOIN ${sharedTable("brand_brain")} AS bb ON bb."projectId" = p."id"
    WHERE b."versionId" = ANY(${versionIds}::text[])
      AND b."userId" IS NULL
      AND b."projectId" = ${where.projectId}::uuid
      AND b."deletedAt" IS NULL
      AND b."archivedAt" IS NULL
      AND w."userId" IS NULL
    LIMIT 1
  `;
  const row = rows[0];
  if (row) {
    const project = {
      id: row.projectId,
      workspaceId: row.projectWorkspaceId,
      websiteUrl: row.websiteUrl,
      cmoPendingAdBudget: row.cmoPendingAdBudget,
      cmoProductionPausedAt: row.cmoProductionPausedAt,
      cmoPostsByHandSince: row.cmoPostsByHandSince,
      workspace: { organizationId: row.organizationId },
      name: row.projectName,
      logo: row.projectLogo,
      designMdUrl: row.designMdUrl,
      sitePlatform: row.sitePlatform,
      presenterFileId: row.presenterFileId,
      presenterConsentAt: row.presenterConsentAt,
      cmoVideoSettings: row.cmoVideoSettings,
      cmoChannelReviews: row.cmoChannelReviews,
      testCopyOfProjectId: row.testCopyOfProjectId,
      brandBrain:
        row.brandBrainBody !== null ||
        row.brandBrainUpdatedAt !== null ||
        row.brandBrainConfirmedAt !== null
          ? {
              body: row.brandBrainBody,
              updatedAt: row.brandBrainUpdatedAt,
              confirmedAt: row.brandBrainConfirmedAt,
            }
          : null,
    };
    const bot = {
      id: row.botId,
      createdAt: row.botCreatedAt,
      status: row.botStatus,
      sharedRoomId: row.sharedRoomId,
      ingestTimezone: row.ingestTimezone,
      versionId: row.versionId,
      workspaceId: row.botWorkspaceId,
      project,
    };
    const websiteUrl = project.websiteUrl ?? "";
    const cuso: Cuso = {
      sokoBotId: bot.id,
      projectId: project.id,
      createdAt: bot.createdAt,
      workspaceId: project.workspaceId,
      websiteUrl,
      businessName: cmoBusinessNameFromUrl(websiteUrl),
      brandBrain: project.brandBrain?.body ?? null,
      brandBrainUpdatedAt: project.brandBrain?.updatedAt ?? null,
      brandBrainConfirmedAt: project.brandBrain?.confirmedAt ?? null,
      pendingAdBudget: pendingAdBudgetOf(project.cmoPendingAdBudget),
      productionPausedAt: project.cmoProductionPausedAt,
      postsByHandSince: project.cmoPostsByHandSince,
    };
    return {
      cuso,
      bot,
      project,
      organizationSlug: row.organizationSlug,
      memberRole: row.memberRole,
    };
  }
  await requireProjectAccessForUser(where, db);
  return null;
}

/** This bot as Cuso, or null for any bot that is not one. */
export async function findCusoForBot(
  sokoBotId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<Cuso | null> {
  const bot = await db.sokoBot.findFirst({
    where: { id: sokoBotId, ...CUSO_BOT_WHERE },
    select: CUSO_SELECT,
  });
  return bot ? cusoView(bot) : null;
}

/** The live, unarchived Cuso of `projectId`, or null when none exists. */
export async function findLiveCusoByProjectId(
  projectId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<Cuso | null> {
  const bot = await db.sokoBot.findFirst({
    where: { ...LIVE_CUSO_WHERE, projectId },
    select: CUSO_SELECT,
  });
  return bot ? cusoView(bot) : null;
}

/** Every live, unpaused Cuso whose Project has an approved Marketing strategy. */
export async function listCusosWithApprovedStrategy(): Promise<Cuso[]> {
  const bots = await prisma.sokoBot.findMany({
    where: {
      ...LIVE_CUSO_WHERE,
      adminPausedAt: null,
      project: {
        marketingStrategies: { some: { approvedAt: { not: null } } },
      },
    },
    select: CUSO_SELECT,
    orderBy: { createdAt: "asc" },
  });
  return bots.flatMap((bot) => cusoView(bot) ?? []);
}

/** Paid and approved: Cuso makes the whole month now (cmo-production.service). */
export async function startCmoProduction(
  sokoBotId: string,
  options?: {
    onlyIfPending?: boolean;
    onlyForEntryIds?: readonly string[];
    harnessChain?: {
      startedAtMs: number;
      lambdaBudgetMs?: number;
    };
  },
): Promise<void> {
  const { kickCmoProduction } = await import(
    "@/services/cmo-production.service"
  );
  if (options) {
    await kickCmoProduction(sokoBotId, options);
  } else {
    await kickCmoProduction(sokoBotId);
  }
}

/** A Project's Cuso, if it has one, makes its newly approved month. */
export async function startCmoProductionForProject(
  projectId: string,
  options?: {
    harnessChain?: {
      startedAtMs: number;
      lambdaBudgetMs?: number;
    };
  },
): Promise<void> {
  const cuso = await prisma.sokoBot.findFirst({
    where: { ...LIVE_CUSO_WHERE, projectId },
    select: { id: true },
  });
  if (!cuso) return;
  if (options) {
    await startCmoProduction(cuso.id, options);
  } else {
    await startCmoProduction(cuso.id);
  }
}

/**
 * The social networks the business already has an account on: connected to
 * this Cuso's Project or to another Cuso's for the same website in the same
 * organization. NMKR's Facebook Page, connected to its first Cuso, read as
 * "New: Open an account" to the Cuso hired again for nmkr.io.
 */
export async function cmoSiteAccountNetworks(
  cuso: Pick<Cuso, "projectId" | "workspaceId" | "businessName">,
): Promise<string[]> {
  const workspace = await prisma.workspace.findUnique({
    where: { id: cuso.workspaceId },
    select: { organizationId: true },
  });
  const projects = workspace?.organizationId
    ? await prisma.project.findMany({
        where: {
          workspace: { organizationId: workspace.organizationId },
          websiteUrl: { not: null },
        },
        select: { id: true, websiteUrl: true },
      })
    : [];
  const sameSite = projects
    .filter(
      (project) =>
        cmoBusinessNameFromUrl(project.websiteUrl ?? "") === cuso.businessName,
    )
    .map((project) => project.id);
  const connections = await prisma.projectSocialConnection.findMany({
    where: {
      projectId: { in: [...new Set([cuso.projectId, ...sameSite])] },
      status: "active",
    },
    select: { provider: true },
  });
  return [
    ...new Set(
      connections.map((connection) => connection.provider.toLowerCase()),
    ),
  ].sort();
}

/** What the founder reads when a step cannot start for lack of credits. */
export const CMO_OUT_OF_CREDITS = "You're out of credits";

/** What the founder reads when Cuso is paused for want of a CMO plan. */
export const CMO_PAUSED = "Cuso is paused until a CMO plan is paid";

/** A turn of Cuso's that `userId`, a member of his organization, started. */
export async function startCmoTurn(
  cuso: Pick<Cuso, "workspaceId" | "sokoBotId">,
  userId: string,
  input: {
    clientTurnId: string;
    message: string;
    route: PresetRoute;
    /** False for scheduled/automated runs (SEO report, competitor watch, sync finish). */
    personStarted?: boolean;
  },
): Promise<{ turnId: string }> {
  // The founder pressed the button and sees the refusal there, so the
  // control plane's out-of-credits chat notice would only repeat it.
  const { requireSokoBotTurnFunding, SokoBotBillingAccessError } = await import(
    "@/services/soko-bot-billing.service"
  );
  try {
    await requireSokoBotTurnFunding(userId, cuso.sokoBotId);
  } catch (error) {
    if (error instanceof SokoBotBillingAccessError) {
      throw new CmoConflictError(
        error.reason === "cmo_paused" ? CMO_PAUSED : CMO_OUT_OF_CREDITS,
      );
    }
    throw error;
  }
  const { sokoBotControlPlane } = await import(
    "@/services/soko-bot-control-plane.service"
  );
  const started = await sokoBotControlPlane.startTurn({
    network: "mainnet",
    userId,
    workspaceId: cuso.workspaceId,
    // Cuso, never the member's personal assistant in the same workspace.
    sokoBotId: cuso.sokoBotId,
    clientTurnId: input.clientTurnId,
    message: input.message,
    // A member pressed the button, but no chat message carries the turn:
    // EVENT delivers the answer to Cuso's shared room.
    source: "EVENT",
    presetRoute: input.route,
    personStarted: input.personStarted ?? true,
  });
  return { turnId: started.turnId };
}

export const ONBOARDING_TURN_PREFIX = "cmo:onboarding:";

/** How long a run usually takes; the CMO app's slow copy uses the same. */
const CMO_USUAL_MS = { research: 7 * 60_000, strategy: 6 * 60_000 } as const;

/**
 * A run past twice its usual time may be restarted by the founder's Try
 * again, even while it still makes progress.
 */
export function cmoRunIsSlow(
  kind: keyof typeof CMO_USUAL_MS,
  startedAt: Date,
  now: Date,
): boolean {
  return now.getTime() - startedAt.getTime() > 2 * CMO_USUAL_MS[kind];
}

/** Where Cuso's first look at the business stands, for the learning card. */
export type CmoLearningState = SettledTurnStatus;

/**
 * The member Cuso's own runs act as (his rhythms, the month's production, the
 * brand capture): who hired him while they are still a member of the
 * business, else its longest-standing owner or admin, so a hirer who left
 * never stalls the business's month (ADR 0061). Null only for an organization
 * with neither.
 */
export async function cmoRunnerUserId(
  cuso: Pick<Cuso, "workspaceId" | "sokoBotId">,
): Promise<string | null> {
  const [{ organizationId }, bot] = await Promise.all([
    cmoPayer(cuso),
    prisma.sokoBot.findUnique({
      where: { id: cuso.sokoBotId },
      select: { createdByUserId: true },
    }),
  ]);
  const hirer = bot?.createdByUserId ?? null;
  const members = await prisma.member.findMany({
    where: {
      organizationId,
      OR: [
        ...(hirer ? [{ userId: hirer }] : []),
        { role: { in: [MemberRole.OWNER, MemberRole.ADMIN] } },
      ],
    },
    select: { userId: true },
    orderBy: { createdAt: "asc" },
  });
  return (
    members.find((member) => member.userId === hirer)?.userId ??
    members[0]?.userId ??
    null
  );
}

/** Who a CMO call names: a member and the Project of the Cuso they act on. */
export interface CusoTarget {
  userId: string;
  projectId: string;
}

/**
 * A write's target: the Cuso a CMO call names (`findCusoForProject`), or the
 * bot itself.
 */
export async function requireCuso(
  where: CusoTarget | { sokoBotId: string },
  db: Prisma.TransactionClient = prisma,
): Promise<Cuso> {
  const cuso =
    "sokoBotId" in where
      ? await findCusoForBot(where.sokoBotId, db)
      : await findCusoForProject(where, db);
  if (!cuso) throw new CmoNotFoundError("Cuso is not hired yet");
  return cuso;
}

/**
 * Memory revision source written by `resetForInPlaceRestart` so post-restart
 * onboarding, strategy, and hire-time queries ignore pre-restart turns without
 * colliding with a regular memory-only `admin_reset`.
 */
export const CMO_ADMIN_RESTART_MEMORY_SOURCE = "cmo_admin_restart";

/**
 * When an admin last restarted this Cuso in place, or `null` if never.
 * Queries that read onboarding, strategy, or hire turns filter to
 * `createdAt >= lastCmoAdminRestartAt` so pre-restart runs never mask a fresh
 * restart.
 */
export async function lastCmoAdminRestartAt(
  sokoBotId: string,
  db: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<Date | null> {
  if (typeof db.sokoBotMemoryRevision?.findFirst !== "function") return null;
  const row = await db.sokoBotMemoryRevision.findFirst({
    where: { sokoBotId, source: CMO_ADMIN_RESTART_MEMORY_SOURCE },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  return row?.createdAt ?? null;
}

/**
 * The oldest turn Cuso's chat shows work from: `days` back, or his last
 * restart in place when that is later, so a restarted chat opens empty.
 */
export async function cmoChatWorkSince(
  sokoBotId: string,
  days: number,
): Promise<Date> {
  const window = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const restartedAt = await lastCmoAdminRestartAt(sokoBotId);
  return restartedAt && restartedAt > window ? restartedAt : window;
}

/**
 * The business's social accounts, from Project Social: one per network, the
 * newest active one, else the newest. Replacing an account (a LinkedIn Page
 * for the profile) leaves the old row disconnected.
 */
export async function listCmoChannels(projectId: string) {
  const rows = await prisma.projectSocialConnection.findMany({
    where: { projectId },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      provider: true,
      externalAccountId: true,
      externalHandle: true,
      displayName: true,
      status: true,
    },
  });
  const current = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const kept = current.get(row.provider);
    if (!kept || row.status === "active" || kept.status !== "active") {
      current.set(row.provider, row);
    }
  }
  // Project Social stores "active"; CMO reads statuses upper case.
  return [...current.values()].map(({ externalAccountId, ...row }) => ({
    ...row,
    status: row.status.toUpperCase(),
    personalProfile: postsAsPerson(row.provider, externalAccountId),
  }));
}
