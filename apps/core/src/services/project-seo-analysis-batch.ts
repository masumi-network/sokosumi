import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { seoAuditPlan } from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";
import { badRequest, conflict } from "@/helpers/error";
import { serializableTransaction } from "@/lib/db/transaction";
import {
  requireSeoAnalysisBalance,
  requireSeoFullAuditPriceApproval,
  seoAnalysisAdmissionCredits,
} from "@/lib/seo/analysis-price";
import { gscPropertyCovers } from "@/lib/seo/native-gsc-property";
import type {
  RequestSeoAnalysis,
  SeoActor,
} from "@/schemas/project-seo.schema";
import { requireNoActiveSeoAnalysis } from "./project-seo-analysis-concurrency";
import {
  ANALYSIS_RETRY,
  requestProjectSeoAnalysisInTransaction,
} from "./project-seo-operations.service";
import {
  canReadPrivateSeoMetrics,
  requireLockedSeoOwner,
  requireSeoOwner,
  resolveSeoScope,
  type SeoMutationHooks,
  seoOwnerWhere,
} from "./project-seo-store";
import {
  type AuditSearchConsoleProof,
  checkAuditSearchConsole,
} from "./seo-audit-search-console";

type BatchPage = { id: string; url: string };
type BatchChild = {
  input: RequestSeoAnalysis;
  pages: BatchPage[];
  /** Absent for the page check. */
  focusPageId?: string;
};

/**
 * The full audits and the page check of one batch, as single requests in the order they run. The same batch and pages
 * always give the same children, so a retry finds each child by its key and request hash.
 */
export function seoAnalysisBatchChildren(
  input: RequestSeoAnalysis,
  scopePages: readonly BatchPage[],
): BatchChild[] {
  const focus = input.primaryPageIds ?? [];
  const inScope = (id: string) => scopePages.some((page) => page.id === id);
  if (!focus.every(inScope))
    throw badRequest("Choose focus pages from the selected pages");
  if (input.sharedBrief && !input.sharedBrief.pageIds.every(inScope))
    throw badRequest("Choose each shared goal once from the audited pages");
  const plan = seoAuditPlan(scopePages, focus);
  const pagesOf = (ids: string[]) =>
    ids.flatMap((id) => {
      const page = scopePages.find((item) => item.id === id);
      return page ? [{ id: page.id, url: page.url }] : [];
    });
  const goalFor = (ids: string[]) =>
    input.setupGoal && ids.includes(input.setupGoal.pageId)
      ? input.setupGoal
      : undefined;
  const {
    primaryPageIds: _focus,
    scopeId: _scope,
    expectedScopeVersion: _version,
    ...audit
  } = input;
  const children: BatchChild[] = plan.audits.map(({ focusPageId, pageIds }) => {
    const pages = pagesOf(pageIds);
    const shared = input.sharedBrief?.pageIds.filter((id) =>
      pageIds.includes(id),
    );
    const property = input.searchConsolePropertyId;
    return {
      focusPageId,
      pages,
      input: {
        ...audit,
        pageIds,
        idempotencyKey: `${input.idempotencyKey}:${focusPageId}`,
        sharedBrief:
          input.sharedBrief && shared?.length
            ? { revision: input.sharedBrief.revision, pageIds: shared }
            : undefined,
        setupGoal: goalFor(pageIds),
        // One property rarely covers two sites: an audit it does not cover takes the property of its own site.
        searchConsolePropertyId:
          property &&
          gscPropertyCovers(
            property,
            pages.map((page) => page.url),
          )
            ? property
            : undefined,
      },
    };
  });
  const checked = plan.pageCheckPageIds;
  if (checked.length)
    children.push({
      pages: pagesOf(checked),
      input: {
        kind: "page_check",
        pageIds: checked,
        keywords: [],
        countryCode: input.countryCode,
        languageCode: input.languageCode,
        devices: input.devices,
        competitorUrls: [],
        maxProviderCalls: 0,
        idempotencyKey: `${input.idempotencyKey}:page_check`,
        coworkerId: input.coworkerId,
        setupGoal: goalFor(checked),
      },
    });
  // A new page goal raises the brief revision that the other children share, so the child that saves it runs last.
  return [
    ...children.filter((child) => !child.input.setupGoal),
    ...children.filter((child) => child.input.setupGoal),
  ];
}

/** The analysis keys of this batch already in use, and the batch key itself when a single analysis used it. */
async function usedBatchKeys(
  tx: Prisma.TransactionClient,
  actor: SeoActor,
  key: string,
) {
  const rows = await tx.projectSeoAnalysis.findMany({
    where: {
      ...seoOwnerWhere(actor),
      OR: [
        { idempotencyKey: key },
        { idempotencyKey: { startsWith: `${key}:` } },
      ],
    },
    select: { idempotencyKey: true },
  });
  return rows.map((row) => row.idempotencyKey);
}

