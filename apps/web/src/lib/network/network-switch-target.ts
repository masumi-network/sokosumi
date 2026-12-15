import type { SokosumiNetwork } from "@sokosumi/core-client";
import { NETWORK_QUERY_PARAM } from "@sokosumi/utils";
import { sanitizeAuthRedirectPath } from "@/lib/auth/auth.utils";
import { PREPROD } from "./network-choice";

const AGENT_LIST_SUBPATHS = new Set(["soko-bots", "coworkers"]);

export function isMainnetOnlyPath(pathname: string): boolean {
  return /^\/(?:billing|seo|studio|competitors)(?:\/|$)/.test(pathname);
}

export function stripNetworkQuery(path: string, origin: string): string {
  const url = new URL(path, origin);
  if (!url.searchParams.has(NETWORK_QUERY_PARAM)) return path;
  url.searchParams.delete(NETWORK_QUERY_PARAM);
  return `${url.pathname}${url.search}${url.hash}`;
}

/** Resolves where a Network switch lands: Agent/Job details go to `/agents`, Billing on Preprod to `/history`. */
export function resolveNetworkSwitchTarget(
  returnTo: string | undefined,
  targetNetwork: SokosumiNetwork,
  origin: string,
  preserveDetail = false,
): string {
  const safePath = stripNetworkQuery(
    sanitizeAuthRedirectPath(returnTo, "/", origin),
    origin,
  );
  const { pathname } = new URL(safePath, origin);
  const segment = preserveDetail
    ? undefined
    : /^\/agents\/([^/]+)/.exec(pathname)?.[1];
  if (segment && !AGENT_LIST_SUBPATHS.has(segment)) return "/agents";
  if (targetNetwork === PREPROD && /^\/billing(?:\/|$)/.test(pathname))
    return "/history";
  return safePath;
}
