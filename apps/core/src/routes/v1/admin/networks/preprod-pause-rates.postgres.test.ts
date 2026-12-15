/**
 * Opening Preprod adds its default credit rates (`seedPreprodCreditCosts`),
 * through the real route and an admin's own session, on a real PostgreSQL.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core test src/routes/v1/admin/networks/preprod-pause-rates.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  PREPROD_GENERATION_KEY,
  PREPROD_PAUSE_KEY,
  readPreprodControl,
} from "@/helpers/preprod-control";
import { PREPROD_CREDIT_COSTS } from "@/helpers/preprod-credit-costs";
import prisma from "@/lib/db/prisma";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";
import { createAdminCredentials } from "@/test-fixtures/admin-credentials";
import { createCoreApp, ORIGIN } from "@/test-fixtures/core-session";

/** Preprod's switch as the route reads it: off unless a case turns it on. */
const preprod = vi.hoisted(() => ({ on: false }));

// Before any import reads the environment, which is read once: on the split
// layout Preprod's client exists, so a case can turn the switch on.
await vi.hoisted(async () => {
  const { isSplitLayout } = await import("@/test/split-layout-pending");
  vi.stubEnv(
    "NETWORK_PREPROD_ENABLED",
    isSplitLayout(process.env) ? "true" : "false",
  );
});
vi.mock("@/lib/network", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/network")>();
  return {
    ...actual,
    isPreprodOn: () => preprod.on && actual.isPreprodOn(),
  };
});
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

const KEYS = [PREPROD_PAUSE_KEY, PREPROD_GENERATION_KEY];
const UNITS: string[] = PREPROD_CREDIT_COSTS.map(({ unit }) => unit).sort();

describe.skipIf(!enabled)("opening Preprod adds its credit rates", () => {
  let app: ReturnType<typeof createCoreApp>;
  let credentials: Awaited<ReturnType<typeof createAdminCredentials>>;

  function open(reason: string) {
    return app.request(`${ORIGIN}/v1/admin/networks/preprod/pause`, {
      method: "PUT",
      headers: {
        origin: ORIGIN,
        cookie: credentials.adminCookie,
        "content-type": "application/json",
      },
      body: JSON.stringify({ paused: false, reason }),
    });
  }

  const pauseRow = () =>
    prisma.syncMetadata.findUnique({ where: { key: PREPROD_PAUSE_KEY } });

  async function reset() {
    await prisma.syncMetadata.deleteMany({ where: { key: { in: KEYS } } });
    await prisma.preprodAccessChange.deleteMany({
      where: { targetType: "network", targetId: "preprod" },
    });
  }

  beforeAll(async () => {
    app = createCoreApp();
    credentials = await createAdminCredentials(app, "preprod-pause-rates");
  });

  beforeEach(reset);

  afterAll(async () => {
    await reset();
    await credentials?.cleanup();
    await prisma.$disconnect();
  });

  it("adds no rate while Preprod is off", async () => {
    const recorder = recordStatements();
    let status: number;
    try {
      status = (await open("SOK-16: open while off")).status;
    } finally {
      recorder.restore();
    }
    expect(status).toBe(200);
    expect(recorder.texts.join("\n")).not.toContain("CreditCost");
  });

  describe.runIf(onSplitLayout)("with Preprod on", () => {
    const { DATABASE_SCHEMA_MAINNET, DATABASE_SCHEMA_PREPROD } =
      testSchemaNames();
    const table = (schema: string) => `"${schema}"."CreditCost"`;
    const rates = (schema: string) =>
      prisma.$queryRawUnsafe<
        { id: string; unit: string; centsPerUnit: bigint }[]
      >(`SELECT id, unit, "centsPerUnit" FROM ${table(schema)} ORDER BY id`);
    const seededUnits = async () =>
      (await rates(DATABASE_SCHEMA_PREPROD))
        .map(({ unit }) => unit)
        .filter((unit) => UNITS.includes(unit))
        .sort();
    /** Preprod's rows before each case: never ours to remove. */
    let preprodBefore: string[] = [];

    beforeEach(async () => {
      preprod.on = true;
      preprodBefore = (await rates(DATABASE_SCHEMA_PREPROD)).map(
        ({ id }) => id,
      );
    });

    afterEach(async () => {
      preprod.on = false;
      await prisma.$executeRawUnsafe(
        `DELETE FROM ${table(DATABASE_SCHEMA_PREPROD)} WHERE NOT (id = ANY($1::text[]))`,
        preprodBefore,
      );
    });

    it("opens with Preprod's rates, on a repeat open too, and leaves Mainnet's as they were", async () => {
      const mainnetBefore = await rates(DATABASE_SCHEMA_MAINNET);

      expect((await open("SOK-17: open")).status).toBe(200);
      expect(await seededUnits()).toEqual(UNITS);
      const added = (await rates(DATABASE_SCHEMA_PREPROD)).filter(
        ({ id }) => !preprodBefore.includes(id),
      );
      for (const row of added) expect(row.centsPerUnit).toBe(1_000_000n);

      // A repeat open changes no pause, yet still adds a missing rate.
      await prisma.$executeRawUnsafe(
        `DELETE FROM ${table(DATABASE_SCHEMA_PREPROD)} WHERE unit = 'lovelace' AND NOT (id = ANY($1::text[]))`,
        preprodBefore,
      );
      expect((await open("SOK-18: open again")).status).toBe(200);
      expect(await seededUnits()).toEqual(UNITS);
      expect(
        await prisma.preprodAccessChange.count({
          where: { targetType: "network", targetId: "preprod" },
        }),
      ).toBe(1);
      expect(await rates(DATABASE_SCHEMA_MAINNET)).toEqual(mainnetBefore);
    });

    it("stays paused when the rates cannot be written", async () => {
      // A table that already holds both rates would insert nothing.
      expect(await seededUnits()).not.toEqual(UNITS);
      // NOT VALID: rows already there pass, every insert fails.
      await prisma.$executeRawUnsafe(
        `ALTER TABLE ${table(DATABASE_SCHEMA_PREPROD)} ADD CONSTRAINT "preprod_pause_rates_test_check" CHECK (false) NOT VALID`,
      );
      try {
        expect((await open("SOK-19: refused rates")).status).toBe(500);
      } finally {
        await prisma.$executeRawUnsafe(
          `ALTER TABLE ${table(DATABASE_SCHEMA_PREPROD)} DROP CONSTRAINT "preprod_pause_rates_test_check"`,
        );
      }
      expect(await pauseRow()).toBeNull();
      expect(
        await prisma.preprodAccessChange.count({
          where: { targetType: "network", targetId: "preprod" },
        }),
      ).toBe(0);
      await expect(readPreprodControl()).resolves.toMatchObject({
        state: "paused",
      });
    });
  });
});
