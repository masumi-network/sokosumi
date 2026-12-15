import { NETWORK_QUERY_PARAM } from "@sokosumi/utils";
import { type NextRequest, NextResponse } from "next/server";

import { readRouteSession } from "@/lib/auth/route-session";
import { buildCoreChatProxyHeaders } from "@/lib/clients/utils/build-core-chat-proxy-headers";
import { getServerCoreApiBaseUrl } from "@/lib/clients/utils/core-api-base-url";
import {
  findPreprodWorkspace,
  MAINNET,
  NETWORK_HEADER,
  PREPROD,
} from "@/lib/network/network-choice";
import { readActiveWorkspaces } from "@/lib/network/request-network.server";

/** The only query parameters Core's export route declares. */
const FORWARDED_PARAMS = [
  "from",
  "to",
  "q",
  "scope",
  "types",
  "projectId",
  "coworkerId",
  "taskId",
];

/**
 * Download the credit ledger as CSV.
 *
 * A same-origin pass-through, like the drive file route: Core builds the file
 * and checks access, web keeps the browser from needing a Core credential.
 * Streamed, so a 70k-row account never sits in this function's memory.
 */
export async function GET(request: NextRequest) {
  const sessionRead = await readRouteSession();
  if (sessionRead.status === "signedOut") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (sessionRead.status === "unavailable") {
    return NextResponse.json({ error: "Unavailable" }, { status: 503 });
  }

  const networkParam = request.nextUrl.searchParams.get(NETWORK_QUERY_PARAM);
  if (networkParam && networkParam !== MAINNET && networkParam !== PREPROD) {
    return NextResponse.json({ error: "Invalid network" }, { status: 400 });
  }

  const upstreamHeaders = buildCoreChatProxyHeaders(request.headers);
  if (networkParam === PREPROD) {
    const active = await readActiveWorkspaces();
    if (!active) {
      return NextResponse.json({ error: "Unavailable" }, { status: 503 });
    }
    if (!findPreprodWorkspace(active.activeOrganizationId, active.workspaces)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    upstreamHeaders.set(NETWORK_HEADER, PREPROD);
  }

  const forwarded = new URLSearchParams();
  for (const key of FORWARDED_PARAMS) {
    const value = request.nextUrl.searchParams.get(key);
    if (value) forwarded.set(key, value);
  }

  const base = getServerCoreApiBaseUrl().replace(/\/$/, "");

  try {
    const upstream = await fetch(
      `${base}/transactions/export?${forwarded.toString()}`,
      { headers: upstreamHeaders, cache: "no-store" },
    );

    if (!upstream.ok || !upstream.body) {
      const status =
        upstream.status === 400 || upstream.status === 422
          ? 400
          : networkParam === PREPROD && upstream.status === 403
            ? 403
            : 502;
      return NextResponse.json({ error: "Export failed" }, { status });
    }

    const upstreamNetwork =
      networkParam === PREPROD ? upstream.headers.get(NETWORK_HEADER) : null;
    return new NextResponse(upstream.body, {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition":
          upstream.headers.get("content-disposition") ??
          'attachment; filename="transactions.csv"',
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        ...(upstreamNetwork ? { [NETWORK_HEADER]: upstreamNetwork } : {}),
      },
    });
  } catch (error) {
    console.error("Failed to stream transactions export", error);
    return NextResponse.json({ error: "Unavailable" }, { status: 503 });
  }
}
