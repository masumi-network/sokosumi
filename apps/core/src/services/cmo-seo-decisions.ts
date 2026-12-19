import { createHash } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { auditedSeoPageKey } from "@/helpers/project-seo-site-findings";
import { scopedReportEvidence } from "@/helpers/seo-report-plan";
import prisma from "@/lib/db/prisma";
import type { CmoSeoBrief } from "@/schemas/cmo-seo.schema";
import type { SeoReportPlanCandidate } from "@/schemas/seo-report-plan.schema";
import type { Cuso } from "./cmo-cuso.service";
import { auditSuggestionKey, latestCmoSeoAudit } from "./cmo-seo-audit.service";
import { ideaKey } from "./cmo-seo-briefing";
import { cmoSeoMarket } from "./cmo-seo-market";
import { cmoSeoOutcomes } from "./cmo-seo-outcomes";
import { normalizeKeyword } from "./cmo-seo-research.service";
import { normalizeSeoUrl } from "./project-seo-store";
import { dismissalKey, dismissalKind } from "./seo-action-review-store";
import { seoHistorySiteKey, utcDay } from "./seo-task-plan-history-projection";

type Audit = NonNullable<Awaited<ReturnType<typeof latestCmoSeoAudit>>>;
type Decision = CmoSeoBrief["decisions"][number];
type Project = Pick<Cuso, "projectId" | "websiteUrl"> &
  Partial<Pick<Cuso, "sokoBotId">>;
type Market = Pick<
  Awaited<ReturnType<typeof cmoSeoMarket>>,
  "countryCode" | "languageCode"
>;

function category(candidate: SeoReportPlanCandidate): Decision["kind"] {
  switch (candidate.kind) {
    case "access":
    case "completion":
    case "broken_link":
      return "blocker";
    case "repair":
      return candidate.severity === "critical" ? "blocker" : "edit";
    case "internal_link":
      return "links";
    default:
      return candidate.kind;
  }
}

function expired(candidate: SeoReportPlanCandidate, now: Date) {
  const season = candidate.season;
  return (
    season &&
    (season.passedAt
      ? Date.parse(season.passedAt) <= now.getTime()
      : season.through < utcDay(now))
  );
}

