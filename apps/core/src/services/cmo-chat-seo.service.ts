import type { Prisma } from "@sokosumi/database";
import { z } from "zod";

import { plainExcerpt } from "@/helpers/job-digest";
import prisma from "@/lib/db/prisma";
import type { CmoChatSeoSuggestion } from "@/schemas/cmo.schema";
import type { Cuso } from "@/services/cmo-cuso.service";
import { toSuggestion } from "@/services/cmo-seo.service";
import {
  type CmoSeoAuditRun,
  listCmoSeoAuditRuns,
} from "@/services/cmo-seo-audit.service";
import { readSeoCheck } from "@/services/cmo-seo-rankings.service";
import { CMO_SEO_REPORT_PREFIX } from "@/services/cmo-seo-report.service";

/**
 * The SEO specialist's work as the chat shows it: a position check Cuso
 * asked for, and each weekly audit of the site. `cmo-chat-work.service.ts`
 * adds what Cuso makes and hands to a Coworker or a hired Agent.
 */
export interface CmoChatSeoWork {
  /** The tool call that asked for a check or saved suggestions; a weekly audit's own id. */
  id: string;
  kind: "seo" | "audit" | "seo_saved";
  state: "making" | "ready" | "failed";
  at: Date;
  title: string;
  by: string | null;
  /** What it found, or why it could not finish. */
  text: string | null;
  readable: boolean;
  /** seo_saved: compact summary of the page changes and articles saved to the SEO page. */
  suggestions?: CmoChatSeoSuggestion[];
  /** The turn that created this work item, when tied to a turn in Cuso's room. */
  sourceTurnId?: string | null;
}

type Target = Pick<Cuso, "sokoBotId" | "projectId">;

const SEO_CHECK = "check_search_rankings";
/** Who checks the site, as the owner knows them. */
const SEO_SPECIALIST = "The SEO specialist";
/** Older work has scrolled far out of the chat's 50 messages. */
const SHOWN_DAYS = 30;
const SHOWN_CHECKS = 10;
/** A check takes minutes; one still running after this never comes back. */
const GIVE_UP_MS = 60 * 60 * 1000;
/** How much of a result the card itself shows. */
const EXCERPT = 280;

const checkSchema = z.object({ analysisId: z.string().uuid() });
const searchesSchema = z.object({ keywords: z.array(z.string()).min(1) });

const CALL_SELECT = {
  id: true,
  turnId: true,
  createdAt: true,
  input: true,
  result: true,
} as const;

interface CheckCall {
  id: string;
  turnId?: string;
  createdAt: Date;
  input: unknown;
  result: unknown;
}

/** The check a `check_search_rankings` call started or joined. */
function checkId(call: CheckCall): string | null {
  return checkSchema.safeParse(call.result).data?.analysisId ?? null;
}

/** What the SEO specialist was asked: the searches, as the owner reads them. */
function checkTitle(call: CheckCall): string {
  const searches = searchesSchema.safeParse(call.input).data?.keywords ?? [];
  return searches.length > 0
    ? `Where you rank on Google for ${searches.map((search) => `"${search}"`).join(", ")}`
    : "Where you rank on Google";
}

/**
 * One audit's card. Once Cuso has reported on the audit the card stands right
 * under his message, so the owner reads one thing about it, not two.
 */
function auditWork(
  audit: CmoSeoAuditRun,
  reportedAt: Date | undefined,
): CmoChatSeoWork {
  const found = audit.found;
  return {
    id: `audit-${audit.id}`,
    kind: "audit",
    state:
      audit.state === "done"
        ? "ready"
        : audit.state === "failed"
          ? "failed"
          : "making",
    at: reportedAt ? new Date(reportedAt.getTime() + 1) : audit.startedAt,
    title: "Weekly audit of your site",
    by: SEO_SPECIALIST,
    text:
      audit.state === "failed"
        ? "The audit did not finish, so nothing was charged. The next one runs on schedule."
        : found
          ? // The first line says how it went; each line after names a fix.
            [
              `${found.passed} of ${found.checked} checks passed. ${
                found.fixes === 0
                  ? "Nothing to fix this week."
                  : found.fixes === 1
                    ? "1 thing to fix:"
                    : found.fixes > found.top.length
                      ? `${found.fixes} things to fix, starting with:`
                      : `${found.fixes} things to fix:`
              }`,
              ...found.top,
            ].join("\n")
          : null,
    readable: false,
  };
}

/**
 * The position checks Cuso asked of the SEO specialist and the weekly audits
 * Core asks for on the owner's plan, each with where it stands now. The same
 * searches asked again while a check runs show once, where they were first
 * asked; an answer given at once from the last day's check started nothing
 * and shows no card.
 */
