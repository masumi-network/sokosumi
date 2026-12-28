import { createHash } from "node:crypto";

import type { Prisma } from "@sokosumi/database";

/**
 * One fixture world for the first-rule suite (`routes/v1/first-rule.postgres.test.ts`):
 * a user who is not an admin and has no Preprod access, a personal Workspace,
 * one Organization with that user as a member and Preprod access off, a
 * Project, a Task with one event, a free and a paid Agent on Mainnet, one
 * finished Job with a public Job share, credits, one Notification, and the
 * stored credentials of every row of the suite. Ids and times are fixed, so
 * the same seed in two databases writes the same rows. Seeded by the suite
 * only, after the modules of one state are loaded; it opens no transaction of
 * its own beyond the credit grant's.
 */
export const WORLD = {
  user: "first-rule-user",
  userEmail: "first-rule-user@example.test",
  password: "fixture-password-long",
  owner: "first-rule-owner",
  admin: "first-rule-admin",
  adminEmail: "first-rule-admin@example.test",
  organization: "first-rule-org",
  organizationSlug: "first-rule-org",
  personalWorkspace: "f1250000-0000-4000-8000-000000000001",
  organizationWorkspace: "f1250000-0000-4000-8000-000000000002",
  adminWorkspace: "f1250000-0000-4000-8000-000000000003",
  project: "f1250000-0000-4000-8000-000000000004",
  task: "first-rule-task",
  freeAgent: "first-rule-agent-free",
  paidAgent: "first-rule-agent-paid",
  job: "first-rule-job",
  jobEvent: "first-rule-job-event",
  shareToken: "first-rule-share-token",
  notification: "first-rule-notification",
  coworker: "first-rule-coworker",
  vendor: "f1250000-0000-4000-8000-000000000005",
  oauthClient: "first-rule-oauth-client",
  /** Ids the world was seeded with: no runtime id is one of them. */
  idPrefix: "f1250000-",
} as const;

export const CLOCK = new Date("2026-11-28T00:00:00.000Z");

/** The stored credentials of rows 3 to 7, by the text the client sends. */
export const CREDENTIALS = {
  keyWithoutPrefix: "first-rule-key-without-prefix",
  keyWithMainnetPrefix: "soko_mainnet_first-rule-key-with-prefix",
  oauthAccessTokenBody: "first-rule-first-party-token",
  coworkerKey: "coworker_first-rule-coworker-key",
} as const;

export interface SeededWorld {
  oauthToken: string;
}

function hashed(text: string): string {
  return createHash("sha256").update(text).digest("base64url");
}

