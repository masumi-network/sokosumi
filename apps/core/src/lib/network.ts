import type { TableNetwork } from "@sokosumi/database/sql-tables";
import { hasAdminRole } from "@sokosumi/utils";
import { createError } from "evlog";

import { getEnv } from "@/config/env";

/**
 * A Masumi Network. Every Network has its own database schema and its own keys.
 * Lowercase, as its schema names and key prefixes are; the deployment's
 * `NETWORK` (`"Mainnet" | "Preprod"`) is a different value and goes away.
 * The same names raw SQL takes (`netTable`).
 */
export type Network = TableNetwork;

export const NETWORKS = [
  "mainnet",
  "preprod",
] as const satisfies readonly Network[];
// And the reverse: a Network the package adds and this list misses fails here.
const _everyNetworkListed: Exclude<
  Network,
  (typeof NETWORKS)[number]
> extends never
  ? true
  : never = true;

/** The Network a payload names in the spelling of the deployment's `NETWORK` (`PaymentSource.network`). */
export const NETWORK_BY_NAME = {
  Mainnet: "mainnet",
  Preprod: "preprod",
} as const satisfies Record<string, Network>;

/**
 * Returns `value` as a Network, or throws. A missing or unknown Network is an
 * error, never a default: a value that slipped past the types must not reach
 * Mainnet's schema or keys.
 */
export function requireNetwork(value: unknown): Network {
  const network = NETWORKS.find((candidate) => candidate === value);
  if (!network) {
    throw createError({
      message: `Unknown Network: ${String(value)}`,
      why: "A caller passed a value that is not a Network",
      fix: `Pass one of ${NETWORKS.join(", ")}`,
    });
  }
  return network;
}

/** Whether Prisma can read both sides of a relation in today's public schema. */
export function networkUsesSharedSchema(): boolean {
  const { DATABASE_SCHEMA_SHARED, DATABASE_SCHEMA_MAINNET } = getEnv();
  return DATABASE_SCHEMA_SHARED === DATABASE_SCHEMA_MAINNET;
}

/**
 * Whether Preprod, the Network in this database, is on:
 * `NETWORK_PREPROD_ENABLED`, which Core's startup check allows only while the
 * three schema names are all different and none is `public`. `requireNetworkOn`
 * refuses Preprod while it is false.
 * Unrelated to the deployment's `NETWORK`: the old Preprod deployment runs with
 * this off.
 */
export function isPreprodOn(): boolean {
  return getEnv().NETWORK_PREPROD_ENABLED;
}

/**
 * Whether a user may use Preprod in one Workspace: the one copy of the rule.
 * Never while Preprod is off. A platform admin always; otherwise the user's
 * flag decides in their personal Workspace and the Organization's flag in an
 * Organization Workspace. Reads nothing: the caller brings the flags it
 * loaded, and has established that the Workspace is the user's own or that
 * they are a member of its Organization.
 */
export function canUsePreprodInWorkspace(
  user: { preprodEnabled?: boolean },
  role: string | null | undefined,
  /** `organization` is null for the personal Workspace. */
  workspace: { organization: { preprodEnabled?: boolean } | null },
): boolean {
  if (!isPreprodOn()) return false;
  if (hasAdminRole(role)) return true;
  return (workspace.organization ?? user).preprodEnabled === true;
}

/** Keep interpreting scoped keys and headers while a configuration failure keeps Preprod offline. */
export function isNetworkRoutingEnabled(): boolean {
  const env = getEnv();
  return (
    env.NETWORK_PREPROD_ENABLED ||
    env.missingPreprodMasumiVariables !== undefined
  );
}

/** The Network that is not `network`: where a key used on one is looked up on the other. */
export function otherNetwork(network: Network): Network {
  const other = NETWORKS.find((candidate) => candidate !== network);
  if (!other) throw new Error(`No Network besides ${network}`);
  return other;
}

export function networksThatAreOn(): readonly Network[] {
  return isPreprodOn() ? NETWORKS : ["mainnet"];
}

/**
 * Returns `value` as a Network that is on, or throws: Preprod is refused while
 * it is off, because on today's layout its schema is Mainnet's.
 */
export function requireNetworkOn(value: unknown): Network {
  const network = requireNetwork(value);
  if (network === "preprod" && !isPreprodOn()) {
    throw createError({
      message: "Preprod is off: NETWORK_PREPROD_ENABLED is not true",
      why: "A caller asked for Preprod while Preprod is off",
      fix: "Check isPreprodOn() before asking for Preprod",
    });
  }
  return network;
}

/**
 * The stable Network key used for locks, hash inputs and in-memory work.
 * Mainnet keeps the bare name so existing locks and identities stay valid.
 * Preprod also uses its stable prefix for sync state that predates the move.
 * Use networkCursorKey for cursor rows renamed when their table moves.
 */
export function networkKey(network: Network, name: string): string {
  return requireNetwork(network) === "mainnet" ? name : `${network}:${name}`;
}

/**
 * The move renames Mainnet's six cursor rows in the same transaction that
 * moves sync_metadata out of public, so the layout names both table and key.
 * shortcut: drop the public-layout branch once that layout is retired.
 */
export function networkCursorKey(network: Network, name: string): string {
  return requireNetwork(network) === "mainnet" && networkUsesSharedSchema()
    ? name
    : `${network}:${name}`;
}
