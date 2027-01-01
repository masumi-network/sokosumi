import type { Prisma, SeoGithubGrant } from "@sokosumi/database";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { conflict, forbidden, unprocessableEntity } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import type { SeoActor } from "@/schemas/project-seo.schema";
import type { seoGithubChange } from "@/schemas/seo-github.schema";
import { requireNotCmoProject } from "./cmo-cuso.service";
import { decodeGithubFile } from "./cmo-spot-check-sources";
import { managesCompany } from "./company.service";
import {
  composioEntityId,
  requireComposio,
} from "./composio-integration-tools.service";
import { requireLockedSeoOwner, requireSeoOwner } from "./project-seo-store";
import { requireSeoConnectionOwner } from "./seo-connections.service";
import { documentProfile } from "./seo-intent-comparison";
import { digest } from "./seo-intent-sharing";
import { githubAccountAccess, githubApps } from "./soko-bot-github.service";

// Reuse the connector's own personal or workspace account. A teammate may run
// the audit, but cannot select the connector's account for a different audit.
function accounts(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  userId: string,
  id?: string,
) {
  return tx.sokoBotIntegration.findMany({
    where: {
      ...(id ? { id } : {}),
      provider: "github",
      status: "ACTIVE",
      OR: [
        { connectorUserId: userId },
        { connectorUserId: null, sokoBot: { userId } },
      ],
      sokoBot: {
        workspaceId,
        projectId: null,
        archivedAt: null,
        deletedAt: null,
        OR: [{ userId }, { userId: null }],
      },
    },
    select: {
      id: true,
      composioAccountId: true,
      sokoBotId: true,
      sokoBot: { select: { name: true, userId: true } },
    },
  });
}
type Account = Awaited<ReturnType<typeof accounts>>[number];
function binding(account: Account) {
  return digest(
    JSON.stringify([
      account.id,
      account.composioAccountId,
      account.sokoBotId,
      account.sokoBot.userId,
    ]),
  );
}

async function usable(account: Account) {
  const access = await githubAccountAccess(account.composioAccountId);
  return (
    access === "read_only" ||
    access === "read_write" ||
    (access === "managed_read_only" && account.sokoBot.userId !== null)
  );
}

export async function getSeoGithub(actor: SeoActor) {
  await requireSeoOwner(actor);
  const [rows, grant] = await Promise.all([
    accounts(prisma, actor.workspaceId, actor.userId),
    prisma.seoGithubGrant.findUnique({ where: { auditId: actor.owner.id } }),
  ]);
  const choices = (
    await Promise.all(
      rows.map(async (row) => ((await usable(row)) ? row : null)),
    )
  ).filter((row) => row !== null);
  const mine = grant?.userId === actor.userId;
  const source = grant ? await resolveGithubGrant(prisma, actor, grant) : null;
  const available =
    !!source &&
    (await repositoryId(source.account, source.repository).catch(
      () => null,
    )) === source.repositoryId;
  return {
    githubAppConfigured: githubApps().length > 0,
    accounts: choices.map((row) => ({
      id: row.id,
      botName: row.sokoBot.name,
      personal: row.sokoBot.userId !== null,
    })),
    grant: grant
      ? {
          id: grant.id,
          repository: grant.repository,
          shared: !mine,
          canRevoke:
            mine || (await managesCompany(actor.workspaceId, actor.userId)),
          available,
        }
      : null,
  };
}

