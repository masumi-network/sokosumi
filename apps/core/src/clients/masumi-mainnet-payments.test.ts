import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "dotenv";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { masumiEnvShape } from "@/config/masumi";
import { coreLogEvents, expectCoreLog } from "@/test/core-log";
import { setMasumiPaymentFixtures } from "@/test/masumi-payment-settings";
import { stubMasumiSyncHttp } from "@/test/masumi-sync-http";

vi.unmock("@/config/masumi-payment-writes");

const sdkWrite = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("Expected Core to refuse before calling the SDK");
  }),
);

vi.mock("@sokosumi/masumi/clients", async (load) => {
  const sdk = await load<typeof import("@sokosumi/masumi/clients")>();
  return {
    ...sdk,
    createPaymentClient: (
      ...args: Parameters<typeof sdk.createPaymentClient>
    ) => {
      const payment = sdk.createPaymentClient(...args);
      return {
        ...payment,
        createPurchase: sdkWrite,
        createPurchaseFromMasumiTaskPayment: sdkWrite,
        requestRefund: sdkWrite,
        payX402: sdkWrite,
        beginX402Readiness: () => ({
          ...payment.beginX402Readiness(),
          payX402: sdkWrite,
        }),
      };
    },
  };
});

const purchaseMethods = [
  "createPurchase",
  "createPurchaseFromMasumiTaskPayment",
] as const;
const paymentWrites = [...purchaseMethods, "requestRefund", "payX402"] as const;
const x402Reads = [
  "getX402AvailableNetworks",
  "getX402KeySpendCaps",
  "getX402PurchasingWallets",
  "getX402WalletBalances",
] as const;

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("VERCEL_ENV", undefined);
  vi.stubEnv("CI", undefined);
  sdkWrite.mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Unexpected transport");
    }),
  );
  vi.stubEnv("SOKO_BOT_RUNTIME_ADAPTER", "in-process");
  for (const service of ["PAYMENT", "REGISTRY"]) {
    vi.stubEnv(`${service}_API_URL`, "https://legacy.invalid");
    vi.stubEnv(`${service}_API_KEY`, "legacy-fixture");
  }
  setMasumiPaymentFixtures();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  ["Vercel Preview", "production", "preview", undefined],
  ["Vercel Development", "production", "development", undefined],
  ["standalone Core", "production", undefined, undefined],
  ["local development", "development", undefined, undefined],
  ["default local runtime", undefined, undefined, undefined],
  ["staging", "staging", undefined, undefined],
  ["CI", "production", undefined, "true"],
  ["CI with the production target", "production", "production", "1"],
] as const)(
  "keeps Mainnet payments read-only in %s",
  async (_label, node, vercel, ci) => {
    vi.stubEnv("NODE_ENV", node);
    vi.stubEnv("VERCEL_ENV", vercel);
    vi.stubEnv("CI", ci);
    const { masumiClients } = await import("./masumi");
    const { payment } = masumiClients("mainnet");
    expect(masumiClients("mainnet").payment).toBe(payment);

    const expectedErrors = ci === undefined ? 0 : paymentWrites.length + 1;
    const entries = expectCoreLog(
      "error",
      "Mainnet payment writes require production",
      expectedErrors,
    );
    expect(coreLogEvents()).toHaveLength(0);
    for (const name of paymentWrites) {
      const result = await Reflect.apply(payment[name], undefined, []);
      expect(result.isErr()).toBe(true);
      const diagnostic = JSON.stringify(result.error).toLowerCase();
      expect(
        Object.keys(masumiEnvShape).some(
          (field) =>
            field.endsWith("_KEY") &&
            diagnostic.includes(process.env[field] ?? ""),
        ),
      ).toBe(false);
      expect(diagnostic.includes("authorization")).toBe(false);
      if (name === "payX402") expect(result.error.kind).toBe("refused");
      else if (name !== "requestRefund")
        expect(result.error.kind).toBe("permanent");
    }
    const fresh = payment.beginX402Readiness();
    const result = await Reflect.apply(fresh.payX402, undefined, []);
    expect(result.isErr() && result.error.kind).toBe("refused");
    expect(entries).toHaveLength(expectedErrors);
    for (const { event } of entries)
      expect(event.operation).toBe("masumi_mainnet_payment_refused");
    expect(sdkWrite).toHaveBeenCalledTimes(0);
    expect(fetch).toHaveBeenCalledTimes(0);
    const http = stubMasumiSyncHttp();
    expect((await payment.getCardanoV2RailReadiness()).isOk()).toBe(true);
    expect((await fresh.getX402KeySpendCaps()).isOk()).toBe(true);
    expect(http.requests.map(({ credential }) => credential)).toEqual([
      "mainnet payment",
      "mainnet payment",
    ]);
  },
);

