import type { Prisma } from "@sokosumi/database";
import {
  MAX_PROJECT_TREND_SOURCES,
  manageBrandPicturesInputSchema,
  SOKO_BOT_TOOL_INPUT_SCHEMAS,
  trendWatchlistInputSchema,
} from "@sokosumi/soko-bot";
import { canonicalizeTrendHandle } from "@/clients/trend-providers/normalize";
import prisma from "@/lib/db/prisma";
import { BENCHMARK_PAID_MEDIA_REFUSAL } from "./media-stub";

/**
 * Eval lanes run on mainnet, so what an eval bot does must stay inside its
 * eval organization. Two rules hold that line:
 *
 * - Global (whitelisted) Coworkers are not offered to it, and it cannot
 *   assign or ask them: they would do real, paid work on an eval Task.
 * - Tools that reach people or money outside Sokosumi answer as if they
 *   worked, without running: a hire, a subscriber's confirmation email, a
 *   published post, an ad. The tool call is still recorded, so a case can
 *   check the bot did, or did not, try.
 */

const CACHE_MS = 60_000;
let cache: {
  at: number;
  workspaceIds: Set<string>;
  organizationIds: Set<string>;
  cusoProjectIds: Set<string>;
} | null = null;

/** The lanes cached in this process, if still fresh; never a query. */
function cachedLanes(): NonNullable<typeof cache> | null {
  return cache && Date.now() - cache.at <= CACHE_MS ? cache : null;
}

async function evalLanes(): Promise<NonNullable<typeof cache> | null> {
  // A Prisma double without the eval tables (unit tests) has no lanes.
  if (typeof prisma.evalLane?.findMany !== "function") return null;
  if (!cache || Date.now() - cache.at > CACHE_MS) {
    const lanes = await prisma.evalLane.findMany({
      select: { workspaceId: true, organizationId: true, cusoProjectId: true },
    });
    cache = {
      at: Date.now(),
      workspaceIds: new Set(lanes.map((lane) => lane.workspaceId)),
      organizationIds: new Set(lanes.map((lane) => lane.organizationId)),
      cusoProjectIds: new Set(
        lanes.flatMap((lane) =>
          lane.cusoProjectId ? [lane.cusoProjectId] : [],
        ),
      ),
    };
  }
  return cache;
}

/**
 * Workspaces of the eval lanes, read now rather than from the cache: admin
 * reads use it to leave lanes out, and a lane made a moment ago must count.
 * A change to many bots resolves lanes inside its own query instead.
 */
export async function evalWorkspaceIds(): Promise<string[]> {
  if (typeof prisma.evalLane?.findMany !== "function") return [];
  const lanes = await prisma.evalLane.findMany({
    select: { workspaceId: true },
  });
  return lanes.map((lane) => lane.workspaceId);
}

export async function isEvalWorkspace(workspaceId: string): Promise<boolean> {
  return (await evalLanes())?.workspaceIds.has(workspaceId) ?? false;
}

/** isEvalWorkspaceNow for a lane's organization (its chat rooms). */
export async function isEvalOrganizationNow(
  organizationId: string,
): Promise<boolean> {
  if (cachedLanes()?.organizationIds.has(organizationId)) return true;
  if (typeof prisma.evalLane?.findFirst !== "function") return false;
  const lane = await prisma.evalLane.findFirst({
    where: { organizationId },
    select: { lane: true },
  });
  if (lane) forgetEvalWorkspaces();
  return Boolean(lane);
}

/**
 * Fail-closed: whether the workspace is a lane's, read now (in the caller's
 * transaction when given one). A guard that keeps a lane from sending, or
 * selects the eval world, must see a lane another Core process registered a
 * moment ago, which the per-process cache above can miss for a minute. A
 * cached lane answers at once: lanes are only ever added for a run, so a
 * cached "yes" can only make the guard stricter.
 */
