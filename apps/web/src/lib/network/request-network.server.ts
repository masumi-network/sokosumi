import "server-only";

import type { SokosumiNetwork, UserWorkspace } from "@sokosumi/core-client";
import { headers } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { cache } from "react";
import {
  findPreprodWorkspace,
  MAINNET,
  networkFromWorkspaces,
  PREPROD,
  readNetworkChoice,
} from "./network-choice";

export type RequestNetworkStatus =
  | "mainnet"
  | "preprod"
  | "stale"
  | "unavailable";

export interface RequestNetwork {
  network: SokosumiNetwork;
  /** The Workspace the choice names; set only when `network` is Preprod. */
  workspaceId: string | null;
  status?: RequestNetworkStatus;
}

const MAINNET_REQUEST: RequestNetwork = {
  network: MAINNET,
  workspaceId: null,
  status: "mainnet",
};

interface ActiveWorkspaces {
  activeOrganizationId: string | null;
  workspaces: UserWorkspace[];
}

type ActiveWorkspacesRead =
  | { status: "ok"; data: ActiveWorkspaces }
  | { status: "signedOut" | "unavailable" };

async function readActiveWorkspacesResult(): Promise<ActiveWorkspacesRead> {
  try {
    const { readRouteSession } = await import("@/lib/auth/route-session");
    const sessionRead = await readRouteSession();
    if (sessionRead.status !== "authenticated") {
      return {
        status:
          sessionRead.status === "signedOut" ? "signedOut" : "unavailable",
      };
    }
    const [{ createCoreGeneratedClientWithoutNetwork }, { createCoreClient }] =
      await Promise.all([
        import("@/lib/clients/core.client"),
        import("@/lib/clients/core.shared"),
      ]);
    const response = await createCoreClient(
      createCoreGeneratedClientWithoutNetwork,
    ).getMyWorkspaces();
    return {
      status: "ok",
      data: {
        activeOrganizationId:
          sessionRead.session.session.activeOrganizationId ?? null,
        workspaces: response.data.workspaces,
      },
    };
  } catch (error) {
    unstable_rethrow(error);
    return {
      status:
        (error as { status?: unknown })?.status === 401
          ? "signedOut"
          : "unavailable",
    };
  }
}

/**
 * The session's active Workspace and the person's Workspaces, read fresh.
 * Null (never an error) for no session, an unavailable session or a failed
 * Workspaces read. The Workspaces read goes through a client that never sends
 * the Network header, so it cannot ask this decision again. The imports in
 * `readActiveWorkspacesResult` are lazy: `core.client` and the session read
 * both reach this module, and a Mainnet request never needs either.
 */
export async function readActiveWorkspaces(): Promise<ActiveWorkspaces | null> {
  const read = await readActiveWorkspacesResult();
  return read.status === "ok" ? read.data : null;
}

/**
 * The request's Cookie header. With no request to read (a render outside a
 * request scope) there is no cookie, so the answer is Mainnet; a Next control
 * flow signal (it carries a digest) still propagates.
 */
async function readCookieHeader(): Promise<string | null> {
  try {
    return (await headers()).get("cookie");
  } catch (error) {
    if (typeof error === "object" && error !== null && "digest" in error) {
      throw error;
    }
    return null;
  }
}

/**
 * Whether this request is a Preprod request, decided once per request.
 * Without a well-formed `preprod:<uuid>` cookie it answers Mainnet before any
 * other read; with one it asks Core (rows 2 and 3 of the slice's state table)
 * and returns `network: "mainnet"` with `status: "stale"` when not permitted
 * or `status: "unavailable"` on read failures.
 */
export const getRequestNetwork = cache(async (): Promise<RequestNetwork> => {
  const choice = readNetworkChoice(await readCookieHeader());
  if (!choice) return MAINNET_REQUEST;

  const read = await readActiveWorkspacesResult();
  if (read.status !== "ok") {
    return read.status === "signedOut"
      ? MAINNET_REQUEST
      : { network: MAINNET, workspaceId: null, status: "unavailable" };
  }
  return networkFromWorkspaces(
    choice,
    read.data.activeOrganizationId,
    read.data.workspaces,
  ) === PREPROD
    ? { network: PREPROD, workspaceId: choice.workspaceId, status: "preprod" }
    : { network: MAINNET, workspaceId: null, status: "stale" };
});

type Shared = { workspaces: readonly UserWorkspace[] } | null;
const workspacesSlot = cache((): { read?: Promise<Shared> } => ({}));

export function shareRequestWorkspaces<T extends Shared>(read: Promise<T>) {
  workspacesSlot().read ??= read.catch(() => null);
  return read;
}

/** Current Network when this request already proved active-Workspace Preprod access, else null. */
export async function getNotFoundOfferNetwork(
  session: { session: { activeOrganizationId?: string | null } } | null,
): Promise<SokosumiNetwork | null> {
  if (!session) return null;
  const { status } = await getRequestNetwork();
  if (status === "preprod") return PREPROD;
  const data = status === "mainnet" ? await workspacesSlot().read : null;
  const orgId = session.session.activeOrganizationId ?? null;
  return data && findPreprodWorkspace(orgId, data.workspaces) ? MAINNET : null;
}
