/**
 * Two seat changes at the same moment, on a real PostgreSQL. Only Stripe is
 * stubbed: it keeps one quantity and one schedule, and a test can hold a call
 * open.
 *
 * Run: RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core exec vitest run "src/routes/v1/organizations/[id]/subscription/seats/put.postgres.test.ts"
 */
// First: schemas built before this module loads have no `.openapi`.
import "@hono/zod-openapi";

import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";

const pools = vi.hoisted(() => [] as Pool[]);
const stripe = vi.hoisted(() => ({
  quantity: 1,
  /** Every immediate quantity change, as [from, to]. */
  changes: [] as [number, number][],
  hold: undefined as (() => Promise<void>) | undefined,
  /** The count waiting for renewal, once a schedule exists. */
  scheduled: undefined as number | undefined,
  holdScheduleRead: undefined as (() => Promise<void>) | undefined,
}));

vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  attachDatabasePool: (pool: Pool) => {
    pools.push(pool);
  },
}));
vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});
vi.unmock("@/lib/db/prisma");
vi.mock("@/clients/stripe.client", () => {
  const schedule = (seats?: number) => ({
    id: "sub_sched_1",
    status: "active",
    metadata: seats ? { purpose: "seat_reduction" } : {},
    current_phase: { start_date: 1_764_547_200, end_date: 1_767_225_600 },
    phases: [
      {
        start_date: 1_764_547_200,
        end_date: 1_767_225_600,
        discounts: [],
        items: [{ price: "price_1", quantity: stripe.quantity }],
      },
      ...(seats
        ? [
            {
              start_date: 1_767_225_600,
              end_date: 1_769_904_000,
              discounts: [],
              items: [{ price: "price_1", quantity: seats }],
            },
          ]
        : []),
    ],
  });
  return {
    stripeClient: {
      retrieveSubscriptionWithItems: async () => ({
        id: "sub_1",
        cancel_at: null,
        cancel_at_period_end: false,
        schedule: stripe.scheduled ? "sub_sched_1" : null,
        items: { data: [{ id: "si_1", quantity: stripe.quantity }] },
      }),
      retrieveSubscriptionSchedule: async () => {
        const read = schedule(stripe.scheduled);
        await stripe.holdScheduleRead?.();
        return read;
      },
      releaseSubscriptionSchedule: async () => {
        stripe.scheduled = undefined;
      },
      updateSubscriptionItemQuantity: async (
        _subscription: string,
        _item: string,
        quantity: number,
      ) => {
        await stripe.hold?.();
        stripe.changes.push([stripe.quantity, quantity]);
        stripe.quantity = quantity;
      },
      createSubscriptionScheduleFromSubscription: async () => schedule(),
      updateSubscriptionSchedule: async (
        _id: string,
        update: { phases: { items: { quantity: number }[] }[] },
      ) => {
        stripe.scheduled = update.phases.at(-1)?.items[0]?.quantity;
        return schedule(stripe.scheduled);
      },
    },
  };
});

const url = process.env.DATABASE_URL;
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  url?.startsWith("postgres");