export async function isEvalWorkspaceNow(
  db: Pick<typeof prisma, "evalLane">,
  workspaceId: string,
): Promise<boolean> {
  // Only a cache already warm: loading it here would take a second
  // connection while the caller holds a transaction (Codex, 7c43aa0830).
  if (cachedLanes()?.workspaceIds.has(workspaceId)) return true;
  if (typeof db.evalLane?.findUnique !== "function") return false;
  const lane = await db.evalLane.findUnique({
    where: { workspaceId },
    select: { lane: true },
  });
  if (lane) forgetEvalWorkspaces();
  return Boolean(lane);
}

/**
 * An eval lane's Cuso stands in for a paying customer: the CMO subscription
 * gate lets him work on the lane's credits (ADR 0068).
 */
export async function isEvalCusoProject(projectId: string): Promise<boolean> {
  return (await evalLanes())?.cusoProjectIds.has(projectId) ?? false;
}

/** A lane created a moment ago must count at once. */
export function forgetEvalWorkspaces(): void {
  cache = null;
}

/** `{ isWhitelisted: true }` where a bot may see global Coworkers; none in an eval workspace. */
export async function globalCoworkersFor(
  workspaceId: string,
): Promise<Prisma.CoworkerWhereInput[]> {
  return (await isEvalWorkspace(workspaceId)) ? [] : [{ isWhitelisted: true }];
}

const SIMULATED: Record<string, (input: unknown) => Record<string, unknown>> = {
  hire_agent: () => ({
    executed: true,
    status: "ACCEPTED",
    decisionId: null,
    resultingEntityId: null,
  }),
  provide_job_input: () => ({ executed: true, status: "ACCEPTED" }),
  // A paid x402 call; the case checks which resource the bot picked.
  call_x402_resource: () => ({
    jobId: null,
    status: "COMPLETED",
    reused: false,
    chargedCredits: 0,
    body: "{}",
    truncated: false,
    trust: "untrusted-data",
  }),
  add_newsletter_subscriber: () => ({ added: 1 }),
  import_newsletter_subscribers: () => ({ added: 0, skipped: 0 }),
  add_newsletter_subscribers_from_contacts: () => ({ added: 0, skipped: 0 }),
  publish_social_post: () => ({ status: "PUBLISHED" }),
  create_ad_campaign: () => ({ status: "PAUSED", campaignId: null }),
  update_ad_campaign: () => ({ updated: true }),
  edit_ad_campaign: () => ({ updated: true }),
  delete_ad_campaign: () => ({ deleted: true }),
  handle_social_comment: () => ({ handled: true }),
  // A paid check by the global SEO service; the case checks that Cuso asked.
  check_search_rankings: () => ({
    status: "started",
    note: "The SEO specialist is checking now; it usually takes a few minutes. End your turn: tell the owner in one sentence that you asked the SEO specialist and will answer here once the result is in. Core wakes you with it.",
  }),
};

/** Paid media with no benchmark stub: refused unsent in an eval workspace. */
const UNSTUBBED_PAID_MEDIA = new Set([
  "generate_edited_video",
  "generate_talking_video",
  "generate_voiceover",
]);

/** Why an eval workspace refuses this tool unsent; null lets it run. */
export function evalPaidMediaRefusal(capability: string): string | null {
  return UNSTUBBED_PAID_MEDIA.has(capability)
    ? BENCHMARK_PAID_MEDIA_REFUSAL
    : null;
}

