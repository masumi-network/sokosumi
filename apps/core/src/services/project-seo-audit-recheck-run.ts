import * as Sentry from "@sentry/node";
import type { Prisma } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { getEnv } from "@/config/env";
import { jsonInput } from "@/helpers/prisma-json";
import { reportObject } from "@/helpers/project-seo-public-report";
import { publicSeoPayloadSchema } from "@/helpers/project-seo-report";
import prisma from "@/lib/db/prisma";
import { seoUrlSchema } from "@/schemas/seo-page.schema";
import {
  type ActionRecheck,
  contradicts,
  type PriorRecheck,
  type RecheckAudit,
  type RecheckPair,
  type RecheckStatus,
  readsByIssue,
  recheckSeoAuditActions,
} from "./project-seo-audit-recheck";
import { PAGE_RULE_KINDS } from "./project-seo-fix-results";
import {
  recheckPageScope,
  seoRecheckRecord,
} from "./project-seo-recheck-record";
import { normalizeSeoUrl, SEO_EVIDENCE_ORDER } from "./project-seo-store";
import { saveSeoExperimentResults } from "./seo-experiment-outcomes";

/** The earlier audits a recheck reads. Older open actions leave the compare. */
const RECHECK_HISTORY = 50;
/** A status that says something about the action. A not_compared result keeps the stored one. */
const COMPARED = new Set(["done", "partial", "open"]);
/** The Cuso suggestion statuses impact tracking records as a change (seo-impact-record.ts). */
const CUSO_DONE = ["done", "verified"];
/** A first recheck can write a status for every action of 50 audits. */
const RECHECK_TRANSACTION = { timeout: 30_000 } as const;

const PUBLIC_PAGE_RULES = {
  source: "seo_coworker",
  ownerId: null,
  kind: { in: [...PAGE_RULE_KINDS] },
} satisfies Prisma.ProjectSeoObservationWhereInput;

type Stored = { id: string; observedAt: Date; payload: Prisma.JsonValue };
type Prior = (
  observationId: string,
  actionId: string,
) => PriorRecheck | undefined;

function readAudit(row: Stored): RecheckAudit | null {
  const parsed = publicSeoPayloadSchema.safeParse(row.payload);
  return parsed.success
    ? { id: row.id, observedAt: row.observedAt, payload: parsed.data }
    : null;
}

const closedPairs = (pairs: RecheckPair[]) =>
  JSON.stringify(
    pairs
      .filter((pair) => pair.outcome === "closed")
      .map((pair) => JSON.stringify([pair.pageUrl, pair.rowId, pair.device]))
      .sort(),
  );

/** A status is written when its label or its closed pairs change: a later recheck reads the closed pairs back. */
export const isChangedRecheck = (
  item: ActionRecheck,
  prior: PriorRecheck | undefined,
) =>
  COMPARED.has(item.status) &&
  (!prior ||
    prior.status !== item.status ||
    closedPairs(prior.pairs) !== closedPairs(item.pairs));

/** One tracked change per page: its closing rows and the span the change went live in. */
function pageChanges(done: ActionRecheck[]) {
  const pages = new Map<
    string,
    {
      pageUrl: string;
      evidence: Array<
        RecheckPair & { observationId: string; actionId: string }
      >;
    }
  >();
  for (const action of done) {
    for (const pair of action.pairs) {
      const key = normalizeSeoUrl(pair.pageUrl);
      const page = pages.get(key) ?? {
        pageUrl: pair.pageUrl,
        evidence: [],
      };
      page.evidence.push({
        ...pair,
        observationId: action.observationId,
        actionId: action.actionId,
      });
      pages.set(key, page);
    }
  }
  return [...pages.entries()].map(([key, page]) => ({
    key,
    ...page,
    earliest: new Date(
      Math.min(
        ...page.evidence.map((pair) => Date.parse(pair.baselineObservedAt!)),
      ),
    ),
  }));
}

