import type { SokosumiNetwork } from "@sokosumi/core-client";
import { PREPROD } from "./network-choice";

export const NETWORK_QUERY_CHANGED_DIGEST = "QUERY_NETWORK_CHANGED";

export function networkQueryKey<TKey extends readonly unknown[]>(
  network: SokosumiNetwork,
  key: TKey,
) {
  return network === PREPROD ? (["network", PREPROD, ...key] as const) : key;
}