describe.runIf(enabled)("simultaneous seat changes (PostgreSQL)", () => {
  let database: Awaited<ReturnType<typeof copyPostgresTestDatabase>>;
  let prisma: typeof import("@/lib/db/prisma").default;
  let changeSeats: (seats: number, seen?: number) => Promise<Response>;
  const organizationId = randomUUID();
  const lockKey = `organization-seats:${organizationId}`;

  beforeAll(async () => {
    database = await copyPostgresTestDatabase(
      process.env.POSTGRES_TEST_TEMPLATE_URL ?? url!,
      "seat_change_test",
    );
    vi.stubEnv("DATABASE_URL", database.url);
    vi.stubEnv("DATABASE_URL_UNPOOLED", database.url);
    prisma = (await import("@/lib/db/prisma")).default;
    const { OpenAPIHonoWithAuth } = await import("@/lib/hono");
    const { errorHandler } = await import("@/helpers/error-handler");
    const { default: mount } = await import("./put");

    const user = await prisma.user.create({
      data: {
        name: "Seat Owner",
        email: "seat-owner@example.test",
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    await prisma.organization.create({
      data: { id: organizationId, name: "Seats", slug: "seats" },
    });
    await prisma.member.create({
      data: { organizationId, userId: user.id, role: "owner" },
    });

    const app = new OpenAPIHonoWithAuth();
    app.use("*", async (c, next) => {
      c.set("isAuthenticated", true);
      c.set("authContext", {
        actor: "user",
        userId: user.id,
        organizationId,
        role: "user",
        authenticationMethod: "session",
      });
      return await next();
    });
    mount(app);
    app.onError(errorHandler);
    changeSeats = async (seats, seen = 1) =>
      await app.request(`/${organizationId}/subscription/seats`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedCurrentSeats: seen, seats }),
      });
  }, 60_000);

  beforeEach(async () => {
    stripe.quantity = 1;
    stripe.changes = [];
    stripe.hold = undefined;
    stripe.scheduled = undefined;
    stripe.holdScheduleRead = undefined;
    await prisma.lock.deleteMany();
    await prisma.subscription.deleteMany();
    await prisma.subscription.create({
      data: {
        plan: "starter",
        referenceId: organizationId,
        stripeCustomerId: "cus_1",
        stripeSubscriptionId: "sub_1",
        status: "active",
        periodStart: new Date(Date.now() - 86_400_000),
        periodEnd: new Date(Date.now() + 86_400_000),
        seats: 1,
      },
    });
  });

  afterAll(async () => {
    await Promise.all(pools.map((pool) => pool.end()));
    vi.unstubAllEnvs();
    await database.drop();
  }, 60_000);

  async function storedSeats() {
    const row = await prisma.subscription.findFirstOrThrow({
      where: { referenceId: organizationId },
    });
    return row.seats;
  }

  it.each([
    { first: 10, second: 5, billedAfterRetry: 10 },
    { first: 5, second: 10, billedAfterRetry: 10 },
  ])(
    "refuses $second seats while $first is being charged, and never lowers the billed count",
    async ({ first, second, billedAfterRetry }) => {
      const charging = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      stripe.hold = async () => {
        charging.resolve();
        await release.promise;
      };

      const running = changeSeats(first);
      await charging.promise;
      const refused = await changeSeats(second);
      release.resolve();

      expect(refused.status).toBe(409);
      expect((await running).status).toBe(200);
      expect(stripe.quantity).toBe(first);
      expect(await storedSeats()).toBe(first);

      stripe.hold = undefined;
      expect((await changeSeats(second)).status).toBe(409);
      expect((await changeSeats(second, first)).status).toBe(200);
      expect(stripe.quantity).toBe(billedAfterRetry);
      expect(stripe.changes.every(([from, to]) => to > from)).toBe(true);
    },
  );

  it.each([
    { heldForMs: 60_000, status: 409 },
    { heldForMs: 120_000, status: 200 },
  ])(
    "answers $status when a change that died took the lock $heldForMs ms ago",
    async ({ heldForMs, status }) => {
      await prisma.lock.create({
        data: {
          key: lockKey,
          isLocked: true,
          lockedBy: "dead",
          lockedAt: new Date(Date.now() - heldForMs),
        },
      });

      expect((await changeSeats(3)).status).toBe(status);
      expect(stripe.quantity).toBe(status === 200 ? 3 : 1);
    },
  );

  it("refuses a reduction when a renewal lowered the count before the lock", async () => {
    stripe.quantity = 10;
    await prisma.subscription.updateMany({ data: { seats: 10 } });
    const { syncLockService } = await import("@/services/sync-lock.service");
    const acquire = syncLockService.acquireLock;
    const spy = vi
      .spyOn(syncLockService, "acquireLock")
      .mockImplementationOnce(async (...args) => {
        stripe.quantity = 3;
        await prisma.subscription.updateMany({ data: { seats: 3 } });
        return await acquire(...args);
      });

    const response = await changeSeats(8, 10);
    spy.mockRestore();

    expect(response.status).toBe(409);
    expect(stripe.changes).toEqual([]);
    expect(stripe.scheduled).toBeUndefined();
    expect(await storedSeats()).toBe(3);
  });

  it("refuses a reduction chosen before a renewal lowered the count", async () => {
    stripe.quantity = 2;
    await prisma.subscription.updateMany({ data: { seats: 2 } });

    expect((await changeSeats(4, 5)).status).toBe(409);
    expect(stripe.changes).toEqual([]);
    expect(await storedSeats()).toBe(2);
  });

  it.each([
    { late: "a reduction", seats: 8 },
    { late: "a cancelled reduction", seats: 10 },
  ])(
    "keeps a newer reduction when $late outlasted its lock on a slow read",
    async ({ seats }) => {
      stripe.quantity = 10;
      stripe.scheduled = 9;
      await prisma.subscription.updateMany({
        data: { seats: 10, stripeScheduleId: "sub_sched_1" },
      });
      const reading = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      stripe.holdScheduleRead = async () => {
        stripe.holdScheduleRead = undefined;
        reading.resolve();
        await release.promise;
      };

      const late = changeSeats(seats, 10);
      await reading.promise;
      await prisma.lock.update({
        where: { key: lockKey },
        data: { lockedAt: new Date(Date.now() - 120_000) },
      });
      expect((await changeSeats(5, 10)).status).toBe(200);
      release.resolve();

      expect((await late).status).toBe(409);
      expect(stripe.scheduled).toBe(5);
      const row = await prisma.subscription.findFirstOrThrow({
        where: { referenceId: organizationId },
      });
      expect(row.stripeScheduleId).toBe("sub_sched_1");
    },
  );
});
