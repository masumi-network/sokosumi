import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { seoAuditPlan, seoAuditSiteHost } from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";
import {
  badRequest,
  conflict,
  type HTTPExceptionMetadata,
} from "@/helpers/error";
import { serializableTransaction } from "@/lib/db/transaction";
import { storedSeoAnalysisBatch } from "@/lib/seo/analysis-batch";
import {
  requireSeoAnalysisBalance,
  requireSeoFullAuditPriceApproval,
  seoAnalysisAdmissionCredits,
} from "@/lib/seo/analysis-price";
import { gscPropertyCovers } from "@/lib/seo/native-gsc-property";
import { seoPageIdentityKey } from "@/lib/seo/related-page-selection";
import {
  type RequestSeoAnalysis,
  SEO_MAX_PAGES,
  type SeoActor,
} from "@/schemas/project-seo.schema";
import { requireSeoDispatchSlot } from "./project-seo-analysis-concurrency";
import {
  ANALYSIS_RETRY,
  requestProjectSeoAnalysisInTransaction,
} from "./project-seo-operations.service";
import {
  canReadPrivateSeoMetrics,
  commitSeoMutation,
  requireLockedSeoOwner,
  requireSeoOwner,
  resolveSeoScope,
  type SeoMutationHooks,
  seoOwnerUnique,
  seoOwnerWhere,
  sha256,
} from "./project-seo-store";
import { verifyRequestedAnalytics } from "./seo-audit-google-analytics";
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
  /** The pages of this host that the other audits of the batch read: this audit never adds them. */
  excludePageUrls?: string[];
};

/**
 * The full audits and the page check of one batch, as single requests in the order they run. The full audit of the
 * first focus page claims the batch key itself, so a single analysis with that key finds it and is refused.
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
  if (input.setupGoal && !inScope(input.setupGoal.pageId))
    throw badRequest("Set a goal for one of the audited pages");
  // GA4 landing paths alone cannot distinguish different sites sharing the same path.
  if (
    input.requireAnalytics &&
    new Set(
      scopePages
        .filter((p) => focus.includes(p.id))
        .map((p) => seoAuditSiteHost(p.url)),
    ).size > 1
  )
    throw badRequest(
      "Choose focus pages on one site to use this Analytics property",
    );
  const plan = seoAuditPlan(scopePages, focus);
  // Each focus page starts its own paid audit, so the per-audit URL check cannot see two encodings of one page:
  // a focus page in one audit and a secondary page in another one. The free page check has no URL check of its own.
  // The plan places every selected page in one child, so all of them are compared. The worker reads http as https,
  // so a page saved in both schemes is one page.
  const auditKeys = scopePages.map((page) => seoPageIdentityKey(page.url));
  if (new Set(auditKeys).size !== auditKeys.length)
    throw badRequest(
      "Select each audit page once, including equivalent URL encodings",
    );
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
    focusSearchConsoleProperties: _properties,
    scopeId: _scope,
    expectedScopeVersion: _version,
    ...audit
  } = input;
  const children: BatchChild[] = plan.audits.map(({ focusPageId, pageIds }) => {
    const pages = pagesOf(pageIds);
    const shared = input.sharedBrief?.pageIds.filter((id) =>
      pageIds.includes(id),
    );
    const sharedProperty = input.searchConsolePropertyId;
    const chosen = input.focusSearchConsoleProperties?.find(
      (entry) => entry.pageId === focusPageId,
    )?.propertyId;
    const canonicalHost = (url: string) =>
      seoAuditSiteHost(url) ?? new URL(url).host.toLowerCase();
    const host = pages[0] && canonicalHost(pages[0].url);
    // Every page a sibling audit of this host reads, its focus page and the pages it was given: that audit pays for them.
    // An audit that adds no pages gets no list, as its packet sends none.
    const excludePageUrls =
      pages.length < SEO_MAX_PAGES ||
      (input.fullAuditPrice && input.fullAuditPrice.maxCredits === undefined)
        ? scopePages
            .filter(
              (page) =>
                !pageIds.includes(page.id) && canonicalHost(page.url) === host,
            )
            .map((page) => page.url)
        : [];
    // The worker refuses a longer list, so the batch fails here before it writes a Task.
    if (excludePageUrls.length > SEO_MAX_PAGES)
      throw badRequest("Select fewer pages of one site for focus-page audits");
    return {
      focusPageId,
      pages,
      ...(excludePageUrls.length && { excludePageUrls }),
      input: {
        ...audit,
        pageIds,
        idempotencyKey:
          focusPageId === focus[0]
            ? input.idempotencyKey
            : `${input.idempotencyKey}:${focusPageId}`,
        sharedBrief:
          input.sharedBrief && shared?.length
            ? { revision: input.sharedBrief.revision, pageIds: shared }
            : undefined,
        setupGoal: goalFor(pageIds),
        // One property rarely covers two sites: an audit with no property of its own takes the shared one when it
        // covers the audit, else the property of its own site that Core can choose alone.
        searchConsolePropertyId:
          chosen ??
          (sharedProperty &&
          gscPropertyCovers(
            sharedProperty,
            pages.map((page) => page.url),
          )
            ? sharedProperty
            : undefined),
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

/** The analysis that claimed the batch key when the same batch was already started. Any other use of the key is refused. */
async function replayedSeoAnalysisBatch(
  tx: Prisma.TransactionClient,
  actor: SeoActor,
  input: RequestSeoAnalysis,
  requestHash: string,
  hooks: SeoMutationHooks,
) {
  const previous = await tx.projectSeoAnalysis.findUnique({
    where: seoOwnerUnique(actor, "idempotencyKey", {
      idempotencyKey: input.idempotencyKey,
    }),
  });
  if (!previous) return null;
  if (
    storedSeoAnalysisBatch(previous.request)?.requestHash !== requestHash ||
    previous.requestedBy !== actor.userId
  )
    throw conflict("This analysis key was already used for another request");
  return commitSeoMutation(tx, previous, hooks);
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
    throw seoBatchChildError(error, child);
  }
}

