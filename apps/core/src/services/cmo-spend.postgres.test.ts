/** CMO spend against a migrated, disposable PostgreSQL database.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter @sokosumi/core test src/services/cmo-spend.postgres.test.ts
 */
import { randomUUID } from "node:crypto";
import { CMO_SOKO_BOT_VERSION_ID } from "@sokosumi/soko-bot";
import { convertCreditsToCents } from "@sokosumi/utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { projectMediaUsageSince } from "@/lib/credits/commercial-funding";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { withFixtureSchemas } from "@/test/split-layout";

import { cmoSpend } from "./cmo-spend.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

describe.skipIf(!enabled)("cmoSpend", () => {
  const organizationId = randomUUID();
  const userId = randomUUID();
  // Ten days back: outside the fleet-per-day test's window on a shared DB.
  const at = new Date(Date.now() - 10 * 24 * 60 * 60_000);
  const createdTransactionIds: string[] = [];
  let workspaceId: string;
  let cusoId: string;

  beforeAll(async () => {
    await withFixtureSchemas(async (tx) => {
      await tx.organization.create({
        data: { id: organizationId, name: "Spend", slug: organizationId },
      });
      await tx.user.create({
        data: {
          id: userId,
          name: "Ada",
          email: `${userId}@example.test`,
          emailVerified: false,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      workspaceId = (await tx.workspace.create({ data: { organizationId } }))
        .id;
      const projectId = (
        await tx.project.create({ data: { workspaceId, name: "Cuso's brand" } })
      ).id;
      cusoId = (
        await tx.sokoBot.create({
          data: {
            workspaceId,
            projectId,
            createdByUserId: userId,
            versionId: CMO_SOKO_BOT_VERSION_ID,
          },
        })
      ).id;
    });
  });

  afterAll(async () => {
    if (createdTransactionIds.length > 0) {
      await createNetworkScope("mainnet").networkDb.transaction.deleteMany({
        where: { id: { in: createdTransactionIds } },
      });
    }
    await withFixtureSchemas(async (tx) => {
      await tx.organization.deleteMany({ where: { id: organizationId } });
      await tx.user.deleteMany({ where: { id: userId } });
    });
    await prisma.$disconnect();
  });

  it("leaves lab runs on a customer's Cuso out of its CMO spend", async () => {
    const turn = (data: {
      clientTurnId: string;
      costUsdMicros: bigint;
      parentTurnId?: string;
    }) =>
      prisma.sokoBotTurn.create({
        data: {
          sokoBotId: cusoId,
          workspaceId,
          createdAt: at,
          source: "EVENT",
          userMessage: "Write the month",
          capabilityNames: [],
          deadlineAt: new Date(Date.now() + 60_000),
          modelId: "openai/gpt-6-luna",
          overheadCostUsdMicros: 1_000n,
          ...data,
        },
      });
    await turn({ clientTurnId: randomUUID(), costUsdMicros: 100_000n });
    const labRoot = await turn({
      clientTurnId: `lab:${randomUUID()}`,
      costUsdMicros: 2_000_000n,
    });
    await turn({
      clientTurnId: `background:${labRoot.id}:child`,
      parentTurnId: labRoot.id,
      costUsdMicros: 3_000_000n,
    });

    const spend = await cmoSpend(new Date(at.getTime() - 60 * 60_000));
    const cuso = spend.find((bot) => bot.sokoBotId === cusoId);

    // Only the customer's own turn: 0.100 for the model + 0.001 overhead.
    expect(cuso).toMatchObject({
      turns: 1,
      evalLane: false,
      picturesCredits: 0,
      shortVideosCredits: 0,
      talkingVideosCredits: 0,
      mediaCredits: 0,
      mediaUsd: 0,
    });
    expect(cuso?.llmUsd).toBeCloseTo(0.101);
    expect(cuso?.totalUsd).toBeCloseTo(0.101);
  });

  it("splits media spend into pictures, short videos, and talking videos and adds media USD to totalUsd", async () => {
    const mediaOrgId = randomUUID();
    const mediaUserId = randomUUID();
    let mediaProjectId = "";
    let mediaCusoId = "";
    let mediaWorkspaceId = "";

    await withFixtureSchemas(async (tx) => {
      await tx.organization.create({
        data: { id: mediaOrgId, name: "Media Spend", slug: mediaOrgId },
      });
      await tx.user.create({
        data: {
          id: mediaUserId,
          name: "Ben",
          email: `${mediaUserId}@example.test`,
          emailVerified: false,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      mediaWorkspaceId = (
        await tx.workspace.create({ data: { organizationId: mediaOrgId } })
      ).id;
      mediaProjectId = (
        await tx.project.create({
          data: { workspaceId: mediaWorkspaceId, name: "Media brand" },
        })
      ).id;
      mediaCusoId = (
        await tx.sokoBot.create({
          data: {
            workspaceId: mediaWorkspaceId,
            projectId: mediaProjectId,
            createdByUserId: mediaUserId,
            versionId: CMO_SOKO_BOT_VERSION_ID,
          },
        })
      ).id;
    });

    const mainnetDb = createNetworkScope("mainnet").networkDb;
    const txIdsForCase: string[] = [];

    try {
      await prisma.sokoBotTurn.create({
        data: {
          sokoBotId: mediaCusoId,
          workspaceId: mediaWorkspaceId,
          createdAt: at,
          source: "EVENT",
          userMessage: "Make month media",
          capabilityNames: [],
          deadlineAt: new Date(Date.now() + 60_000),
          modelId: "openai/gpt-6-luna",
          costUsdMicros: 200_000n,
          overheadCostUsdMicros: 50_000n,
          clientTurnId: randomUUID(),
        },
      });

      const addChargedJob = async (input: {
        kind: "GENERATE" | "EDIT" | "IMAGE_TO_VIDEO" | "TALKING_VIDEO";
        credits: number;
        settings?: Record<string, unknown>;
        txAt?: Date;
        charged?: boolean;
      }) => {
        const cents = convertCreditsToCents(input.credits);
        let transactionId: string | null = null;
        if (input.charged !== false) {
          const txRow = await mainnetDb.transaction.create({
            data: {
              amount: -cents,
              createdAt: input.txAt ?? at,
            },
            select: { id: true },
          });
          transactionId = txRow.id;
          txIdsForCase.push(txRow.id);
          createdTransactionIds.push(txRow.id);
        }
        await prisma.projectImageJob.create({
          data: {
            projectId: mediaProjectId,
            workspaceId: mediaWorkspaceId,
            requestedByUserId: mediaUserId,
            kind: input.kind,
            model: "fal-ai/test-model",
            prompt: "promo",
            settings: (input.settings ?? {}) as object,
            referenceAssetIds: [],
            idempotencyKey: randomUUID(),
            status: transactionId ? "SUCCEEDED" : "FAILED",
            chargedCents: cents,
            transactionId,
          },
        });
      };

      // Pictures: GENERATE (3) + EDIT (4) = 7 credits ($0.07)
      await addChargedJob({ kind: "GENERATE", credits: 3 });
      await addChargedJob({ kind: "EDIT", credits: 4 });
      // Short videos: TALKING_VIDEO with format (14) + IMAGE_TO_VIDEO (21) = 35 credits ($0.35)
      await addChargedJob({
        kind: "TALKING_VIDEO",
        credits: 14,
        settings: { format: "voiceover" },
      });
      await addChargedJob({ kind: "IMAGE_TO_VIDEO", credits: 21 });
      // Talking video: TALKING_VIDEO with format null (251) = 251 credits ($2.51)
      await addChargedJob({
        kind: "TALKING_VIDEO",
        credits: 251,
        settings: { format: null },
      });
      // Failed uncharged quote and out-of-window charge must be ignored.
      await addChargedJob({ kind: "GENERATE", credits: 99, charged: false });
      await addChargedJob({
        kind: "TALKING_VIDEO",
        credits: 500,
        settings: { format: null },
        txAt: new Date(at.getTime() - 2 * 24 * 60 * 60_000),
      });

      const spend = await cmoSpend(new Date(at.getTime() - 60 * 60_000));
      const bot = spend.find((row) => row.sokoBotId === mediaCusoId);

      expect(bot).toBeDefined();
      expect(bot?.picturesCredits).toBe(7);
      expect(bot?.picturesUsd).toBeCloseTo(0.07);
      expect(bot?.shortVideosCredits).toBe(35);
      expect(bot?.shortVideosUsd).toBeCloseTo(0.35);
      expect(bot?.talkingVideosCredits).toBe(251);
      expect(bot?.talkingVideosUsd).toBeCloseTo(2.51);
      expect(bot?.mediaCredits).toBe(293);
      expect(bot?.imagesCredits).toBe(293);
      expect(bot?.mediaUsd).toBeCloseTo(2.93);
      expect(bot?.llmUsd).toBeCloseTo(0.25);
      expect(bot?.totalUsd).toBeCloseTo(3.18);
      expect(bot?.chargedCredits).toBe(293);

      // One Cuso's usage counts a charge made exactly at the cutoff, and
      // nothing once the cutoff is past it.
      const scope = createNetworkScope("mainnet");
      const [atCutoff] = await projectMediaUsageSince(
        scope,
        mediaProjectId,
        at,
      );
      expect(atCutoff?.picturesCents).toBe(BigInt(convertCreditsToCents(7)));
      expect(atCutoff?.talkingVideosCents).toBe(
        BigInt(convertCreditsToCents(251)),
      );
      const [pastCutoff] = await projectMediaUsageSince(
        scope,
        mediaProjectId,
        new Date(at.getTime() + 1),
      );
      expect(pastCutoff?.picturesCents).toBe(0n);
      expect(pastCutoff?.talkingVideosCents).toBe(0n);
    } finally {
      if (txIdsForCase.length > 0) {
        await mainnetDb.transaction.deleteMany({
          where: { id: { in: txIdsForCase } },
        });
      }
      await withFixtureSchemas(async (tx) => {
        await tx.organization.deleteMany({ where: { id: mediaOrgId } });
        await tx.user.deleteMany({ where: { id: mediaUserId } });
      });
    }
  });
});
