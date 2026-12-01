import type { SokosumiNetwork, UserWorkspace } from "@sokosumi/core-client";
import { readCookieValue } from "@/lib/ui-preferences/cookie-header";

/** The cookie that holds a person's Network choice: `preprod:<workspace id>` (percent-encoded on the wire). */
export const NETWORK_COOKIE_NAME = "sokosumi_network";

/** The request header Core reads the Network from. */
export const NETWORK_HEADER = "x-sokosumi-network";

// Type-checked against the generated `SokosumiNetwork`, but not imported as a
// value: this module loads on every server request, and the generated
// client's runtime stays out of the Mainnet path.
export const PREPROD = "preprod" satisfies SokosumiNetwork;
export const MAINNET = "mainnet" satisfies SokosumiNetwork;

const MAX_COOKIE_VALUE_LENGTH = 64;
const PREPROD_PREFIX = `${PREPROD}:`;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface NetworkChoice {
  workspaceId: string;
}

/**
 * The choice a cookie value holds, or null (Mainnet) for anything that is not
 * exactly `preprod:<uuid>`: a missing, empty or unknown value never opts in.
 */
export function parseNetworkChoice(
  value: string | null | undefined,
): NetworkChoice | null {
  if (!value || value.length > MAX_COOKIE_VALUE_LENGTH) {
    return null;
  }
  if (!value.startsWith(PREPROD_PREFIX)) {
    return null;
  }
  const workspaceId = value.slice(PREPROD_PREFIX.length);
  return UUID_PATTERN.test(workspaceId) ? { workspaceId } : null;
}

/**
 * The choice a cookie source (a Cookie header or `document.cookie`) holds.
 * Both readers use this one function: the framework percent-encodes the value
 * it writes (`preprod%3A<uuid>`), so it is decoded once here, and anything
 * that does not decode to exactly `preprod:<uuid>` is no choice, never an error.
 */
export function readNetworkChoice(
  cookieSource: string | null | undefined,
): NetworkChoice | null {
  const encoded = cookieSource
    ? readCookieValue(cookieSource, NETWORK_COOKIE_NAME)
    : undefined;
  if (!encoded || encoded.length > MAX_COOKIE_VALUE_LENGTH * 3) {
    return null;
  }
  try {
    return parseNetworkChoice(decodeURIComponent(encoded));
  } catch {
    return null;
  }
}

export function formatNetworkChoice(workspaceId: string): string {
  return `${PREPROD_PREFIX}${workspaceId}`;
}

/**
 * The active Workspace's row when the person may use Preprod in it. Core
 * answers `canUsePreprod: false` for everyone while Preprod is off.
 */
export function findPreprodWorkspace(
  activeOrganizationId: string | null,
  workspaces: readonly UserWorkspace[],
): UserWorkspace | null {
  const active = workspaces.find(
    (workspace) => workspace.organizationId === activeOrganizationId,
  );
  return active?.canUsePreprod === true ? active : null;
}

/**
 * Preprod only when the choice names the Workspace that is active now and
 * Core says the person may use Preprod there; Mainnet in every other case.
 */
export function networkFromWorkspaces(
  choice: NetworkChoice | null,
  activeOrganizationId: string | null,
  workspaces: readonly UserWorkspace[],
): SokosumiNetwork {
  const workspace = findPreprodWorkspace(activeOrganizationId, workspaces);
  return choice && workspace?.id === choice.workspaceId ? PREPROD : MAINNET;
}