/** Only use the public weekly report. Task-only plans never enter shared chat or drafts. */
export function searchPlan(
  audit: Audit,
  websiteUrl: string,
  market: Market,
  now: Date,
) {
  const data = audit.payload;
  const site = seoHistorySiteKey(websiteUrl);
  if (
    !site ||
    data.countryCode !== market.countryCode ||
    data.languageCode !== market.languageCode ||
    now.getTime() - audit.observedAt.getTime() > 14 * 86400000
  )
    return;
  const pages = new Set(
    data.pageUrls
      .filter((url) => seoHistorySiteKey(url) === site)
      .map(auditedSeoPageKey),
  );
  if (!pages.size) return;
  const { auditPlan: plan, planCandidates } = scopedReportEvidence(data, pages);
  const candidates: SeoReportPlanCandidate[] = planCandidates;
  const byId = new Map(
    candidates.flatMap((c) => (c.actionId ? [[c.actionId, c] as const] : [])),
  );
  const rows = new Map(data.findings.map((f) => [f.id, f]));
  const keys = new Map<string, string>();
  const auditIdeas = new Map<string, string>();
  for (const a of data.actions) {
    if (!a.findingIds.length)
      auditIdeas.set(
        pageEditKey(a.pageUrl, a.title),
        ideaKey(normalizeSeoUrl(a.pageUrl), a.title),
      );
    const rules = a.findingIds.flatMap((id) => {
      const row = rows.get(id);
      return row &&
        auditedSeoPageKey(row.pageUrl) === auditedSeoPageKey(a.pageUrl)
        ? [row.rowId]
        : [];
    });
    if (rules.length) keys.set(a.id, auditSuggestionKey(a.pageUrl, rules));
  }
  for (const a of data.strategy?.actions ?? []) {
    if (a.place?.url && seoHistorySiteKey(a.place.url) === site)
      auditIdeas.set(
        pageEditKey(a.place.url, a.title),
        ideaKey(a.kind, a.title),
      );
  }
  const stepKinds: Record<string, Decision["kind"]> = {
    access: "blocker",
    links: "links",
    fix: "edit",
    measure: "measure",
    content: "content",
    offsite: "experiment",
  };
  const choices: Decision[] = [];
  function add(item: Omit<Decision, "key">) {
    const identity = [
      market.countryCode,
      market.languageCode,
      item.pageUrl,
      item.kind,
      item.actionIds.length
        ? [...item.actionIds].sort()
        : normalizeKeyword(item.query ?? item.title),
    ];
    const key =
      keys.get(item.actionIds[0] ?? "") ??
      "opportunity:" +
        createHash("sha256").update(JSON.stringify(identity)).digest("hex");
    choices.push({
      ...item,
      key,
      evidence: item.evidence.slice(0, 2).map((text) => text.slice(0, 240)),
    });
  }
  for (const step of plan?.steps ?? []) {
    const linked = step.actionIds.flatMap((id) => byId.get(id) ?? []);
    if (
      (step.window && step.window < utcDay(now).slice(0, 7)) ||
      linked.some((c) => expired(c, now))
    )
      continue;
    const source = linked[0];
    add({
      actionIds: step.actionIds,
      title: step.action,
      why: step.why,
      pageUrl: step.pageUrl,
      kind:
        linked.some((c) => category(c) === "blocker") || step.kind === "access"
          ? "blocker"
          : source
            ? category(source)
            : (stepKinds[step.kind ?? "fix"] ?? "experiment"),
      query: step.queries?.[0] ?? step.keywords?.[0] ?? source?.queries?.[0],
      nextCheck: step.nextCheck,
      alternative: source?.alternative,
      evidence: linked
        .flatMap((c) => c.evidence)
        .concat(plan?.insights?.map((i) => i.fact) ?? []),
    });
  }
  const leadKey = choices[0]?.key;
  const planned = new Set(choices);
  for (const c of candidates) {
    if (expired(c, now)) continue;
    add({
      actionIds: c.actionId ? [c.actionId] : [],
      title: c.title,
      why: c.reason,
      pageUrl: c.pageUrl,
      kind: category(c),
      query: c.queries?.[0],
      nextCheck: c.nextCheck,
      alternative: c.alternative,
      evidence: c.evidence,
    });
  }
  function priority(choice: Decision) {
    if (choice.kind === "blocker") return 0;
    if (planned.has(choice)) return 1;
    return choice.kind === "edit" ? 3 : 2;
  }
  const ordered = choices.sort((a, b) => priority(a) - priority(b));
  const aliases = new Map<string, string>();
  for (const choice of ordered) {
    if (!choice.pageUrl || !choice.key.startsWith("opportunity:")) continue;
    const idea = auditIdeas.get(pageEditKey(choice.pageUrl, choice.title));
    if (idea) aliases.set(choice.key, idea);
  }
  return { ordered, keys, plan, leadKey, aliases };
}

export function pageEditKey(url: string, title: string) {
  const suffix = createHash("sha256")
    .update(normalizeKeyword(title))
    .digest("hex")
    .slice(0, 16);
  return `page:${normalizeSeoUrl(url)}:${suffix}`;
}

type Work = { id: string; key: string; status: string; kind?: string };
export function chooseDecisions(
  plan: NonNullable<ReturnType<typeof searchPlan>>,
  work: Work[],
  assigned: Set<string>,
) {
  const byKey = new Map(work.map((row) => [row.key, row]));
  const used = new Set<string>();
  const decisions: Decision[] = [];
  for (const item of plan.ordered) {
    const keys = [
      item.key,
      ...item.actionIds.flatMap((id) => plan.keys.get(id) ?? []),
    ];
    const alias = plan.aliases.get(item.key);
    if (alias) keys.push(alias);
    const linked = keys.flatMap((key) => byKey.get(key) ?? []);
    if (
      item.actionIds.some((id) => assigned.has(id) || used.has(id)) ||
      keys.some((key) => used.has(key)) ||
      linked.some((r) => r.status !== "open")
    )
      continue;
    const topic =
      item.query &&
      (item.kind === "content" || item.kind === "experiment") &&
      item.key.startsWith("opportunity:")
        ? normalizeKeyword(item.query)
        : undefined;
    if (topic && used.has("topic:" + topic)) continue;
    const promoted = linked.find(
      (row) => row.kind === "page_change" && row.key.startsWith("opportunity:"),
    );
    const draft =
      topic && !promoted
        ? (byKey.get("landing:" + topic) ?? byKey.get("article:" + topic))
        : undefined;
    if (draft && draft.status !== "open") continue;
    const edit =
      !promoted && item.pageUrl
        ? byKey.get(pageEditKey(item.pageUrl, item.title))
        : undefined;
    if (edit && edit.status !== "open") continue;
    const suggestionId = edit?.id ?? draft?.id ?? linked[0]?.id;
    if (suggestionId && used.has(suggestionId)) continue;
    decisions.push({ ...item, suggestionId });
    for (const id of [...keys, ...item.actionIds]) used.add(id);
    if (suggestionId) used.add(suggestionId);
    if (topic) used.add("topic:" + topic);
    if (decisions.length === 3) break;
  }
  return decisions;
}