/** Only a customer's change is tracked: no test copy, no eval project. */
async function isCustomerProject(
  tx: Prisma.TransactionClient,
  projectId: string,
) {
  const project = await tx.project.findUnique({
    where: { id: projectId },
    select: { workspaceId: true, testCopyOfProjectId: true },
  });
  if (!project || project.testCopyOfProjectId) return false;
  const evalLanes = await tx.evalLane.count({
    where: {
      OR: [{ workspaceId: project.workspaceId }, { cusoProjectId: projectId }],
    },
  });
  return evalLanes === 0;
}

/** Writes the changed statuses: one insert for the new rows, one update per stored row. */
async function writeStatuses(
  tx: Prisma.TransactionClient,
  next: RecheckAudit,
  changed: ActionRecheck[],
  prior: Prior,
) {
  const data = (item: ActionRecheck) => ({
    status: item.status,
    checkedObservationId: next.id,
    pairs: jsonInput(item.pairs),
    closedAt: item.status === "done" ? next.observedAt : null,
  });
  const fresh = changed.filter(
    (item) => !prior(item.observationId, item.actionId),
  );
  if (fresh.length)
    await tx.projectSeoAuditActionStatus.createMany({
      data: fresh.map((item) => ({
        observationId: item.observationId,
        actionId: item.actionId,
        ...data(item),
      })),
    });
  for (const item of changed) {
    if (!prior(item.observationId, item.actionId)) continue;
    await tx.projectSeoAuditActionStatus.update({
      where: {
        observationId_actionId: {
          observationId: item.observationId,
          actionId: item.actionId,
        },
      },
      data: data(item),
    });
  }
}

/** The pages Cuso already recorded a change on in the span: its own record is the better source. */
async function cusoChanges(
  tx: Prisma.TransactionClient,
  projectId: string,
  span: { gte: Date; lte: Date },
) {
  const verdicts = await tx.projectSeoImpactVerdict.findMany({
    // Also a change Cuso found live with no done time: it is a suggestion's.
    where: {
      projectId,
      OR: [{ changeSource: "cuso_done" }, { suggestionId: { not: null } }],
      changedAt: span,
    },
    select: { pageUrl: true, changedAt: true },
  });
  // A done suggestion the impact tick has not recorded yet.
  const suggestions = await tx.projectSeoSuggestion.findMany({
    where: {
      projectId,
      kind: "page_change",
      status: { in: CUSO_DONE },
      pageUrl: { not: null },
      doneAt: span,
    },
    select: { pageUrl: true, doneAt: true },
  });
  return [
    ...verdicts,
    ...suggestions.flatMap((item) =>
      item.pageUrl && item.doneAt
        ? [{ pageUrl: item.pageUrl, changedAt: item.doneAt }]
        : [],
    ),
  ];
}

async function trackPages(
  tx: Prisma.TransactionClient,
  projectId: string,
  next: RecheckAudit,
  done: ActionRecheck[],
  latest: Date,
) {
  const pages = pageChanges(done);
  const cuso = await cusoChanges(tx, projectId, {
    gte: new Date(Math.min(...pages.map((page) => +page.earliest))),
    lte: latest,
  });
  const rows = pages
    .filter(
      (page) =>
        !cuso.some(
          (change) =>
            normalizeSeoUrl(change.pageUrl) === page.key &&
            change.changedAt >= page.earliest,
        ),
    )
    .map((page) => ({
      projectId,
      changeSource: "audit_recheck",
      changedAt: page.earliest,
      changeEarliest: page.earliest,
      changeLatest: latest,
      pageUrl: page.pageUrl,
      recheckAuditId: next.id,
      closingEvidence: jsonInput(
        page.evidence.map((pair) => ({
          observationId: pair.observationId,
          actionId: pair.actionId,
          rowId: pair.rowId,
          device: pair.device,
          ruleKey: pair.ruleKey,
          finalUrl: pair.finalUrl,
          baselineObservationId: pair.baselineObservationId,
          checkedObservationId: pair.checkedObservationId,
        })),
      ),
    }));
  if (rows.length)
    await tx.projectSeoImpactVerdict.createMany({
      data: rows,
      skipDuplicates: true,
    });
}

