"use server";

import { err, type Result } from "neverthrow";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getEnvPublicConfig } from "@/config/env.public";
import { getEnvSecrets } from "@/config/env.secrets";
import {
  type ActionResultDto,
  toActionResult,
} from "@/lib/actions/action-result";
import type { ActionError } from "@/lib/actions/errors/action-error";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import {
  findPreprodWorkspace,
  formatNetworkChoice,
  MAINNET,
  NETWORK_COOKIE_NAME,
  PREPROD,
} from "@/lib/network/network-choice";
import { resolveNetworkSwitchTarget } from "@/lib/network/network-switch-target";
import { readActiveWorkspaces } from "@/lib/network/request-network.server";

interface SetNetworkInput {
  network: string;
  returnTo?: string | undefined;
  preserveDetail?: boolean | undefined;
}

/** The redirect target comes from the application's configured origin. */
function configuredOrigin(): string {
  return new URL(getEnvPublicConfig().NEXT_PUBLIC_SOKOSUMI_URL).origin;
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
    resolveNetworkSwitchTarget(
      typeof returnTo === "string" ? returnTo : undefined,
      network,
      configuredOrigin(),
      network === MAINNET && input.preserveDetail === true,
    ),
  );
}
