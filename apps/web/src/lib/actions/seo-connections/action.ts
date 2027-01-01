"use server";

import type {
  ConnectSeoConnectionResponse,
  SeoConnectionStatus,
  SeoGithubChange,
  SeoGithubSettings,
} from "@sokosumi/core-client";
import { err, ok } from "neverthrow";
import { z } from "zod";
import {
  type ActionResultDto,
  toActionResult,
} from "@/lib/actions/action-result";
import type { ActionError } from "@/lib/actions/errors/action-error";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import {
  CoreApiRequestError,
  toCoreApiActionError,
} from "@/lib/clients/core.client";
import {
  seoConnectionProviderSchema,
  seoGoogleProviderSchema,
  seoKeyProviderSchema,
} from "@/lib/seo/connection-provider";
import { seoConnectionService } from "@/lib/services/seo-connection.service";
import { sokoBotService } from "@/lib/services/soko-bot.service";
import {
  type AuthenticatedRequest,
  withSession,
} from "@/middleware/auth-middleware";

interface ProviderRequest extends AuthenticatedRequest {
  provider: unknown;
  viewerId: unknown;
  organizationId: unknown;
}
function viewerChanged(
  params: Omit<ProviderRequest, "provider"> & {
    session: NonNullable<AuthenticatedRequest["session"]>;
  },
) {
  return (
    params.viewerId !== params.session.user.id ||
    params.organizationId !==
      (params.session.session.activeOrganizationId ?? null)
  );
}
const changedViewer = {
  code: CommonErrorCode.UNAUTHORIZED,
  status: 409,
  kind: "seo_viewer_changed",
};
function connectionActionError(error: unknown): ActionError {
  return {
    ...toCoreApiActionError(error),
    ...(error instanceof CoreApiRequestError ? { status: error.status } : {}),
  };
}
export const connectSeoStatisticsAction = withSession<
  ProviderRequest & { callbackUrl: unknown },
  ActionResultDto<ConnectSeoConnectionResponse, ActionError>
>(async (params) => {
  if (viewerChanged(params)) return toActionResult(err(changedViewer));
  const { provider, callbackUrl } = params;
  const parsed = seoGoogleProviderSchema.safeParse(provider);
  const callback = z.url().safeParse(callbackUrl);
  if (!parsed.success || !callback.success)
    return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
  try {
    return toActionResult(
      ok(await seoConnectionService.connect(parsed.data, callback.data)),
    );
  } catch (error) {
    return toActionResult(err(connectionActionError(error)));
  }
});
export const finalizeSeoStatisticsAction = withSession<
  ProviderRequest & { connectionId?: unknown; sessionUri?: unknown },
  ActionResultDto<SeoConnectionStatus, ActionError>
>(async (params) => {
  if (viewerChanged(params)) return toActionResult(err(changedViewer));
  const { provider, connectionId, sessionUri } = params;
  const parsed = seoGoogleProviderSchema.safeParse(provider);
  const input = z
    .object({
      connectionId: z.string().min(1).max(200).optional(),
      sessionUri: z.string().min(1).max(8_192).optional(),
    })
    .refine((value) => Boolean(value.connectionId || value.sessionUri))
    .safeParse({ connectionId, sessionUri });
  if (!parsed.success || !input.success)
    return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
  try {
    return toActionResult(
      ok(
        await seoConnectionService.finalize(
          parsed.data,
          input.data.connectionId,
          input.data.sessionUri,
        ),
      ),
    );
  } catch (error) {
    return toActionResult(err(connectionActionError(error)));
  }
});
/** The key goes to Core only. Nothing here logs it or returns it. */
export const saveSeoConnectionKeyAction = withSession<
  ProviderRequest & { key: unknown; address?: unknown },
  ActionResultDto<SeoConnectionStatus, ActionError>
>(async (params) => {
  if (viewerChanged(params)) return toActionResult(err(changedViewer));
  const { provider, key, address } = params;
  const parsed = seoKeyProviderSchema.safeParse(provider);
  const input = z
    .object({
      key: z
        .string()
        .trim()
        .regex(/^[\x21-\x7e]{1,4096}$/),
      address: z.string().trim().min(1).max(2_048).optional(),
    })
    .safeParse({ key, address });
  // The same answer as for a key that the provider refuses: both are for the person to correct.
  if (!parsed.success || !input.success)
    return toActionResult(
      err({ code: CommonErrorCode.BAD_INPUT, status: 422 }),
    );
  try {
    return toActionResult(
      ok(await seoConnectionService.saveKey(parsed.data, input.data)),
    );
  } catch (error) {
    return toActionResult(err(connectionActionError(error)));
  }
});
export const disconnectSeoStatisticsAction = withSession<
  ProviderRequest,
  ActionResultDto<{ disconnected: true }, ActionError>
>(async (params) => {
  if (viewerChanged(params)) return toActionResult(err(changedViewer));
  const { provider } = params;
  const parsed = seoConnectionProviderSchema.safeParse(provider);
  if (!parsed.success)
    return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
  try {
    return toActionResult(
      ok(await seoConnectionService.disconnect(parsed.data)),
    );
  } catch (error) {
    return toActionResult(err(connectionActionError(error)));
  }
});

interface PersonalGithubSetup {
  installUrl?: string;
  managed?: boolean;
  needsAssistant?: boolean;
}

async function personalGithubSetup() {
  const { configured, integrations, githubApps, githubManagedAvailable } =
    await sokoBotService.listIntegrations();
  const github = integrations?.find(
    (row) => row.provider === "github" && row.status === "ACTIVE",
  );
  const reader = githubApps?.find((app) => app.access === "read_only");
  return {
    connected:
      !!github &&
      github.githubAccess !== "reconnect" &&
      github.githubAccess !== "unavailable",
    installUrl: configured ? reader?.installUrl : undefined,
    managed: configured && githubManagedAvailable,
  };
}

export const personalGithubAction = withSession<
  AuthenticatedRequest,
  ActionResultDto<PersonalGithubSetup & { connected: boolean }, ActionError>
>(async () => {
  try {
    return toActionResult(ok(await personalGithubSetup()));
  } catch (error) {
    if (error instanceof CoreApiRequestError && error.status === 404) {
      return toActionResult(ok({ needsAssistant: true, connected: false }));
    }
    return toActionResult(err(connectionActionError(error)));
  }
});

export const seoGithubAction = withSession<
  Omit<ProviderRequest, "provider"> & {
    auditId: string;
    change?: SeoGithubChange;
  },
  ActionResultDto<SeoGithubSettings & PersonalGithubSetup, ActionError>
>(async (params) => {
  if (viewerChanged(params)) return toActionResult(err(changedViewer));
  if (!z.uuid().safeParse(params.auditId).success)
    return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
  try {
    const settings = await seoConnectionService.github(
      params.auditId,
      params.change,
    );
    if (
      params.change ||
      settings.accounts.some((account) => account.personal)
    ) {
      return toActionResult(ok(settings));
    }

    // Only the personal connection needs setup. Keep other accounts out of the audit response.
    try {
      const { installUrl, managed } = await personalGithubSetup();
      if (!installUrl && !managed)
        return toActionResult(ok({ ...settings, githubAppConfigured: false }));
      return toActionResult(ok({ ...settings, installUrl, managed }));
    } catch (error) {
      if (error instanceof CoreApiRequestError && error.status === 404) {
        return toActionResult(ok({ ...settings, needsAssistant: true }));
      }
      if (settings.grant || settings.accounts.length)
        return toActionResult(ok(settings));
      throw error;
    }
  } catch (error) {
    return toActionResult(err(connectionActionError(error)));
  }
});
