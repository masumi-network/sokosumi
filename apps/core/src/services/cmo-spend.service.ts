import { PrismaRaw as Prisma } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  CMO_PLAN_CREDITS,
  cmoVolumeLevelForTier,
  convertCentsToCredits,
} from "@sokosumi/utils";

import {
  projectJobChargesSince,
  projectMediaCharges,
  projectMediaUsageSince,
  projectTaskChargesSince,
  turnChargesSince,
} from "@/lib/credits/commercial-funding";
import { createNetworkScope, type MainnetScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { evalWorkspaceIds } from "@/lib/evals/eval-guard";
import { labTurnIdsWhere } from "@/lib/soko-bot/lab-turns";
import { roundCredits } from "@/lib/soko-bot/task-charges";
import {
  CUSO_BOT_WHERE,
  cmoBusinessNameFromUrl,
} from "@/services/cmo-cuso.service";

export interface CmoSpendLine {
  /** A model id, "web_search" or "exa/search". */
  source: string;
  costUsd: number;
  calls: number;
  inputTokens: number;
  outputTokens: number;
}

export interface CmoSpend {
  sokoBotId: string;
  businessName: string;
  /** One of our eval lanes' Cusos, not a customer's. */
  evalLane: boolean;
  ownerEmail: string;
  turns: number;
  /** All-in spend in USD: LLM turns, search, Exa, overhead, plus fal.ai media (100 credits = $1.00). */
  totalUsd: number;
  /** LLM spend in USD: model loop, web search, Exa, and overhead. */
  llmUsd: number;
  /** The routing classifier and the quality judge; not billed to the owner. */
  overheadUsd: number;
  /** Credits charged for generated or edited pictures (`GENERATE`, `EDIT`). */
  picturesCredits: number;
  /** USD cost of `picturesCredits` at 100 credits = $1.00 USD. */
  picturesUsd: number;
  /** Credits charged for short videos (`TEXT_TO_VIDEO`, `IMAGE_TO_VIDEO`, or formatted `TALKING_VIDEO`). */
  shortVideosCredits: number;
  /** USD cost of `shortVideosCredits` at 100 credits = $1.00 USD. */
  shortVideosUsd: number;
  /** Credits charged for presenter talking videos (`TALKING_VIDEO` without short `format`). */
  talkingVideosCredits: number;
  /** USD cost of `talkingVideosCredits` at 100 credits = $1.00 USD. */
  talkingVideosUsd: number;
  /** Total media credits across pictures, short videos, and talking videos. */
  mediaCredits: number;
  /** Total media USD (`mediaCredits / 100`). */
  mediaUsd: number;
  /** @deprecated Equals `mediaCredits`; kept for existing API consumers. */
  imagesCredits: number;
  /** Credits charged to the owner: his turns plus the media he made. */
  chargedCredits: number;
  bySource: CmoSpendLine[];
  /** Tool calls per tool, most used first. */
  tools: { capability: string; calls: number }[];
  planChecks: CmoPlanChecks;
}

/** What the save-time review of Cuso's plans found, from save_strategy results. */
export interface CmoPlanChecks {
  /** Saves the review ran on. */
  checked: number;
  /** Saves that came back with problems for Cuso to fix. */
  withProblems: number;
  /** Saves where the evaluator said the plan drifted from the main offer. */
  drifted: number;
  /** Saves where the evaluator could not answer. */
  unavailable: number;
  /** The newest save that had problems, and what they were. */
  last: { at: string; problems: string[] } | null;
}

interface SavedReview {
  mainOffer?: string;
  problems?: unknown;
}

export function planChecks(
  saves: { createdAt: Date; result: unknown }[],
): CmoPlanChecks {
  const checks: CmoPlanChecks = {
    checked: 0,
    withProblems: 0,
    drifted: 0,
    unavailable: 0,
    last: null,
  };
  for (const save of saves) {
    const review = (save.result as { review?: SavedReview } | null)?.review;
    if (!review) continue;
    const problems = Array.isArray(review.problems)
      ? review.problems.filter(
          (item): item is string => typeof item === "string",
        )
      : [];
    checks.checked += 1;
    if (review.mainOffer === "drift") checks.drifted += 1;
    if (review.mainOffer === "unavailable") checks.unavailable += 1;
    if (problems.length === 0) continue;
    checks.withProblems += 1;
    checks.last ??= { at: save.createdAt.toISOString(), problems };
  }
  return checks;
}

const MICROS = 1_000_000;
const CREDITS_PER_USD = 100;

function number(value: unknown): number {
  const parsed = typeof value === "bigint" ? Number(value) : Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * What each CMO bot spent since a date and where it went: per model and per
 * paid search, per tool, plus images and the overhead of routing and judging.
 * Read from the turns' own spend split, the tool-call log, image jobs and the
 * credit ledger, so it matches what owners were charged.
 */
export async function cmoSpend(
  since: Date,
  evals: "exclude" | "include" | "only" = "exclude",
): Promise<CmoSpend[]> {
  const evalWorkspaces = await evalWorkspaceIds();
  const hires = (
    await prisma.sokoBot.findMany({
      where: {
        AND: [
          CUSO_BOT_WHERE,
          evals === "exclude"
            ? { workspaceId: { notIn: evalWorkspaces } }
            : evals === "only"
              ? { workspaceId: { in: evalWorkspaces } }
              : {},
        ],
      },
      select: {
        id: true,
        workspaceId: true,
        projectId: true,
        // Cuso is the business's shared bot; his hirer stands for it here.
        createdByUserId: true,
        project: { select: { websiteUrl: true } },
      },
    })
  ).map((bot) => ({
    sokoBotId: bot.id,
    projectId: bot.projectId ?? "",
    businessName: cmoBusinessNameFromUrl(bot.project?.websiteUrl ?? ""),
    createdByUserId: bot.createdByUserId,
    evalLane: evalWorkspaces.includes(bot.workspaceId),
  }));
  if (hires.length === 0) return [];
  const bots = hires.map((cuso) => cuso.sokoBotId);
  const projects = hires.flatMap((cuso) =>
    cuso.projectId ? [cuso.projectId] : [],
  );
  // A customer's Cuso can carry our lab runs and the runs below them; they
  // are ours, as on the fleet charts. An eval lane's Cuso is all ours anyway,
  // and shown as it is. Tool calls and charges in the period can belong to a
  // turn that started just before it, hence the day's margin.
  const customerBots = hires
    .filter((cuso) => !cuso.evalLane)
    .map((cuso) => cuso.sokoBotId);
  const lab =
    customerBots.length === 0
      ? []
      : await labTurnIdsWhere(
          Prisma.sql`t."sokoBotId" = ANY(${customerBots}::uuid[])
            AND t."createdAt" >= ${since}::timestamp - interval '1 day'`,
        );

  const scope = createNetworkScope("mainnet");
  const [owners, turns, sources, tools, media, charged, saves] =
    await Promise.all([
      prisma.user.findMany({
        where: {
          id: {
            in: hires.flatMap((cuso) => cuso.createdByUserId ?? []),
          },
        },
        select: { id: true, email: true },
      }),
      prisma.$queryRaw<
        { sokoBotId: string; turns: bigint; overhead: bigint | null }[]
      >`
      SELECT "sokoBotId", COUNT(*) AS turns,
        SUM("overheadCostUsdMicros") AS overhead
      FROM ${sharedTable("soko_bot_turn")}
      WHERE "sokoBotId" = ANY(${bots}::uuid[]) AND "createdAt" >= ${since}
        AND NOT ("id" = ANY(${lab}::uuid[]))
      GROUP BY "sokoBotId"`,
      // Each turn keeps its spend split by source. Older turns only know their
      // total and their model, so they count under that model.
      prisma.$queryRaw<
        {
          sokoBotId: string;
          source: string | null;
          cost: number | null;
          calls: number | null;
          input: number | null;
          output: number | null;
        }[]
      >`
      SELECT t."sokoBotId", s.key AS source,
        SUM((s.value->>'costUsd')::float8) AS cost,
        SUM((s.value->>'calls')::float8) AS calls,
        SUM((s.value->>'inputTokens')::float8) AS input,
        SUM((s.value->>'outputTokens')::float8) AS output
      FROM ${sharedTable("soko_bot_turn")} t
      CROSS JOIN LATERAL jsonb_each(t.usage->'bySource') s
      WHERE t."sokoBotId" = ANY(${bots}::uuid[]) AND t."createdAt" >= ${since}
        AND NOT (t.id = ANY(${lab}::uuid[]))
        AND jsonb_typeof(t.usage->'bySource') = 'object'
      GROUP BY t."sokoBotId", s.key
      UNION ALL
      SELECT t."sokoBotId", COALESCE(t."modelId", 'unknown') AS source,
        SUM(COALESCE(t."costUsdMicros", 0))::float8 / 1000000 AS cost,
        COUNT(*)::float8 AS calls,
        SUM(CASE WHEN jsonb_typeof(t.usage->'inputTokens') = 'number'
          THEN (t.usage->>'inputTokens')::float8 ELSE 0 END) AS input,
        SUM(CASE WHEN jsonb_typeof(t.usage->'outputTokens') = 'number'
          THEN (t.usage->>'outputTokens')::float8 ELSE 0 END) AS output
      FROM ${sharedTable("soko_bot_turn")} t
      WHERE t."sokoBotId" = ANY(${bots}::uuid[]) AND t."createdAt" >= ${since}
        AND NOT (t.id = ANY(${lab}::uuid[]))
        AND jsonb_typeof(t.usage->'bySource') IS DISTINCT FROM 'object'
        AND COALESCE(t."costUsdMicros", 0) > 0
      GROUP BY t."sokoBotId", COALESCE(t."modelId", 'unknown')`,
      prisma.$queryRaw<
        { sokoBotId: string; capability: string; calls: bigint }[]
      >`
      SELECT t."sokoBotId", c.capability, COUNT(*) AS calls
      FROM ${sharedTable("soko_bot_tool_call")} c
      JOIN ${sharedTable("soko_bot_turn")} t ON t.id = c."turnId"
      WHERE t."sokoBotId" = ANY(${bots}::uuid[]) AND c."createdAt" >= ${since}
        AND NOT (t.id = ANY(${lab}::uuid[]))
      GROUP BY t."sokoBotId", c.capability`,
      projects.length === 0
        ? Promise.resolve([])
        : projectMediaCharges(scope, projects, since),
      turnChargesSince(scope, bots, lab, since),
      // Newest first, so the first save with problems is the latest.
      prisma.sokoBotToolCall.findMany({
        where: {
          capability: "save_strategy",
          createdAt: { gte: since },
          turn: { sokoBotId: { in: bots }, id: { notIn: lab } },
        },
        select: {
          createdAt: true,
          result: true,
          turn: { select: { sokoBotId: true } },
        },
        orderBy: { createdAt: "desc" },
      }),
    ]);

  return hires
    .map((cuso) => {
      const turn = turns.find((row) => row.sokoBotId === cuso.sokoBotId);
      // Both halves of the union can name the same model.
      const merged = new Map<string, CmoSpendLine>();
      for (const row of sources) {
        if (row.sokoBotId !== cuso.sokoBotId) continue;
        const source = row.source ?? "unknown";
        const line = merged.get(source) ?? {
          source,
          costUsd: 0,
          calls: 0,
          inputTokens: 0,
          outputTokens: 0,
        };
        line.costUsd += number(row.cost);
        line.calls += number(row.calls);
        line.inputTokens += number(row.input);
        line.outputTokens += number(row.output);
        merged.set(source, line);
      }
      const bySource = [...merged.values()].sort(
        (a, b) => b.costUsd - a.costUsd,
      );
      const overheadUsd = number(turn?.overhead) / MICROS;
      const llmUsd =
        bySource.reduce((sum, line) => sum + line.costUsd, 0) + overheadUsd;
      const mediaRow = cuso.projectId
        ? media.find((row) => row.projectId === cuso.projectId)
        : undefined;
      const picturesCents = BigInt(mediaRow?.picturesCents ?? 0n);
      const shortVideosCents = BigInt(mediaRow?.shortVideosCents ?? 0n);
      const talkingVideosCents = BigInt(mediaRow?.talkingVideosCents ?? 0n);
      const mediaCents = picturesCents + shortVideosCents + talkingVideosCents;
      const picturesCredits = convertCentsToCredits(picturesCents);
      const shortVideosCredits = convertCentsToCredits(shortVideosCents);
      const talkingVideosCredits = convertCentsToCredits(talkingVideosCents);
      const mediaCredits = convertCentsToCredits(mediaCents);
      const picturesUsd = picturesCredits / CREDITS_PER_USD;
      const shortVideosUsd = shortVideosCredits / CREDITS_PER_USD;
      const talkingVideosUsd = talkingVideosCredits / CREDITS_PER_USD;
      const mediaUsd = mediaCredits / CREDITS_PER_USD;
      const turnChargedCents = BigInt(
        charged.find((row) => row.sokoBotId === cuso.sokoBotId)?.cents ?? 0n,
      );
      return {
        sokoBotId: cuso.sokoBotId,
        businessName: cuso.businessName,
        evalLane: cuso.evalLane,
        ownerEmail:
          owners.find((owner) => owner.id === cuso.createdByUserId)?.email ??
          "",
        turns: number(turn?.turns),
        totalUsd: llmUsd + mediaUsd,
        llmUsd,
        overheadUsd,
        picturesCredits,
        picturesUsd,
        shortVideosCredits,
        shortVideosUsd,
        talkingVideosCredits,
        talkingVideosUsd,
        mediaCredits,
        mediaUsd,
        imagesCredits: mediaCredits,
        chargedCredits: convertCentsToCredits(turnChargedCents + mediaCents),
        bySource,
        tools: tools
          .filter((row) => row.sokoBotId === cuso.sokoBotId)
          .map((row) => ({
            capability: row.capability,
            calls: number(row.calls),
          }))
          .sort((a, b) => b.calls - a.calls),
        planChecks: planChecks(
          saves.filter((save) => save.turn.sokoBotId === cuso.sokoBotId),
        ),
      };
    })
    .sort((a, b) => b.totalUsd - a.totalUsd);
}

const CREDIT_USAGE_FALLBACK_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** What one Cuso's Project spent in credits during the current period, by category. */
export interface CmoCreditUsage {
  since: Date;
  period: "billing_period" | "last_30_days";
  /** Monthly credits included in the active CMO plan, or null without one. */
  allowanceCredits: number | null;
  usedCredits: number;
  writingCredits: number;
  picturesCredits: number;
  picturesCount: number;
  shortVideosCredits: number;
  shortVideosCount: number;
  talkingVideosCredits: number;
  talkingVideosCount: number;
  seoCredits: number;
  seoCount: number;
  otherCredits: number;
}

/**
 * Owner-facing credit usage summary for one Cuso's Project: how many credits
 * were charged in the current billing period (or last 30 days) and where they
 * went across Cuso's turns, pictures, short videos, talking videos, SEO audits,
 * and other helper work.
 */
export async function readCmoCreditUsage(input: {
  projectId: string;
  sokoBotId: string;
  tier: string | null;
  periodStart: Date | null;
  now: Date;
  scope?: MainnetScope;
  limit: <T>(read: () => Promise<T>) => Promise<T>;
}): Promise<CmoCreditUsage> {
  const scope = input.scope ?? createNetworkScope("mainnet");
  const hasBillingPeriod =
    input.periodStart !== null && input.periodStart <= input.now;
  const since = hasBillingPeriod
    ? input.periodStart!
    : new Date(input.now.getTime() - CREDIT_USAGE_FALLBACK_DAYS * DAY_MS);
  const period: CmoCreditUsage["period"] = hasBillingPeriod
    ? "billing_period"
    : "last_30_days";
  const allowanceCredits = input.tier
    ? CMO_PLAN_CREDITS[cmoVolumeLevelForTier(input.tier)]
    : null;

  const { limit } = input;
  const lab = limit(() =>
    labTurnIdsWhere(
      Prisma.sql`t."sokoBotId" = ${input.sokoBotId}::uuid
      AND t."createdAt" >= ${since}::timestamp - interval '1 day'`,
    ),
  );

  const [turns, media, tasks, jobs] = await Promise.all([
    lab.then((excluded) =>
      limit(() => turnChargesSince(scope, [input.sokoBotId], excluded, since)),
    ),
    limit(() => projectMediaUsageSince(scope, input.projectId, since)),
    limit(() => projectTaskChargesSince(scope, input.projectId, since)),
    limit(() => projectJobChargesSince(scope, input.projectId, since)),
  ]);

  const writingCents = BigInt(turns[0]?.cents ?? 0n);
  const mediaRow = media[0];
  const picturesCents = BigInt(mediaRow?.picturesCents ?? 0n);
  const shortVideosCents = BigInt(mediaRow?.shortVideosCents ?? 0n);
  const talkingVideosCents = BigInt(mediaRow?.talkingVideosCents ?? 0n);
  const taskRow = tasks[0];
  const seoCents = BigInt(taskRow?.seoCents ?? 0n);
  const otherCents =
    BigInt(taskRow?.otherCents ?? 0n) + BigInt(jobs[0]?.cents ?? 0n);
  const totalCents =
    writingCents +
    picturesCents +
    shortVideosCents +
    talkingVideosCents +
    seoCents +
    otherCents;

  return {
    since,
    period,
    allowanceCredits,
    usedCredits: roundCredits(convertCentsToCredits(totalCents)),
    writingCredits: roundCredits(convertCentsToCredits(writingCents)),
    picturesCredits: roundCredits(convertCentsToCredits(picturesCents)),
    picturesCount: number(mediaRow?.picturesCount),
    shortVideosCredits: roundCredits(convertCentsToCredits(shortVideosCents)),
    shortVideosCount: number(mediaRow?.shortVideosCount),
    talkingVideosCredits: roundCredits(
      convertCentsToCredits(talkingVideosCents),
    ),
    talkingVideosCount: number(mediaRow?.talkingVideosCount),
    seoCredits: roundCredits(convertCentsToCredits(seoCents)),
    seoCount: number(taskRow?.seoCount),
    otherCredits: roundCredits(convertCentsToCredits(otherCents)),
  };
}
