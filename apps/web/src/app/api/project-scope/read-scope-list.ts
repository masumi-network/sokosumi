import { NextResponse } from "next/server";
import {
  coreSessionUnavailableJson,
  readRouteSession,
} from "@/lib/auth/route-session";
import { CoreApiRequestError } from "@/lib/clients/core.client";
import { NETWORK_HEADER, PREPROD } from "@/lib/network/network-choice";
import { getRequestNetwork } from "@/lib/network/request-network.server";

/**
 * A switcher list read for a Route Handler: server actions run one at a time
 * per session, so the page and Pinned reads queued behind each other. The
 * reply names the workspace it was read in, so the browser can drop rows
 * from a workspace it has already left.
 */
export async function readScopeList<T>(
  read: () => Promise<T>,
): Promise<NextResponse> {
  const sessionRead = await readRouteSession();
  if (sessionRead.status === "unavailable") {
    return coreSessionUnavailableJson("Projects unavailable", sessionRead);
  }
  if (sessionRead.status === "signedOut") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { session } = sessionRead;
  try {
    const { network } = await getRequestNetwork();
    return NextResponse.json(
      {
        scope: {
          userId: session.user.id,
          organizationId: session.session.activeOrganizationId ?? null,
        },
        data: await read(),
      },
      {
        headers: {
          "Cache-Control": "no-store",
          ...(network === PREPROD ? { [NETWORK_HEADER]: PREPROD } : {}),
        },
      },
    );
  } catch (error) {
    const status =
      error instanceof CoreApiRequestError && error.status ? error.status : 502;
    return NextResponse.json({ error: "Projects unavailable" }, { status });
  }
}