it("preserves admission and client refusals when the error logger throws", async () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("CI", "1");
  const logger = await import("@/lib/evlog");
  const { requireMasumiPaymentWrites } = await import(
    "@/helpers/mainnet-masumi-payment"
  );
  const { masumiClients } = await import("./masumi");
  const emit = vi.spyOn(logger, "emitCoreError").mockImplementation(() => {
    throw new Error("Logger unavailable");
  });
  const message = "Mainnet payment writes require production";
  expect(() => requireMasumiPaymentWrites({ network: "mainnet" })).toThrow(
    expect.objectContaining({ status: 422, message }),
  );
  const result = await masumiClients("mainnet").payment.requestRefund("unused");
  expect(result.isErr() && result.error).toBe(message);
  expect(emit).toHaveBeenCalledTimes(2);
  expect(sdkWrite).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it("accounts for each SDK payment method and each fresh readiness method", async () => {
  const sdk = await vi.importActual<typeof import("@sokosumi/masumi/clients")>(
    "@sokosumi/masumi/clients",
  );
  const payment = sdk.createPaymentClient(
    "Mainnet",
    "https://payment.invalid",
    "fixture",
  );
  expect(Object.keys(payment).sort()).toEqual(
    [
      ...paymentWrites,
      ...x402Reads,
      "beginX402Readiness",
      "getCardanoV2RailReadiness",
      "getPurchaseByBlockchainIdentifier",
      "getPurchasesDiff",
      "resolveMasumiTaskPaymentPurchase",
    ].sort(),
  );
  expect(Object.keys(payment.beginX402Readiness()).sort()).toEqual(
    [...x402Reads, "payX402"].sort(),
  );
});

it.each([
  ["mainnet", "production", "production"],
  ["preprod", "production", "production"],
  ["preprod", "production", undefined],
  ["mainnet", "development", undefined],
  ["preprod", "development", undefined],
] as const)(
  "selects payment methods with %s first in %s (%s)",
  async (first, mode, vercel) => {
    vi.stubEnv("NODE_ENV", mode);
    vi.stubEnv("VERCEL_ENV", vercel);
    vi.stubEnv("DATABASE_SCHEMA_SHARED", "shared");
    vi.stubEnv("DATABASE_SCHEMA_MAINNET", "mainnet");
    vi.stubEnv("DATABASE_SCHEMA_PREPROD", "preprod");
    vi.stubEnv("NETWORK_PREPROD_ENABLED", "true");
    const { masumiClients } = await import("./masumi");
    for (const network of [
      first,
      first === "mainnet" ? "preprod" : "mainnet",
    ] as const) {
      const { payment } = masumiClients(network);
      const allowed =
        (mode === "production" && vercel === "production") ||
        network === "preprod";
      for (const name of paymentWrites)
        expect(payment[name] === sdkWrite).toBe(allowed);
      expect(payment.beginX402Readiness().payX402 === sdkWrite).toBe(allowed);
      expect(masumiClients(network).payment === payment).toBe(true);
    }
    expect(fetch).not.toHaveBeenCalled();
  },
);

it.each(Object.keys(masumiEnvShape))(
  "requires %s from its own Network",
  async (field) => {
    vi.stubEnv("DATABASE_SCHEMA_SHARED", "shared");
    vi.stubEnv("DATABASE_SCHEMA_MAINNET", "mainnet");
    vi.stubEnv("DATABASE_SCHEMA_PREPROD", "preprod");
    vi.stubEnv("NETWORK_PREPROD_ENABLED", "true");
    vi.stubEnv(field, undefined);
    const network = field.startsWith("MAINNET") ? "mainnet" : "preprod";
    const { masumiClients } = await import("./masumi");
    expect(() => masumiClients(network)).toThrow(field);
    expect(fetch).not.toHaveBeenCalled();
    expect(sdkWrite).not.toHaveBeenCalled();
  },
);

it.each(
  Object.keys(masumiEnvShape).filter((field) => field.startsWith("MAINNET")),
)("requires a valid %s to boot production", async (field) => {
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv(field, field.endsWith("_URL") ? "invalid url" : " ");
  expectCoreLog(
    "error",
    "Core cannot start, because environment variables are invalid",
  );
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw new Error("startup refused");
  });
  const { getEnv } = await import("@/config/env");
  expect(getEnv).toThrow("startup refused");
  expect(fetch).not.toHaveBeenCalled();
  expect(sdkWrite).not.toHaveBeenCalled();
});

