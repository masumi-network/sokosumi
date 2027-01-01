import { z } from "zod";
import { getComposio } from "@/clients/composio.client";
import { getEnv } from "@/config/env";
import prisma from "@/lib/db/prisma";
import type { GithubAccess } from "@/schemas/soko-bot-integration-auth.schema";

interface GithubApp {
  access: Exclude<GithubAccess, "managed_read_only">;
  slug: string;
  authConfigId: string;
}

export function githubApps(): GithubApp[] {
  const {
    GITHUB_READ_ONLY_APP_SLUG: reader,
    GITHUB_READ_WRITE_APP_SLUG: writer,
    COMPOSIO_GITHUB_READ_ONLY_AUTH_CONFIG_ID: readId,
    COMPOSIO_GITHUB_READ_WRITE_AUTH_CONFIG_ID: writeId,
  } = getEnv();
  // Never offer write as the only option or let two labels share a grant.
  if (!reader || !readId || reader === writer || readId === writeId) return [];
  const apps: GithubApp[] = [
    { access: "read_only", slug: reader, authConfigId: readId },
  ];
  if (writer && writeId)
    apps.push({ access: "read_write", slug: writer, authConfigId: writeId });
  return apps;
}

interface GithubAccount {
  id: string;
  status: string;
  isDisabled: boolean;
  toolkit: { slug: string };
  authConfig: { id: string; isComposioManaged: boolean; isDisabled: boolean };
}

function githubAppForAccount(account: GithubAccount) {
  if (
    account.status !== "ACTIVE" ||
    account.isDisabled ||
    account.toolkit.slug.toLowerCase() !== "github" ||
    account.authConfig.isDisabled !== false
  )
    return;
  if (account.authConfig.isComposioManaged === true)
    return { access: "managed_read_only" as const };
  if (account.authConfig.isComposioManaged !== false) return;
  return githubApps().find((app) => app.authConfigId === account.authConfig.id);
}

// Read the selected account, never the pending replacement or a browser claim.
export async function githubAccountAccess(
  accountId: string,
): Promise<GithubAccess | "reconnect" | "unavailable"> {
  const composio = await getComposio();
  if (!composio) return "unavailable";
  try {
    const account = await composio.connectedAccounts.get(accountId, {
      signal: AbortSignal.timeout(5000),
    });
    if (account.id !== accountId) return "reconnect";
    return githubAppForAccount(account)?.access ?? "reconnect";
  } catch {
    return "unavailable";
  }
}

/** Shared bots cannot use a managed OAuth grant, even if it is still active. */
export async function githubBotAccess(integration: {
  composioAccountId: string;
  sokoBot: { userId: string | null };
}) {
  const access = await githubAccountAccess(integration.composioAccountId);
  return access === "managed_read_only" && !integration.sokoBot.userId
    ? "reconnect"
    : access;
}

/** GitHub OAuth can succeed even if the user never installed the app. */
export async function verifyGithubInstallation(
  account: GithubAccount,
  userId: string,
  personal: boolean,
): Promise<boolean> {
  const app = githubAppForAccount(account);
  const composio = await getComposio();
  if (!app || !composio) return false;
  if (app.access === "managed_read_only") return personal;
  const level = z.literal(app.access === "read_only" ? "read" : "write");
  const installationsSchema = z.object({
    total_count: z.number().int().positive(),
    installations: z
      .array(
        z.object({
          app_slug: z.literal(app.slug),
          suspended_at: z.string().nullable().optional(),
          permissions: z.strictObject({
            metadata: z.literal("read"),
            contents: level,
            issues: level,
            pull_requests: level,
          }),
        }),
      )
      .min(1),
  });
  const signal = AbortSignal.timeout(10000);
  let active = false;
  let checked = 0;
  for (let page = 1; ; page++) {
    const response = await composio.tools.proxyExecute(
      {
        connectedAccountId: account.id,
        userId,
        method: "GET",
        endpoint: "/user/installations",
        parameters: [
          { in: "query", name: "per_page", value: 100 },
          { in: "query", name: "page", value: page },
        ],
      },
      { signal },
    );
    const parsed = installationsSchema.safeParse(response.data);
    if (response.status !== 200 || !parsed.success) return false;
    const { installations, total_count } = parsed.data;
    active ||= installations.some((installation) => !installation.suspended_at);
    checked += installations.length;
    if (checked >= total_count) return checked === total_count && active;
  }
}

