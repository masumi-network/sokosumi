import { randomUUID } from "node:crypto";
import { expect, vi } from "vitest";
import { recorded } from "@/test/recorded-sql";
import type { RegisterBaselineTests } from "../../../../packages/database/scripts/baseline-reference/test-contract.d.ts";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const authMiddleware: typeof actual.authMiddleware = async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "user",
      userId: randomUUID(),
      organizationId: null,
      role: "admin",
      authenticationMethod: "session",
    });
    await next();
  };
  return { ...actual, authMiddleware };
});

// Keep the replay harness test-only, outside the database package's runtime exports.
const {
  registerBaselineTests,
}: { registerBaselineTests: RegisterBaselineTests } = await import(
  new URL(
    "../../../../packages/database/scripts/baseline-reference/postgres-suite.ts",
    import.meta.url,
  ).href
);
registerBaselineTests(async (destination) => {
  vi.stubEnv("DATABASE_URL", destination.href);
  vi.stubEnv("DATABASE_URL_UNPOOLED", destination.href);
  for (const schema of ["shared", "mainnet", "preprod"])
    vi.stubEnv(`DATABASE_SCHEMA_${schema.toUpperCase()}`, schema);
  vi.stubEnv("NETWORK_PREPROD_ENABLED", "true");
  const env = await import("@/config/env");
  const config = env.getEnv();
  expect(config.DATABASE_URL === destination.href).toBe(true);
  expect([
    config.DATABASE_SCHEMA_SHARED,
    config.DATABASE_SCHEMA_MAINNET,
    config.DATABASE_SCHEMA_PREPROD,
  ]).toEqual(["shared", "mainnet", "preprod"]);
  expect("coreDatabase" in globalThis).toBe(false);
  const { isPreprodOn } = await import("@/lib/network");
  const { seedPreprodCreditCosts: seedPrices } = await import(
    "./preprod-credit-costs"
  );
  return {
    isPreprodOn,
    seedPrices,
    switchOff: () => {
      const off = vi
        .spyOn(env, "getEnv")
        .mockReturnValue({ ...env.getEnv(), NETWORK_PREPROD_ENABLED: false });
      return () => off.mockRestore();
    },
    mainnetGet: async () => {
      const { OpenAPIHonoWithAuth } = await import("@/lib/hono");
      const { default: mountGet } = await import(
        "@/routes/v1/credit-costs/get"
      );
      const app = new OpenAPIHonoWithAuth();
      mountGet(app);
      let body;
      const { error, statements } = await recorded(async () => {
        const response = await app.request("http://localhost/");
        expect(response.status).toBe(200);
        body = (await response.json()).data;
      });
      expect(error).toBeUndefined();
      expect(statements.length).toBeGreaterThan(0);
      return { body, statements };
    },
  };
}, recorded);
