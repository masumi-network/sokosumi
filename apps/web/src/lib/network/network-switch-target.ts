import type { SokosumiNetwork } from "@sokosumi/core-client";
import { sanitizeAuthRedirectPath } from "@/lib/auth/auth.utils";
import { PREPROD } from "./network-choice";

/** Resolves where a Network switch lands: Agent/Job details go to `/agents`, Billing on Preprod to `/history`. */
export function resolveNetworkSwitchTarget(
  returnTo: string | undefined,
  targetNetwork: SokosumiNetwork,
  origin: string,
): string {
  const safePath = sanitizeAuthRedirectPath(returnTo, "/", origin);
  const { pathname } = new URL(safePath, origin);
  if (/^\/agents\/[^/]+/.test(pathname)) return "/agents";
  if (targetNetwork === PREPROD && /^\/billing(?:\/|$)/.test(pathname)) {
    return "/history";
  }
  return safePath;
}
