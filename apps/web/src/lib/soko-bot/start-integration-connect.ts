import type { ConnectSokoBotIntegrationRequest } from "@sokosumi/core-client";
import {
  type ActionError,
  toActionRejectionError,
} from "@/lib/actions/errors/action-error";
import { connectSokoBotIntegrationAction } from "@/lib/actions/soko-bot/action";
import { sanitizeAuthRedirectPath } from "@/lib/auth/auth.utils";
import { rememberComposioBotId } from "@/lib/composio/oauth-popup-protocol";
import {
  INTEGRATION_RETURN_TO_PARAM,
  SOKO_BOT_ID_PARAM,
} from "@/lib/soko-bot/bot-id-param";
import { SOKO_BOT_ROUTE, sokoBotConsoleRoute } from "@/lib/soko-bot/constants";

interface StartSokoBotConnectOptions {
  /** A shared bot; the caller's own bot when absent. */
  botId?: string | null;
  /** Same-origin path to land on after OAuth instead of the console. */
  returnTo?: string;
  githubAccess?: ConnectSokoBotIntegrationRequest["githubAccess"];
}

/**
 * Sends the tab to Composio to connect `provider` for one bot: a shared bot
 * by id, or the caller's own bot when `botId` is absent. Every connect goes
 * through here, so the stored target is always this connect's, never one
 * left by an abandoned attempt. Returns the error when Core refuses or the
 * action never answers (a dropped network), so every caller can re-enable
 * its buttons instead of the throw reaching an error boundary.
 */
export async function startSokoBotConnect(
  provider: string,
  { botId, returnTo, githubAccess }: StartSokoBotConnectOptions = {},
): Promise<ActionError | null> {
  // Chat and Connections links must go through the choice before OAuth.
  if (provider.trim().toLowerCase() === "github") {
    if (!githubAccess) {
      const choice = new URLSearchParams({ connect: "github" });
      if (returnTo)
        choice.set(
          INTEGRATION_RETURN_TO_PARAM,
          sanitizeAuthRedirectPath(returnTo, sokoBotConsoleRoute(botId)),
        );
      window.location.assign(`${sokoBotConsoleRoute(botId)}?${choice}`);
      return null;
    }
    const choice = new URLSearchParams(window.location.search);
    if (choice.get("connect") === "github") {
      const next = choice.get(INTEGRATION_RETURN_TO_PARAM);
      if (next)
        returnTo ??= sanitizeAuthRedirectPath(next, sokoBotConsoleRoute(botId));
    }
  }
  const returnUrl = new URL(
    `${SOKO_BOT_ROUTE}/integrations/return`,
    window.location.origin,
  );
  returnUrl.searchParams.set("provider", provider);
  if (botId) returnUrl.searchParams.set(SOKO_BOT_ID_PARAM, botId);
  if (returnTo) {
    returnUrl.searchParams.set(INTEGRATION_RETURN_TO_PARAM, returnTo);
  }
  const result = await connectSokoBotIntegrationAction({
    provider,
    returnUrl: returnUrl.toString(),
    ...(githubAccess ? { githubAccess } : {}),
    botId: botId ?? undefined,
  }).catch((error: unknown) => ({
    ok: false as const,
    error: toActionRejectionError(error),
  }));
  if (!result.ok) return result.error;
  rememberComposioBotId(botId);
  window.location.assign(result.value.redirectUrl);
  return null;
}
