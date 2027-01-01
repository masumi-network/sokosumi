import { ssrfSafeFetch } from "@sokosumi/net";
import { publicExplorationUrl } from "@sokosumi/utils";
import type { z } from "zod";
import { forbidden } from "@/helpers/error";
import { getWorkspaceGrant } from "@/helpers/vendor-grants";
import { serializableTransaction } from "@/lib/db/transaction";
import { readDesignMdContent } from "@/lib/design-md-blob";
import { isConfiguredSeoExecutor } from "@/lib/seo/analysis-executor-config";
import { gscPropertyCovers } from "@/lib/seo/native-gsc-property";
import {
  type AuthenticationContext,
  requireCoworkerAuthContext,
} from "@/middleware/auth";
import type { intentRead } from "@/schemas/seo-intent.schema";
import { storedSeoAuditSearchConsoleSchema } from "@/schemas/seo-task-indexing.schema";
import { recordedBrain, verifiedPoints } from "./brand-evidence";
import { currentCmoSearchProof } from "./cmo-audit-access";
import { readHtml } from "./cmo-spot-check";
import {
  checkRepository,
  githubBinding,
  linkedReadme,
} from "./cmo-spot-check-sources";
import { auditGithubEvidence, auditGithubGrant } from "./seo-github.service";
import {
  compareIntent,
  documentProfile,
  type Profile,
} from "./seo-intent-comparison";
import { claimedComparison, digest, visibleMatch } from "./seo-intent-sharing";
import { requireSeoTaskAuditContext } from "./seo-task-audit-context";
import { searchConsoleState } from "./seo-task-search-console-context";

// Only an unambiguous exact GitHub repository link on the public homepage.
// The provider, file name and default branch are fixed, no credential fallback.
async function homepageProfile(website: string) {
  if (!publicExplorationUrl(website)) return;
  const html = await readHtml(website);
  const source = html && linkedReadme(html);
  if (!source || source.access !== "public") return;
  // A single footer link can be a third-party dependency. The public
  // repository must independently name the audited site as its homepage.
  const meta = await ssrfSafeFetch(
    "https://api.github.com/repos/" + source.repository,
    {
      redirect: "manual",
      signal: AbortSignal.timeout(3500),
      maxResponseBytes: 128000,
      headers: {
        "user-agent": "CMO-spot-check",
        accept: "application/vnd.github+json",
      },
    },
  );
  if (meta.status !== 200) return;
  const repo = (await meta.json()) as {
    homepage?: string;
    full_name?: string;
    private?: boolean;
  };
  const link =
    typeof repo.homepage === "string" ? URL.parse(repo.homepage) : null;
  if (
    !link ||
    link.username ||
    link.password ||
    repo.private !== false ||
    repo.full_name?.toLowerCase() !== source.repository.toLowerCase() ||
    link.origin !== new URL(website).origin
  )
    return;
  let profile: Profile | undefined;
  await checkRepository(
    { workspaceId: "" },
    "",
    source,
    html,
    () => false,
    (p) => {
      profile = p;
    },
  );
  return profile;
}

