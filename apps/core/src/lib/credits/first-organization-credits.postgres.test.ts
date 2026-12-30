/**
 * Which Organizations get the free plan's credits, on a real PostgreSQL: the
 * first one a person creates, through Better Auth, and at every later period.
 * Every Organization keeps its free plan, which lets members join.
 *
 * Run: RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core exec vitest run src/lib/credits/first-organization-credits.postgres.test.ts
 */
import { randomUUID } from "node:crypto";
import {
  ensureInitialLocalFreeSubscriptionPeriod,
  transitionToNextLocalFreeSubscriptionPeriod,
} from "@sokosumi/database/helpers";
import { afterEach, describe, expect, it, vi } from "vitest";

import { prepareOrganizationForDeletion } from "@/helpers/organization-deletion";
import { auth } from "@/lib/auth";
import { grantLocalFreePeriods } from "@/lib/credits/grant";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { handleCustomerCreatedEvent } from "@/services/stripe-customer-created.service";

vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  waitUntil: vi.fn(),
}));
vi.mock("@/clients/stripe.client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/clients/stripe.client")>();
  return {
    ...actual,
    stripeClient: {
      ...actual.stripeClient,
      createOrganizationCustomer: async () => undefined,
    },
  };
});
vi.unmock("@/lib/db/prisma");

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const userIds: string[] = [];
const organizationIds: string[] = [];
/** Of deleted Organizations: the deletion keeps them, without their owner. */
const orphanedTransactionIds: string[] = [];