type RecheckOwner = { projectId: string } | { auditId: string };

type HistoryCursor = { id: string; observedAt: Date; createdAt: Date };

/** Page checks can push the previous full audit out of the action window.
 * Read only URL metadata beyond that window until a comparable report turns up.
 * Keep the original creation cutoff and the same ordering as SEO_EVIDENCE_ORDER.
 */
async function olderComparison(
  tx: Prisma.TransactionClient,
  owner: RecheckOwner,
  next: RecheckAudit,
  createdAt: Date,
  cursor: HistoryCursor,
) {
  const predicate =
    "projectId" in owner
      ? PrismaRaw.sql`"projectId" = ${owner.projectId}::uuid AND "auditId" IS NULL`
      : PrismaRaw.sql`"auditId" = ${owner.auditId}::uuid AND "projectId" IS NULL`;
  const kinds =
    next.payload.kind === "audit_full" ? ["audit_full"] : [...PAGE_RULE_KINDS];
  const inScope = recheckPageScope(next);
  const urls = seoUrlSchema.array();
  let tail = cursor;
  for (;;) {
    const rows = await tx.$queryRaw<(HistoryCursor & { pages: unknown })[]>`
      SELECT id, "observedAt", "createdAt", payload -> 'pageUrls' AS pages
      FROM ${sharedTable("project_seo_observation")}
      WHERE ${predicate} AND "ownerId" IS NULL AND source = 'seo_coworker'
        AND kind IN (${PrismaRaw.join(kinds)})
        AND "createdAt" <= ${createdAt}
        AND ("observedAt", "createdAt", id) < (${tail.observedAt}, ${tail.createdAt}, ${tail.id}::uuid)
        AND payload ->> 'countryCode' = ${next.payload.countryCode}
        AND payload ->> 'languageCode' = ${next.payload.languageCode}
      ORDER BY "observedAt" DESC, "createdAt" DESC, id DESC
      LIMIT ${RECHECK_HISTORY}
    `;
    for (const row of rows) {
      const pages = urls.safeParse(row.pages);
      if (!pages.success || !inScope(pages.data)) continue;
      const match = await tx.projectSeoObservation.findFirst({
        where: { ...owner, ...PUBLIC_PAGE_RULES, id: row.id },
        select: { id: true, observedAt: true, payload: true },
      });
      const baseline = match && readAudit(match);
      if (baseline) return seoRecheckRecord(next, [baseline]);
    }
    if (rows.length < RECHECK_HISTORY) return;
    tail = rows.at(-1)!;
  }
}

