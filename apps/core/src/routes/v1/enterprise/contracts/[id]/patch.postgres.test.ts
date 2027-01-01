/** A draft edit that loses to activation, against a real database. */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";

import { creditsPerMonthToCents } from "@/helpers/enterprise-contract-api";
import { errorHandler } from "@/helpers/error-handler";
import prisma from "@/lib/db/prisma";
import { createNestedOpenAPIHono } from "@/lib/hono";

import mountPatch from "./patch";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const organizationId = randomUUID();

describe.runIf(enabled)("PATCH enterprise contract on PostgreSQL", () => {
  afterAll(async () => {
    await prisma.enterpriseContract.deleteMany({ where: { organizationId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
  });

  it("answers 409 and writes nothing when the draft is activated after the read", async () => {
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: "Contract test",
        slug: `contract-${organizationId}`,
      },
    });
    const { id } = await prisma.enterpriseContract.create({
      data: {
        organizationId,
        periodCount: 12,
        seats: 5,
        centsPerMonth: creditsPerMonthToCents(100_000),
      },
    });
    const read = prisma.enterpriseContract.findUnique.bind(
      prisma.enterpriseContract,
    );
    vi.spyOn(prisma.enterpriseContract, "findUnique").mockImplementationOnce(
      (async (args: Parameters<typeof read>[0]) => {
        const draft = await read(args);
        await prisma.enterpriseContract.update({
          where: { id },
          data: { status: "active", activatedAt: new Date() },
        });
        return draft;
      }) as never,
    );
    const app = createNestedOpenAPIHono();
    app.onError(errorHandler);
    mountPatch(app);

    const response = await app.request(`/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ seats: 50 }),
    });

    expect(response.status).toBe(409);
    await expect(read({ where: { id } })).resolves.toMatchObject({
      seats: 5,
      status: "active",
    });
  });
});