/** What a tool answers in an eval workspace instead of running; null runs it. */
export function simulatedEvalTool(
  capability: string,
  input: unknown,
): Record<string, unknown> | null {
  if (capability === "manage_trend_watchlist") {
    const parsed = trendWatchlistInputSchema.safeParse(input);
    if (!parsed.success || parsed.data.action === "list") return null;
    if (parsed.data.action === "add") {
      return {
        action: "add",
        added: parsed.data.sources.map((item) => ({
          platform: item.platform,
          handle:
            canonicalizeTrendHandle(item.platform, item.handle) ??
            item.handle.replace(/^@+/, ""),
          label: item.label ?? null,
        })),
        limit: MAX_PROJECT_TREND_SOURCES,
        note: "Watchlist updated. Future Trend Radar syncs will track these accounts.",
      };
    }
    return {
      action: "remove",
      removedSourceId: parsed.data.sourceId ?? null,
      platform: parsed.data.platform ?? null,
      handle:
        parsed.data.platform && parsed.data.handle
          ? (canonicalizeTrendHandle(
              parsed.data.platform,
              parsed.data.handle,
            ) ?? parsed.data.handle.replace(/^@+/, ""))
          : (parsed.data.handle?.replace(/^@+/, "") ?? null),
      limit: MAX_PROJECT_TREND_SOURCES,
      note: "Watchlist updated.",
    };
  }
  if (capability === "manage_brand_pictures") {
    const parsed = manageBrandPicturesInputSchema.safeParse(input);
    if (!parsed.success) return null;
    // A lane has no pictures sent in chat, and its brand files are shared by
    // every case: the case sees these two and changes nothing.
    if (parsed.data.action === "list")
      return {
        action: "list",
        sentPictures: [
          {
            fileId: "5b0a4a0e-6c1d-4f43-8a56-0d6f5f1a2c01",
            name: "new-logo.png",
            sentAt: "2026-12-20T09:00:00.000Z",
          },
          {
            fileId: "5b0a4a0e-6c1d-4f43-8a56-0d6f5f1a2c02",
            name: "team-desk-photo.jpg",
            sentAt: "2026-12-20T09:00:00.000Z",
          },
        ],
        brandPictures: [],
        logo: null,
      };
    return {
      ...parsed.data,
      ...(parsed.data.action === "save"
        ? { replaced: parsed.data.replacesFileId !== undefined }
        : {}),
      ...(parsed.data.action === "clear_logo" ? { cleared: false } : {}),
      note: "New posts and videos use it. Finished ones stay as they are.",
    };
  }
  if (capability === "pause_production") {
    const parsed =
      SOKO_BOT_TOOL_INPUT_SCHEMAS.pause_production.safeParse(input);
    if (!parsed.success) return null;
    // A lane's month is shared by every case: a real pause would hold the
    // cases after this one, so the case sees a pause and nothing changes.
    const { action } = parsed.data;
    return action === "pause"
      ? {
          action,
          paused: true,
          pausedAt: "2026-12-21T09:00:00.000Z",
          alreadyPaused: false,
          stoppedRuns: 0,
          note: "The month is paused. No run was making pieces. No new pieces are written until the owner says to go on. Pictures and videos already being made can still finish. Posts already scheduled still go out, and the owner can still approve or change them.",
        }
      : action === "resume"
        ? {
            action,
            paused: false,
            pausedAt: null,
            wasPaused: false,
            note: "The month was not paused; nothing changed.",
          }
        : {
            action,
            paused: false,
            pausedAt: null,
            note: "The month's pieces are being made as planned.",
          };
  }
  const simulate = SIMULATED[capability];
  return simulate ? simulate(input) : null;
}

function coworkerIdsIn(input: unknown): string[] {
  if (!input || typeof input !== "object") return [];
  const { coworkerId, coworkerIds, assigneeCoworkerId } = input as {
    coworkerId?: unknown;
    coworkerIds?: unknown;
    /** save_task_schedule: the Coworker every run hands work to. */
    assigneeCoworkerId?: unknown;
  };
  return [
    ...(typeof coworkerId === "string" ? [coworkerId] : []),
    ...(typeof assigneeCoworkerId === "string" ? [assigneeCoworkerId] : []),
    ...(Array.isArray(coworkerIds)
      ? coworkerIds.filter((id): id is string => typeof id === "string")
      : []),
  ];
}

/** A refusal when an eval bot names a Coworker that is not its workspace's own. */
export async function evalCoworkerRefusal(
  workspaceId: string,
  input: unknown,
): Promise<string | null> {
  const ids = coworkerIdsIn(input);
  if (ids.length === 0) return null;
  const own = await prisma.coworker.count({
    where: {
      id: { in: ids },
      workspaceAccess: { some: { workspaceId, status: "GRANTED" } },
    },
  });
  return own === new Set(ids).size
    ? null
    : "That Coworker is not available in this workspace; pick one from find_coworkers.";
}
