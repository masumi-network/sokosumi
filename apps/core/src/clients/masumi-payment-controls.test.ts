import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { setMasumiPaymentFixtures } from "@/test/masumi-payment-settings";
import { stubMasumiSyncHttp } from "@/test/masumi-sync-http";

vi.unmock("@/config/masumi-payment-writes");

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each([
  ["mainnet", "production", "production"],
  ["preprod", "development", undefined],
] as const)(
  "sends permitted %s payments only to their configured node in %s",
  async (network, node, vercel) => {
    vi.resetModules();
    setMasumiPaymentFixtures();
    vi.stubEnv("NODE_ENV", node);
    vi.stubEnv("VERCEL_ENV", vercel);
    vi.stubEnv("CI", undefined);
    vi.stubEnv("SOKO_BOT_RUNTIME_ADAPTER", "in-process");
    const preprod = network === "preprod";
    for (const name of ["shared", "mainnet", "preprod"])
      vi.stubEnv(
        `DATABASE_SCHEMA_${name.toUpperCase()}`,
        preprod ? name : undefined,
      );
    vi.stubEnv("NETWORK_PREPROD_ENABLED", String(preprod));
    const jobs = JSON.parse(
      readFileSync(
        new URL(
          "../lib/agent-catalog/masumi-mainnet-jobs.http.json",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    const tasks = JSON.parse(
      readFileSync(
        new URL("../routes/v1/masumi-mainnet-task.http.json", import.meta.url),
        "utf8",
      ),
    );
    const job = JSON.parse(jobs[0].body);
    const metadata = JSON.parse(job.metadata);
    const task = JSON.parse(tasks[0].body);
    const x402 = JSON.parse(tasks[1].body);
    const http = stubMasumiSyncHttp();
    const { masumiClients } = await import("./masumi");
    const { payment, registry } = masumiClients(network);
    expect((await payment.getCardanoV2RailReadiness()).isOk()).toBe(true);
    expect(
      (await registry.listEntries({ limit: 1, status: ["Online"] })).isOk(),
    ).toBe(true);
    expect(
      (
        await payment.createPurchase(
          job.agentIdentifier,
          {
            id: metadata.jobId,
            input_hash: job.inputHash,
            blockchainIdentifier: job.blockchainIdentifier,
            sellerVKey: job.sellerVkey,
            identifierFromPurchaser: job.identifierFromPurchaser,
            agentIdentifier: job.agentIdentifier,
            paymentSourceType: job.paymentSourceType,
            payByTime: Number(job.payByTime),
            submitResultTime: Number(job.submitResultTime),
            unlockTime: Number(job.unlockTime),
            externalDisputeUnlockTime: Number(job.externalDisputeUnlockTime),
          },
          metadata.inputData,
          job.identifierFromPurchaser,
          job.Amounts,
        )
      ).isOk(),
    ).toBe(true);
    expect(
      (
        await payment.requestRefund(
          JSON.parse(jobs[1].body).blockchainIdentifier,
        )
      ).isOk(),
    ).toBe(true);
    if (!preprod) {
      http.x402Reply = {
        attemptId: "fixture-attempt",
        payer: "fixture-payer",
        caip2Network: x402.preferredNetwork,
        asset: x402.preferredAsset,
        amount: "250000",
        payTo: "fixture-recipient",
        xPaymentHeader: "fixture-header",
        paymentPayload: { fixture: true },
        paymentPayloadHash: "fixture-digest",
        paymentIdentifier: null,
      };
      expect(
        (await payment.createPurchaseFromMasumiTaskPayment(task)).isOk(),
      ).toBe(true);
      expect((await payment.payX402(x402)).isOk()).toBe(true);
      expect((await payment.beginX402Readiness().payX402(x402)).isOk()).toBe(
        true,
      );
      expect(
        JSON.stringify(http.requests.slice(2, 6)) ===
          JSON.stringify([...jobs, ...tasks]),
      ).toBe(true);
      expect(() => masumiClients("preprod")).toThrow("Preprod is off");
    }
    expect(http.requests.length).toBe(preprod ? 4 : 7);
    expect(
      http.requests.every(({ credential }) =>
        credential.startsWith(network + " "),
      ),
    ).toBe(true);
  },
);
