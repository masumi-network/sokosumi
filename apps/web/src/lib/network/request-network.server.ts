import "server-only";

import type { SokosumiNetwork, UserWorkspace } from "@sokosumi/core-client";
import { headers } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { cache } from "react";
import { readCookieValue } from "@/lib/ui-preferences/cookie-header";
import {
  MAINNET,
  NETWORK_COOKIE_NAME,
  networkFromWorkspaces,
  PREPROD,
  parseNetworkChoice,
} from "./network-choice";

export interface RequestNetwork {
  network: SokosumiNetwork;
  /** The Workspace the choice names; set only when `network` is Preprod. */
  workspaceId: string | null;
}

const MAINNET_REQUEST: RequestNetwork = {
  network: MAINNET,
  workspaceId: null,
};

interface ActiveWorkspaces {
  activeOrganizationId: string | null;
  workspaces: UserWorkspace[];
}

/**
 * The session's active Workspace and the person's Workspaces, read fresh.
 * Null (never an error) for no session, an unavailable session or a failed
 * Workspaces read. The Workspaces read goes through a client that never sends
 * the Network header, so it cannot ask this decision again. The imports are
 * lazy: `core.client` and the session read both reach this module, and a
 * Mainnet request never needs either.
 */
export async function readActiveWorkspaces(): Promise<ActiveWorkspaces | null> {
  try {
    const { readRouteSession } = await import("@/lib/auth/route-session");
    const sessionRead = await readRouteSession();
    if (sessionRead.status !== "authenticated") {
      return null;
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
      activeOrganizationId:
        sessionRead.session.session.activeOrganizationId ?? null,
      workspaces: response.data.workspaces,
    };
  } catch (error) {
    unstable_rethrow(error);
    return null;
  }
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
 * and falls back to Mainnet on every failure.
 */
export const getRequestNetwork = cache(async (): Promise<RequestNetwork> => {
  const cookieHeader = await readCookieHeader();
  const choice = parseNetworkChoice(
    cookieHeader ? readCookieValue(cookieHeader, NETWORK_COOKIE_NAME) : null,
  );
  if (!choice) {
    return MAINNET_REQUEST;
  }

  const read = await readActiveWorkspaces();
  return read &&
    networkFromWorkspaces(
      choice,
      read.activeOrganizationId,
      read.workspaces,
    ) === PREPROD
    ? { network: PREPROD, workspaceId: choice.workspaceId }
    : MAINNET_REQUEST;
});
