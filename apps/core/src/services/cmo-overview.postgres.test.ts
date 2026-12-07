/**
 * Real-Postgres proof of the consolidated CMO overview SQL readers across both
 * today's layout and the split Network layout (`shared` / `mainnet` / `preprod`).
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter @sokosumi/core test src/services/cmo-overview.postgres.test.ts
 */

import { randomUUID } from "node:crypto";
import { CreditBucketReferenceType } from "@sokosumi/database";
import { createPrismaClient } from "@sokosumi/database/client";
import {
  createSqlTables,
  sqlTableLayoutFromEnv,
} from "@sokosumi/database/sql-tables";
import { CMO_SOKO_BOT_VERSION_IDS } from "@sokosumi/soko-bot";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createNetworkScope } from "@/lib/db/network-scope";
import { testSchemaNames } from "@/test/split-layout";

import { readCmoBillingAndPaid } from "./cmo-billing.service";
import { findCusoOverviewForMember } from "./cmo-cuso.service";
import { listCmoMediaJobs } from "./cmo-media-maker.service";
import { recentHandledSocialComments } from "./cmo-overview.service";
import { readOverviewMarketingStrategies } from "./marketing-strategy.service";

const { sharedTable } = createSqlTables(sqlTableLayoutFromEnv(process.env));

const url = process.env.DATABASE_URL;
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  url?.startsWith("postgres");
const schemas = testSchemaNames();
const db =
  enabled && url
    ? createPrismaClient(url, { schema: schemas.DATABASE_SCHEMA_SHARED })
    : null;
const mainnet =
  enabled && url
    ? createPrismaClient(url, { schema: schemas.DATABASE_SCHEMA_MAINNET })
    : null;

const RUN_TAG = randomUUID().slice(0, 8);
const ORGANIZATION = `org-cmo-ov-${RUN_TAG}`;
const WORKSPACE = randomUUID();
const MEMBER_USER = `user-cmo-ov-member-${RUN_TAG}`;
const STRANGER_USER = `user-cmo-ov-stranger-${RUN_TAG}`;
const PROJECT = randomUUID();
const NO_CUSO_PROJECT = randomUUID();

