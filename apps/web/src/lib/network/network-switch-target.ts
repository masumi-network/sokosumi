import type { SokosumiNetwork } from "@sokosumi/core-client";
import { sanitizeAuthRedirectPath } from "@/lib/auth/auth.utils";
import { PREPROD } from "./network-choice";

const AGENT_LIST_SUBPATHS = new Set(["soko-bots", "coworkers"]);

/** Resolves where a Network switch lands: Agent/Job details go to `/agents`, Billing on Preprod to `/history`. */
export function resolveNetworkSwitchTarget(
  returnTo: string | undefined,
  targetNetwork: SokosumiNetwork,
  origin: string,
  preserveDetail = false,
): string {
  const safePath = sanitizeAuthRedirectPath(returnTo, "/", origin);
  const { pathname } = new URL(safePath, origin);
  const segment = preserveDetail
    ? undefined
    : /^\/agents\/([^/]+)/.exec(pathname)?.[1];
  if (segment && !AGENT_LIST_SUBPATHS.has(segment)) return "/agents";
  if (targetNetwork === PREPROD && /^\/billing(?:\/|$)/.test(pathname))
    return "/history";
  return safePath;
}