// No client-supplied URL, branch, file path, search phrase or write operation.
async function github(
  account: Account,
  repository: string,
  resource: "metadata" | "readme",
) {
  const client = await requireComposio();
  const response = await client.tools.proxyExecute(
    {
      connectedAccountId: account.composioAccountId,
      userId: composioEntityId(account.sokoBotId),
      endpoint:
        "https://api.github.com/repos/" +
        repository +
        (resource === "readme" ? "/readme" : ""),
      method: "GET",
    },
    { signal: AbortSignal.timeout(10000) },
  );
  return response.status === 200 ? response.data : null;
}
async function repositoryId(account: Account, repository: string) {
  if (!(await usable(account))) return null;
  const result = z
    .object({ id: z.number().int().positive(), full_name: z.string() })
    .safeParse(await github(account, repository, "metadata"));
  return result.success &&
    result.data.full_name.toLowerCase() === repository.toLowerCase()
    ? String(result.data.id)
    : null;
}
const changed = "GitHub access changed. Open the connection again.";
export async function changeSeoGithub(
  actor: SeoActor,
  change: z.infer<typeof seoGithubChange>,
) {
  await requireSeoOwner(actor, prisma, !("revoke" in change));
  const auditId = actor.owner.id;
  if ("revoke" in change) {
    const admin = await managesCompany(actor.workspaceId, actor.userId);
    const removed = await prisma.seoGithubGrant.deleteMany({
      where: {
        auditId,
        id: change.revoke,
        ...(admin ? {} : { userId: actor.userId }),
      },
    });
    if (!removed.count) throw forbidden("Cannot remove this permission");
    return;
  }
  const { workspaceId, userId } = actor;
  const [selected] = await accounts(
    prisma,
    workspaceId,
    userId,
    change.integrationId,
  );
  if (!selected) throw forbidden("Select your own connection");
  const repository = change.repository;
  const repoId = await repositoryId(selected, repository).catch(() => null);
  if (!repoId)
    throw unprocessableEntity("Check the repository and GitHub installation");
  await serializableTransaction(async (tx) => {
    // Withdrawing consent stays possible even if the project became read-only.
    const owner = await requireLockedSeoOwner(tx, actor);
    if (owner.projectId)
      await requireNotCmoProject(owner.projectId, actor.workspaceId, tx);
    const [current] = await accounts(
      tx,
      workspaceId,
      userId,
      change.integrationId,
    );
    if (
      !current ||
      binding(current) !== binding(selected) ||
      (await tx.seoGithubGrant.findUnique({ where: { auditId } }))
    )
      throw conflict(changed);
    await tx.seoGithubGrant.create({
      data: {
        auditId,
        userId,
        integrationId: current.id,
        accountBinding: binding(current),
        repository,
        repositoryId: repoId,
      },
    });
  }, changed);
}

export async function auditGithubGrant(
  tx: Prisma.TransactionClient,
  actor: SeoActor,
  createdAt: Date,
) {
  if (actor.owner.kind !== "audit") return null;
  const grant = await tx.seoGithubGrant.findUnique({
    where: { auditId: actor.owner.id },
  });
  if (!grant || grant.createdAt > createdAt) return null;
  return resolveGithubGrant(tx, actor, grant);
}

async function resolveGithubGrant(
  tx: Prisma.TransactionClient,
  actor: SeoActor,
  grant: SeoGithubGrant,
) {
  const [account] = await accounts(
    tx,
    actor.workspaceId,
    grant.userId,
    grant.integrationId,
  );
  if (!account || binding(account) !== grant.accountBinding) return null;
  try {
    await requireSeoConnectionOwner(
      { workspaceId: actor.workspaceId, userId: grant.userId },
      tx,
    );
  } catch (error) {
    // Losing membership or a seat disables only the optional GitHub comparison.
    if (error instanceof HTTPException && [403, 404].includes(error.status))
      return null;
    throw error;
  }
  return {
    id: grant.id,
    account,
    repository: grant.repository,
    repositoryId: grant.repositoryId,
  };
}

// Only called after the assigned full-audit task and frozen pages are checked.
// Return a fixed vocabulary. Never send source text, names, paths or style tokens.
export async function auditGithubEvidence(
  grant: NonNullable<Awaited<ReturnType<typeof auditGithubGrant>>>,
  verifying: boolean,
) {
  const { account, repository } = grant;
  if ((await repositoryId(account, repository)) !== grant.repositoryId)
    return null;
  if (verifying) return { id: grant.id };
  const text = decodeGithubFile(
    await github(account, repository, "readme"),
    /^readme(?:\.[a-z0-9_-]+)?$/i,
  );
  // Bind publication to the same permission even if there is no usable README.
  if (!text) return { id: grant.id };
  if ((await repositoryId(account, repository)) !== grant.repositoryId)
    return null;
  const { product, goal } = documentProfile(text);
  return { id: grant.id, profile: { product, goal } };
}