/** Rule IDs are local to a report. Strategy and seasonal IDs survive a new audit. */
async function unavailableActions(
  projectId: string,
  observationId: string,
  ids: string[],
) {
  if (!ids.length) return new Set<string>();
  const stable = ids.filter(
    (id) => id.startsWith("decision:") || id.startsWith("seasonal:"),
  );
  const [links, skipped] = await Promise.all([
    prisma.projectSeoActionTask.findMany({
      where: {
        projectId,
        OR: [
          { observationId, actionId: { in: ids } },
          { actionId: { in: stable } },
        ],
      },
      select: { actionId: true, taskId: true },
    }),
    prisma.projectSeoObservation.findMany({
      where: {
        projectId,
        ownerId: null,
        kind: dismissalKind,
        sourceKey: { in: ids.map((id) => dismissalKey(observationId, id)) },
      },
      select: { sourceKey: true },
    }),
  ]);
  const receipts = new Set(skipped.map((r) => r.sourceKey));
  const taken = new Set(
    ids.filter((id) => receipts.has(dismissalKey(observationId, id))),
  );
  if (links.length) {
    const tasks = await prisma.task.findMany({
      where: {
        projectId,
        id: { in: links.map((link) => link.taskId) },
        visibility: "PUBLIC",
        archivedAt: null,
        status: { notIn: ["CANCELED", "FAILED"] },
      },
      select: { id: true },
    });
    const live = new Set(tasks.map((row) => row.id));
    for (const link of links)
      if (live.has(link.taskId)) taken.add(link.actionId);
  }
  return taken;
}

export async function readSearchSelection(
  cuso: Project,
  audit: Audit | null,
  market: Market,
  now: Date,
  seed = false,
): Promise<{ brief?: CmoSeoBrief; hiddenKeys?: Set<string> }> {
  if (!audit) return {};
  const parsed = searchPlan(audit, cuso.websiteUrl, market, now);
  if (!parsed?.ordered.length) return {};
  const { projectId } = cuso;
  const actionIds = parsed.ordered.flatMap((row) => row.actionIds);
  const keys = parsed.ordered.flatMap((row) =>
    row.query
      ? [
          row.key,
          "article:" + normalizeKeyword(row.query),
          "landing:" + normalizeKeyword(row.query),
        ]
      : [row.key],
  );
  for (const item of parsed.ordered)
    if (item.pageUrl) keys.push(pageEditKey(item.pageUrl, item.title));
  keys.push(...parsed.aliases.values());
  const [work, taken] = await Promise.all([
    prisma.projectSeoSuggestion.findMany({
      where: { projectId, key: { in: keys } },
      select: { id: true, key: true, status: true, kind: true },
    }),
    unavailableActions(projectId, audit.id, actionIds),
  ]);
  // An assigned or skipped audit fix must also leave the separate copy-and-paste list.
  const hiddenKeys = new Set(
    [...taken].flatMap((id) => parsed.keys.get(id) ?? []),
  );
  let decisions = chooseDecisions(parsed, work, taken);
  if (seed) {
    const ideas = decisions.filter(
      (item) => !item.suggestionId && item.key.startsWith("opportunity:"),
    );
    if (ideas.length) {
      await prisma.projectSeoSuggestion.createMany({
        data: ideas.map((item) => ({
          projectId,
          kind: "idea",
          key: item.key,
          source: "audit",
          observationId: audit.id,
          title: item.title,
          why: item.why,
          pageUrl: item.pageUrl,
          keyword: item.query,
          body: item.nextCheck ?? "",
          evidence: [],
        })),
        skipDuplicates: true,
      });
      const saved = await prisma.projectSeoSuggestion.findMany({
        where: { projectId, key: { in: ideas.map((row) => row.key) } },
        select: { id: true, key: true, status: true, kind: true },
      });
      decisions = chooseDecisions(parsed, [...work, ...saved], taken);
    }
  }
  // An audit idea and its plan step share the owner's answer and appear once.
  for (const [key, alias] of parsed.aliases) {
    if (
      decisions.some((d) => d.key === key) ||
      work.some((row) => row.key === key && row.status !== "open")
    )
      hiddenKeys.add(alias);
  }
  if (!decisions.length) return { hiddenKeys };
  const plan = decisions[0]?.key === parsed.leadKey ? parsed.plan : undefined;
  const option = plan?.alternative;
  return {
    hiddenKeys,
    brief: {
      observationId: audit.id,
      observedAt: audit.observedAt.toISOString(),
      decisions,
      thesis: plan?.thesis ?? plan?.strategy,
      alternative: option
        ? `${option.option} ${option.whyNot}`
        : plan?.levers?.find((row) => row.status === "not_now")?.why,
      revisit: plan?.revisit,
    },
  };
}

