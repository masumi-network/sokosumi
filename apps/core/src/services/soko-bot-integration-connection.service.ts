import { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { getSokoBotIntegrationProvider } from "@sokosumi/soko-bot";
import { META_ADS_OFFERED } from "@sokosumi/utils";
import { waitUntil } from "@vercel/functions";
import { createError } from "evlog";
import { getComposio } from "@/clients/composio.client";
import { adProviderForToolkit } from "@/config/ads-providers";
import { getEnv } from "@/config/env";
import { socialProviderForToolkit } from "@/config/social-providers";
import {
  isPrismaRecordNotFoundError,
  requireWrittenRow,
} from "@/helpers/prisma";
import { isSharedSokoBot } from "@/helpers/soko-bot-kind";
import { assertSokoBotIntegrationReplace } from "@/helpers/soko-bot-management";
import {
  ME_SOKO_BOT,
  memberSokoBot,
  type SokoBotSelector,
} from "@/helpers/soko-bot-resolver";
import prisma from "@/lib/db/prisma";
import {
  createCoreLogger,
  recordCoreError,
  runAsBackgroundWork,
} from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import type { GithubAccess } from "@/schemas/soko-bot-integration-auth.schema";
import {
  composioEntityId,
  requireComposio,
  SokoBotIntegrationError,
  withComposio,
} from "@/services/composio-integration-tools.service";
import { unsubscribeChanges } from "@/services/connected-calendar-changes";
import { clearStoredCalendar } from "@/services/connected-calendar-store";
import { scheduleContactCapture } from "@/services/contact-capture.service";
import type { SokoBotIntegrationView } from "@/services/soko-bot-integration-list.service";
import { resolveProvider } from "@/services/soko-bot-integrations.service";
import {
  githubApps,
  verifyGithubInstallation,
} from "./soko-bot-github.service";

async function lookupToolkit(
  slug: string,
): Promise<{ name: string; logoUrl: string | null }> {
  const composio = await requireComposio();
  try {
    const toolkit = await withComposio("toolkit", () =>
      composio.toolkits.get(slug),
    );
    return { name: toolkit.name, logoUrl: toolkit.meta?.logo ?? null };
  } catch (error) {
    if (
      error instanceof SokoBotIntegrationError &&
      error.kind === "NOT_FOUND"
    ) {
      return {
        name: getSokoBotIntegrationProvider(slug)?.name ?? slug,
        logoUrl: null,
      };
    }
    throw error;
  }
}

export async function requireBot(
  userId: string,
  workspaceId: string,
  selector: SokoBotSelector = ME_SOKO_BOT,
) {
  const bot = await memberSokoBot(userId, workspaceId, selector);
  if (!bot)
    throw new SokoBotIntegrationError("Soko Bot not found", "NOT_FOUND");
  return bot;
}

/**
 * Composio-managed auth config per toolkit, created on first use. Composio
 * offers no managed auth for some social toolkits (X), so those fall back to
 * the auth config Project socials use.
 */
async function ensureAuthConfigId(
  toolkit: string,
  githubAccess?: GithubAccess,
): Promise<string> {
  const composio = await requireComposio();
  if (toolkit === "github" && githubAccess !== "managed_read_only") {
    const app = githubApps().find(
      (app) => app.access === (githubAccess ?? "read_only"),
    );
    if (!app)
      throw new SokoBotIntegrationError(
        "This GitHub access level is not configured",
        "NOT_CONFIGURED",
      );
    const config = await composio.authConfigs.get(app.authConfigId);
    if (
      config.id !== app.authConfigId ||
      config.toolkit.slug.toLowerCase() !== "github" ||
      config.isComposioManaged !== false ||
      config.status !== "ENABLED"
    ) {
      throw new SokoBotIntegrationError(
        "GitHub requires a dedicated GitHub App configuration",
        "NOT_CONFIGURED",
      );
    }
    return app.authConfigId;
  }
  if (githubAccess && toolkit !== "github")
    throw new SokoBotIntegrationError("GitHub access applies only to GitHub");
  const existing = await composio.authConfigs.list({ toolkit });
  const managed = existing.items.find(
    (item) =>
      item.toolkit.slug.toLowerCase() === toolkit &&
      item.isComposioManaged &&
      (toolkit !== "github" || item.status === "ENABLED"),
  );
  if (managed) return managed.id;
  const social = socialProviderForToolkit(toolkit);
  const socialAuthConfigId = social && getEnv()[social.authConfigEnv];
  if (socialAuthConfigId) return socialAuthConfigId;
  const created = await composio.authConfigs.create(toolkit, {
    type: "use_composio_managed_auth",
    name: `sokosumi-${toolkit}`,
  });
  return created.id;
}

/** Starts OAuth; the owner is sent to `redirectUrl` and comes back to `returnUrl`. */
export async function connectSokoBotIntegration(input: {
  userId: string;
  workspaceId: string;
  provider: string;
  returnUrl: string;
  githubAccess?: GithubAccess;
  selector?: SokoBotSelector;
}): Promise<{ redirectUrl: string }> {
  const provider = resolveProvider(input.provider);
  if (provider.id === "tiktok") {
    throw new SokoBotIntegrationError("Connect TikTok in Project Social");
  }
  const adProvider = adProviderForToolkit(provider.id);
  if (adProvider) {
    if (adProvider.toolkitSlug === "metaads" && !META_ADS_OFFERED) {
      throw new SokoBotIntegrationError("Meta ads are not available yet");
    }
    throw new SokoBotIntegrationError(
      `${adProvider.name} is connected on the Project's Ads page; your Soko Bot uses that account`,
    );
  }
  const bot = await requireBot(input.userId, input.workspaceId, input.selector);
  // Resolving proved the caller reaches a shared bot; it has no owner.
  const sharedBot = isSharedSokoBot(bot);
  if (sharedBot && input.githubAccess === "managed_read_only")
    throw new SokoBotIntegrationError(
      "Managed GitHub access requires a personal assistant",
    );
  const composio = await requireComposio();
  const toolkit = await lookupToolkit(provider.id);
  const authConfigId = await withComposio("auth config", () =>
    ensureAuthConfigId(provider.id, input.githubAccess),
  );
  const request = await withComposio("start OAuth", () =>
    composio.connectedAccounts.link(composioEntityId(bot.id), authConfigId, {
      callbackUrl: input.returnUrl,
      // Replacement authorization must coexist with the selected account.
      // Execution always pins the locally stored connected_account_id.
      allowMultiple: true,
    }),
  );
  try {
    if (!request.redirectUrl) {
      throw new SokoBotIntegrationError("Composio returned no redirect URL");
    }
    const supersededAccountId = await prisma.$transaction(async (tx) => {
      // Serialize persistence with bot deletion, then recheck ownership and
      // liveness. No remote calls run while this row lock is held.
      requireWrittenRow(
        await tx.sokoBot.update({
          where: {
            id: bot.id,
            ...(sharedBot ? {} : { userId: input.userId }),
            workspaceId: input.workspaceId,
            archivedAt: null,
            deletedAt: null,
          },
          data: { updatedAt: new Date() },
          select: { id: true },
        }),
      );
      // Finalization and disconnect write this row too. Lock it before
      // deciding which pending account the committed replacement supersedes.
      await tx.$queryRaw`
        SELECT "id" FROM ${sharedTable("soko_bot_integration")}
        WHERE "sokoBotId" = ${bot.id}::uuid AND "provider" = ${provider.id}
        FOR UPDATE
      `;
      const previous = await tx.sokoBotIntegration.findUnique({
        where: {
          sokoBotId_provider: { sokoBotId: bot.id, provider: provider.id },
        },
        select: {
          composioAccountId: true,
          pendingComposioAccountId: true,
          connectorUserId: true,
        },
      });
      if (previous) {
        await assertSokoBotIntegrationReplace(
          input.userId,
          bot,
          previous.connectorUserId,
          tx,
        );
      }
      await tx.sokoBotIntegration.upsert({
        where: {
          sokoBotId_provider: { sokoBotId: bot.id, provider: provider.id },
        },
        create: {
          sokoBotId: bot.id,
          provider: provider.id,
          name: toolkit.name,
          logoUrl: toolkit.logoUrl,
          composioAccountId: request.id,
          status: "PENDING",
          connectorUserId: input.userId,
        },
        update: {
          // The latest persisted attempt wins. Until it succeeds, keep the selected
          // account and its status usable, even if the owner abandons this flow.
          pendingComposioAccountId: request.id,
          name: toolkit.name,
          logoUrl: toolkit.logoUrl,
        },
      });
      const pending = previous?.pendingComposioAccountId;
      return pending &&
        pending !== previous.composioAccountId &&
        pending !== request.id
        ? pending
        : null;
    });
    if (supersededAccountId) {
      await composio.connectedAccounts
        .delete(supersededAccountId)
        .catch(() => undefined);
    }
    return { redirectUrl: request.redirectUrl };
  } catch (error) {
    // Clean up this new authorization if its response is unusable or its
    // persistence fails, including when bot deletion wins the race.
    await composio.connectedAccounts.delete(request.id).catch(() => undefined);
    throw error;
  }
}

/** After the OAuth round-trip: ask Composio whether the account is live. */
export async function finalizeSokoBotIntegration(input: {
  userId: string;
  workspaceId: string;
  provider: string;
  /**
   * The account Composio just verified for this caller. When set, only that
   * account may be promoted, so a connect attempt that raced in after the
   * verification cannot be promoted on its behalf.
   */
  expectedComposioAccountId?: string;
  selector?: SokoBotSelector;
}): Promise<SokoBotIntegrationView["status"]> {
  const provider = resolveProvider(input.provider);
  const bot = await requireBot(input.userId, input.workspaceId, input.selector);
  const row = await prisma.sokoBotIntegration.findUnique({
    where: { sokoBotId_provider: { sokoBotId: bot.id, provider: provider.id } },
    select: {
      id: true,
      composioAccountId: true,
      pendingComposioAccountId: true,
      connectorUserId: true,
    },
  });
  if (!row) throw new SokoBotIntegrationError("Not connected", "NOT_FOUND");
  const composio = await requireComposio();
  const verified = input.expectedComposioAccountId;
  if (
    verified &&
    verified !== row.composioAccountId &&
    verified !== row.pendingComposioAccountId
  ) {
    throw new SokoBotIntegrationError(
      "Connection changed; retry finalizing OAuth",
    );
  }
  // A second Connect click starts another attempt, while the owner may sign
  // in through the first one: the attempt Composio verified wins.
  const accountId =
    verified ?? row.pendingComposioAccountId ?? row.composioAccountId;
  const replacing = accountId !== row.composioAccountId;
  const abandoned =
    row.pendingComposioAccountId && row.pendingComposioAccountId !== accountId
      ? row.pendingComposioAccountId
      : null;
  if (replacing) {
    await assertSokoBotIntegrationReplace(
      input.userId,
      bot,
      row.connectorUserId,
    );
  }
  const account = await withComposio("account status", () =>
    composio.connectedAccounts.get(accountId),
  );
  if (
    account.id !== accountId ||
    account.toolkit.slug.toLowerCase() !== provider.id
  ) {
    throw new SokoBotIntegrationError(
      "Composio account does not match the provider",
    );
  }
  const status =
    account.status === "ACTIVE" && !account.isDisabled
      ? "ACTIVE"
      : account.status === "INITIALIZING" || account.status === "INITIATED"
        ? "PENDING"
        : account.status === "REVOKED"
          ? "REVOKED"
          : "FAILED";
  if (
    provider.id === "github" &&
    status === "ACTIVE" &&
    !(await withComposio("GitHub installation", () =>
      verifyGithubInstallation(
        account,
        composioEntityId(bot.id),
        !isSharedSokoBot(bot),
      ),
    ))
  ) {
    throw new SokoBotIntegrationError(
      "Install the selected GitHub App and review its repository permissions before connecting.",
    );
  }
  // A failed/pending replacement must not disable the working selection.
  if (row.pendingComposioAccountId && status !== "ACTIVE") return status;
  // A calendar reconnected to another account starts its stored copy over:
  // the old account's events go in the same transaction as the switch.
  const updated = await prisma.$transaction(async (tx) => {
    const switched = await tx.sokoBotIntegration.updateMany({
      where: {
        id: row.id,
        composioAccountId: row.composioAccountId,
        pendingComposioAccountId: row.pendingComposioAccountId,
      },
      data: {
        status,
        ...(status === "ACTIVE" ? { connectedAt: new Date() } : {}),
        lastError:
          status === "FAILED" || status === "REVOKED"
            ? (account.statusReason ?? account.status)
            : null,
        ...(status === "ACTIVE" ? { lastErrorAt: null } : {}),
        ...(abandoned ? { pendingComposioAccountId: null } : {}),
        ...(replacing
          ? {
              composioAccountId: accountId,
              pendingComposioAccountId: null,
              // The replacement is the finalizing member's account now.
              connectorUserId: input.userId,
              cursor: Prisma.DbNull,
              lastIngestAt: null,
            }
          : {}),
      },
    });
    if (replacing && switched.count > 0)
      await clearStoredCalendar([row.id], tx);
    return switched;
  });
  if (updated.count === 0) {
    throw new SokoBotIntegrationError(
      "Connection changed; retry finalizing OAuth",
    );
  }
  // Contacts start filling from this account: a new account gets a fresh
  // 12-month backfill on the next capture run.
  if (status === "ACTIVE")
    await scheduleContactCapture({
      integrationId: row.id,
      provider: provider.id,
      reset: replacing,
    }).catch((error: unknown) => {
      // Awaited inside the finalize request: its event carries this.
      recordCoreError(
        { operation: "soko_bot_integration_finalize" },
        {
          message:
            "Connected an app but could not schedule its contact capture",
          why: "Scheduling the capture failed",
          fix: "The app is connected. Contacts from it start filling once a capture is scheduled; reconnect the app, or schedule the capture for this integration by hand.",
          cause: error,
        },
        { integration: { id: row.id, provider: provider.id } },
      );
    });
  // The request that needed this app is finished now, without asking again.
  if (status === "ACTIVE")
    waitUntil(
      runAsBackgroundWork(() =>
        import("@/services/soko-bot-watches.service")
          .then(({ followUpConnectedApp }) =>
            followUpConnectedApp(bot.id, provider.id),
          )
          .catch((error: unknown) => {
            // After the response: its own event.
            const log = createCoreLogger({
              operation: "soko_bot_app_connected_follow_up",
              sokoBot: { id: bot.id },
              integration: { provider: provider.id },
            });
            log.error(
              createError({
                message:
                  "Could not resume the Soko Bot request that waited for this app",
                why: "The follow-up threw",
                fix: "The app is connected; the owner can ask the bot again. The wait expires on its own.",
              }),
              // Only safe fields: the follow-up runs a turn on the user's request.
              { failure: messageSafeErrorFields(error) },
            );
            log.emit();
          }),
      ),
    );
  // Preserve the existing replacement policy, but only revoke after the new
  // account is active and persisted. Never delete unrelated upstream accounts.
  if (replacing)
    await unsubscribeChanges([
      { provider: provider.id, composioAccountId: row.composioAccountId },
    ]);
  for (const unused of [replacing ? row.composioAccountId : null, abandoned]) {
    if (unused)
      await composio.connectedAccounts.delete(unused).catch(() => undefined);
  }
  return status;
}

/** Any member who reaches the bot may disconnect, whoever connected it. */
export async function disconnectSokoBotIntegration(input: {
  userId: string;
  workspaceId: string;
  provider: string;
  selector?: SokoBotSelector;
}): Promise<void> {
  const provider = resolveProvider(input.provider);
  const bot = await requireBot(input.userId, input.workspaceId, input.selector);
  // Delete-and-return captures the latest IDs atomically. A later connect
  // creates a new row, which this disconnect must not erase after remote I/O.
  const row = await prisma.sokoBotIntegration
    .delete({
      where: {
        sokoBotId_provider: { sokoBotId: bot.id, provider: provider.id },
      },
      select: { composioAccountId: true, pendingComposioAccountId: true },
    })
    .catch((error: unknown) => {
      if (isPrismaRecordNotFoundError(error)) return null;
      throw error;
    });
  if (!row) return;
  await unsubscribeChanges([
    { provider: provider.id, composioAccountId: row.composioAccountId },
  ]);
  const composio = await getComposio();
  if (composio) {
    for (const accountId of new Set([
      row.composioAccountId,
      row.pendingComposioAccountId,
    ])) {
      if (accountId)
        await composio.connectedAccounts
          .delete(accountId)
          .catch(() => undefined);
    }
  }
}
