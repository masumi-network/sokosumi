"use server";

import { err, type Result } from "neverthrow";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { getEnvSecrets } from "@/config/env.secrets";
import {
  type ActionResultDto,
  toActionResult,
} from "@/lib/actions/action-result";
import type { ActionError } from "@/lib/actions/errors/action-error";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import { sanitizeAuthRedirectPath } from "@/lib/auth/auth.utils";
import {
  findPreprodWorkspace,
  formatNetworkChoice,
  MAINNET,
  NETWORK_COOKIE_NAME,
  PREPROD,
} from "@/lib/network/network-choice";
import { readActiveWorkspaces } from "@/lib/network/request-network.server";

interface SetNetworkInput {
  network: string;
  returnTo?: string | undefined;
}

async function requestOrigin(): Promise<string> {
  const requestHeaders = await headers();
  const host =
    requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host");
  const protocol = requestHeaders.get("x-forwarded-proto") ?? "https";
  return host ? `${protocol}://${host}` : "https://localhost.invalid";
}

/**
 * Writes or clears the Network choice, then navigates. Preprod is written
 * only after Core, read now, says the person may use it in the active
 * Workspace; the cookie names that Workspace.
 */
export async function setNetworkAction(
  input: SetNetworkInput,
): Promise<ActionResultDto<never, ActionError>> {
  const { network, returnTo } = input;
  const store = await cookies();

  if (network === MAINNET) {
    store.delete({ name: NETWORK_COOKIE_NAME, path: "/" });
  } else if (network === PREPROD) {
    const read = await readActiveWorkspaces();
    const workspace = read
      ? findPreprodWorkspace(read.activeOrganizationId, read.workspaces)
      : null;
    if (!workspace) {
      const refusal: Result<never, ActionError> = err({
        code: CommonErrorCode.UNAUTHORIZED,
      });
      return toActionResult(refusal);
    }

    const env = getEnvSecrets();
    store.set({
      name: NETWORK_COOKIE_NAME,
      value: formatNetworkChoice(workspace.id),
      // The browser Core client re-reads it on every request.
      httpOnly: false,
      sameSite: "lax",
      path: "/",
      secure:
        env.NODE_ENV === "production" ||
        env.VERCEL_ENV === "production" ||
        env.VERCEL_ENV === "preview",
    });
  } else {
    const refusal: Result<never, ActionError> = err({
      code: CommonErrorCode.BAD_INPUT,
    });
    return toActionResult(refusal);
  }

  redirect(
    sanitizeAuthRedirectPath(
      typeof returnTo === "string" ? returnTo : undefined,
      "/",
      await requestOrigin(),
    ),
  );
}