/** Stored evidence only. No provider calls, suggestion writes or extra checks on a planning turn. */
export async function searchDecisions(cuso: Project, now: Date) {
  const [audit, market, outcomes] = await Promise.all([
    latestCmoSeoAudit(cuso.projectId),
    cmoSeoMarket(cuso),
    cmoSeoOutcomes(cuso),
  ]);
  const { brief } = await readSearchSelection(cuso, audit, market, now);
  if (!brief && !outcomes.length) return;
  return {
    observedAt: brief?.observedAt,
    alternative: brief?.alternative?.slice(0, 180),
    revisit: brief?.revisit?.slice(0, 120),
    decisions: brief?.decisions.map((d) => ({
      kind: d.kind,
      pageUrl: d.pageUrl && d.pageUrl.length <= 300 ? d.pageUrl : undefined,
      query: d.query?.slice(0, 100),
      action: d.title.slice(0, 160),
      why: d.why.slice(0, 180),
      fact: d.evidence[0]?.slice(0, 140),
      alternative: d.alternative?.slice(0, 120),
      nextCheck: d.nextCheck?.slice(0, 120),
    })),
    outcomes: outcomes
      .slice(0, 2)
      .map(
        ({
          title,
          pageUrl,
          doneAt,
          verifiedAt,
          verdict,
          readyOn,
          article,
          search,
        }) => ({
          pageUrl: pageUrl.length <= 300 ? pageUrl : undefined,
          doneAt,
          article,
          search,
          title: title.slice(0, 100),
          verifiedAt,
          verdict,
          readyOn,
        }),
      ),
  };
}

/** A live before and the still-current recommendation must refer to the same page. */
export async function saveOpportunityEdit(
  cuso: Project,
  market: Market,
  id: string,
  key: string,
  promote: boolean,
  data: Prisma.ProjectSeoSuggestionUpdateManyMutationInput & {
    pageUrl: string;
  },
) {
  const latest = await latestCmoSeoAudit(cuso.projectId);
  const { brief } = await readSearchSelection(cuso, latest, market, new Date());
  const current = brief?.decisions.find(
    (item) =>
      item.suggestionId === id &&
      (item.key === key ||
        (promote &&
          key.startsWith("audit:idea:") &&
          item.key.startsWith("opportunity:"))),
  );
  if (
    !current?.pageUrl ||
    normalizeSeoUrl(current.pageUrl) !== normalizeSeoUrl(data.pageUrl)
  )
    return false;
  const updated = await prisma.projectSeoSuggestion.updateMany({
    where: {
      id,
      projectId: cuso.projectId,
      kind: promote ? "idea" : "page_change",
      key,
      status: "open",
    },
    data: {
      ...data,
      key: current.key,
      pageUrl: normalizeSeoUrl(data.pageUrl),
      observationId: brief?.observationId,
      kind: "page_change",
      source: "cuso",
    },
  });
  return updated.count === 1;
}