describe.skipIf(!db)("CMO overview SQL readers against PostgreSQL", () => {
  let botId = "";
  let approvedStrategyId = "";
  let draftStrategyId = "";

  beforeAll(async () => {
    if (!db || !mainnet) return;
    const now = new Date();
    await db.$executeRaw`
      INSERT INTO ${sharedTable("user")} ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
      VALUES
        (${MEMBER_USER}, 'Member', ${`member-${RUN_TAG}@example.test`}, true, ${now}, ${now}),
        (${STRANGER_USER}, 'Stranger', ${`stranger-${RUN_TAG}@example.test`}, true, ${now}, ${now})
    `;
    await db.$executeRaw`
      INSERT INTO ${sharedTable("organization")} ("id", "name", "slug", "createdAt")
      VALUES (${ORGANIZATION}, 'Overview Org', ${`slug-${RUN_TAG}`}, ${now})
    `;
    await db.$executeRaw`
      INSERT INTO ${sharedTable("member")} ("id", "organizationId", "userId", "role", "createdAt")
      VALUES (${`mem-${RUN_TAG}`}, ${ORGANIZATION}, ${MEMBER_USER}, 'owner', ${now})
    `;
    await db.$executeRaw`
      INSERT INTO ${sharedTable("workspace")} ("id", "createdAt", "updatedAt", "userId", "organizationId")
      VALUES (${WORKSPACE}::uuid, ${now}, ${now}, NULL, ${ORGANIZATION})
    `;
    await db.$executeRaw`
      INSERT INTO ${sharedTable("project")} ("id", "createdAt", "updatedAt", "workspaceId", "name", "websiteUrl")
      VALUES
        (${PROJECT}::uuid, ${now}, ${now}, ${WORKSPACE}::uuid, 'Cuso Overview Project', 'https://acme.example'),
        (${NO_CUSO_PROJECT}::uuid, ${now}, ${now}, ${WORKSPACE}::uuid, 'Plain Project', NULL)
    `;
    const bot = await db.sokoBot.create({
      data: {
        workspaceId: WORKSPACE,
        projectId: PROJECT,
        userId: null,
        versionId: CMO_SOKO_BOT_VERSION_IDS[0],
        name: "Cuso",
      },
      select: { id: true },
    });
    botId = bot.id;

    const approved = await db.marketingStrategy.create({
      data: {
        projectId: PROJECT,
        approvedAt: new Date(now.getTime() - 60_000),
        plan: { summary: "Approved plan", calendar: [] },
        createdAt: new Date(now.getTime() - 120_000),
      },
      select: { id: true },
    });
    approvedStrategyId = approved.id;

    const draft = await db.marketingStrategy.create({
      data: {
        projectId: PROJECT,
        approvedAt: null,
        plan: { summary: "Newer draft plan", calendar: [] },
        createdAt: now,
      },
      select: { id: true },
    });
    draftStrategyId = draft.id;
  });

  afterAll(async () => {
    if (!db || !mainnet) return;
    await mainnet.transaction.deleteMany({
      where: { organizationId: ORGANIZATION },
    });
    await db.projectImageAsset.deleteMany({ where: { projectId: PROJECT } });
    await db.projectImageJob.deleteMany({ where: { projectId: PROJECT } });
    await db.socialComment.deleteMany({ where: { projectId: PROJECT } });
    await db.socialPost.deleteMany({ where: { projectId: PROJECT } });
    await db.marketingStrategy.deleteMany({ where: { projectId: PROJECT } });
    await db.sokoBot.deleteMany({ where: { workspaceId: WORKSPACE } });
    await db.$executeRaw`DELETE FROM ${sharedTable("project")} WHERE "workspaceId" = ${WORKSPACE}::uuid`;
    await db.$executeRaw`DELETE FROM ${sharedTable("workspace")} WHERE "id" = ${WORKSPACE}::uuid`;
    await db.$executeRaw`DELETE FROM ${sharedTable("member")} WHERE "organizationId" = ${ORGANIZATION}`;
    await db.$executeRaw`DELETE FROM ${sharedTable("organization")} WHERE "id" = ${ORGANIZATION}`;
    await db.$executeRaw`DELETE FROM ${sharedTable("user")} WHERE "id" IN (${MEMBER_USER}, ${STRANGER_USER})`;
    await db.$disconnect();
    await mainnet.$disconnect();
  });

  it("reads Cuso, org slug, and role in one query for members and refuses strangers", async () => {
    const found = await findCusoOverviewForMember(
      { userId: MEMBER_USER, projectId: PROJECT },
      db!,
    );
    expect(found).not.toBeNull();
    expect(found?.cuso.sokoBotId).toBe(botId);
    expect(found?.organizationSlug).toBe(`slug-${RUN_TAG}`);
    expect(found?.memberRole).toBe("owner");

    // Accessible Project without a Cuso answers null.
    expect(
      await findCusoOverviewForMember(
        { userId: MEMBER_USER, projectId: NO_CUSO_PROJECT },
        db!,
      ),
    ).toBeNull();

    // Non-member receives 404 Project not found.
    await expect(
      findCusoOverviewForMember(
        { userId: STRANGER_USER, projectId: PROJECT },
        db!,
      ),
    ).rejects.toThrow(/Project not found/);
  });

  it("reads approved, newest, and version headers in one snapshot", async () => {
    const res = await readOverviewMarketingStrategies(PROJECT, 50, db!);
    expect(res.approved?.id).toBe(approvedStrategyId);
    expect(res.newest?.id).toBe(draftStrategyId);
    expect(res.strategyVersions.map((v) => v.id)).toEqual([
      draftStrategyId,
      approvedStrategyId,
    ]);
    expect(res.approved?.plan).toEqual({
      summary: "Approved plan",
      calendar: [],
    });
    expect(res.newest?.plan).toEqual({
      summary: "Newer draft plan",
      calendar: [],
    });
  });

  it("aggregates Tester credits across the Network schema in readCmoBillingAndPaid", async () => {
    const scope = createNetworkScope("mainnet");
    const now = new Date();
    const tx = await mainnet!.transaction.create({
      data: {
        amount: 1000n,
        organizationId: ORGANIZATION,
      },
      select: { id: true },
    });
    const bucket = await mainnet!.creditBucket.create({
      data: {
        amount: 1000n,
        organizationId: ORGANIZATION,
        projectId: PROJECT,
        referenceId: `tester-${RUN_TAG}`,
        referenceType: CreditBucketReferenceType.CMO_TESTER_CREDITS,
        sourceTransactionId: tx.id,
      },
      select: { id: true },
    });

    const unspent = await readCmoBillingAndPaid(PROJECT, now, scope);
    expect(unspent.billing.hasTesterCredits).toBe(true);
    expect(unspent.paid.testerCreditsLeft).toBe(true);
    expect(unspent.level).toBe("all_in");

    await mainnet!.creditConsumption.create({
      data: {
        amount: 1000n,
        bucketId: bucket.id,
        transactionId: tx.id,
      },
    });
    const spent = await readCmoBillingAndPaid(PROJECT, now, scope);
    expect(spent.billing.hasTesterCredits).toBe(true);
    expect(spent.paid.testerCreditsLeft).toBe(false);
  });

  it("matches full listCmoMediaJobs when includePrompts is false while omitting prompt", async () => {
    const pieceId = randomUUID();
    const assetId = randomUUID();
    const job = await db!.projectImageJob.create({
      data: {
        workspaceId: WORKSPACE,
        projectId: PROJECT,
        requestedByUserId: MEMBER_USER,
        idempotencyKey: `cmo-media:${approvedStrategyId}:${pieceId}:0:image:vis123:p1`,
        kind: "GENERATE",
        model: "muse-image",
        prompt: "A very long prompt that should not be transferred in overview",
        settings: {},
        status: "SUCCEEDED",
      },
      select: { id: true },
    });
    const asset = await db!.projectImageAsset.create({
      data: {
        id: assetId,
        rootId: assetId,
        version: 1,
        workspaceId: WORKSPACE,
        projectId: PROJECT,
        jobId: job.id,
        model: "muse-image",
        prompt: "A very long prompt that should not be transferred in overview",
        settings: {},
        blobPathname: `studio/${RUN_TAG}.png`,
        contentType: "image/png",
        width: 1024,
        height: 1024,
        bytes: 123,
        checksum: `sha256-${RUN_TAG}`,
      },
      select: { id: true },
    });

    const full = await listCmoMediaJobs(PROJECT, approvedStrategyId);
    const slim = await listCmoMediaJobs(PROJECT, approvedStrategyId, {
      includePrompts: false,
    });
    expect(slim).toHaveLength(1);
    expect(slim[0]).toEqual({
      ...full[0],
      prompt: "",
      rejectionReason: null,
    });
    expect(slim[0]?.assetId).toBe(asset.id);
  });

  it("reads recent handled social comments with publishedUrl in one JOIN", async () => {
    const now = new Date();
    const post = await db!.socialPost.create({
      data: {
        projectId: PROJECT,
        workspaceId: WORKSPACE,
        creatorSokoBotId: botId,
        provider: "x",
        text: "Launch post",
        status: "PUBLISHED",
        publishedUrl: `https://x.com/acme/status/${RUN_TAG}`,
      },
      select: { id: true },
    });
    const repliedAt = new Date(now.getTime() - 60_000);
    const ownerAt = new Date(now.getTime() - 30_000);
    const oldAt = new Date(now.getTime() - 5 * 86_400_000);
    await db!.socialComment.createMany({
      data: [
        {
          projectId: PROJECT,
          socialPostId: post.id,
          provider: "x",
          externalCommentId: `c-replied-${RUN_TAG}`,
          authorName: "Alice",
          text: "Great launch!",
          commentedAt: repliedAt,
          status: "REPLIED",
          reply: "Thanks Alice!",
          handledAt: repliedAt,
        },
        {
          projectId: PROJECT,
          socialPostId: post.id,
          provider: "x",
          externalCommentId: `c-owner-${RUN_TAG}`,
          authorName: "Bob",
          text: "Can I get enterprise pricing?",
          commentedAt: ownerAt,
          status: "OWNER",
          note: "Sales lead",
          handledAt: ownerAt,
        },
        {
          projectId: PROJECT,
          socialPostId: post.id,
          provider: "x",
          externalCommentId: `c-old-${RUN_TAG}`,
          authorName: "Carol",
          text: "Older comment outside 3-day window",
          commentedAt: oldAt,
          status: "REPLIED",
          reply: "Old reply",
          handledAt: oldAt,
        },
      ],
    });

    const comments = await recentHandledSocialComments(PROJECT, now);
    expect(comments).toHaveLength(2);
    expect(comments[0]).toMatchObject({
      network: "x",
      status: "owner",
      author: "Bob",
      note: "Sales lead",
      postUrl: `https://x.com/acme/status/${RUN_TAG}`,
    });
    expect(comments[1]).toMatchObject({
      network: "x",
      status: "replied",
      author: "Alice",
      reply: "Thanks Alice!",
      postUrl: `https://x.com/acme/status/${RUN_TAG}`,
    });
  });
});
