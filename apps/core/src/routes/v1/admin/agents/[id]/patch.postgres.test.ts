/**
 * PATCH /v1/admin/agents/{id} on a real PostgreSQL: only an admin can show or
 * hide an Agent, and the choice decides whether the catalog lists it.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core test 'src/routes/v1/admin/agents/[id]/patch.postgres.test.ts'
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import {
  createCoreApp,
  createPasswordUser,
  ORIGIN,
  signIn,
} from "@/test-fixtures/core-session";

vi.mock("@/helpers/background-email", () => ({
  sendEmailInBackground: vi.fn(),
}));
vi.mock("@/clients/stripe.client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/clients/stripe.client")>();
  return {
    ...actual,
    stripeClient: {
      ...actual.stripeClient,
      createUserCustomer: vi.fn().mockResolvedValue({}),
    },
  };
});
vi.mock("@/services/webhook.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/webhook.service")>();
  return {
    ...actual,
    webhookService: {
      ...actual.webhookService,
      callAccountCreated: vi.fn().mockResolvedValue(undefined),
      callUserWebhook: vi.fn().mockResolvedValue(undefined),
    },
  };
});

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

describe.skipIf(!enabled)("PATCH /v1/admin/agents/{id}", () => {
  const run = randomUUID();
  const agentId = `admin-visibility-${run}`;
  // The catalog needs at least one rate to answer at all.
  const rateUnit = `admin-visibility-unit-${run}`;
  const userIds: string[] = [];
  let app: ReturnType<typeof createCoreApp>;
  let adminCookie: string;
  let userCookie: string;

  const db = () => createNetworkScope("mainnet").networkDb;

  function request(cookie: string, method: string, body?: unknown) {
    const path =
      method === "PATCH"
        ? `/v1/admin/agents/${agentId}`
        : `/v1/agents/${agentId}`;
    return app.request(`${ORIGIN}${path}`, {
      method,
      headers: {
        origin: ORIGIN,
        cookie,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  const setShown = (cookie: string, isShown: boolean) =>
    request(cookie, "PATCH", { isShown });
  const catalogStatus = async () => (await request(userCookie, "GET")).status;
  const storedIsShown = async () =>
    (await db().agent.findUniqueOrThrow({ where: { id: agentId } })).isShown;

  beforeAll(async () => {
    app = createCoreApp();
    const admin = await createPasswordUser("Visibility admin", "admin");
    const user = await createPasswordUser("Visibility user");
    userIds.push(admin.id, user.id);
    adminCookie = await signIn(app, admin.email);
    userCookie = await signIn(app, user.email);

    await db().creditCost.create({
      data: { unit: rateUnit, centsPerUnit: 1n },
    });
    // Everything the catalog asks of a hireable Agent, but hidden.
    await db().agent.create({
      data: {
        id: agentId,
        name: "Visibility fixture",
        description: "Visibility fixture",
        blockchainIdentifier: agentId,
        apiBaseUrl: "https://agent.example.test",
        lastUptimeCheck: new Date(),
        uptimeCount: 1,
        uptimeCheckCount: 1,
        status: "ONLINE",
        paymentType: "NONE",
        isShown: false,
        pricing: { create: { pricingType: "FREE" } },
      },
    });
  });

  afterAll(async () => {
    const agent = await db().agent.findUnique({ where: { id: agentId } });
    if (agent) {
      await db().agent.delete({ where: { id: agentId } });
      await db().agentPricing.delete({ where: { id: agent.pricingId } });
    }
    await db().creditCost.deleteMany({ where: { unit: rateUnit } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  it("refuses a non-admin and changes nothing", async () => {
    const response = await setShown(userCookie, true);

    expect(response.status).toBe(403);
    expect(await storedIsShown()).toBe(false);
    expect(await catalogStatus()).toBe(404);
  });

  it("lets an admin show and hide the Agent in the catalog", async () => {
    const shown = await setShown(adminCookie, true);
    expect(shown.status).toBe(200);
    const body = (await shown.json()) as {
      data: { registry: { id: string; isShown: boolean } };
    };
    expect(body.data.registry).toMatchObject({ id: agentId, isShown: true });
    expect(await storedIsShown()).toBe(true);
    expect(await catalogStatus()).toBe(200);

    const hidden = await setShown(adminCookie, false);
    expect(hidden.status).toBe(200);
    expect(await storedIsShown()).toBe(false);
    expect(await catalogStatus()).toBe(404);
  });

  it("answers 404 for an Agent that does not exist", async () => {
    const response = await app.request(
      `${ORIGIN}/v1/admin/agents/missing-${run}`,
      {
        method: "PATCH",
        headers: {
          origin: ORIGIN,
          cookie: adminCookie,
          "content-type": "application/json",
        },
        body: JSON.stringify({ isShown: true }),
      },
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      message: "Agent not found",
    });
  });
});