// Keep discovery and direct execution on the same repository operations.
// Never expose app installation management, arbitrary GraphQL or account tools.
const reads = new Set([
  "GITHUB_LIST_REPOSITORIES_FOR_THE_AUTHENTICATED_USER",
  "GITHUB_GET_A_REPOSITORY",
  "GITHUB_GET_A_REPOSITORY_README",
  "GITHUB_GET_REPOSITORY_CONTENT",
  "GITHUB_GET_RAW_REPOSITORY_CONTENT",
  "GITHUB_GET_A_BLOB",
  "GITHUB_GET_A_TREE",
  "GITHUB_GET_A_REFERENCE",
  "GITHUB_LIST_BRANCHES",
  "GITHUB_GET_A_BRANCH",
  "GITHUB_LIST_COMMITS",
  "GITHUB_GET_A_COMMIT",
  "GITHUB_COMPARE_TWO_COMMITS",
  "GITHUB_SEARCH_CODE",
  "GITHUB_LIST_REPOSITORY_ISSUES",
  "GITHUB_GET_AN_ISSUE",
  "GITHUB_LIST_ISSUE_COMMENTS",
  "GITHUB_GET_AN_ISSUE_COMMENT",
  "GITHUB_SEARCH_ISSUES_AND_PULL_REQUESTS",
  "GITHUB_FIND_PULL_REQUESTS",
  "GITHUB_LIST_PULL_REQUESTS",
  "GITHUB_GET_A_PULL_REQUEST",
  "GITHUB_LIST_PULL_REQUESTS_FILES",
  "GITHUB_LIST_COMMITS_ON_A_PULL_REQUEST",
]);
const writes = new Set([
  "GITHUB_CREATE_AN_ISSUE",
  "GITHUB_UPDATE_AN_ISSUE",
  "GITHUB_CREATE_AN_ISSUE_COMMENT",
  "GITHUB_UPDATE_AN_ISSUE_COMMENT",
  "GITHUB_CREATE_A_PULL_REQUEST",
  "GITHUB_UPDATE_A_PULL_REQUEST",
  "GITHUB_CREATE_A_REFERENCE",
  "GITHUB_CREATE_OR_UPDATE_FILE_CONTENTS",
]);

export function isGithubReadTool(slug: string): boolean {
  return reads.has(slug);
}

export class GithubToolRefusedError extends Error {}

export async function githubToolPolicy(accountId: string, sokoBotId?: string) {
  const access = await githubAccountAccess(accountId);
  // A managed token may cover every private repository. Never restore it to a shared chat.
  if (
    access === "managed_read_only" &&
    (!sokoBotId ||
      !(await prisma.sokoBot.findFirst({
        where: {
          id: sokoBotId,
          userId: { not: null },
          projectId: null,
          archivedAt: null,
          deletedAt: null,
          integrations: {
            some: {
              provider: "github",
              status: "ACTIVE",
              composioAccountId: accountId,
            },
          },
        },
        select: { id: true },
      })))
  )
    throw new GithubToolRefusedError(
      "Managed GitHub access requires a personal assistant.",
    );
  if (access === "reconnect")
    throw new GithubToolRefusedError(
      "Reconnect GitHub to choose repository access before using its tools.",
    );
  if (access === "unavailable")
    throw new GithubToolRefusedError(
      "GitHub access could not be verified. No action was sent.",
    );
  return {
    access,
    allows: (slug: string) =>
      isGithubReadTool(slug) || (access === "read_write" && writes.has(slug)),
    tools: access === "read_write" ? [...reads, ...writes] : [...reads],
  };
}