/** A child's Search Console error names its site, and its focus page so the caller can choose a property for that audit. */
export function seoBatchChildError(error: unknown, child: BatchChild) {
  const site = child.pages[0] && new URL(child.pages[0].url).host;
  if (!(error instanceof HTTPException) || !site) return error;
  const cause = (error.cause ?? {}) as HTTPExceptionMetadata;
  return new HTTPException(error.status, {
    message: `${error.message} Site: ${site}.`,
    cause: {
      ...cause,
      extensions: {
        ...cause.extensions,
        ...(child.focusPageId && { focusPageId: child.focusPageId }),
      },
    },
  });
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
  const requestHash = sha256(JSON.stringify(input));
  const ready = await serializableTransaction(async (tx) => {
    await requireLockedSeoOwner(tx, actor);
    await hooks.authorize?.(tx);
    const replay = await replayedSeoAnalysisBatch(
      tx,
      actor,
      input,
      requestHash,
      hooks,
    );
    if (replay) return { replay };
    const scope = await resolveSeoScope(actor, input, tx);
    const children = seoAnalysisBatchChildren(input, scope.pages);
    if (!limited && !(await canReadPrivateSeoMetrics(actor, tx)))
      throw conflict(
        "Open the SEO workspace to review Search Console coverage before starting a full audit.",
      );
    return { children };
  }, ANALYSIS_RETRY);
  if (ready.replay) return ready.replay;
  const access = new Map<string, AuditSearchConsoleProof>();
  if (!limited)
    for (const child of ready.children)
      if (child.focusPageId)
        access.set(
          child.focusPageId,
          await auditSearchConsole(actor, input, child),
        );
  // One optional GA4 check for the batch. Every full audit in it gets the same grant or none.
  const analyticsAccess = limited
    ? undefined
    : await verifyRequestedAnalytics(
        actor,
        input.analyticsPropertyId,
        input.requireAnalytics,
      );
  return serializableTransaction(async (tx) => {
    await requireLockedSeoOwner(tx, actor);
    await hooks.authorize?.(tx);
    const replay = await replayedSeoAnalysisBatch(
      tx,
      actor,
      input,
      requestHash,
      hooks,
    );
    if (replay) return replay;
    const scope = await resolveSeoScope(actor, input, tx);
    const children = seoAnalysisBatchChildren(input, scope.pages);
    if (
      await tx.projectSeoAnalysis.count({
        where: {
          ...seoOwnerWhere(actor),
          idempotencyKey: {
            in: children.map((child) => child.input.idempotencyKey),
          },
        },
      })
    )
      throw conflict("This analysis key was already used for another request");
    if (input.scopeId && input.expectedScopeVersion !== scope.version)
      throw conflict(
        "The page group changed. Reload it before requesting an analysis.",
      );
    if (JSON.stringify(children) !== JSON.stringify(ready.children))
      throw conflict(
        "The selected audit pages changed. Review them before starting.",
      );
    requireSeoFullAuditPriceApproval(input);
    // A Soko Bot can send focus pages too: only a person's batch skips the wait.
    await requireSeoDispatchSlot(tx, actor, {
      humanOneOff: !actor.sokoBotId && !actor.automated,
    });
    const { projectId } = await requireSeoOwner(actor, tx);
    await requireSeoAnalysisBalance(
      tx,
      {
        userId: actor.userId,
        organizationId: actor.organizationId,
        projectId,
        sokoBotId: actor.sokoBotId,
      },
      children.reduce(
        (sum, child) =>
          sum + seoAnalysisAdmissionCredits(child.input, child.pages.length),
        0,
      ),
    );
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
              analyticsAccess,
            }),
            pages: child.pages,
            excludePageUrls: child.excludePageUrls,
            ...(input.scopeId && { frozenScopeVersion: scope.version }),
            batch: {
              id,
              ...(child.focusPageId && { focusPageId: child.focusPageId }),
              requestHash,
            },
          },
        ),
      );
    const first = results.find(
      (_, index) =>
        children[index]?.input.idempotencyKey === input.idempotencyKey,
    );
    if (!first) throw new Error("A batch claims its key with its first audit");
    return first;
  }, ANALYSIS_RETRY);
}
