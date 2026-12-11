import type { Prisma } from "@sokosumi/database";
import { CMO_SOKO_BOT_VERSION_IDS } from "@sokosumi/soko-bot";
import { NEWSLETTER_BETA_ORGANIZATION_SLUG } from "@sokosumi/utils";

import prisma from "@/lib/db/prisma";
import { isEvalWorkspace } from "@/lib/evals/eval-guard";

// Kept local instead of importing from `@/services/cmo-cuso.service` so unit
// tests that partially mock `cmo-cuso.service` without `importOriginal` stay
// isolated from foundational newsletter feature scopes.
const CUSO_BOT_WHERE = {
  versionId: { in: [...CMO_SOKO_BOT_VERSION_IDS] },
  userId: null,
  projectId: { not: null },
} satisfies Prisma.SokoBotWhereInput;

const LIVE_CUSO_WHERE = {
  ...CUSO_BOT_WHERE,
  deletedAt: null,
  archivedAt: null,
} satisfies Prisma.SokoBotWhereInput;

/** True while the Project has a live Cuso: a CMO Project (ADR 0066). */
export async function isCmoNewsletterProject(
  projectId: string,
): Promise<boolean> {
  const bot = await prisma.sokoBot.findFirst({
    where: { ...LIVE_CUSO_WHERE, projectId },
    select: { id: true },
  });
  return bot !== null;
}

/**
 * Newsletters that may send mail, confirm subscribers, and accept public
 * signups: the Sokosumi Web beta organization, plus live (non-archived,
 * non-deleted) CMO projects that are not test copies (ADR 0073).
 *
 * Kept under a single top-level `project` key so callers such as
 * `sendDueNewsletterIssues` can spread it alongside their own `OR` clauses.
 */
export const NEWSLETTER_BETA_SCOPE = {
  project: {
    OR: [
      {
        workspace: {
          organization: { slug: NEWSLETTER_BETA_ORGANIZATION_SLUG },
        },
      },
      {
        sokoBots: { some: LIVE_CUSO_WHERE },
        testCopyOfProjectId: null,
      },
    ],
  },
} satisfies Prisma.NewsletterWhereInput;

/**
 * Broader scope for Resend delivery/bounce/complaint webhooks: includes any
 * CMO project that ever had a Cuso (even archived after "Start over" or
 * deleted) so webhooks for mail already sent keep processing cleanly.
 */
export const NEWSLETTER_WEBHOOK_SCOPE = {
  project: {
    OR: [
      {
        workspace: {
          organization: { slug: NEWSLETTER_BETA_ORGANIZATION_SLUG },
        },
      },
      {
        sokoBots: { some: CUSO_BOT_WHERE },
        testCopyOfProjectId: null,
      },
    ],
  },
} satisfies Prisma.NewsletterWhereInput;

/**
 * The beta organization, and the eval lanes so their bots can draft issues.
 * An issue goes out only once a person approves it, and nobody signs in to
 * an eval lane; adding subscribers is simulated there (`eval-guard.ts`).
 */
export async function isNewsletterWorkspaceEnabled(
  workspaceId: string | null | undefined,
): Promise<boolean> {
  if (!workspaceId) return false;
  if (await isEvalWorkspace(workspaceId)) return true;
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { organization: { select: { slug: true } } },
  });
  return workspace?.organization?.slug === NEWSLETTER_BETA_ORGANIZATION_SLUG;
}
