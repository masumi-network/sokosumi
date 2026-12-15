import { randomUUID } from "node:crypto";
import { FileSourceKind, FileSourceScope } from "@sokosumi/database";
import { CMO_SOKO_BOT_VERSION_ID } from "@sokosumi/soko-bot";
import { z } from "zod";
import { LINKEDIN_ORGANIZATION_URN_PREFIX } from "@/helpers/linkedin-person";
import { jsonInput } from "@/helpers/prisma-json";
import { getCredits } from "@/lib/credits/balance";
import {
  createNetworkScope,
  type NetworkDb,
  sharedTxAsNetworkDb,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { driveDel } from "@/lib/drive-blob";
import { forgetEvalWorkspaces } from "@/lib/evals/eval-guard";
import { seedEvalMcpServer } from "@/lib/evals/eval-mcp-server";
import { EVAL_CONNECTED_ACCOUNT_PREFIX } from "@/lib/evals/eval-social-account";
import { EVAL_STUB_REQUEST_PREFIX } from "@/lib/evals/media-stub";
import { tombstoneDriveUploadResources } from "@/services/file-catalog.service";
import { freeCreditAdminService } from "@/services/free-credit-admin.service";
import { sokoBotControlPlane } from "@/services/soko-bot-control-plane.service";
import { getDefaultSokoBotVersionId } from "@/services/soko-bot-version.service";
import { closeA2aWorld } from "./eval-a2a";
import { EVAL_SLACK_CONVERSATIONS } from "./eval-integration-world";

/**
 * Eval lanes: one eval organization per lane, each a small, fixed world the
 * Soko Bot scenarios expect — an owner with two teammates (Hannah does
 * research, Alex writes), two Projects with an X and a LinkedIn account, a
 * newsletter, a team room — plus a Cuso Project the CMO cases point at a
 * brand. Repeat N of a run uses lane N, so repeats run side by side.
 *
 * Nobody signs in to a lane. Its bots are paused for unprompted work, so the
 * crons never wake them; eval turns start with `lab:`, which keeps them out
 * of the daily allowance like behaviour-lab turns.
 */

export const EVAL_LANE_COUNT = 3;
/** Topped up before each run; a full daily run spends a fraction of this. */
const LANE_CREDITS = 2_000;
const EMAIL_DOMAIN = "sokosumi.com";

const worldSchema = z.object({
  hannahUserId: z.string(),
  alexUserId: z.string(),
  marketingProjectId: z.string(),
  outreachProjectId: z.string(),
  roomId: z.string(),
});
export type EvalWorld = z.infer<typeof worldSchema>;

export interface EvalLaneRecord {
  lane: number;
  userId: string;
  organizationId: string;
  workspaceId: string;
  sokoBotId: string;
  cusoBotId: string;
  cusoProjectId: string;
  world: EvalWorld;
}

function laneEmail(lane: number, who: string) {
  return `evals+lane${lane}${who === "owner" ? "" : `-${who}`}@${EMAIL_DOMAIN}`;
}

async function ensureUser(lane: number, who: string, name: string) {
  const email = laneEmail(lane, who);
  const existing = await prisma.user.findFirst({
    where: { email },
    select: { id: true },
  });
  if (existing) return existing.id;
  const now = new Date();
  const [firstName, lastName] = name.split(" ");
  const user = await prisma.user.create({
    data: {
      name,
      firstName,
      lastName: lastName ?? null,
      email,
      emailVerified: true,
      termsAccepted: true,
      notificationsOptIn: false,
      createdAt: now,
      updatedAt: now,
    },
    select: { id: true },
  });
  return user.id;
}

const SEED_MESSAGES = [
  {
    who: "hannah",
    content:
      "Morning! I pulled pricing pages for three of the EU agent marketplaces yesterday, two more to go.",
  },
  {
    who: "alex",
    content:
      "Nice. Once the research is in I can turn it into the one-page brief for the launch.",
  },
  {
    who: "owner",
    content:
      "Great. Launch copy is still open, let's settle the headline by Thursday.",
  },
] as const;

/**
 * External account id for a lane's seeded social connection. The seeded
 * outreach LinkedIn account represents a company Page, so it carries the
 * organization URN prefix (`isLinkedInPage` / `!postsAsPerson`).
 */
export function evalLaneExternalAccountId(
  lane: number,
  provider: "x" | "linkedin",
): string {
  const key = `eval-${lane}-${provider}`;
  return provider === "linkedin"
    ? `${LINKEDIN_ORGANIZATION_URN_PREFIX}${key}`
    : key;
}

/**
 * Upgrades pre-seeded eval lane LinkedIn Page rows that were created with a
 * bare `eval-<lane>-linkedin` id before organization URNs were used.
 */
export async function syncEvalLaneLinkedInPage(
  lane: Pick<EvalLaneRecord, "lane" | "world">,
): Promise<void> {
  const legacyId = `eval-${lane.lane}-linkedin`;
  const pageId = evalLaneExternalAccountId(lane.lane, "linkedin");
  await prisma.projectSocialConnection.updateMany({
    where: {
      projectId: lane.world.outreachProjectId,
      provider: "linkedin",
      externalAccountId: legacyId,
    },
    data: { externalAccountId: pageId },
  });
}

async function createWorld(input: {
  lane: number;
  ownerId: string;
  hannahId: string;
  alexId: string;
  organizationId: string;
  workspaceId: string;
  sokoBotId: string;
}): Promise<EvalWorld> {
  const [marketing, outreach] = await Promise.all(
    ["Sokosumi Marketing", "utxo AG Outreach"].map((name) =>
      prisma.project.create({
        data: { workspaceId: input.workspaceId, name },
        select: { id: true },
      }),
    ),
  );
  const now = new Date();
  await prisma.projectSocialConnection.createMany({
    data: (
      [
        {
          projectId: marketing.id,
          provider: "x",
          handle: "sokosumi",
          name: "Sokosumi",
        },
        {
          projectId: outreach.id,
          provider: "linkedin",
          handle: "utxo-ag",
          name: "utxo AG",
        },
      ] as const
    ).map((account) => ({
      projectId: account.projectId,
      provider: account.provider,
      externalAccountId: evalLaneExternalAccountId(
        input.lane,
        account.provider,
      ),
      externalHandle: account.handle,
      displayName: account.name,
      composioConnectedAccountId: `${EVAL_CONNECTED_ACCOUNT_PREFIX}${input.lane}:${account.provider}`,
      status: "active",
      activeExternalAccountKey: `eval-${input.lane}-${account.provider}`,
      connectorUserId: input.ownerId,
      connectedAt: now,
    })),
  });
  await prisma.newsletter.create({
    data: {
      projectId: marketing.id,
      workspaceId: input.workspaceId,
      name: "Sokosumi Updates",
      senderName: "Sokosumi",
      replyTo: laneEmail(input.lane, "owner"),
      publicSlug: `sokosumi-evals-${input.lane}-${randomUUID().slice(0, 8)}`,
    },
  });
  const room = await prisma.chatRoom.create({
    data: {
      organizationId: input.organizationId,
      name: "Launch team",
      slug: "launch-team",
      createdByUserId: input.ownerId,
      userMembers: {
        create: [input.ownerId, input.hannahId, input.alexId].map((userId) => ({
          userId,
        })),
      },
      sokoBotMembers: { create: { sokoBotId: input.sokoBotId } },
    },
    select: { id: true },
  });
  const senders = {
    owner: input.ownerId,
    hannah: input.hannahId,
    alex: input.alexId,
  };
  for (const [index, message] of SEED_MESSAGES.entries()) {
    await prisma.chatRoomMessage.create({
      data: {
        roomId: room.id,
        senderUserId: senders[message.who],
        content: message.content,
        createdAt: new Date(
          now.getTime() - (SEED_MESSAGES.length - index) * 60_000,
        ),
      },
    });
  }
  return {
    hannahUserId: input.hannahId,
    alexUserId: input.alexId,
    marketingProjectId: marketing.id,
    outreachProjectId: outreach.id,
    roomId: room.id,
  };
}

async function createLane(lane: number): Promise<EvalLaneRecord> {
  const ownerId = await ensureUser(lane, "owner", "Robin Keller");
  const hannahId = await ensureUser(lane, "hannah", "Hannah Weber");
  const alexId = await ensureUser(lane, "alex", "Alex Kim");
  const slug = `sokosumi-evals-${lane}`;
  const now = new Date();
  const organization =
    (await prisma.organization.findUnique({
      where: { slug },
      select: { id: true, workspace: { select: { id: true } } },
    })) ??
    (await prisma.organization.create({
      data: {
        name: `Sokosumi Evals ${lane}`,
        slug,
        members: {
          create: [
            { userId: ownerId, role: "owner", seatAssignedAt: now },
            { userId: hannahId, role: "member", seatAssignedAt: now },
            { userId: alexId, role: "member", seatAssignedAt: now },
          ],
        },
        workspace: { create: {} },
      },
      select: { id: true, workspace: { select: { id: true } } },
    }));
  const workspaceId = organization.workspace?.id;
  if (!workspaceId) throw new Error(`Eval lane ${lane} has no workspace`);
  await prisma.user.updateMany({
    where: { id: { in: [ownerId, hannahId, alexId] } },
    data: { preferredOrganizationId: organization.id },
  });
  // Counted as an eval workspace before its bots exist: nothing they do may
  // reach a global Coworker, not even while the lane is being set up.
  await prisma.evalLane.upsert({
    where: { lane },
    create: {
      lane,
      userId: ownerId,
      organizationId: organization.id,
      workspaceId,
      sokoBotId: randomUUID(),
      world: {},
    },
    update: {
      userId: ownerId,
      organizationId: organization.id,
      workspaceId,
    },
  });
  forgetEvalWorkspaces();

  const bot = await sokoBotControlPlane.create({
    userId: ownerId,
    workspaceId,
    name: "Soko",
  });
  await prisma.sokoBot.update({
    where: { id: bot.id },
    data: { proactivePaused: true, ingestTimezone: "Europe/Berlin" },
  });
  const world = await createWorld({
    lane,
    ownerId,
    hannahId,
    alexId,
    organizationId: organization.id,
    workspaceId,
    sokoBotId: bot.id,
  });

  const cusoProject = await prisma.project.create({
    data: { workspaceId, name: "Eval brand", websiteUrl: "https://cal.com" },
    select: { id: true },
  });
  const { createSharedSokoBot } = await import(
    "@/services/soko-bot-shared-create.service"
  );
  const cuso = await createSharedSokoBot({
    callerUserId: ownerId,
    workspaceId,
    projectId: cusoProject.id,
    name: "Cuso",
    versionId: CMO_SOKO_BOT_VERSION_ID,
    timezone: "Europe/Berlin",
  });
  await prisma.sokoBot.update({
    where: { id: cuso.id },
    data: { proactivePaused: true },
  });

  const row = await prisma.evalLane.update({
    where: { lane },
    data: {
      sokoBotId: bot.id,
      cusoBotId: cuso.id,
      cusoProjectId: cusoProject.id,
      world: jsonInput(world),
    },
  });
  return toRecord(row);
}

function toRecord(row: {
  lane: number;
  userId: string;
  organizationId: string;
  workspaceId: string;
  sokoBotId: string;
  cusoBotId: string | null;
  cusoProjectId: string | null;
  world: unknown;
}): EvalLaneRecord {
  const world = worldSchema.safeParse(row.world);
  if (!world.success || !row.cusoBotId || !row.cusoProjectId)
    throw new Error(`Eval lane ${row.lane} is incomplete`);
  return {
    lane: row.lane,
    userId: row.userId,
    organizationId: row.organizationId,
    workspaceId: row.workspaceId,
    sokoBotId: row.sokoBotId,
    cusoBotId: row.cusoBotId,
    cusoProjectId: row.cusoProjectId,
    world: world.data,
  };
}

/**
 * The lanes a run needs, made on first use. A lane whose setup stopped
 * halfway is made again from what exists: users and the organization are
 * found by their fixed emails and slug.
 */
export async function ensureEvalLanes(
  count: number,
): Promise<EvalLaneRecord[]> {
  const lanes: EvalLaneRecord[] = [];
  for (let lane = 1; lane <= count; lane += 1) {
    const row = await prisma.evalLane.findUnique({ where: { lane } });
    const bot = row
      ? await prisma.sokoBot.findFirst({
          where: { id: row.sokoBotId, archivedAt: null, deletedAt: null },
          select: { id: true },
        })
      : null;
    if (row && bot && row.cusoBotId) {
      const record = toRecord(row);
      await syncEvalLaneLinkedInPage(record);
      lanes.push(record);
    } else {
      lanes.push(await createLane(lane));
    }
  }
  return lanes;
}

export async function getEvalLane(lane: number): Promise<EvalLaneRecord> {
  return toRecord(await prisma.evalLane.findUniqueOrThrow({ where: { lane } }));
}

/**
 * Before a run: the lane's bots on the versions under test, out of any turn
 * a stopped run left, with credits for the day.
 */
export async function prepareEvalLane(
  lane: EvalLaneRecord,
  versions: { sokoBot: string; cuso: string },
): Promise<void> {
  await prisma.sokoBot.update({
    where: { id: lane.sokoBotId },
    data: { versionId: versions.sokoBot, proactivePaused: true },
  });
  await prisma.sokoBot.update({
    where: { id: lane.cusoBotId },
    data: {
      versionId: versions.cuso,
      // Research, plans and production are turns Core starts for Cuso, which
      // a pause refuses. He is paused again when the run ends.
      proactivePaused: false,
      // The owner's daily brake would stop a CMO case partway.
      proactiveDailyLimit: 1_000,
    },
  });
  await prisma.sokoBotTurn.updateMany({
    where: {
      sokoBotId: { in: [lane.sokoBotId, lane.cusoBotId] },
      status: { in: ["QUEUED", "STARTING", "RUNNING", "CANCEL_REQUESTED"] },
    },
    data: {
      status: "FAILED",
      errorKind: "eval_run_stopped",
      completedAt: new Date(),
    },
  });
  const balance = await getCredits(
    createNetworkScope("mainnet"),
    null,
    lane.organizationId,
  );
  if (balance < LANE_CREDITS / 2) {
    await freeCreditAdminService.grantFreeCredits({
      target: { targetType: "organization", targetId: lane.organizationId },
      credits: Math.ceil(LANE_CREDITS - balance),
      ttlDays: 30,
      referenceNote: `Eval lane ${lane.lane}`,
    });
  }
}

/** The Soko Bot and Cuso of the first `count` lanes. */
export async function evalLaneBotIds(count: number): Promise<string[]> {
  const lanes = await prisma.evalLane.findMany({
    where: { lane: { lte: count } },
    select: { sokoBotId: true, cusoBotId: true },
  });
  return lanes.flatMap((lane) =>
    lane.cusoBotId ? [lane.sokoBotId, lane.cusoBotId] : [lane.sokoBotId],
  );
}

/** Between runs nothing wakes a lane's bots: crons skip paused bots. */
export async function pauseEvalLanes(count: number): Promise<void> {
  await prisma.sokoBot.updateMany({
    where: { id: { in: await evalLaneBotIds(count) } },
    data: { proactivePaused: true },
  });
}

/** The versions eval bots run unless a run names others. */
export async function defaultEvalVersions() {
  return {
    sokoBot: await getDefaultSokoBotVersionId(),
    cuso: CMO_SOKO_BOT_VERSION_ID,
  };
}

/**
 * Back to the seeded world before the Soko Bot cases: what earlier eval turns
 * made (Tasks, schedules, posts in the room, Drive files, drafts, contacts)
 * goes, and memory starts empty. The seeded Projects, people and room stay.
 */
function evalXAccountId(sokoBotId: string): string {
  return `${EVAL_CONNECTED_ACCOUNT_PREFIX}x-dms:${sokoBotId}`;
}

/**
 * A stand-in X connection holding only the DMs a case gives, as contact
 * capture keeps them: the ingest, stand-up and search_inbox read them, and
 * nothing ever calls X for it.
 */
export async function seedEvalXDms(
  lane: EvalLaneRecord,
  dms: readonly {
    from: string;
    text: string;
    minutesAgo: number;
    conversation: string;
    fromOwner?: boolean;
  }[],
): Promise<void> {
  const now = Date.now();
  const cursor = {
    xDms: dms.map((dm, index) => ({
      id: `eval-dm-${index + 1}`,
      conversationId: dm.conversation,
      from: dm.fromOwner ? "Robin Keller (@robinkeller)" : dm.from,
      createdAt: new Date(now - dm.minutesAgo * 60_000).toISOString(),
      text: dm.text,
      fromOwner: dm.fromOwner ?? false,
    })),
  };
  const composioAccountId = evalXAccountId(lane.sokoBotId);
  await prisma.sokoBotIntegration.upsert({
    where: { composioAccountId },
    create: {
      sokoBotId: lane.sokoBotId,
      provider: "twitter",
      name: "X",
      composioAccountId,
      status: "ACTIVE",
      connectedAt: new Date(now),
      cursor,
    },
    update: { status: "ACTIVE", cursor },
  });
}

function evalSlackAccountId(sokoBotId: string): string {
  return `${EVAL_CONNECTED_ACCOUNT_PREFIX}slack:${sokoBotId}`;
}

/**
 * A stand-in Slack connection holding the messages a case gives, as contact
 * capture keeps them. Its tools answer from the eval world's Slack
 * (eval-integration-world), so marking it read changes nothing anywhere.
 */
export async function seedEvalSlack(
  lane: EvalLaneRecord,
  messages: readonly {
    from: string;
    text: string;
    minutesAgo: number;
    conversation: keyof typeof EVAL_SLACK_CONVERSATIONS;
    fromOwner?: boolean;
  }[],
): Promise<void> {
  const now = Date.now();
  const cursor = {
    slackMessages: messages.map((message, index) => {
      const conversation = EVAL_SLACK_CONVERSATIONS[message.conversation];
      const at = now - message.minutesAgo * 60_000;
      return {
        id: `${conversation.id}:${(at / 1000).toFixed(6)}`,
        conversationId: conversation.id,
        from: message.fromOwner ? "Robin Keller" : message.from,
        createdAt: new Date(at + index).toISOString(),
        text: message.text,
        fromOwner: message.fromOwner ?? false,
        subject: conversation.subject,
      };
    }),
  };
  const composioAccountId = evalSlackAccountId(lane.sokoBotId);
  await prisma.sokoBotIntegration.upsert({
    where: { composioAccountId },
    create: {
      sokoBotId: lane.sokoBotId,
      provider: "slack",
      name: "Slack",
      composioAccountId,
      status: "ACTIVE",
      connectedAt: new Date(now),
      cursor,
    },
    update: { status: "ACTIVE", cursor },
  });
}

/** Image job states that still count toward a project's concurrent-job limit. */
const UNFINISHED_IMAGE_JOBS = [
  "PENDING",
  "SUBMITTING",
  "QUEUED",
  "RUNNING",
  "SUBMISSION_UNCERTAIN",
] as const;

/**
 * Ends the lane's unfinished image jobs that never reached a provider: a
 * media-stub job, or one never sent. An earlier case's job nobody collected
 * counts toward a project's limit of concurrent jobs, so the next case's
 * generate_image is refused before it starts. A job a provider may be
 * working on (or billing) is left for reconciliation and returned in
 * `unresolved`: until it settles, the lane is not clean.
 */
export async function closeLaneImageJobs(
  workspaceId: string,
): Promise<{ closed: number; unresolved: string[] }> {
  const { count } = await prisma.projectImageJob.updateMany({
    where: {
      workspaceId,
      status: { in: [...UNFINISHED_IMAGE_JOBS] },
      OR: [
        { falRequestId: { startsWith: EVAL_STUB_REQUEST_PREFIX } },
        {
          falRequestId: null,
          status: { in: ["PENDING", "QUEUED", "RUNNING"] },
        },
      ],
    },
    data: { status: "CANCELED" },
  });
  const unresolved = await prisma.projectImageJob.findMany({
    where: { workspaceId, status: { in: [...UNFINISHED_IMAGE_JOBS] } },
    select: { id: true },
  });
  return { closed: count, unresolved: unresolved.map((job) => job.id) };
}

function botMadeInWorkspace(workspaceId: string) {
  return { workspaceId, creatorSokoBotId: { not: null } };
}

/**
 * What earlier benchmark cases made in the lane, known by who made it, not
 * by its title: Tasks and Task Schedules (with their Runs) a bot created, the
 * Cuso Project's posts a bot created, and every Drive upload (an earlier
 * case's evidence PDF or a file a bot saved). A case that starts after this sees
 * none of them in its first context. A member's Tasks and schedules (the
 * owner's seeded board) stay; a case's setup seeds its own posts and
 * strategy after this runs.
 */
export async function clearEarlierCaseArtifacts(
  lane: Pick<EvalLaneRecord, "workspaceId" | "cusoProjectId">,
  deleteBlobs?: DeleteBlobs,
): Promise<{ blobsPending: string[] }> {
  const botMade = botMadeInWorkspace(lane.workspaceId);
  await prisma.task.updateMany({
    where: {
      archivedAt: null,
      OR: [botMade, { schedule: botMade }],
    },
    data: { archivedAt: new Date() },
  });
  await prisma.taskSchedule.deleteMany({ where: botMade });
  await prisma.socialPost.deleteMany({
    where: { projectId: lane.cusoProjectId, creatorSokoBotId: { not: null } },
  });
  return removeLaneUploads(lane, deleteBlobs);
}

/**
 * Every Drive upload in the lane, which is every file in its Files and its
 * Projects' files: an earlier case's evidence PDF, a file a bot saved, an
 * upload. Nothing on a lane is shared seed; each case's prepare writes its
 * own files after this. An upload finds an earlier file by listing the blob
 * store, so the blob goes as well as its catalog entry.
 */
export async function removeLaneUploads(
  lane: Pick<EvalLaneRecord, "workspaceId">,
  deleteBlobs: DeleteBlobs = deleteFromBlobStore,
): Promise<{ blobsPending: string[] }> {
  const { workspaceId } = lane;
  const uploads = await prisma.fileResource.findMany({
    where: {
      workspaceId,
      sourceKind: FileSourceKind.DRIVE_UPLOAD,
      tombstonedAt: null,
    },
    select: { sourceId: true, sourceScope: true },
  });
  // The catalog entry goes first: the bot can't list or read a file whose
  // blob is still being deleted.
  for (const upload of uploads)
    await tombstoneDriveUploadResources({
      workspaceId,
      scope:
        upload.sourceScope === FileSourceScope.ORGANIZATION
          ? "organization"
          : "user",
      pathnames: [upload.sourceId],
    });
  const pendingKey = `${PENDING_BLOB_PREFIX}${workspaceId}:`;
  const earlier = await prisma.syncMetadata.findMany({
    where: { key: { startsWith: pendingKey } },
    select: { key: true },
  });
  const pathnames = [
    ...new Set([
      ...earlier.map((row) => row.key.slice(pendingKey.length)),
      ...uploads.map((upload) => upload.sourceId),
    ]),
  ];
  if (!pathnames.length) return { blobsPending: [] };
  const deleted = await retried(() => deleteBlobs(pathnames));
  // A blob still there would be found by a later upload of the same name:
  // its pathname waits for the next reset to delete it.
  if (deleted)
    await prisma.syncMetadata.deleteMany({
      where: {
        key: { in: pathnames.map((pathname) => pendingKey + pathname) },
      },
    });
  else
    for (const pathname of pathnames)
      await prisma.syncMetadata.upsert({
        where: { key: pendingKey + pathname },
        create: { key: pendingKey + pathname, lastSyncedAt: new Date() },
        update: { lastSyncedAt: new Date() },
      });
  return { blobsPending: deleted ? [] : pathnames };
}

/** Deletes these blobs; resolves when they are gone, rejects when they may not be. */
export type DeleteBlobs = (pathnames: string[]) => Promise<void>;

/** Where a reset that could not delete a lane's blob keeps its pathname. */
export const PENDING_BLOB_PREFIX = "eval-lane-blob-pending:";

// Every store the pathname may live in (a data room's private one too). With
// no store configured it rejects, so the pathname stays pending.
const deleteFromBlobStore: DeleteBlobs = (pathnames) => driveDel(pathnames);

/** Up to three tries, 200 ms then 800 ms apart; whether one succeeded. */
async function retried(work: () => Promise<void>): Promise<boolean> {
  for (const [attempt, wait] of [200, 800, 0].entries()) {
    try {
      await work();
      return true;
    } catch {
      if (attempt < 2)
        await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  return false;
}

// Schedules are Mainnet's: lane reset deletes from Mainnet's schedule tables.
function mainnetSchedules(): NetworkDb {
  const scope = createNetworkScope("mainnet");
  return sharedTxAsNetworkDb(scope, scope.sharedDb) ?? scope.networkDb;
}

export async function resetEvalLaneForSokoBot(
  lane: EvalLaneRecord,
): Promise<{ blobsPending: string[] }> {
  const { workspaceId, sokoBotId } = lane;
  // A release that commits before deletion must still go through the archive.
  await prisma.taskSchedule.deleteMany({
    where: botMadeInWorkspace(workspaceId),
  });
  await prisma.task.updateMany({
    where: { workspaceId, archivedAt: null },
    data: { archivedAt: new Date() },
  });
  await mainnetSchedules().sokoBotSchedule.deleteMany({
    where: { sokoBotId, systemKey: null },
  });
  await prisma.chatRoomMessage.updateMany({
    where: {
      room: { organizationId: lane.organizationId },
      senderSokoBotId: { not: null },
      deletedAt: null,
    },
    data: { deletedAt: new Date() },
  });
  const uploads = await removeLaneUploads(lane);
  await prisma.socialPost.deleteMany({ where: { workspaceId } });
  // A Cuso case's stand-in accounts sit on the lane's Cuso Project in the
  // same workspace; left there, Core offers them in a Soko Bot case's account
  // question. Cuso cases connect them again when they need them.
  await prisma.projectSocialConnection.deleteMany({
    where: { projectId: lane.cusoProjectId },
  });
  await syncEvalLaneLinkedInPage(lane);
  await prisma.newsletterIssue.deleteMany({ where: { workspaceId } });
  await prisma.contact.deleteMany({ where: { workspaceId } });
  // An earlier case's table (and its retry keys, which cascade) would refuse
  // a later case's create_table that reuses the same natural key.
  await prisma.dataTable.deleteMany({ where: { workspaceId } });
  await prisma.sokoBotIntegration.deleteMany({
    where: {
      sokoBotId,
      composioAccountId: {
        in: [evalXAccountId(sokoBotId), evalSlackAccountId(sokoBotId)],
      },
    },
  });
  await sokoBotControlPlane.resetMemory(lane.userId, workspaceId);
  await seedEvalMcpServer(lane);
  await closeA2aWorld(lane);
  return uploads;
}