export async function listCmoChatSeoWork(
  cuso: Target,
  now: Date = new Date(),
  slim = false,
  sinceOverride?: Date,
): Promise<CmoChatSeoWork[]> {
  const defaultSince = new Date(
    now.getTime() - SHOWN_DAYS * 24 * 60 * 60 * 1000,
  );
  const since =
    sinceOverride && sinceOverride > defaultSince
      ? sinceOverride
      : defaultSince;
  const [calls, audits, saved] = await Promise.all([
    prisma.sokoBotToolCall.findMany({
      where: {
        status: "COMPLETED",
        capability: SEO_CHECK,
        turn: { sokoBotId: cuso.sokoBotId, createdAt: { gte: since } },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: SHOWN_CHECKS,
      select: CALL_SELECT,
    }) as Promise<CheckCall[]>,
    listCmoSeoAuditRuns(cuso.projectId, since, now),
    savedWork(cuso, since, slim),
  ]);
  const first = new Map<string, CheckCall>();
  for (const call of calls) {
    const id = checkId(call);
    if (id && !first.has(id)) first.set(id, call);
  }
  const checks = await Promise.all(
    [...first].map(async ([analysisId, call]): Promise<CmoChatSeoWork> => {
      const check = await readSeoCheck(analysisId);
      return {
        id: call.id,
        kind: "seo",
        state:
          check.state === "done"
            ? "ready"
            : check.state === "failed" ||
                now.getTime() - call.createdAt.getTime() > GIVE_UP_MS
              ? "failed"
              : "making",
        at: call.createdAt,
        title: checkTitle(call),
        by: SEO_SPECIALIST,
        text:
          check.state === "running"
            ? null
            : plainExcerpt(check.outcome, EXCERPT),
        readable: check.state === "done",
        ...(call.turnId ? { sourceTurnId: call.turnId } : {}),
      };
    }),
  );
  const reportedAt = await seoReportTimes(cuso.sokoBotId, audits);
  return [
    ...checks,
    ...audits.map((audit) => auditWork(audit, reportedAt.get(audit.id))),
    ...saved,
  ];
}

/** When Cuso finished his SEO report on each audit, by the audit's id. */
async function seoReportTimes(
  sokoBotId: string,
  audits: CmoSeoAuditRun[],
): Promise<Map<string, Date>> {
  const byTurn = new Map<string, string>(
    audits.flatMap((audit) =>
      audit.reportId
        ? [[`${CMO_SEO_REPORT_PREFIX}${audit.reportId}`, audit.id] as const]
        : [],
    ),
  );
  if (byTurn.size === 0) return new Map();
  const turns = await prisma.sokoBotTurn.findMany({
    where: {
      sokoBotId,
      clientTurnId: { in: [...byTurn.keys()] },
      status: "COMPLETED",
    },
    select: { clientTurnId: true, updatedAt: true },
  });
  return new Map(
    turns.flatMap((turn) => {
      const auditId = byTurn.get(turn.clientTurnId);
      return auditId ? [[auditId, turn.updatedAt] as const] : [];
    }),
  );
}

const SAVED = "save_seo_suggestions";
const savedSchema = z.object({
  saved: z.array(z.object({ id: z.string().uuid() })),
});

/**
 * Each save_seo_suggestions call that saved a page change or an article, as
 * one card where it was made: what it saved, as the SEO page shows it now.
 * What the owner skipped since drops out; a card with nothing left shows none.
 */
async function savedWork(
  cuso: Target,
  since: Date,
  slim: boolean,
): Promise<CmoChatSeoWork[]> {
  const calls = await prisma.sokoBotToolCall.findMany({
    where: {
      status: "COMPLETED",
      capability: SAVED,
      turn: { sokoBotId: cuso.sokoBotId, createdAt: { gte: since } },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: SHOWN_CHECKS,
    select: { id: true, turnId: true, createdAt: true, result: true },
  });
  const idsOf = (result: unknown) =>
    savedSchema.safeParse(result).data?.saved.map((item) => item.id) ?? [];
  const allIds = [...new Set(calls.flatMap((call) => idsOf(call.result)))];
  if (allIds.length === 0) return [];
  const where = {
    id: { in: allIds },
    projectId: cuso.projectId,
    kind: { in: ["page_change", "article"] },
    status: { not: "dismissed" },
  };
  // Older CMO builds decode the full SEO suggestion, including its article.
  const suggestions: CmoChatSeoSuggestion[] = slim
    ? await compactSuggestions(where)
    : (await prisma.projectSeoSuggestion.findMany({ where })).map(toSuggestion);
  const byId = new Map(
    suggestions.map((suggestion) => [suggestion.id, suggestion]),
  );
  return calls.flatMap((call) => {
    const suggestions = idsOf(call.result).flatMap((id) => byId.get(id) ?? []);
    if (suggestions.length === 0) return [];
    return [
      {
        id: call.id,
        kind: "seo_saved" as const,
        state: "ready" as const,
        at: call.createdAt,
        title: "Saved to your SEO page",
        by: null,
        text: null,
        readable: false,
        suggestions,
        ...(call.turnId ? { sourceTurnId: call.turnId } : {}),
      },
    ];
  });
}

async function compactSuggestions(
  where: Prisma.ProjectSeoSuggestionWhereInput,
): Promise<CmoChatSeoSuggestion[]> {
  const rows = await prisma.projectSeoSuggestion.findMany({
    where,
    select: {
      id: true,
      kind: true,
      title: true,
      keyword: true,
      pageUrl: true,
      why: true,
      newText: true,
      currentText: true,
      element: true,
      draft: true,
    },
  });
  return rows.map((row) => ({
    id: row.id,
    kind:
      row.kind === "article" || row.kind === "landing_page"
        ? row.kind
        : "page_change",
    title: row.title,
    keyword: row.keyword,
    pageUrl: row.pageUrl,
    why: row.why,
    newText: row.newText,
    currentText: row.currentText,
    element:
      (["title", "description", "heading", "text"] as const).find(
        (element) => element === row.element,
      ) ?? null,
    hasDraft: Boolean(row.draft),
  }));
}

/** A finished position check's whole result; null for anything else. */
export async function readCmoChatSeoText(
  cuso: Target,
  id: string,
): Promise<string | null> {
  const call: CheckCall | null = await prisma.sokoBotToolCall.findFirst({
    where: {
      id,
      status: "COMPLETED",
      capability: SEO_CHECK,
      turn: { sokoBotId: cuso.sokoBotId },
    },
    select: CALL_SELECT,
  });
  const analysisId = call ? checkId(call) : null;
  const check = analysisId ? await readSeoCheck(analysisId) : null;
  return check?.state === "done" ? check.outcome : null;
}