async function recheckPendingAudit(
  tx: Prisma.TransactionClient,
  owner: RecheckOwner,
  row: Stored & { createdAt: Date; checkSummary: Prisma.JsonValue },
) {
  const next = readAudit(row);
  if (!next) return;
  const projectId = "projectId" in owner ? owner.projectId : null;
  const history = await tx.projectSeoObservation.findMany({
    where: {
      ...owner,
      ...PUBLIC_PAGE_RULES,
      observedAt: { lt: row.observedAt },
      createdAt: { lte: row.createdAt },
    },
    orderBy: SEO_EVIDENCE_ORDER,
    take: RECHECK_HISTORY,
    select: { id: true, observedAt: true, createdAt: true, payload: true },
  });
  const earlier = history.flatMap((item) => readAudit(item) ?? []);
  let recheck = seoRecheckRecord(next, earlier);
  if (!recheck.baselineId && history.length === RECHECK_HISTORY)
    recheck =
      (await olderComparison(
        tx,
        owner,
        next,
        row.createdAt,
        history.at(-1)!,
      )) ?? recheck;
  // A standalone import with no baseline has no summary. Preserve that contract
  // on replays and recovery, while retaining every real comparison.
  if (row.checkSummary || recheck.baselineId)
    await tx.projectSeoObservation.update({
      where: { id: row.id },
      data: {
        checkSummary: jsonInput({
          ...reportObject(row.checkSummary),
          recheck,
        }),
      },
      select: { id: true },
    });
  if (!earlier.length) return;
  const stored = await tx.projectSeoAuditActionStatus.findMany({
    where: { observationId: { in: earlier.map((audit) => audit.id) } },
    select: {
      observationId: true,
      actionId: true,
      status: true,
      pairs: true,
    },
  });
  const statuses = new Map(
    stored.map((item) => [
      JSON.stringify([item.observationId, item.actionId]),
      // This job wrote both fields.
      {
        status: item.status as RecheckStatus,
        // biome-ignore lint/plugin/no-double-cast: Existing double cast; repo-conventions.test.mjs keeps the count from growing.
        pairs: item.pairs as unknown as RecheckPair[],
      } satisfies PriorRecheck,
    ]),
  );
  const prior: Prior = (id, actionId) =>
    statuses.get(JSON.stringify([id, actionId]));
  const newer = await newerReadIssues(tx, owner, row.observedAt);
  const changed = recheckSeoAuditActions(next, earlier, prior, (issue, read) =>
    contradicts(newer, issue, read),
  ).filter((item) =>
    isChangedRecheck(item, prior(item.observationId, item.actionId)),
  );
  if (!changed.length) return;
  await writeStatuses(tx, next, changed, prior);
  await saveSeoExperimentResults(tx, next, changed, earlier);
  const done = changed.filter((item) => item.status === "done");
  if (
    !done.length ||
    !projectId ||
    !getEnv().SEO_IMPACT_TRACKING_ENABLED ||
    !(await isCustomerProject(tx, projectId))
  )
    return;
  // A site audit's time is its first page's read. The import came after every page's read.
  const latest = new Date(Math.max(+row.observedAt, +row.createdAt));
  await trackPages(tx, projectId, next, done, latest);
}

/** The issues the page rule audits captured after `observedAt` read, each with its reads in capture order. */
export async function newerReadIssues(
  tx: Prisma.TransactionClient,
  where: Prisma.ProjectSeoObservationWhereInput,
  observedAt: Date,
) {
  const rows = await tx.projectSeoObservation.findMany({
    where: {
      ...where,
      ...PUBLIC_PAGE_RULES,
      observedAt: { gt: observedAt },
    },
    orderBy: [{ observedAt: "asc" }, { id: "asc" }],
    select: { id: true, observedAt: true, payload: true },
  });
  return readsByIssue(rows.flatMap((item) => readAudit(item)?.payload ?? []));
}

/** Process the imports accepted for recheck in capture order, including any earlier retry. */
export async function recheckSeoAudit(observationId: string): Promise<void> {
  const row = await prisma.projectSeoObservation.findUnique({
    where: { id: observationId },
    select: { projectId: true, auditId: true, kind: true },
  });
  if (!row || !PAGE_RULE_KINDS.has(row.kind)) return;
  const owner = row.projectId
    ? { projectId: row.projectId }
    : row.auditId
      ? { auditId: row.auditId }
      : null;
  if (!owner) return;
  const lock = `seo-audit-recheck:${JSON.stringify(owner)}`;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock}::TEXT, 0))`;
    const pending = await tx.projectSeoObservation.findMany({
      where: { ...owner, ...PUBLIC_PAGE_RULES, needsAuditRecheck: true },
      orderBy: [{ observedAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        observedAt: true,
        createdAt: true,
        payload: true,
        checkSummary: true,
      },
    });
    if (!pending.length) return;
    for (const audit of pending) await recheckPendingAudit(tx, owner, audit);
    await tx.projectSeoObservation.updateMany({
      where: { id: { in: pending.map((audit) => audit.id) } },
      data: { needsAuditRecheck: false },
    });
  }, RECHECK_TRANSACTION);
}

/** After the import committed. A failed recheck never fails the import. */
export async function recheckSeoAuditSafely(
  observationId: string,
): Promise<void> {
  try {
    await recheckSeoAudit(observationId);
  } catch (error) {
    Sentry.captureException(error, {
      level: "warning",
      tags: { feature: "seo-audit-recheck" },
      extra: { observationId },
    });
  }
}
