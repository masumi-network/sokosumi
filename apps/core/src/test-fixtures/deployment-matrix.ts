import type { EnvConfig } from "@/config/env";

const ENVIRONMENTS = [
  "production",
  "preview",
  "development",
  undefined,
] as const;
const NETWORKS = ["Mainnet", "Preprod", undefined] as const;

// The type checker fails here when `VERCEL_ENV` (env.ts:143) or `NETWORK`
// (env.ts:94) gains a value that has no entry above.
type Missing =
  | Exclude<EnvConfig["VERCEL_ENV"], (typeof ENVIRONMENTS)[number]>
  | Exclude<EnvConfig["NETWORK"], (typeof NETWORKS)[number]>;
export const DEPLOYMENT_MATRIX_IS_COMPLETE: [Missing] extends [never]
  ? true
  : never = true;

/** Every `VERCEL_ENV` value, and unset, against every `NETWORK` value, and unset. */
export const DEPLOYMENT_MATRIX = ENVIRONMENTS.flatMap((deployment) =>
  NETWORKS.map((network) => [deployment, network] as const),
);
