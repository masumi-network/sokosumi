import { networkCursorKeys } from "@sokosumi/database/network-rehearsal";
import { afterEach, expect, it, vi } from "vitest";
import { AGENTS_SYNC_METADATA_KEY } from "@/routes/sync/agents/get";
import { PURCHASE_DIFF_SYNC_METADATA_KEY } from "@/services/job-purchase-diff.service";
import { networkKey } from "./network";

afterEach(() => vi.unstubAllEnvs());

it.each([false, true])(
  "includes the registry, purchase and readiness cursors in the Network move (split %s)",
  async (split) => {
    for (const schema of ["shared", "mainnet", "preprod"]) {
      vi.stubEnv(
        `DATABASE_SCHEMA_${schema.toUpperCase()}`,
        split ? schema : "public",
      );
    }
    vi.resetModules();
    const { networkCursorKey } = await import("./network");
    const { readinessKey, readinessFailureKey } = await import(
      "./agent-catalog/readiness"
    );
    const inventory = networkCursorKeys.map((name) =>
      networkKey("preprod", name),
    );
    const rails = { cardanoV2: true, x402: true } satisfies Record<
      Parameters<typeof readinessKey>[1],
      true
    >;
    const producers = [
      networkKey("preprod", AGENTS_SYNC_METADATA_KEY),
      networkKey("preprod", PURCHASE_DIFF_SYNC_METADATA_KEY),
      ...Object.keys(rails).flatMap((key) => {
        const rail = key as keyof typeof rails;
        return [
          readinessKey("preprod", rail),
          readinessFailureKey("preprod", rail),
        ];
      }),
    ];
    for (const key of producers) expect(inventory, key).toContain(key);

    const mainnetInventory = networkCursorKeys.map((name) =>
      split ? `mainnet:${name}` : name,
    );
    for (const key of [
      networkCursorKey("mainnet", AGENTS_SYNC_METADATA_KEY),
      networkCursorKey("mainnet", PURCHASE_DIFF_SYNC_METADATA_KEY),
      ...Object.keys(rails).flatMap((key) => [
        readinessKey("mainnet", key as keyof typeof rails),
        readinessFailureKey("mainnet", key as keyof typeof rails),
      ]),
    ])
      expect(mainnetInventory, key).toContain(key);
  },
);