/** Read Search Console for one audit. A refusal names the site, because each audit reads its own property. */
async function auditSearchConsole(
  actor: SeoActor,
  input: RequestSeoAnalysis,
  child: BatchChild,
): Promise<AuditSearchConsoleProof> {
  try {
    return {
      ...(await checkAuditSearchConsole(
        actor,
        child.pages,
        child.input.searchConsolePropertyId,
      )),
      ...(input.includePageDiscovery && { includePageDiscovery: true }),
      ...(input.includePropertyTotals && { includePropertyTotals: true }),
      ...(input.includeSitemaps && { includeSitemaps: true }),
    };
  } catch (error) {
    const site = child.pages[0] && new URL(child.pages[0].url).host;
    if (!(error instanceof HTTPException) || !site) throw error;
    throw new HTTPException(error.status, {
      message: `${error.message} Site: ${site}.`,
      cause: error.cause,
    });
  }
}

/**
 * One full audit per focus page and one free page check for the rest, admitted together: one active-analysis check,
 * one balance check of every audit's minimum, and one transaction that creates every child or none.
 */
export async function requestProjectSeoAnalysisBatch(
  actor: SeoActor,
  input: RequestSeoAnalysis,
  hooks: SeoMutationHooks = {},
) {
  const limited = input.allowLimitedAudit === true;
  const ready = await serializableTransaction(async (tx) => {
    await requireLockedSeoOwner(tx, actor);
    await hooks.authorize?.(tx);
    const scope = await resolveSeoScope(actor, input, tx);
    const children = seoAnalysisBatchChildren(input, scope.pages);
    const replay =
      (await usedBatchKeys(tx, actor, input.idempotencyKey)).length > 0;
    if (!replay && !limited && !(await canReadPrivateSeoMetrics(actor, tx)))
      throw conflict(
        "Open the SEO workspace to review Search Console coverage before starting a full audit.",
      );
    return { children, replay };
  }, ANALYSIS_RETRY);
  const access = new Map<string, AuditSearchConsoleProof>();
  if (!ready.replay && !limited)
    for (const child of ready.children)
      if (child.focusPageId)
        access.set(
          child.focusPageId,
          await auditSearchConsole(actor, input, child),
        );
  return serializableTransaction(async (tx) => {
    await requireLockedSeoOwner(tx, actor);
    const scope = await resolveSeoScope(actor, input, tx);
    const children = seoAnalysisBatchChildren(input, scope.pages);
    const keys = children.map((child) => child.input.idempotencyKey);
    const used = await usedBatchKeys(tx, actor, input.idempotencyKey);
    if (
      used.length &&
      (used.length !== keys.length || !used.every((key) => keys.includes(key)))
    )
      throw conflict("This analysis key was already used for another request");
    if (!used.length) {
      if (input.scopeId && input.expectedScopeVersion !== scope.version)
        throw conflict(
          "The page group changed. Reload it before requesting an analysis.",
        );
      if (JSON.stringify(children) !== JSON.stringify(ready.children))
        throw conflict(
          "The selected audit pages changed. Review them before starting.",
        );
      requireSeoFullAuditPriceApproval(input);
      await requireNoActiveSeoAnalysis(tx, actor);
      const { projectId } = await requireSeoOwner(actor, tx);
      await requireSeoAnalysisBalance(
        tx,
        {
          userId: actor.userId,
          organizationId: actor.organizationId,
          projectId,
        },
        children.reduce(
          (sum, child) =>
            sum + seoAnalysisAdmissionCredits(child.input, child.pages.length),
          0,
        ),
      );
    }
    const id = randomUUID();
    const results = [];
    for (const child of children)
      results.push(
        await requestProjectSeoAnalysisInTransaction(
          actor,
          child.input,
          tx,
          hooks,
          {
            ...(child.focusPageId && {
              searchConsoleAccess: limited
                ? null
                : access.get(child.focusPageId),
            }),
            pages: child.pages,
            ...(input.scopeId && { frozenScopeVersion: scope.version }),
            batch: {
              id,
              ...(child.focusPageId && { focusPageId: child.focusPageId }),
            },
          },
        ),
      );
    const first = results.find(
      (_, index) => children[index]?.focusPageId === input.primaryPageIds?.[0],
    );
    if (!first) throw new Error("A batch has a full audit of its first focus");
    return first;
  }, ANALYSIS_RETRY);
}
