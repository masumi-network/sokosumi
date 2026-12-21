import { createHash } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { seoBrandMatcher } from "@sokosumi/utils";
import { z } from "zod";

import { scopedAuditPlan } from "@/helpers/seo-audit-plan";
import prisma from "@/lib/db/prisma";
import type {
  CmoSeo,
  CmoSeoEvidence,
  CmoSeoImpact,
} from "@/schemas/cmo-seo.schema";
import { seoImpactResultSchema } from "@/schemas/seo-impact-worker.schema";
import { normalizeSeoUrl } from "@/services/project-seo-store";
import {
  auditSuggestionKey,
  type latestCmoSeoAudit,
} from "./cmo-seo-audit.service";
import { storedSearchConsole } from "./cmo-seo-research.service";

type Audit = Awaited<ReturnType<typeof latestCmoSeoAudit>>;

/** The audit's own plan. CMO shows the whole audit, so every page of it is in view. */
export function cmoSeoPlan(audit: Audit): CmoSeo["plan"] {
  if (!audit) return undefined;
  return scopedAuditPlan(
    audit.payload.plan,
    () => true,
    audit.payload.pageUrls,
  );
}

/**
 * Clicks on searches that name the brand, and on the other searches Search
 * Console names. Nothing without brand terms from the audit, or without a click.
 */
export function brandClicksOf(
  audit: Audit,
  rows: readonly { query: string; clicks: number }[],
): CmoSeo["brandClicks"] {
  const terms = audit?.payload.strategy?.brandTerms;
  if (!terms?.length) return undefined;
  const branded = seoBrandMatcher(terms);
  let brand = 0;
  let other = 0;
  for (const row of rows) {
    if (branded(row.query)) brand += row.clicks;
    else other += row.clicks;
  }
  return brand + other > 0 ? { brand, other } : undefined;
}

/** Brand clicks from the Search Console rows Core last stored. */
export async function cmoBrandClicks(projectId: string, audit: Audit) {
  const stored = await storedSearchConsole(projectId);
  return brandClicksOf(audit, stored?.payload.rows ?? []);
}

/** The page's own clicks in the worker's result, before the change and after. */
const rawClicksSchema = z.object({
  uncontrolled: z.object({
    pre: z.object({ clicks: z.number().min(0), days: z.number().positive() }),
    window: z.object({
      clicks: z.number().min(0),
      days: z.number().positive(),
    }),
  }),
});
const DAYS_COMPARED = 28;

/** What one stored impact row says to the owner. */
export function cmoImpactOf(row: {
  state: string;
  verdict: unknown;
  changedAt: Date;
  windowStart: Date | null;
  windowEnd: Date | null;
}): CmoSeoImpact {
  const day = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null;
  const result =
    row.state === "measured"
      ? seoImpactResultSchema.safeParse(row.verdict).data
      : undefined;
  const verdict = result?.verdict?.verdict;
  const direction = result?.verdict?.direction;
  const waiting = row.state !== "measured" && row.state !== "not_measurable";
  const raw = result ? rawClicksSchema.safeParse(result).data : undefined;
  // The weeks before are more days than the weeks after: both as 28 days.
  const in28 = (part: { clicks: number; days: number }) =>
    Math.round((part.clicks / part.days) * DAYS_COMPARED);
  return {
    // An effect the worker gives no direction for tells the owner nothing.
    state: waiting
      ? "waiting"
      : verdict === "no effect detected"
        ? "no_effect"
        : verdict === "effect detected" &&
            (direction === "up" || direction === "down")
          ? direction
          : "not_measurable",
    changedAt: row.changedAt.toISOString(),
    windowStart: day(row.windowStart),
    windowEnd: day(row.windowEnd),
    ...(raw && {
      clicksBefore: in28(raw.uncontrolled.pre),
      clicksAfter: in28(raw.uncontrolled.window),
    }),
  };
}