it("refuses an unsupported test-mode startup before constructing payment clients", async () => {
  vi.stubEnv("NODE_ENV", "test");
  expectCoreLog(
    "error",
    "Core cannot start, because environment variables are invalid",
  );
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw new Error("startup refused");
  });
  const { masumiClients } = await import("./masumi");
  expect(() => masumiClients("mainnet")).toThrow("startup refused");
  expect(sdkWrite).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  ["primary", "both"],
  ["primary", "legacy"],
  ["primary", "preprod"],
  ["existing", "both"],
  ["existing", "legacy"],
  ["existing", "preprod"],
] as const)(
  "enforces the local payment policy for %s settings with %s credentials",
  async (source, set) => {
    const script = new URL(
      "../../../../scripts/local-env/bootstrap.mjs",
      import.meta.url,
    );
    const { bootstrapLocalEnv } = await import(/* @vite-ignore */ script.href);
    const root = await mkdtemp(join(tmpdir(), "masumi-local-settings-"));
    const primary = join(root, "primary");
    const local = join(root, "local");
    try {
      for (const checkout of [primary, local]) {
        for (const app of ["web", "core"]) {
          const dir = join(checkout, "apps", app);
          await mkdir(dir, { recursive: true });
          await writeFile(join(dir, ".env.example"), "");
        }
      }
      await mkdir(join(local, ".git"));
      await writeFile(join(local, ".git", "grok-worktree-source"), primary);
      const fields = Object.keys(masumiEnvShape);
      const legacy = fields
        .filter((field) => field.startsWith("MAINNET_"))
        .map((field) => field.slice("MAINNET_".length));
      const selected =
        set === "both"
          ? fields
          : set === "legacy"
            ? legacy
            : fields.filter((field) => field.startsWith("PREPROD_"));
      const settings = [
        "NODE_ENV=production",
        "VERCEL_ENV=production",
        ...selected.map((field) => `${field}=${process.env[field]}`),
      ].join("\n");
      await writeFile(join(primary, "apps/core/.env"), settings);
      if (source === "existing")
        await writeFile(
          join(local, "apps/core/.env"),
          `BETTER_AUTH_SECRET=local-fixture\n${settings}`,
        );
      const output = await bootstrapLocalEnv(local);
      expect(output.reusedFrom === primary).toBe(source === "primary");
      const configured = parse(await readFile(output.core, "utf8"));
      for (const field of ["NODE_ENV", ...fields, ...legacy])
        vi.stubEnv(field, undefined);
      for (const [field, value] of Object.entries(configured))
        if (process.env[field] === undefined) vi.stubEnv(field, value);
      // biome-ignore lint/plugin/no-dynamic-import-in-try: The finally block cleans up the test fixture even when the import fails.
      const { masumiClients } = await import("./masumi");
      if (set === "both") {
        const payment = masumiClients("mainnet").payment;
        expect((await payment.requestRefund("unused")).isErr()).toBe(true);
      } else {
        expect(() => masumiClients("mainnet")).toThrow(
          "configuration for mainnet is incomplete",
        );
      }
      expect(sdkWrite).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  },
);
