import type { Prisma } from "@sokosumi/database";
import {
  getSokoBotIntegrationProvider,
  SOKO_BOT_INTEGRATION_PROVIDERS,
} from "@sokosumi/soko-bot";

import { getComposio } from "@/clients/composio.client";
import { ME_SOKO_BOT, memberSokoBot } from "@/helpers/soko-bot-resolver";
import prisma from "@/lib/db/prisma";
import type { GithubAccess } from "@/schemas/soko-bot-integration-auth.schema";
import { isEvalIntegrationAccount } from "@/services/evals/eval-integration-world";
import { requireBot } from "@/services/soko-bot-integration-connection.service";
import { githubApps, githubBotAccess } from "./soko-bot-github.service";

const INTEGRATION_SELECT = {
  id: true,
  composioAccountId: true,
  sokoBot: { select: { userId: true } },
  provider: true,
  name: true,
  logoUrl: true,
  status: true,
  connectedAt: true,
  lastIngestAt: true,
  lastError: true,
} satisfies Prisma.SokoBotIntegrationSelect;

export interface SokoBotIntegrationList {
  configured: boolean;
  githubManagedAvailable?: boolean;
  githubApps: {
    access: Exclude<GithubAccess, "managed_read_only">;
    installUrl: string;
  }[];
  integrations: SokoBotIntegrationView[];
}

export interface SokoBotIntegrationView {
  /** Internal, for Core readers only: the route's schema drops them. */
  id?: string;
  composioAccountId?: string;
  sokoBotId?: string;
  provider: string;
  githubAccess?: Awaited<ReturnType<typeof githubBotAccess>>;
  name: string;
  logoUrl: string | null;
  kinds: readonly string[];
  status: "DISCONNECTED" | "PENDING" | "ACTIVE" | "FAILED" | "REVOKED";
  connectedAt: Date | null;
  lastIngestAt: Date | null;
  lastError: string | null;
}

/** Composio serves every toolkit's logo at a fixed address. */
function composioLogoUrl(provider: string): string {
  return `https://logos.composio.dev/api/${encodeURIComponent(provider)}`;
}

function githubInstallationOptions() {
  return githubApps().map(({ access, slug }) => ({
    access,
    installUrl: `https://github.com/apps/${slug}/installations/new`,
  }));
}

function featuredIntegrations(
  connectedProviders: ReadonlySet<string>,
): SokoBotIntegrationView[] {
  return SOKO_BOT_INTEGRATION_PROVIDERS.filter(
    (provider) => !connectedProviders.has(provider.id),
  ).map((provider) => ({
    provider: provider.id,
    name: provider.name,
    logoUrl: provider.logoUrl || composioLogoUrl(provider.id),
    kinds: provider.kinds,
    status: "DISCONNECTED",
    connectedAt: null,
    lastIngestAt: null,
    lastError: null,
  }));
}

/** The member's own bot's integrations, as the `me` route lists them. */
export async function listSokoBotIntegrations(
  userId: string,
  workspaceId: string,
): Promise<SokoBotIntegrationList> {
  const bot = await requireBot(userId, workspaceId);
  return listSokoBotIntegrationsForBot(bot.id, true);
}

/**
 * The member's own bot's integrations when they have a live personal bot in
 * this workspace, or the disconnected featured list when they do not.
 */
export async function listOptionalSokoBotIntegrations(
  userId: string,
  workspaceId: string,
): Promise<SokoBotIntegrationList> {
  const bot = await memberSokoBot(userId, workspaceId, ME_SOKO_BOT);
  if (!bot) {
    return {
      configured: (await getComposio()) !== null,
      githubApps: githubInstallationOptions(),
      integrations: featuredIntegrations(new Set()),
    };
  }
  return listSokoBotIntegrationsForBot(bot.id, true);
}

/**
 * Every provider, with one bot's connection state; disconnected ones too.
 * A runtime turn lists its own bot's, so a shared bot never shows the
 * member's personal bot.
 */
export async function listSokoBotIntegrationsForBot(
  sokoBotId: string,
  personal = false,
): Promise<SokoBotIntegrationList> {
  const rows = await prisma.sokoBotIntegration.findMany({
    where: { sokoBotId },
    select: INTEGRATION_SELECT,
  });
  const github = rows.find(
    (row) => row.provider === "github" && row.status === "ACTIVE",
  );
  const githubAccess = !github
    ? undefined
    : isEvalIntegrationAccount(github.composioAccountId)
      ? ("read_write" as const)
      : await githubBotAccess(github);
  const connected: SokoBotIntegrationView[] = rows.map((row) => {
    const known = getSokoBotIntegrationProvider(row.provider);
    return {
      id: row.id,
      composioAccountId: row.composioAccountId,
      sokoBotId,
      provider: row.provider,
      ...(row === github ? { githubAccess } : {}),
      name: row.name ?? known?.name ?? row.provider,
      logoUrl: row.logoUrl ?? known?.logoUrl ?? composioLogoUrl(row.provider),
      kinds: known?.kinds ?? [],
      status: row.status,
      connectedAt: row.connectedAt,
      lastIngestAt: row.lastIngestAt,
      lastError: row.lastError,
    };
  });
  // Mail and calendar providers are always offered; everything else comes
  // from the catalog search.
  const featured = featuredIntegrations(
    new Set(rows.map((row) => row.provider)),
  );
  const configured = (await getComposio()) !== null;
  return {
    configured,
    githubManagedAvailable: personal && configured,
    githubApps: githubInstallationOptions(),
    integrations: [...connected, ...featured],
  };
}