/** The newest impact row of each suggestion. */
export async function cmoSeoImpacts(
  projectId: string,
  suggestionIds: string[],
): Promise<Map<string, CmoSeoImpact>> {
  if (suggestionIds.length === 0) return new Map();
  const rows = await prisma.projectSeoImpactVerdict.findMany({
    where: { projectId, suggestionId: { in: suggestionIds } },
    orderBy: { changedAt: "asc" },
    select: {
      suggestionId: true,
      state: true,
      verdict: true,
      changedAt: true,
      windowStart: true,
      windowEnd: true,
    },
  });
  return new Map(
    rows.flatMap((row) =>
      row.suggestionId ? [[row.suggestionId, cmoImpactOf(row)] as const] : [],
    ),
  );
}

/** An audit shows at most this many ideas: each new title is a new row. */
const AUDIT_IDEAS_MAX = 10;
/** The rank of an open suggestion the audit does not rate: after its high group, before its ideas. */
const UNRATED_RANK = 20;
const IDEA_RANK = 25;

type Seed = Prisma.ProjectSeoSuggestionCreateManyInput & { rank: number };

/** An audit idea's key is `audit:idea:<hash of its place and title>`. */
export function ideaKey(place: string, title: string): string {
  const hash = createHash("sha256").update(`${place}\n${title}`).digest("hex");
  return `audit:idea:${hash.slice(0, 16)}`;
}

/**
 * The latest audit's suggestions as rows, each with its rank (lower goes
 * first): a fix for a failed check is a page change, and what has no failed
 * check behind it (a strategy action, a page action with no finding) is an idea.
 */
export function auditSeeds(projectId: string, audit: Audit): Seed[] {
  if (!audit) return [];
  const at = audit.observedAt.toISOString();
  const rowIdOf = new Map(
    audit.payload.findings.map((finding) => [finding.id, finding.rowId]),
  );
  const base = { projectId, source: "audit", observationId: audit.id };
  const fixes: Seed[] = [];
  const ideas: Seed[] = [];
  for (const action of audit.payload.actions) {
    // A report of several pages prefixes its finding ids with the page's index.
    const rowIds = action.findingIds.flatMap((id) => rowIdOf.get(id) ?? []);
    const findings = audit.payload.findings.filter(
      (finding) =>
        rowIds.includes(finding.rowId) &&
        normalizeSeoUrl(finding.pageUrl) === normalizeSeoUrl(action.pageUrl),
    );
    const evidence: CmoSeoEvidence[] = [
      ...new Map(findings.map((f) => [f.rowId, f])).values(),
    ].map((finding) => ({
      metric: "auditIssue",
      keyword: null,
      pageUrl: action.pageUrl,
      value: finding.title,
      source: "weekly_audit",
      observedAt: at,
    }));
    const fix = rowIds.length > 0;
    (fix ? fixes : ideas).push({
      ...base,
      kind: fix ? "page_change" : "idea",
      key: fix
        ? auditSuggestionKey(action.pageUrl, rowIds)
        : ideaKey(normalizeSeoUrl(action.pageUrl), action.title),
      title: action.title,
      pageUrl: action.pageUrl,
      why: action.why,
      body: action.edit
        ? `Change the ${action.edit.target}${action.edit.before ? ` from "${action.edit.before}"` : ""}.`
        : action.expectedEffect,
      newText: action.edit?.after ?? null,
      evidence,
      rank:
        action.siteRank ??
        (action.priority
          ? { high: 10, low: 30, suggestions: IDEA_RANK }[action.priority]
          : fix
            ? UNRATED_RANK
            : IDEA_RANK),
    });
  }
  for (const action of audit.payload.strategy?.actions ?? [])
    ideas.push({
      ...base,
      kind: "idea",
      key: ideaKey(action.kind, action.title),
      title: action.title,
      pageUrl: action.place?.url ?? null,
      why: action.why,
      body: action.expectedEffect,
      draft: action.draft ?? null,
      evidence: [],
      rank: IDEA_RANK,
    });
  return [...fixes, ...ideas.slice(0, AUDIT_IDEAS_MAX)];
}