export async function readTaskIntent(
  auth: AuthenticationContext,
  taskId: string,
  input: z.infer<typeof intentRead>,
  verifying = false,
) {
  const caller = requireCoworkerAuthContext(auth);
  const { expectedContext: expected, pages } = input;
  const deny = () => forbidden("This audit cannot read comparison evidence");
  if (!isConfiguredSeoExecutor(caller, expected)) throw deny();
  const authorize = () =>
    serializableTransaction(async (tx) => {
      const { task, analysis, pageUrls, actor } =
        await requireSeoTaskAuditContext(
          auth,
          taskId,
          expected,
          tx,
          verifying ? "report_publication" : "report_comparison",
        );
      const grant = await getWorkspaceGrant(
        { vendorId: caller.vendorId, workspaceId: task.workspaceId },
        tx,
      );
      if (grant && grant.status !== "GRANTED") throw deny();
      const project = task.projectId
        ? await tx.project.findUnique({
            where: {
              id: task.projectId,
              workspaceId: task.workspaceId,
              closingAt: null,
              closedAt: null,
              testCopyOfProjectId: null,
            },
            select: {
              id: true,
              websiteUrl: true,
              designMdUrl: true,
              brandBrain: { select: { body: true, updatedAt: true } },
            },
          })
        : null;
      if (task.projectId && !project) throw deny();
      const covered = pages.filter((p) => pageUrls.includes(p.pageUrl));
      if (
        !covered.length ||
        new Set(covered.map((p) => p.pageUrl)).size !== covered.length
      )
        throw deny();
      const access = storedSeoAuditSearchConsoleSchema.safeParse(
        analysis.request,
      ).data?.searchConsoleAccess;
      const property =
        access &&
        covered.some((p) => p.clicked) &&
        (await searchConsoleState(actor, access, tx)).status === "CONNECTED"
          ? access.propertyId
          : undefined;
      return {
        project,
        covered,
        property,
        createdAt: analysis.createdAt,
        analysisId: analysis.id,
        github: await auditGithubGrant(tx, actor, analysis.createdAt),
      };
    }, "The audit permissions changed. Try again.");
  const before = await authorize();
  const { project, covered, createdAt } = before;
  const site = project?.websiteUrl && URL.parse(project.websiteUrl);
  const sameSite = (url: string) =>
    !!site && new URL(url).origin === site.origin;
  const scope = project
    ? {
        workspaceId: expected.workspaceId,
        projectId: project.id,
        userId: expected.ownerId,
      }
    : undefined;
  const homepage =
    site && covered.some((p) => sameSite(p.pageUrl))
      ? site.href
      : new URL(covered[0].pageUrl).origin + "/";
  // Do not fetch a homepage outside the audit to explain a different page.
  const github = before.github
    ? await auditGithubEvidence(before.github, verifying).catch(() => null)
    : null;
  const publicRepo =
    !before.github && !verifying && covered.some((p) => p.pageUrl === homepage)
      ? await homepageProfile(homepage).catch(() => undefined)
      : undefined;
  const comparisons = await Promise.all(
    covered.map(async (page) => ({
      page,
      share:
        scope && sameSite(page.pageUrl)
          ? await claimedComparison(scope, page, taskId, createdAt).catch(
              () => undefined,
            )
          : undefined,
    })),
  );
  const hasShare = comparisons.some((c) => c.share);
  const design =
    !verifying && hasShare && project?.designMdUrl
      ? await readDesignMdContent(project.designMdUrl)
      : null;
  const brain =
    !verifying && hasShare
      ? recordedBrain.safeParse(project?.brandBrain?.body).data
      : undefined;
  const brand: Profile = {
    product: brain
      ? documentProfile(verifiedPoints(brain, "offer").join(" ")).product
      : undefined,
    look: design ? documentProfile(design).look : undefined,
  };
  const account = comparisons.some((c) => c.share?.account)
    ? await githubBinding(expected.workspaceId, expected.ownerId).catch(
        () => null,
      )
    : null;
  const proof =
    scope && comparisons.some((c) => c.share?.proof)
      ? await currentCmoSearchProof({
          ...scope,
          organizationId: expected.organizationId,
          owner: { kind: "project", id: scope.projectId },
        }).catch(() => null)
      : null;
  // No provider I/O in a database transaction. A lost seat, closed project,
  // changed audit, or changed account cannot authorize the prepared response.
  const after = await authorize();
  if (
    after.analysisId !== before.analysisId ||
    after.github?.id !== before.github?.id ||
    JSON.stringify(after.covered) !== JSON.stringify(covered) ||
    after.project?.id !== project?.id ||
    after.project?.websiteUrl !== project?.websiteUrl ||
    after.project?.designMdUrl !== project?.designMdUrl ||
    after.project?.brandBrain?.updatedAt?.getTime() !==
      project?.brandBrain?.updatedAt?.getTime()
  )
    throw deny();
  const approved: string[] = github ? ["github:" + github.id] : [];
  const findings = await Promise.all(
    comparisons.map(async ({ page, share }) => {
      const allowed =
        share &&
        (!share.account || share.account === account) &&
        (!share.proof ||
          (proof &&
            share.proof ===
              digest(
                JSON.stringify([proof.propertyId, proof.connectionVersion]),
              ))) &&
        (await share.current().catch(() => false));
      const shared = allowed ? share.signals : undefined;
      const clicked =
        after.property &&
        before.property === after.property &&
        gscPropertyCovers(after.property, [page.pageUrl])
          ? page.clicked
          : undefined;
      if (allowed && share) approved.push(share.id);
      if (clicked) approved.push("google:" + page.pageUrl);
      if (verifying) return [];
      const root = new URL(homepage);
      const isHome = page.pageUrl === root.href;
      return compareIntent(
        { ...page, clicked },
        {
          publicRepo: github?.profile ?? (isHome ? publicRepo : undefined),
          shared,
          brand: shared
            ? { ...brand, product: isHome ? brand.product : undefined }
            : undefined,
          phraseVisible: shared ? visibleMatch(shared, page) : undefined,
        },
      );
    }),
  );
  const weight = { high: 3, medium: 2, low: 1 };
  return {
    release: approved.length
      ? digest(
          JSON.stringify([
            taskId,
            approved.sort(),
            project?.designMdUrl,
            project?.brandBrain?.updatedAt,
          ]),
        )
      : undefined,
    taskId,
    intentMismatches: findings
      .flat()
      .sort((a, b) => weight[b.severity] - weight[a.severity])
      .slice(0, 40),
  };
}