async function createUser() {
  const id = randomUUID();
  userIds.push(id);
  await prisma.user.create({
    data: {
      id,
      name: "Creator",
      email: `${id}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  return id;
}

async function createOrganization(userId: string) {
  const { id } = await auth.api.createOrganization({
    body: { name: "Team", slug: `team-${randomUUID()}`, userId },
  });
  organizationIds.push(id);
  return id;
}

/** An Organization as it was before the marker: no plan, no claim. */
async function createUnseeded(userId: string) {
  const { id } = await prisma.organization.create({
    data: {
      name: "Team",
      slug: `team-${randomUUID()}`,
      members: { create: { userId, role: "owner" } },
    },
  });
  organizationIds.push(id);
  return id;
}

/** The number of free grants and of free periods of an Organization. */
async function freePlan(organizationId: string) {
  const { networkDb } = createNetworkScope("mainnet");
  return {
    grants: await networkDb.creditBucket.count({ where: { organizationId } }),
    periods: await prisma.subscription.count({
      where: { referenceId: organizationId, plan: "free" },
    }),
  };
}

/** Opens the next free period, as the renewal and an ended paid plan do. */
async function renew(organizationId: string) {
  const subscription = await prisma.subscription.findFirstOrThrow({
    where: { referenceId: organizationId },
    orderBy: { periodEnd: "desc" },
  });
  await prisma.$transaction((tx) =>
    transitionToNextLocalFreeSubscriptionPeriod(
      {
        grantCredits: grantLocalFreePeriods(createNetworkScope("mainnet"), tx),
        setCanceledAt: false,
        subscription,
      },
      tx,
    ),
  );
}

const customerCreated = (organizationId: string) =>
  handleCustomerCreatedEvent({
    id: `cus_${organizationId}`,
    metadata: { customerType: "organization", organizationId },
  } as unknown as Parameters<typeof handleCustomerCreatedEvent>[0]);

afterEach(async () => {
  if (!enabled) return;
  const { networkDb } = createNetworkScope("mainnet");
  const owned = { organizationId: { in: organizationIds.splice(0) } };
  await networkDb.creditBucket.deleteMany({ where: owned });
  await networkDb.transaction.deleteMany({
    where: { OR: [owned, { id: { in: orphanedTransactionIds.splice(0) } }] },
  });
  await prisma.subscription.deleteMany({
    where: { referenceId: owned.organizationId },
  });
  await prisma.workspace.deleteMany({
    where: { OR: [owned, { userId: { in: userIds } }] },
  });
  await prisma.organization.deleteMany({ where: { id: owned.organizationId } });
  await prisma.user.deleteMany({ where: { id: { in: userIds.splice(0) } } });
});

describe.runIf(enabled)("the free plan's credits (PostgreSQL)", () => {
  it("go to a person's first Organization and its later periods only", async () => {
    const userId = await createUser();
    const first = await createOrganization(userId);
    const second = await createOrganization(userId);

    expect(await freePlan(first)).toEqual({ grants: 1, periods: 1 });
    expect(await freePlan(second)).toEqual({ grants: 0, periods: 1 });

    // Stripe's webhook seeds again, and the periods go on.
    for (const id of [first, second]) {
      await customerCreated(id);
      await renew(id);
    }
    expect(await freePlan(first)).toEqual({ grants: 2, periods: 2 });
    expect(await freePlan(second)).toEqual({ grants: 0, periods: 2 });
  });

  it("are not given again after the first Organization is deleted", async () => {
    const userId = await createUser();
    // Nobody may delete their last Workspace.
    await prisma.workspace.create({ data: { userId } });
    const first = await createOrganization(userId);
    const granted = await createNetworkScope(
      "mainnet",
    ).networkDb.transaction.findMany({ where: { organizationId: first } });
    orphanedTransactionIds.push(...granted.map(({ id }) => id));
    await prepareOrganizationForDeletion(first, userId, prisma);
    expect(await prisma.organization.count({ where: { id: first } })).toBe(0);

    const next = await createOrganization(userId);
    expect(await freePlan(next)).toEqual({ grants: 0, periods: 1 });
  });

  it("follow who created an Organization, not who owns or joined it", async () => {
    const [creator, receiver] = [await createUser(), await createUser()];
    const first = await createOrganization(creator);
    // The receiver joins, becomes the owner, and the creator leaves.
    await prisma.member.create({
      data: { organizationId: first, userId: receiver, role: "owner" },
    });
    await prisma.member.deleteMany({
      where: { organizationId: first, userId: creator },
    });
    await renew(first);
    expect(await freePlan(first)).toEqual({ grants: 2, periods: 2 });

    const again = await createOrganization(creator);
    expect(await freePlan(again)).toEqual({ grants: 0, periods: 1 });
    // The receiver never created one, so their first still gets them.
    const own = await createOrganization(receiver);
    expect(await freePlan(own)).toEqual({ grants: 1, periods: 1 });
  });

  it("go to one of two Organizations created at once", async () => {
    const userId = await createUser();
    const ids = await Promise.all([
      createOrganization(userId),
      createOrganization(userId),
    ]);

    const plans = await Promise.all(ids.map(freePlan));
    expect(plans.map(({ periods }) => periods)).toEqual([1, 1]);
    expect(plans.map(({ grants }) => grants).sort()).toEqual([0, 1]);
  });

  it("are decided by the webhook when creation could not", async () => {
    const userId = await createUser();
    const first = await createUnseeded(userId);
    const second = await createUnseeded(userId);
    await customerCreated(first);
    await customerCreated(second);

    expect(await freePlan(first)).toEqual({ grants: 1, periods: 1 });
    expect(await freePlan(second)).toEqual({ grants: 0, periods: 1 });
  });

  it("keep going to an Organization that had a plan before", async () => {
    const userId = await createUser();
    await createOrganization(userId);
    const existing = await createUnseeded(userId);
    const { createdAt } = await prisma.organization.findUniqueOrThrow({
      where: { id: existing },
    });
    const periodEnd = new Date(createdAt.getTime() + 60_000);
    await prisma.subscription.create({
      data: {
        plan: "free",
        referenceId: existing,
        status: "active",
        createdAt,
        periodStart: createdAt,
        periodEnd,
      },
    });

    await customerCreated(existing);
    await renew(existing);
    expect((await freePlan(existing)).grants).toBe(2);
    expect(
      await prisma.organization.findUniqueOrThrow({ where: { id: existing } }),
    ).toMatchObject({ freeCreditsEligible: true });
  });

  it("are given once when creation and the webhook decide at once", async () => {
    const userId = await createUser();
    const id = await createUnseeded(userId);
    const { createdAt } = await prisma.organization.findUniqueOrThrow({
      where: { id },
    });
    let decided!: () => void;
    let commit!: () => void;
    const held = new Promise<void>((resolve) => {
      decided = resolve;
    });
    const released = new Promise<void>((resolve) => {
      commit = resolve;
    });
    const creation = prisma.$transaction(async (tx) => {
      await ensureInitialLocalFreeSubscriptionPeriod(
        {
          createdAt,
          grantCredits: grantLocalFreePeriods(
            createNetworkScope("mainnet"),
            tx,
          ),
          kind: "organization",
          organizationId: id,
          stripeCustomerId: null,
        },
        tx,
      );
      decided();
      await released;
    });
    await held;
    const webhook = customerCreated(id);
    // Commit only once the webhook waits for the creator's row.
    await vi.waitFor(async () => {
      const [{ waiting }] = await prisma.$queryRaw<[{ waiting: number }]>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      expect(waiting).toBe(1);
    }, 5000);
    commit();
    await Promise.all([creation, webhook]);

    expect(await freePlan(id)).toEqual({ grants: 1, periods: 1 });
    expect(
      await prisma.organization.findUniqueOrThrow({ where: { id } }),
    ).toMatchObject({ freeCreditsEligible: true });
  });
});