/**
 * Up to three open suggestions to do first. A third change of page text
 * gives way to anything else that is open: a blocker or an idea tells the
 * owner more than one more rewrite.
 */
export function cmoSeoNext(
  rows: readonly {
    id: string;
    key: string;
    kind: string;
    status: string;
    newText: string | null;
  }[],
  ranks: ReadonlyMap<string, number>,
): string[] {
  const open = rows
    .filter((row) => row.status === "open")
    .map((row, index) => ({
      row,
      index,
      rank: ranks.get(row.key) ?? UNRATED_RANK,
    }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ row }) => row);
  const isText = (row: (typeof open)[number]) =>
    row.kind === "page_change" && !!row.newText;
  const picked: typeof open = [];
  for (const row of open) {
    if (picked.length === 3) break;
    if (isText(row) && picked.filter(isText).length === 2) continue;
    picked.push(row);
  }
  for (const row of open)
    if (picked.length < 3 && !picked.includes(row)) picked.push(row);
  return picked.map((row) => row.id);
}

/**
 * The suggestions the owner sees, newest first, after the latest audit's own
 * are made (once each). An idea shows only while the latest audit holds it.
 */
export async function cmoSeoSuggestionRows(projectId: string, audit: Audit) {
  const seeds = auditSeeds(projectId, audit);
  if (seeds.length > 0)
    await prisma.projectSeoSuggestion.createMany({
      data: seeds.map(({ rank: _rank, ...seed }) => seed),
      skipDuplicates: true,
    });
  const ideaSeeds = seeds.filter((seed) => seed.kind === "idea");
  // An idea that comes back keeps its row and the owner's answer, and
  // takes this audit's place and draft: the title alone is its key.
  await Promise.all(
    ideaSeeds.map((seed) =>
      prisma.projectSeoSuggestion.updateMany({
        // Only from an older audit: a read that began before this audit
        // landed never puts the older text back. Audit ids sort by time.
        where: {
          projectId,
          key: seed.key,
          status: "open",
          OR: [
            { observationId: null },
            { observationId: { lt: seed.observationId! } },
          ],
        },
        data: {
          observationId: seed.observationId,
          pageUrl: seed.pageUrl,
          why: seed.why,
          body: seed.body,
          draft: seed.draft ?? null,
        },
      }),
    ),
  );
  const shown = { projectId, status: { not: "dismissed" } };
  const ideaKeys = ideaSeeds.map((seed) => seed.key);
  const waitsOnSite = {
    projectId,
    kind: "page_change",
    status: "approved",
  } as const;
  const [newest, approved, approvedCount, ideas] = await Promise.all([
    prisma.projectSeoSuggestion.findMany({
      where: { ...shown, kind: { not: "idea" } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 100,
    }),
    // What the builder's link shows, however much is newer: the owner sees
    // what waits on the builder and can send it.
    prisma.projectSeoSuggestion.findMany({
      where: waitsOnSite,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 100,
    }),
    // More than the page lists: the owner is told how many wait in all.
    prisma.projectSeoSuggestion.count({ where: waitsOnSite }),
    ideaKeys.length > 0
      ? prisma.projectSeoSuggestion.findMany({
          where: { ...shown, key: { in: ideaKeys } },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        })
      : [],
  ]);
  const listed = new Set(newest.map((row) => row.id));
  const rows = [
    ...newest,
    ...approved.filter((row) => !listed.has(row.id)),
    ...ideas,
  ];
  return {
    rows,
    approvedCount,
    // A change found live with no done time is measured too.
    impacts: await cmoSeoImpacts(
      projectId,
      rows.flatMap((row) =>
        row.doneAt || row.status === "verified" ? [row.id] : [],
      ),
    ),
    plan: cmoSeoPlan(audit),
    next: cmoSeoNext(rows, new Map(seeds.map((s) => [s.key, s.rank]))),
  };
}