export async function seedFirstRuleWorld(): Promise<SeededWorld> {
  const { default: prisma } = await import("@/lib/db/prisma");
  const { createNetworkScope } = await import("@/lib/db/network-scope");
  const { networkUsesSharedSchema } = await import("@/lib/network");
  const { hashApiKey } = await import("@/lib/coworker-api-key");
  const { grant } = await import("@/lib/credits/grant");
  const { hashStoredOAuthToken, OAUTH_ACCESS_TOKEN_PREFIX } = await import(
    "@/lib/auth-oauth-token-prefixes"
  );
  const { hashPassword } = await import("better-auth/crypto");
  const password = await hashPassword(WORLD.password);

  for (const [id, email, role, workspace] of [
    [WORLD.user, WORLD.userEmail, "user", WORLD.personalWorkspace],
    [WORLD.owner, "first-rule-owner@example.test", "user", null],
    [WORLD.admin, WORLD.adminEmail, "admin", WORLD.adminWorkspace],
  ] as const) {
    await prisma.user.create({
      data: {
        id,
        name: id,
        email,
        role,
        emailVerified: true,
        termsAccepted: true,
        createdAt: CLOCK,
        updatedAt: CLOCK,
        accounts: {
          create: { accountId: id, providerId: "credential", password },
        },
        ...(workspace && { workspace: { create: { id: workspace } } }),
      },
    });
  }
  await prisma.organization.create({
    data: {
      id: WORLD.organization,
      name: "First rule",
      slug: WORLD.organizationSlug,
      createdAt: CLOCK,
      workspace: { create: { id: WORLD.organizationWorkspace } },
      members: {
        create: [
          {
            id: "first-rule-owner-membership",
            userId: WORLD.owner,
            role: "owner",
            seatAssignedAt: CLOCK,
            createdAt: CLOCK,
          },
          {
            id: "first-rule-user-membership",
            userId: WORLD.user,
            role: "member",
            seatAssignedAt: CLOCK,
            createdAt: CLOCK,
          },
        ],
      },
    },
  });
  await prisma.project.create({
    data: {
      id: WORLD.project,
      workspaceId: WORLD.personalWorkspace,
      name: "First rule",
      createdAt: CLOCK,
      updatedAt: CLOCK,
    },
  });
  await prisma.task.create({
    data: {
      id: WORLD.task,
      name: "First rule task",
      ownerId: WORLD.user,
      organizationId: null,
      workspaceId: WORLD.personalWorkspace,
      status: "READY",
      createdAt: new Date(CLOCK.getTime() - 60_000),
      updatedAt: new Date(CLOCK.getTime() - 60_000),
    },
  });
  await prisma.taskEvent.create({
    data: {
      id: "first-rule-task-event",
      taskId: WORLD.task,
      comment: "First rule event",
      createdAt: CLOCK,
    },
  });

  // Credentials of rows 3 and 4: rows of the API key plugin, as keys minted
  // before and after #8466 are stored.
  for (const [id, token, prefix] of [
    ["first-rule-key-without-prefix", CREDENTIALS.keyWithoutPrefix, null],
    [
      "first-rule-key-with-prefix",
      CREDENTIALS.keyWithMainnetPrefix,
      "soko_mainnet_",
    ],
  ] as const) {
    await prisma.apikey.create({
      data: {
        id,
        name: id,
        prefix,
        start: token.slice(0, 8),
        key: hashed(token),
        referenceId: WORLD.user,
        enabled: true,
        rateLimitEnabled: false,
        createdAt: CLOCK,
        updatedAt: CLOCK,
      },
    });
  }

  // Row 5: a first-party OAuth client's access token.
  const scopes = ["sokosumi:api"];
  await prisma.oauthClient.create({
    data: { clientId: WORLD.oauthClient, scopes, skipConsent: true },
  });
  await prisma.oauthConsent.create({
    data: { clientId: WORLD.oauthClient, userId: WORLD.user, scopes },
  });
  const oauthToken =
    OAUTH_ACCESS_TOKEN_PREFIX + CREDENTIALS.oauthAccessTokenBody;
  await prisma.oauthAccessToken.create({
    data: {
      clientId: WORLD.oauthClient,
      userId: WORLD.user,
      scopes,
      expiresAt: new Date("2099-01-01T00:00:00.000Z"),
      token: hashStoredOAuthToken(oauthToken, OAUTH_ACCESS_TOKEN_PREFIX),
    },
  });

  // Row 7: a Coworker key.
  await prisma.vendor.create({
    data: {
      id: WORLD.vendor,
      name: "First rule",
      slug: "first-rule",
      trustTier: "FIRST_PARTY",
    },
  });
  await prisma.coworker.create({
    data: {
      id: WORLD.coworker,
      name: "First rule coworker",
      slug: "first-rule-coworker",
      vendorId: WORLD.vendor,
      capabilities: ["tasks"],
      isWhitelisted: true,
    },
  });
  await prisma.coworkerApiKey.create({
    data: {
      id: "first-rule-coworker-key",
      coworkerId: WORLD.coworker,
      keyHash: await hashApiKey(CREDENTIALS.coworkerKey),
      keyStart: CREDENTIALS.coworkerKey.slice(0, 12),
      lastUsedAt: CLOCK,
    },
  });
  await prisma.vendorGrant.createMany({
    data: [WORLD.personalWorkspace, WORLD.organizationWorkspace].map(
      (workspaceId) => ({
        vendorId: WORLD.vendor,
        workspaceId,
        permission: "workspace",
        status: "GRANTED" as const,
      }),
    ),
  });

  // Mainnet's Agents, the finished Job and its public share.
  const mainnet = createNetworkScope("mainnet");
  // The replica role below skips every trigger of its transaction, so the Job,
  // whose triggers write its History row, is written in a transaction of its own.
  await mainnet.netTransaction(async (tx) => {
    if (!networkUsesSharedSchema()) {
      // The unit trigger calls a function the split layout moved to `shared`
      // (`seedCatalogAgent` does the same on that layout).
      await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
    }
    const unit = "first_rule_unit";
    await tx.creditCost.create({ data: { unit, centsPerUnit: 1n } });
    const pricings: [string, Prisma.AgentPricingCreateWithoutAgentInput][] = [
      [WORLD.freeAgent, { pricingType: "FREE" }],
      [
        WORLD.paidAgent,
        {
          pricingType: "FIXED",
          fixedPricing: {
            create: { amounts: { create: [{ unit, amount: 5n }] } },
          },
        },
      ],
    ];
    for (const [id, pricing] of pricings) {
      await tx.agent.create({
        data: {
          id,
          blockchainIdentifier: id,
          name: id,
          description: "First rule",
          apiBaseUrl: "https://agent.example.com",
          isShown: true,
          lastUptimeCheck: CLOCK,
          uptimeCount: 1,
          uptimeCheckCount: 1,
          createdAt: CLOCK,
          updatedAt: CLOCK,
          pricing: { create: { id, ...pricing } },
        },
      });
    }
  }, "First rule fixture");
  await mainnet.netTransaction(async (tx) => {
    await tx.job.create({
      data: {
        id: WORLD.job,
        ownerId: WORLD.user,
        organizationId: null,
        workspaceId: WORLD.personalWorkspace,
        agentId: WORLD.freeAgent,
        agentJobId: WORLD.job,
        jobType: "FREE",
        name: "First rule job",
        createdAt: CLOCK,
        updatedAt: CLOCK,
      },
    });
    await tx.jobEvent.create({
      data: {
        id: WORLD.jobEvent,
        jobId: WORLD.job,
        status: "COMPLETED",
        result: "First rule result",
        createdAt: CLOCK,
        updatedAt: CLOCK,
      },
    });
  }, "First rule fixture");
  await prisma.publicShare.create({
    data: {
      id: "first-rule-share",
      token: WORLD.shareToken,
      jobId: WORLD.job,
      createdAt: CLOCK,
      updatedAt: CLOCK,
    },
  });

  // Credits for the person, and one Notification.
  await prisma.$transaction(async (tx) => {
    await grant({
      kind: "free",
      scope: mainnet,
      tx,
      wakeTasks: false,
      credits: 1000,
      target: { targetType: "user", userId: WORLD.user },
      expiresAt: null,
      grantId: "first-rule-grant",
      note: "First rule",
    });
  });
  await prisma.notification.create({
    data: {
      id: WORLD.notification,
      userId: WORLD.user,
      workspaceId: WORLD.personalWorkspace,
      kind: "JOB",
      referenceId: WORLD.job,
      eventId: "first-rule-notification-event",
      messageKey: "first-rule",
      messageParams: "{}",
      createdAt: CLOCK,
    },
  });
  return { oauthToken };
}
