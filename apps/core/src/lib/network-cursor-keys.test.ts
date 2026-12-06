import { networkCursorKeys } from "@sokosumi/database/network-rehearsal";
import { expect, it } from "vitest";
import { AGENTS_SYNC_METADATA_KEY } from "@/routes/sync/agents/get";
import { PURCHASE_DIFF_SYNC_METADATA_KEY } from "@/services/job-purchase-diff.service";
import { readinessFailureKey, readinessKey } from "./agent-catalog/readiness";
import { networkKey } from "./network";

it("includes the registry, purchase and readiness cursors in the Network move", () => {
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
});
