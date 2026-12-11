/**
 * Automatic contact capture from every Soko Bot's connected mail, calendar,
 * Slack and X (docs/contacts/design.md, Phase 3).
 *
 * Each integration has a `ContactCaptureState`: per source, a forward
 * position (`since`) read every run, and a backward 12-month backfill read a
 * few pages per run, newest window first. The state is written after every
 * page, so a run that stops (deadline, Composio error, budget) resumes on the
 * page it did not finish. Writing goes through `captureContactInteraction`,
 * idempotent by `sourceRef`, so reading a page twice adds nothing.
 */
import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  getSokoBotVersion,
  SOKO_BOT_SLACK_CAPTURE_TOOLS,
  SOKO_BOT_X_CAPTURE_TOOLS,
  sokoBotReadsSlack,
  sokoBotReadsXDms,
} from "@sokosumi/soko-bot";
import {
  CONTACT_LIST_COLORS,
  normalizeContactChannelValue,
} from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";
import { getComposio } from "@/clients/composio.client";
import { AiGatewayBudgetError } from "@/lib/ai-gateway-budget";
import {
  addXDmPage,
  type CaptureCandidate,
  type ExtractContext,
  type Extraction,
  extractInboundMail,
  extractMeeting,
  extractSentMail,
  extractSlackConversation,
  extractXDms,
  keepXDmDay,
  newXDmWalk,
  parseEvent,
  parseMail,
  parseSlackConversation,
  parseSlackProfile,
  parseXDmEvent,
  parseXPage,
  parseXUser,
  type SlackConversation,
  type SlackProfile,
  slackCandidate,
  slackDays,
  type XDmEvent,
  type XDmWalk,
  type XUser,
  xCandidate,
  xDmWalkEvents,
} from "@/lib/contacts/capture-extract";
import type { CaptureSkipReason } from "@/lib/contacts/capture-filters";
import {
  judgeRoleInboxes,
  MIN_PERSON_PROBABILITY,
} from "@/lib/contacts/capture-judge";
import {
  contactNameKeys,
  followerNameKey,
  isLikelyBot,
  isLikelyBrand,
  type MatchContact,
  matchFollower,
  ownHost,
  parseXFollower,
  X_FOLLOWER_FIELDS,
  type XFollower,
} from "@/lib/contacts/x-followers";
import prisma from "@/lib/db/prisma";
import { EVAL_CONNECTED_ACCOUNT_PREFIX } from "@/lib/evals/eval-social-account";
import {
  type CoreError,
  createCoreLogger,
  emitCoreError,
  emitCoreWarning,
} from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { SLACK_INBOX, slackInboxEntries } from "@/lib/soko-bot/slack-inbox";
import { keepXDms } from "@/lib/soko-bot/x-inbox";
import {
  runIntegrationTool,
  SokoBotIntegrationError,
} from "@/services/composio-integration-tools.service";
import {
  enrichCompanies,
  workspacesWithPendingCompanies,
} from "@/services/contact-companies.service";
import {
  type EnrichmentStats,
  emptyEnrichmentStats,
  enrichWorkspaceContacts,
  workspacesWithPendingEnrichment,
} from "@/services/contact-enrichment.service";
import { ensureManualContactList } from "@/services/contact-lists.service";
import {
  type ImportanceStats,
  judgeWorkspaceImportance,
  refreshContactFamiliarity,
} from "@/services/contact-scores.service";
import {
  embedStaleContacts,
  workspacesWithStaleEmbeddings,
} from "@/services/contact-search.service";
import {
  addContactChannel,
  type ContactActor,
  captureContactInteraction,
  enrichContactFields,
  inContactTransaction,
  linkMemberByChannel,
  mergeContacts,
  upsertContact,
  workspaceMemberEmails,
} from "@/services/contacts.service";
import {
  type ActiveIntegration,
  fetchCalendarPage,
  fetchInboxPage,
  resolveProvider,
} from "@/services/soko-bot-integrations.service";

const DAY_MS = 24 * 60 * 60 * 1_000;
const CAPTURE_RETRY_START_MS = 30 * 60 * 1_000;
const CAPTURE_RETRY_MAX_ATTEMPT = 5;
const CAPTURE_RETRY_ERROR = "Contact capture provider read failed";
const CAPTURE_RECONNECT_ERROR =
  "Reconnect this account to resume contact capture.";

export const CAPTURE_SOURCES = [
  "mail.sent",
  "mail.received",
  "calendar",
  "slack",
  "x",
] as const;
export type CaptureSource = (typeof CAPTURE_SOURCES)[number];

/** Providers capture reads, and what it reads from each. */
const PROVIDER_SOURCES: Readonly<Record<string, readonly CaptureSource[]>> = {
  gmail: ["mail.sent", "mail.received"],
  outlook: ["mail.sent", "mail.received", "calendar"],
  googlecalendar: ["calendar"],
  [SOKO_BOT_SLACK_CAPTURE_TOOLS.provider]: ["slack"],
  [SOKO_BOT_X_CAPTURE_TOOLS.provider]: ["x"],
};

/** Gmail's folders for each mail source; Outlook uses its folder argument. */
const GMAIL_QUERY: Record<"mail.sent" | "mail.received", string> = {
  "mail.sent": "in:sent",
  "mail.received":
    "-in:sent -in:chats -in:drafts -in:spam -in:trash -category:promotions -category:social -category:updates -category:forums",
};

export interface CaptureLimits {
  backfillDays: number;
  /** Width of one backfill window; pages run newest first inside it. */
  windowDays: number;
  /** Composio pages per integration per run, all sources together. */
  pagesPerIntegration: number;
  mailPageSize: number;
  eventPageSize: number;
  /** Contact writes per workspace per run. */
  capturesPerWorkspace: number;
  /** Jev calls per workspace per run, for role inboxes. */
  judgeCallsPerWorkspace: number;
  judgeBatch: number;
  enrichmentsPerWorkspace: number;
  enrichmentUsdPerWorkspace: number;
  /** Jev importance judgements per workspace per run. */
  importanceJudgmentsPerWorkspace: number;
  /** Workspaces whose queued contacts are enriched per run. */
  enrichmentWorkspaces: number;
  /** Search documents embedded per workspace per run. */
  embeddingsPerWorkspace: number;
  /** Company websites read per workspace per run, and their model spend. */
  companiesPerWorkspace: number;
  companyUsdPerWorkspace: number;
  slackCallsPerRun: number;
  slackHistoryPagesPerConversation: number;
  /** A channel with more members is not a conversation. */
  slackSmallChannel: number;
  slackIntervalMs: number;
  /** X allows few calls per 15 minutes, so a run asks little. */
  xCallsPerRun: number;
  xIntervalMs: number;
  /** Followers change slowly: read from the newest once a day. */
  xFollowsIntervalMs: number;
  /** DM events the first, cheap read asks for. */
  /**
   * DM calls per run, of `xCallsPerRun`: a busy account's walk goes on next
   * run, and the rest stays for the follower walk.
   */
  xDmCallsPerRun: number;
  xDmProbeSize: number;
  /** DM events per page once the newest one is new. */
  xDmPageSize: number;
  /** Follow pages a day, followers and following walks together. */
  xFollowPages: number;
  /** Whether the following walk runs; off, followers get every page. */
  xFollowingWalk: boolean;
  /** Users on the first page of a walk that already read everyone once. */
  xFollowProbeSize: number;
  /**
   * Followers per page. X bills each one returned, and a page the write
   * budget ends inside is read again, so a page stays well under it.
   */
  xFollowPageSize: number;
  /** Re-read this much before `since`; capture is idempotent. */
  overlapMs: number;
  /** Pause between Composio calls, so a backfill never bursts. */
  callSpacingMs: number;
  /** How long a provider without the needed tools is left alone. */
  unsupportedPauseMs: number;
}

export const DEFAULT_CAPTURE_LIMITS: CaptureLimits = {
  backfillDays: 365,
  windowDays: 30,
  pagesPerIntegration: 6,
  mailPageSize: 50,
  eventPageSize: 100,
  capturesPerWorkspace: 400,
  judgeCallsPerWorkspace: 4,
  judgeBatch: 20,
  enrichmentsPerWorkspace: 40,
  enrichmentUsdPerWorkspace: 0.1,
  importanceJudgmentsPerWorkspace: 40,
  enrichmentWorkspaces: 10,
  embeddingsPerWorkspace: 1_000,
  companiesPerWorkspace: 15,
  companyUsdPerWorkspace: 0.03,
  slackCallsPerRun: 60,
  slackHistoryPagesPerConversation: 5,
  slackSmallChannel: 8,
  slackIntervalMs: 60 * 60 * 1_000,
  xCallsPerRun: 12,
  xIntervalMs: 60 * 60 * 1_000,
  xFollowsIntervalMs: DAY_MS,
  xDmCallsPerRun: 7,
  xDmProbeSize: 10,
  xDmPageSize: 20,
  xFollowPages: 4,
  // Off until X's refusal of the following read is understood (#7255
  // stalled every day on it).
  xFollowingWalk: false,
  xFollowProbeSize: 20,
  xFollowPageSize: 100,
  overlapMs: 10 * 60 * 1_000,
  callSpacingMs: 250,
  unsupportedPauseMs: DAY_MS,
};

interface SourceCursor {
  /** Everything after this was read forward. */
  since: string;
  /** The backfill reads before this; `null` once it reached the floor. */
  backfillUntil: string | null;
  /** The page inside the current backfill window still to read. */
  pageToken: string | null;
  /** Slack's forward pass resumes its conversation walk here. */
  forwardToken?: string | null;
  /** The newest X DM event read; a run whose newest is still it reads no more. */
  newestDmId?: string;
  /** An X DM walk that took more than one run, where it stands. */
  dmWalk?: XDmWalk;
  /** When the day's X follow pages were read, for both walks together. */
  followsAt?: string;
  /** Before `xWalks`: the followers walk, carried over once. */
  followersToken?: string | null;
  followersWalked?: boolean;
  followersWalkFrom?: string;
  /** The owner's followers and the people they follow, walked apart. */
  xWalks?: Partial<Record<XWalkKind, XWalk>>;
  /** Provider lacks a needed tool: left alone until then. */
  pausedUntil?: string;
  retry?: { attempts: number; after: string; connectedAt: string | null };
}

type XWalkKind = "followers" | "following";

interface XWalk {
  /** The page still to read; set until all were read. */
  token?: string | null;
  /**
   * Everyone was read once; a later walk stops at a page of people who were
   * all contacts before it began.
   */
  walked?: boolean;
  /** When the current walk began at the newest. */
  walkFrom?: string;
  /** The last failure of this walk, kept until it reads a page again. */
  error?: { at: string; message: string };
}

/** What each walk reads, the list it adds new people to, and the side it records. */
const X_WALKS: Record<
  XWalkKind,
  {
    tool: string;
    list: string;
    color: (typeof CONTACT_LIST_COLORS)[number];
    side: "followsUser" | "followedByUser";
  }
> = {
  followers: {
    tool: SOKO_BOT_X_CAPTURE_TOOLS.followers,
    list: "X followers",
    color: CONTACT_LIST_COLORS[6],
    side: "followsUser",
  },
  following: {
    tool: SOKO_BOT_X_CAPTURE_TOOLS.following,
    list: "X following",
    color: CONTACT_LIST_COLORS[7],
    side: "followedByUser",
  },
};

/**
 * The walks, from the old followers fields on first read. The followers walk
 * goes on where it stood: the migration took who follows the owner from the
 * "X followers" list, so nothing is read again. Known gap, accepted to save
 * a second paid pass: followers an old walk joined to an existing contact
 * without listing them get `followsUser` only if a later walk reaches them.
 * Before `followersWalked` existed, `followsAt` was set only by a finished
 * walk.
 */
function xWalksOf(cursor: SourceCursor): Partial<Record<XWalkKind, XWalk>> {
  if (!cursor.xWalks) {
    cursor.xWalks = cursor.followsAt
      ? {
          followers: {
            token: cursor.followersToken ?? null,
            walked: cursor.followersWalked ?? true,
            walkFrom: cursor.followersWalkFrom,
          },
        }
      : {};
    delete cursor.followersToken;
    delete cursor.followersWalked;
    delete cursor.followersWalkFrom;
  }
  return cursor.xWalks;
}

type CaptureCursor = Partial<Record<CaptureSource, SourceCursor>>;

export type SkipCounts = Partial<Record<CaptureSkipReason, number>>;

export interface CaptureStats {
  integrations: number;
  pages: number;
  candidates: number;
  created: number;
  updated: number;
  interactions: number;
  merged: number;
  mergeSuggestions: number;
  judged: number;
  failed: number;
  skipped: SkipCounts;
  backfillsCompleted: number;
  unsupported: string[];
  /** Content-free: provider errors and contact writes can quote mail or addresses. */
  errors: CaptureFailure[];
}

interface CaptureFailure {
  integrationId?: string;
  provider?: string;
  source?: string;
  failure: ReturnType<typeof messageSafeErrorFields>;
  /** An X follow walk's own error text: X's and Composio's, never a user's. */
  message?: string;
}

/**
 * One error event per failure the run survives, with that item's context.
 * Capture only runs in its cron, so the event is standalone. The error can
 * quote a mail, a message or a contact, so it carries no cause, only
 * `failure`.
 */
function emitCaptureError(
  context: Record<string, unknown>,
  error: Omit<CoreError, "cause">,
  cause: unknown,
) {
  emitCoreError({ operation: "contact_capture", ...context }, error, {
    failure: messageSafeErrorFields(cause),
  });
}

function emptyStats(): CaptureStats {
  return {
    integrations: 0,
    pages: 0,
    candidates: 0,
    created: 0,
    updated: 0,
    interactions: 0,
    merged: 0,
    mergeSuggestions: 0,
    judged: 0,
    failed: 0,
    skipped: {},
    backfillsCompleted: 0,
    unsupported: [],
    errors: [],
  };
}

function skip(stats: CaptureStats, reasons: readonly CaptureSkipReason[]) {
  for (const reason of reasons)
    stats.skipped[reason] = (stats.skipped[reason] ?? 0) + 1;
}

interface WorkspaceBudget {
  captures: number;
  judgeCalls: number;
}

export interface ContactCaptureSyncResult {
  workspaces: number;
  integrations: number;
  captured: number;
  created: number;
  enriched: number;
  merged: number;
  failed: number;
}

interface CaptureRow {
  id: string;
  provider: string;
  composioAccountId: string;
  connectedAt: Date | null;
  connectorUserId: string | null;
  cursor: Prisma.JsonValue | null;
  sokoBot: {
    id: string;
    userId: string | null;
    workspaceId: string;
    versionId: string | null;
  };
  contactCaptureState: {
    id: string;
    backfillFloor: Date;
    cursor: Prisma.JsonValue;
    lastRunAt: Date | null;
    createdAt: Date;
  } | null;
}

interface RunContext {
  integration: ActiveIntegration;
  row: CaptureRow;
  teammateUserId: string;
  actor: ContactActor;
  identity: { ownerEmails: Set<string>; teammateEmails: Set<string> };
  budget: WorkspaceBudget;
  stats: CaptureStats;
  pagesLeft: number;
  now: Date;
  shouldContinue: () => boolean;
}

/** Page result: `complete` is false when a write budget cut it short. */
interface PageOutcome {
  complete: boolean;
}

function readCursor(value: Prisma.JsonValue | undefined): CaptureCursor {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as CaptureCursor;
}

function toJson(cursor: CaptureCursor): Prisma.InputJsonObject {
  return JSON.parse(JSON.stringify(cursor));
}

/** Active integrations capture reads, optionally of one workspace. */
async function loadCaptureRows(workspaceId?: string): Promise<CaptureRow[]> {
  return prisma.sokoBotIntegration.findMany({
    where: {
      status: "ACTIVE",
      provider: { in: Object.keys(PROVIDER_SOURCES) },
      // An eval lane's stand-in connection has nothing to read.
      composioAccountId: { not: { startsWith: EVAL_CONNECTED_ACCOUNT_PREFIX } },
      sokoBot: { archivedAt: null, ...(workspaceId ? { workspaceId } : {}) },
    },
    select: {
      id: true,
      provider: true,
      composioAccountId: true,
      connectedAt: true,
      connectorUserId: true,
      cursor: true,
      sokoBot: {
        select: { id: true, userId: true, workspaceId: true, versionId: true },
      },
      contactCaptureState: {
        select: {
          id: true,
          backfillFloor: true,
          cursor: true,
          lastRunAt: true,
          createdAt: true,
        },
      },
    },
    orderBy: { createdAt: "asc" },
  });
}

/** Execute can fail for a tool or request even while its account is healthy. */
async function checkCaptureConnection(row: CaptureRow) {
  const composio = await getComposio();
  if (!composio) return;
  try {
    const account = await composio.connectedAccounts.get(
      row.composioAccountId,
      {
        signal: AbortSignal.timeout(2_000),
      },
    );
    if (
      account.id !== row.composioAccountId ||
      account.toolkit.slug !== row.provider
    )
      return;
    if (account.isDisabled) return "connected_account_disabled";
    switch (account.status) {
      case "EXPIRED":
        return "auth_refresh_required";
      case "FAILED":
      case "INACTIVE":
      case "REVOKED":
        return "connected_account_inactive";
    }
  } catch (error) {
    const { ComposioConnectedAccountNotFoundError, handleToolExecutionError } =
      await import("@composio/core");
    // A generic lookup failure can affect every account during an outage.
    if (
      error instanceof Error &&
      handleToolExecutionError("connected account lookup", error) instanceof
        ComposioConnectedAccountNotFoundError
    )
      return "connected_account_not_found";
  }
}

/** X or Composio refused a follow page: its message is theirs, never a user's. */
class XFollowReadError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : "X refused the read", {
      cause,
    });
    this.name = "XFollowReadError";
  }
}

function isConflict(error: unknown): boolean {
  return error instanceof HTTPException && error.status === 409;
}

export class ContactCaptureService {
  private readonly limits: CaptureLimits;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly clock: () => Date;

  constructor(
    options: {
      limits?: Partial<CaptureLimits>;
      sleep?: (ms: number) => Promise<void>;
      now?: () => Date;
    } = {},
  ) {
    this.limits = { ...DEFAULT_CAPTURE_LIMITS, ...options.limits };
    this.sleep =
      options.sleep ??
      ((ms) =>
        ms > 0
          ? new Promise((resolve) => setTimeout(resolve, ms))
          : Promise.resolve());
    this.clock = options.now ?? (() => new Date());
  }

  /** One cron run: capture per workspace, then enrich queued contacts. */
  async sync(input: {
    shouldContinue: () => boolean;
  }): Promise<ContactCaptureSyncResult> {
    const result: ContactCaptureSyncResult = {
      workspaces: 0,
      integrations: 0,
      captured: 0,
      created: 0,
      enriched: 0,
      merged: 0,
      failed: 0,
    };
    const rows = await loadCaptureRows();
    // Whoever waited longest goes first, so a big backfill never starves
    // the others.
    rows.sort(
      (a, b) =>
        (a.contactCaptureState?.lastRunAt?.getTime() ?? 0) -
        (b.contactCaptureState?.lastRunAt?.getTime() ?? 0),
    );
    const byWorkspace = new Map<string, CaptureRow[]>();
    for (const row of rows) {
      const list = byWorkspace.get(row.sokoBot.workspaceId) ?? [];
      list.push(row);
      byWorkspace.set(row.sokoBot.workspaceId, list);
    }
    const pendingEnrichment = await workspacesWithPendingEnrichment(
      this.limits.enrichmentWorkspaces,
    );
    const workspaceIds = [
      ...new Set([
        ...byWorkspace.keys(),
        ...pendingEnrichment,
        ...(await workspacesWithStaleEmbeddings(
          this.limits.enrichmentWorkspaces,
        )),
        ...(this.limits.companiesPerWorkspace > 0
          ? await workspacesWithPendingCompanies(
              this.limits.enrichmentWorkspaces,
            )
          : []),
      ]),
    ];
    for (const workspaceId of workspaceIds) {
      if (!input.shouldContinue()) break;
      const run = await this.runWorkspace(
        workspaceId,
        byWorkspace.get(workspaceId) ?? [],
        input.shouldContinue,
      );
      result.workspaces += 1;
      result.integrations += run.capture.integrations;
      result.captured += run.capture.interactions;
      result.created += run.capture.created;
      result.enriched += run.enrichment.enriched;
      result.merged += run.capture.merged + run.enrichment.merged;
      result.failed += run.capture.failed;
    }
    return result;
  }

  /** One workspace's capture and enrichment, outside the cron (lab, tests). */
  async captureWorkspace(
    workspaceId: string,
    shouldContinue: () => boolean,
  ): Promise<{ capture: CaptureStats; enrichment: EnrichmentStats }> {
    return this.runWorkspace(
      workspaceId,
      await loadCaptureRows(workspaceId),
      shouldContinue,
    );
  }

  /** Capture and enrichment for one workspace; one wide event per run. */
  private async runWorkspace(
    workspaceId: string,
    rows: CaptureRow[],
    shouldContinue: () => boolean,
  ): Promise<{ capture: CaptureStats; enrichment: EnrichmentStats }> {
    const log = createCoreLogger({ operation: "contact_capture" });
    const stats = emptyStats();
    const enrichment = emptyEnrichmentStats();
    const importance: ImportanceStats = { judged: 0, failed: 0 };
    const search = { embedded: 0, costUsd: 0, failed: false };
    const companies = { looked: 0, filled: 0, costUsd: 0 };
    const budget: WorkspaceBudget = {
      captures: this.limits.capturesPerWorkspace,
      judgeCalls: this.limits.judgeCallsPerWorkspace,
    };
    try {
      const members = rows.length
        ? await workspaceMemberEmails(workspaceId)
        : new Map<string, string>();
      for (const [userId, email] of members)
        await linkMemberByChannel(workspaceId, userId, "EMAIL", email);
      for (const row of rows) {
        if (!shouldContinue()) break;
        await this.captureIntegration(
          row,
          members,
          budget,
          stats,
          shouldContinue,
        );
      }
      await enrichWorkspaceContacts({
        workspaceId,
        budget: {
          enrichments: this.limits.enrichmentsPerWorkspace,
          usd: this.limits.enrichmentUsdPerWorkspace,
        },
        stats: enrichment,
        shouldContinue,
      });
      // Familiarity fades with time even without new interactions.
      await refreshContactFamiliarity(prisma, { workspaceId });
      await judgeWorkspaceImportance({
        workspaceId,
        budget: this.limits.importanceJudgmentsPerWorkspace,
        stats: importance,
        shouldContinue,
      });
      // Last, and on their own: catching up never holds capture back.
      if (shouldContinue())
        Object.assign(
          companies,
          await enrichCompanies(workspaceId, {
            limit: this.limits.companiesPerWorkspace,
            usd: this.limits.companyUsdPerWorkspace,
            shouldContinue,
          }).catch((error: unknown) => {
            emitCaptureError(
              { workspace: { id: workspaceId } },
              {
                message: "Could not look up the companies of captured contacts",
                why: "The company lookup step threw",
                fix: "Capture is unaffected; the next contact capture run looks them up again.",
              },
              error,
            );
            return companies;
          }),
        );
      if (shouldContinue())
        Object.assign(
          search,
          await embedStaleContacts(workspaceId, {
            limit: this.limits.embeddingsPerWorkspace,
            shouldContinue,
          }).catch((error: unknown) => {
            if (!(error instanceof AiGatewayBudgetError)) {
              emitCaptureError(
                { workspace: { id: workspaceId } },
                {
                  message: "Could not update contact search for a workspace",
                  why: "The embedding step threw",
                  fix: "Search keeps its old entries; the next contact capture run embeds the changed contacts.",
                },
                error,
              );
            }
            return { embedded: 0, costUsd: 0, failed: true };
          }),
        );
    } catch (error) {
      stats.errors.push({ failure: messageSafeErrorFields(error) });
      emitCaptureError(
        { workspace: { id: workspaceId } },
        {
          message: "Contact capture stopped early for a workspace",
          why: "A capture step threw outside any one integration",
          fix: "The next contact capture run continues from the saved cursors. If it repeats, look up the error name and code under failure.",
        },
        error,
      );
    } finally {
      log.set({
        workspace: { id: workspaceId },
        contactCapture: {
          integrations: stats.integrations,
          pages: stats.pages,
          candidates: stats.candidates,
          created: stats.created,
          updated: stats.updated,
          interactions: stats.interactions,
          merged: stats.merged,
          mergeSuggestions: stats.mergeSuggestions,
          judged: stats.judged,
          failed: stats.failed,
          skipped: stats.skipped,
          backfillsCompleted: stats.backfillsCompleted,
          unsupported: stats.unsupported,
          errors: stats.errors.slice(0, 5),
          budget: {
            capturesLeft: budget.captures,
            judgeCallsLeft: budget.judgeCalls,
            exhausted: budget.captures <= 0,
          },
        },
        contactImportance: importance,
        contactCompanies: {
          looked: companies.looked,
          filled: companies.filled,
          costUsd: Math.round(companies.costUsd * 1e6) / 1e6,
        },
        contactSearch: {
          embedded: search.embedded,
          failed: search.failed,
          costUsd: Math.round(search.costUsd * 1e6) / 1e6,
        },
        contactEnrichment: {
          ...enrichment,
          costUsd: Math.round(enrichment.costUsd * 1e6) / 1e6,
        },
      });
      log.emit();
    }
    return { capture: stats, enrichment };
  }

  private async captureIntegration(
    row: CaptureRow,
    members: Map<string, string>,
    budget: WorkspaceBudget,
    stats: CaptureStats,
    shouldContinue: () => boolean,
  ): Promise<void> {
    // A personal bot's integration is its owner's; a shared bot's belongs to
    // whoever connected it.
    const teammateUserId = row.connectorUserId ?? row.sokoBot.userId;
    if (!teammateUserId) return;
    stats.integrations += 1;
    const now = this.clock();
    const state =
      row.contactCaptureState ??
      (await prisma.contactCaptureState.upsert({
        where: { integrationId: row.id },
        create: {
          integrationId: row.id,
          backfillFloor: new Date(
            now.getTime() - this.limits.backfillDays * DAY_MS,
          ),
        },
        update: {},
        select: {
          id: true,
          backfillFloor: true,
          cursor: true,
          lastRunAt: true,
          createdAt: true,
        },
      }));
    const ownerEmail = members.get(teammateUserId);
    const context: RunContext = {
      integration: {
        id: row.id,
        sokoBotId: row.sokoBot.id,
        provider: resolveProvider(row.provider),
        composioAccountId: row.composioAccountId,
        connectorUserId: row.connectorUserId,
        cursor: row.cursor,
      },
      row,
      teammateUserId,
      actor: {
        workspaceId: row.sokoBot.workspaceId,
        userId: teammateUserId,
        sokoBotId: row.sokoBot.id,
      },
      identity: {
        ownerEmails: new Set(ownerEmail ? [ownerEmail] : []),
        teammateEmails: new Set(members.values()),
      },
      budget,
      stats,
      pagesLeft: this.limits.pagesPerIntegration,
      now,
      shouldContinue,
    };
    const cursor = readCursor(state.cursor);
    // Forward from when capture was scheduled; the backfill reads before it.
    const start = new Date(
      Math.min(state.createdAt.getTime(), now.getTime()),
    ).toISOString();
    let lastError: string | null = null;
    let connectionCheck: ReturnType<typeof checkCaptureConnection> | undefined;
    const connectedAt = row.connectedAt?.toISOString() ?? null;
    for (const source of PROVIDER_SOURCES[row.provider] ?? []) {
      const current: SourceCursor = cursor[source] ?? {
        since: start,
        backfillUntil: start,
        pageToken: null,
      };
      cursor[source] = current;
      if (current.retry?.connectedAt !== connectedAt) delete current.retry;
      if (
        (current.pausedUntil && new Date(current.pausedUntil) > now) ||
        (current.retry && new Date(current.retry.after) > now)
      )
        continue;
      delete current.pausedUntil;
      const save = () =>
        prisma.contactCaptureState.updateMany({
          where: { id: state.id },
          data: { cursor: toJson(cursor) },
        });
      const pagesBefore = stats.pages;
      try {
        if (source === "slack") {
          await this.captureSlack(context, current, state.backfillFloor, save);
        } else if (source === "x") {
          await this.captureX(context, current, state.backfillFloor, save);
        } else {
          await this.readForward(context, source, current, save);
          // Mail the owner received only counts from people they wrote to, so
          // the sent backfill runs first.
          if (
            source !== "mail.received" ||
            cursor["mail.sent"]?.backfillUntil === null
          )
            await this.backfill(
              context,
              source,
              current,
              state.backfillFloor,
              save,
            );
        }
        if (stats.pages > pagesBefore) delete current.retry;
      } catch (error) {
        const failure = {
          integrationId: row.id,
          provider: row.provider,
          source,
        };
        if (
          error instanceof SokoBotIntegrationError &&
          error.kind === "UPSTREAM"
        ) {
          const { status, connectionReason } = error.details;
          const reason =
            connectionReason ??
            ([200, 400, 401, 403, 404, 410].includes(status ?? 0) &&
            shouldContinue()
              ? await (connectionCheck ??= checkCaptureConnection(row))
              : undefined);
          if (reason) {
            const changed = await prisma.sokoBotIntegration.updateMany({
              where: {
                id: row.id,
                status: "ACTIVE",
                composioAccountId: row.composioAccountId,
                connectedAt: row.connectedAt,
              },
              data: {
                status: "FAILED",
                lastError: CAPTURE_RECONNECT_ERROR,
                lastErrorAt: now,
              },
            });
            if (changed.count > 0) {
              delete current.retry;
              lastError = CAPTURE_RECONNECT_ERROR;
              stats.failed += 1;
              emitCoreWarning(
                {
                  operation: "contact_capture",
                  workspace: { id: row.sokoBot.workspaceId },
                  contactCaptureSource: failure,
                },
                {
                  message: "Contact capture connection needs reconnection",
                  why: "The provider reported that the connected account can no longer be used",
                  fix: "The owner can reconnect it in Connections to resume capture.",
                },
                {
                  failure: {
                    ...messageSafeErrorFields(error),
                    connectionReason: reason,
                  },
                },
              );
            }
            break;
          }
          if (source !== "x" && error.details.operation) {
            const attempts = Math.min(
              (current.retry?.attempts ?? 0) + 1,
              CAPTURE_RETRY_MAX_ATTEMPT,
            );
            const delay = CAPTURE_RETRY_START_MS * 2 ** (attempts - 1);
            const after = new Date(now.getTime() + delay).toISOString();
            current.retry = { attempts, after, connectedAt };
            await save();
            stats.failed += 1;
            const safe = messageSafeErrorFields(error);
            stats.errors.push({ ...failure, failure: safe });
            emitCoreWarning(
              {
                operation: "contact_capture",
                workspace: { id: row.sokoBot.workspaceId },
                contactCaptureSource: { ...failure, retryAt: after },
              },
              {
                message: "Contact capture source will retry",
                why: "Reading the source from its provider failed",
                fix: "Capture resumes from the saved cursor after the retry delay.",
              },
              { failure: safe },
            );
            continue;
          }
        }
        if (
          error instanceof SokoBotIntegrationError &&
          error.kind === "NOT_FOUND"
        ) {
          delete current.retry;
          current.pausedUntil = new Date(
            now.getTime() + this.limits.unsupportedPauseMs,
          ).toISOString();
          stats.unsupported.push(`${row.provider}:${source}`);
          await save();
          continue;
        }
        lastError = error instanceof Error ? error.message : "unknown";
        stats.errors.push({
          ...failure,
          failure: messageSafeErrorFields(error),
        });
        emitCaptureError(
          {
            workspace: { id: row.sokoBot.workspaceId },
            contactCaptureSource: failure,
          },
          {
            message: "Could not read a contact capture source",
            why: "Reading the source from its provider failed",
            fix: "The source keeps its cursor and the next contact capture run reads it again; its last error is on the capture state.",
          },
          error,
        );
      }
    }
    const sources = PROVIDER_SOURCES[row.provider] ?? [];
    const done = sources.every(
      (source) => cursor[source]?.backfillUntil === null,
    );
    const updated = await prisma.contactCaptureState.updateMany({
      where: { id: state.id },
      data: {
        cursor: toJson(cursor),
        lastRunAt: now,
        lastError:
          lastError?.slice(0, 500) ??
          (sources.some((source) => cursor[source]?.retry)
            ? CAPTURE_RETRY_ERROR
            : null),
        ...(done ? { backfillCompletedAt: now } : {}),
      },
    });
    if (done && updated.count > 0) stats.backfillsCompleted += 1;
  }

  // -------------------------------------------------------------------------
  // Mail and calendar: forward window every run, backward windows after it.
  // -------------------------------------------------------------------------

  private async readForward(
    context: RunContext,
    source: Exclude<CaptureSource, "slack" | "x">,
    cursor: SourceCursor,
    save: () => Promise<unknown>,
  ): Promise<void> {
    const startedAt = context.now;
    const from = new Date(
      new Date(cursor.since).getTime() - this.limits.overlapMs,
    );
    let pageToken: string | undefined;
    do {
      if (!this.canRead(context)) return;
      const page = await this.readPage(context, source, {
        from,
        to: startedAt,
        pageToken,
      });
      if (!page.complete) return;
      pageToken = page.nextPageToken ?? undefined;
    } while (pageToken);
    cursor.since = startedAt.toISOString();
    await save();
  }

  private async backfill(
    context: RunContext,
    source: Exclude<CaptureSource, "slack" | "x">,
    cursor: SourceCursor,
    floor: Date,
    save: () => Promise<unknown>,
  ): Promise<void> {
    while (cursor.backfillUntil !== null && this.canRead(context)) {
      const until = new Date(cursor.backfillUntil);
      const from = new Date(
        Math.max(
          floor.getTime(),
          until.getTime() - this.limits.windowDays * DAY_MS,
        ),
      );
      const page = await this.readPage(context, source, {
        from,
        to: until,
        pageToken: cursor.pageToken ?? undefined,
      });
      if (!page.complete) return;
      if (page.nextPageToken) {
        cursor.pageToken = page.nextPageToken;
      } else {
        cursor.pageToken = null;
        cursor.backfillUntil =
          from.getTime() <= floor.getTime() ? null : from.toISOString();
      }
      await save();
    }
  }

  private canRead(context: RunContext): boolean {
    return (
      context.shouldContinue() &&
      context.pagesLeft > 0 &&
      context.budget.captures > 0
    );
  }

  private async readPage(
    context: RunContext,
    source: Exclude<CaptureSource, "slack" | "x">,
    window: { from: Date; to: Date; pageToken?: string },
  ): Promise<PageOutcome & { nextPageToken: string | null }> {
    context.pagesLeft -= 1;
    context.stats.pages += 1;
    await this.sleep(this.limits.callSpacingMs);
    const extract: ExtractContext = {
      provider: context.integration.provider.id,
      teammateUserId: context.teammateUserId,
      identity: context.identity,
    };
    if (source === "calendar") {
      const page = await fetchCalendarPage(context.integration, {
        from: window.from,
        to: window.to,
        limit: this.limits.eventPageSize,
        pageToken: window.pageToken,
      });
      const extraction = mergeExtractions(
        page.raw.flatMap((raw) => {
          const event = parseEvent(raw);
          return event ? [extractMeeting(event, extract, context.now)] : [];
        }),
      );
      const outcome = await this.write(context, extraction);
      return { ...outcome, nextPageToken: page.nextPageToken };
    }
    const page = await fetchInboxPage(context.integration, {
      since: window.from,
      before: window.to,
      query:
        context.integration.provider.id === "gmail"
          ? GMAIL_QUERY[source]
          : undefined,
      folder: source === "mail.sent" ? "sentitems" : undefined,
      includePayload: true,
      limit: this.limits.mailPageSize,
      pageToken: window.pageToken,
    });
    const mails = page.raw.flatMap((raw) => parseMail(raw) ?? []);
    let extraction: Extraction;
    if (source === "mail.sent") {
      // The sender of sent mail is the owner, under whichever alias.
      for (const mail of mails)
        if (mail.from) context.identity.ownerEmails.add(mail.from.email);
      extraction = mergeExtractions(
        mails.map((mail) => extractSentMail(mail, extract)),
      );
    } else {
      extraction = await this.answeredOnly(
        context,
        mergeExtractions(
          mails.map((mail) => extractInboundMail(mail, extract)),
        ),
      );
    }
    const outcome = await this.write(context, extraction);
    return { ...outcome, nextPageToken: page.nextPageToken };
  }

  /** Inbound mail counts only from people this teammate wrote to or met. */
  private async answeredOnly(
    context: RunContext,
    extraction: Extraction,
  ): Promise<Extraction> {
    const emails = [
      ...new Set(
        extraction.candidates.flatMap((candidate) =>
          candidate.channels
            .filter((channel) => channel.type === "EMAIL")
            .map((channel) => channel.value),
        ),
      ),
    ];
    if (emails.length === 0) return extraction;
    const known = new Set(
      (
        await prisma.contactChannel.findMany({
          where: {
            workspaceId: context.actor.workspaceId,
            type: "EMAIL",
            value: { in: emails },
            contact: {
              interactions: {
                some: {
                  userId: context.teammateUserId,
                  direction: { in: ["OUT", "BOTH"] },
                },
              },
            },
          },
          select: { value: true },
        })
      ).map((channel) => channel.value),
    );
    const candidates = extraction.candidates.filter((candidate) =>
      candidate.channels.some(
        (channel) => channel.type === "EMAIL" && known.has(channel.value),
      ),
    );
    return {
      candidates,
      skipped: [
        ...extraction.skipped,
        ...Array<CaptureSkipReason>(
          extraction.candidates.length - candidates.length,
        ).fill("unanswered_inbound"),
      ],
    };
  }

  // -------------------------------------------------------------------------
  // Writing.
  // -------------------------------------------------------------------------

  /**
   * Writes a page's candidates. Already captured ones are skipped before any
   * transaction; role inboxes need the judge. `complete` is false when the
   * workspace's write budget ran out, so the caller re-reads the page.
   */
  private async write(
    context: RunContext,
    extraction: Extraction,
  ): Promise<PageOutcome> {
    const { stats, budget } = context;
    skip(stats, extraction.skipped);
    const fresh = await this.withoutCaptured(context, extraction.candidates);
    skip(
      stats,
      Array<CaptureSkipReason>(
        extraction.candidates.length - fresh.length,
      ).fill("duplicate"),
    );
    const accepted = await this.judgeBorderline(context, fresh);
    for (const candidate of accepted) {
      if (budget.captures <= 0) return { complete: false };
      budget.captures -= 1;
      stats.candidates += 1;
      await this.capture(context, candidate);
    }
    return { complete: true };
  }

  private async withoutCaptured(
    context: RunContext,
    candidates: CaptureCandidate[],
  ): Promise<CaptureCandidate[]> {
    const unique = [
      ...new Map(
        candidates.map((candidate) => [
          `${candidate.interaction.channel}:${candidate.interaction.sourceRef}`,
          candidate,
        ]),
      ).values(),
    ];
    if (unique.length === 0) return [];
    const existing = await prisma.contactInteraction.findMany({
      where: {
        workspaceId: context.actor.workspaceId,
        OR: (["EMAIL", "MEETING", "SLACK", "X"] as const).map((channel) => ({
          channel,
          sourceRef: {
            in: unique
              .filter((candidate) => candidate.interaction.channel === channel)
              .map((candidate) => candidate.interaction.sourceRef),
          },
        })),
      },
      select: { channel: true, sourceRef: true },
    });
    const seen = new Set(
      existing.map((row) => `${row.channel}:${row.sourceRef}`),
    );
    return unique.filter(
      (candidate) =>
        !seen.has(
          `${candidate.interaction.channel}:${candidate.interaction.sourceRef}`,
        ),
    );
  }

  /** Role inboxes pass only on Jev's word, within the workspace's call budget. */
  private async judgeBorderline(
    context: RunContext,
    candidates: CaptureCandidate[],
  ): Promise<CaptureCandidate[]> {
    const borderline = candidates.filter((candidate) => candidate.borderline);
    if (borderline.length === 0) return candidates;
    const accepted = new Set<CaptureCandidate>(
      candidates.filter((candidate) => !candidate.borderline),
    );
    // One verdict per address, shared by its interactions on the page.
    const byEmail = new Map<string, CaptureCandidate[]>();
    for (const candidate of borderline) {
      const email = candidate.channels[0]?.value ?? "";
      byEmail.set(email, [...(byEmail.get(email) ?? []), candidate]);
    }
    const emails = [...byEmail.keys()];
    for (
      let start = 0;
      start < emails.length;
      start += this.limits.judgeBatch
    ) {
      const batch = emails.slice(start, start + this.limits.judgeBatch);
      let ratings: number[] | null = null;
      if (context.budget.judgeCalls > 0) {
        context.budget.judgeCalls -= 1;
        context.stats.judged += batch.length;
        ratings = await judgeRoleInboxes(
          batch.map((email) => {
            const sample = byEmail.get(email)?.[0];
            return {
              email,
              name: sample?.name ?? null,
              topic: sample?.interaction.summary ?? "",
              direction: sample?.interaction.direction ?? "OUT",
            };
          }),
        );
      }
      batch.forEach((email, index) => {
        const group = byEmail.get(email) ?? [];
        if (ratings === null) {
          skip(
            context.stats,
            Array<CaptureSkipReason>(group.length).fill("borderline_unjudged"),
          );
        } else if ((ratings[index] ?? 0) >= MIN_PERSON_PROBABILITY) {
          for (const candidate of group) accepted.add(candidate);
        } else {
          skip(
            context.stats,
            Array<CaptureSkipReason>(group.length).fill("borderline_rejected"),
          );
        }
      });
    }
    return candidates.filter((candidate) => accepted.has(candidate));
  }

  private async capture(
    context: RunContext,
    candidate: CaptureCandidate,
  ): Promise<void> {
    const { stats, actor } = context;
    const channels = candidate.channels.flatMap((channel) => {
      const value = normalizeContactChannelValue(channel.type, channel.value);
      return value
        ? [{ type: channel.type, value, verified: channel.verified ?? false }]
        : [];
    });
    if (!channels.length) {
      skip(stats, ["invalid_address"]);
      return;
    }
    const attempt = () =>
      inContactTransaction((tx) =>
        captureContactInteraction(tx, actor, {
          name: candidate.name,
          organization: candidate.organization,
          role: candidate.role,
          channels,
          interaction: candidate.interaction,
          teammateUserId: context.teammateUserId,
        }),
      );
    let result: Awaited<ReturnType<typeof attempt>>;
    try {
      result = await attempt().catch((error: unknown) => {
        if (isConflict(error)) return attempt();
        throw error;
      });
    } catch (error) {
      stats.failed += 1;
      emitCaptureError(
        {
          workspace: { id: actor.workspaceId },
          contactCaptureIntegration: { id: context.row.id },
        },
        {
          message: "Could not save a captured contact",
          why: "The contact write transaction failed",
          fix: "The contact is skipped this run and captured again when it next appears. If it repeats, look up the error name and code under failure.",
        },
        error,
      );
      return;
    }
    if (result.created) stats.created += 1;
    else if (result.changed) stats.updated += 1;
    if (result.interactionCreated) stats.interactions += 1;
    const suggestion = result.mergeSuggestion;
    if (!suggestion) return;
    // A Slack profile vouches that its email and its Slack account are one
    // person: certain enough to merge. Anything else is a suggestion.
    const verified = channels.every((channel) => channel.verified);
    if (!verified) {
      stats.mergeSuggestions += 1;
      return;
    }
    const [winner, ...losers] = suggestion.contactIds;
    if (!winner || losers.length === 0) return;
    try {
      await inContactTransaction((tx) =>
        mergeContacts(tx, actor, winner, losers),
      );
      stats.merged += 1;
    } catch (error) {
      stats.mergeSuggestions += 1;
      emitCoreWarning(
        {
          operation: "contact_capture",
          workspace: { id: actor.workspaceId },
          contactCaptureIntegration: { id: context.row.id },
        },
        {
          message: "Suggested a contact merge instead of merging",
          why: "The verified merge transaction failed",
          fix: "Nothing is lost: the merge stays a suggestion the user can accept.",
        },
        { failure: messageSafeErrorFields(error) },
      );
    }
  }

  // -------------------------------------------------------------------------
  // Slack: whom the owner talks with in direct messages and small channels.
  // -------------------------------------------------------------------------

  /** One Composio call within a run's call budget, spaced out. */
  private async call(
    context: RunContext,
    budget: { calls: number },
    tool: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    budget.calls -= 1;
    context.stats.pages += 1;
    await this.sleep(this.limits.callSpacingMs);
    return runIntegrationTool(context.integration, tool, args);
  }

  private async captureSlack(
    context: RunContext,
    cursor: SourceCursor,
    floor: Date,
    save: () => Promise<unknown>,
  ): Promise<void> {
    const tools = SOKO_BOT_SLACK_CAPTURE_TOOLS;
    const budget = { calls: this.limits.slackCallsPerRun };
    // Feature detection: a toolkit without the tool, or an account that
    // cannot say who it is, pauses Slack capture for this integration.
    const auth = await this.call(context, budget, tools.authTest, {}).catch(
      (error: unknown) => {
        if (error instanceof SokoBotIntegrationError) throw error;
        throw new SokoBotIntegrationError(
          error instanceof Error ? error.message : "Slack is unavailable",
          "NOT_FOUND",
        );
      },
    );
    const ownerSlackId = textOf(auth, "user_id");
    const teamId = textOf(auth, "team_id");
    if (!ownerSlackId || !teamId)
      throw new SokoBotIntegrationError(
        "Slack did not say who is connected",
        "NOT_FOUND",
      );
    const profiles = new Map<string, SlackProfile | null>();
    // A personal bot's owner reads their new Slack through it (slack-inbox),
    // on a version that reads it; only the forward walk keeps messages.
    const keepsInbox =
      context.row.sokoBot.userId === context.teammateUserId &&
      sokoBotReadsSlack(
        getSokoBotVersion(context.row.sokoBot.versionId).skills,
      );
    const walk = (from: Date, to: Date, token: string | null, inbox: boolean) =>
      this.walkSlack(context, {
        budget,
        ownerSlackId,
        teamId,
        profiles,
        from,
        to,
        token,
        inbox,
      });

    const now = context.now;
    const since = new Date(cursor.since);
    if (now.getTime() - since.getTime() >= this.limits.slackIntervalMs) {
      const forward = await walk(
        new Date(since.getTime() - this.limits.overlapMs),
        now,
        cursor.forwardToken ?? null,
        keepsInbox,
      );
      if (forward.done) {
        cursor.since = now.toISOString();
        cursor.forwardToken = null;
      } else cursor.forwardToken = forward.token;
      await save();
    }
    if (cursor.backfillUntil !== null && this.canRead(context)) {
      const backfill = await walk(
        floor,
        new Date(cursor.backfillUntil),
        cursor.pageToken,
        false,
      );
      if (backfill.done) {
        cursor.backfillUntil = null;
        cursor.pageToken = null;
      } else cursor.pageToken = backfill.token;
      await save();
    }
  }

  /**
   * Walks the owner's conversations between `from` and `to`, resuming at
   * `token` (`{list, index, history}`), until done or out of calls.
   */
  private async walkSlack(
    context: RunContext,
    input: {
      budget: { calls: number };
      ownerSlackId: string;
      teamId: string;
      profiles: Map<string, SlackProfile | null>;
      from: Date;
      to: Date;
      token: string | null;
      /** Keep the owner's new messages for the inbox, from every channel. */
      inbox: boolean;
    },
  ): Promise<{ done: boolean; token: string | null }> {
    const tools = SOKO_BOT_SLACK_CAPTURE_TOOLS;
    let position = parseSlackToken(input.token);
    while (input.budget.calls > 0 && this.canRead(context)) {
      const list = await this.call(
        context,
        input.budget,
        tools.listConversations,
        {
          types: "im,mpim,private_channel,public_channel",
          exclude_archived: true,
          limit: 200,
          ...(position.list ? { cursor: position.list } : {}),
        },
      );
      const conversations = listOf(list, "channels").flatMap(
        (raw) => parseSlackConversation(raw) ?? [],
      );
      while (position.index < conversations.length) {
        const conversation = conversations[position.index];
        if (!conversation) break;
        const result = await this.readSlackConversation(context, {
          ...input,
          conversation,
          historyCursor: position.history,
        });
        if (!result.done) {
          return {
            done: false,
            token: JSON.stringify({ ...position, history: result.cursor }),
          };
        }
        position = { ...position, index: position.index + 1, history: null };
      }
      const next = textOf(field(list, "response_metadata"), "next_cursor");
      if (!next) return { done: true, token: null };
      position = { list: next, index: 0, history: null };
    }
    return { done: false, token: JSON.stringify(position) };
  }

  private async readSlackConversation(
    context: RunContext,
    input: {
      budget: { calls: number };
      ownerSlackId: string;
      teamId: string;
      profiles: Map<string, SlackProfile | null>;
      conversation: SlackConversation;
      from: Date;
      to: Date;
      historyCursor: string | null;
      inbox: boolean;
    },
  ): Promise<{ done: boolean; cursor: string | null }> {
    const tools = SOKO_BOT_SLACK_CAPTURE_TOOLS;
    const { conversation } = input;
    const isSmall = async () => {
      if (conversation.isDirect) return true;
      const members = await this.call(
        context,
        input.budget,
        tools.conversationMembers,
        { channel: conversation.id, limit: this.limits.slackSmallChannel + 1 },
      );
      return listOf(members, "members").length <= this.limits.slackSmallChannel;
    };
    // Contacts come only from direct messages and small channels, so without
    // the inbox a big channel is skipped before its history is read.
    if (!input.inbox && !conversation.isDirect) {
      if (input.budget.calls <= 0) return { done: false, cursor: null };
      if (!(await isSmall())) return { done: true, cursor: null };
    }
    const messages: unknown[] = [];
    let cursor = input.historyCursor;
    let pages = 0;
    do {
      if (
        input.budget.calls <= 0 ||
        pages >= this.limits.slackHistoryPagesPerConversation
      )
        break;
      pages += 1;
      const history = await this.call(
        context,
        input.budget,
        tools.conversationHistory,
        {
          channel: conversation.id,
          oldest: String(Math.floor(input.from.getTime() / 1000)),
          latest: String(Math.floor(input.to.getTime() / 1000)),
          limit: 200,
          ...(cursor ? { cursor } : {}),
        },
      );
      messages.push(...listOf(history, "messages"));
      cursor =
        textOf(field(history, "response_metadata"), "next_cursor") || null;
    } while (cursor);
    const days = slackDays(messages);
    if (input.inbox) {
      // A direct message's sender is named even when Slack left the profile out.
      if (conversation.dmUserId && messages.length > 0)
        await this.slackProfile(context, input, conversation.dmUserId);
      await SLACK_INBOX.keep(
        context.integration.id,
        slackInboxEntries({
          conversation,
          messages,
          ownerSlackId: input.ownerSlackId,
          names: new Map(
            [...input.profiles].map(([id, profile]) => [
              id,
              profile?.name ?? null,
            ]),
          ),
        }),
        context.now,
      );
      // A channel the owner did not write in has no contacts to capture,
      // so its size is only asked when they did.
      const ownerWrote = [...days.values()].some((posters) =>
        posters.has(input.ownerSlackId),
      );
      if (!conversation.isDirect) {
        // Out of calls: come back to this conversation next run.
        if (ownerWrote && input.budget.calls <= 0)
          return { done: false, cursor: input.historyCursor };
        if (!ownerWrote || !(await isSmall()))
          return cursor
            ? { done: false, cursor }
            : { done: true, cursor: null };
      }
    }
    const talks = extractSlackConversation({
      conversation,
      days,
      ownerSlackId: input.ownerSlackId,
      teamId: input.teamId,
      teammateUserId: context.teammateUserId,
    });
    const candidates: CaptureCandidate[] = [];
    const skipped: CaptureSkipReason[] = [];
    for (const talk of talks) {
      const profile = await this.slackProfile(context, input, talk.userId);
      if (!profile || profile.isBot || profile.deleted) {
        skipped.push("bot_user");
        continue;
      }
      if (profile.email && context.identity.ownerEmails.has(profile.email)) {
        skipped.push("self");
        continue;
      }
      if (profile.email && context.identity.teammateEmails.has(profile.email)) {
        skipped.push("teammate");
        continue;
      }
      candidates.push(
        slackCandidate({
          profile,
          conversation,
          day: talk.day,
          direction: talk.direction,
          teammateUserId: context.teammateUserId,
          teamId: input.teamId,
        }),
      );
    }
    const outcome = await this.write(context, { candidates, skipped });
    // Unread history or an unfinished write: come back to this conversation.
    if (cursor || !outcome.complete)
      return {
        done: false,
        cursor: outcome.complete ? cursor : input.historyCursor,
      };
    return { done: true, cursor: null };
  }

  private async slackProfile(
    context: RunContext,
    input: {
      budget: { calls: number };
      profiles: Map<string, SlackProfile | null>;
    },
    userId: string,
  ): Promise<SlackProfile | null> {
    if (input.profiles.has(userId)) return input.profiles.get(userId) ?? null;
    if (input.budget.calls <= 0) return null;
    const data = await this.call(
      context,
      input.budget,
      SOKO_BOT_SLACK_CAPTURE_TOOLS.userInfo,
      { user: userId },
    );
    const profile = parseSlackProfile(data);
    input.profiles.set(userId, profile);
    return profile;
  }

  // -------------------------------------------------------------------------
  // X: whom the owner writes with in DMs, who follows them, whom they follow.
  // -------------------------------------------------------------------------

  /**
   * X keeps about 30 days of DMs, so there is no long backfill: every hour
   * the events newer than `since` (the first run reads all it has). X bills
   * every event and user a page returns, so a quiet hour reads a few events
   * and no users. Once a day, followers and the people the owner follows
   * become contacts, newest first: both walks share `xFollowPages` small
   * pages a day, and after one full walk a walk starts with a probe page and
   * ends at the first page it has nothing new on.
   */
  private async captureX(
    context: RunContext,
    cursor: SourceCursor,
    floor: Date,
    save: () => Promise<unknown>,
  ): Promise<void> {
    const tools = SOKO_BOT_X_CAPTURE_TOOLS;
    const budget = { calls: this.limits.xCallsPerRun };
    const now = context.now;
    const since = new Date(cursor.since);
    const dmsDue =
      cursor.backfillUntil !== null ||
      now.getTime() - since.getTime() >= this.limits.xIntervalMs;
    // A day's walks, new or unfinished, at most once a day.
    const followsDue =
      !cursor.followsAt ||
      now.getTime() - new Date(cursor.followsAt).getTime() >=
        this.limits.xFollowsIntervalMs;
    if (!dmsDue && !followsDue) return;
    const me = parseXUser(
      await this.call(context, budget, tools.me, {}).catch((error: unknown) => {
        throw new SokoBotIntegrationError(
          error instanceof Error ? error.message : "X is unavailable",
          "NOT_FOUND",
        );
      }),
    );
    if (!me)
      throw new SokoBotIntegrationError(
        "X did not say who is connected",
        "NOT_FOUND",
      );
    await linkMemberByChannel(
      context.actor.workspaceId,
      context.teammateUserId,
      "X",
      me.username,
    );
    if (dmsDue) {
      const from =
        cursor.backfillUntil !== null
          ? floor
          : new Date(since.getTime() - this.limits.overlapMs);
      const readUpTo = await this.readXDms(
        context,
        budget,
        me,
        from,
        cursor,
        save,
      ).catch(async (error: unknown) => {
        if (isXDmRefusal(error))
          await recordXDmAccess(context.integration.id, false);
        throw error;
      });
      await recordXDmAccess(context.integration.id, true);
      if (readUpTo) {
        cursor.since = readUpTo;
        cursor.backfillUntil = null;
        cursor.pageToken = null;
      }
      await save();
    }
    if (followsDue && budget.calls > 0 && this.canRead(context))
      await this.walkXFollows(context, budget, me, cursor, save);
  }

  /**
   * The day's follow pages: `xFollowPages` in all, split evenly between the
   * followers and the following walk, and what one does not need goes to the
   * other. So both walks together never read more than the followers walk
   * alone did. A walk that fails keeps its place and its error and leaves the
   * other walk running; the day counts once a walk has read a page.
   */
  private async walkXFollows(
    context: RunContext,
    budget: { calls: number },
    me: XUser,
    cursor: SourceCursor,
    save: () => Promise<unknown>,
  ): Promise<void> {
    const walks = xWalksOf(cursor);
    const kinds: XWalkKind[] = this.limits.xFollowingWalk
      ? ["followers", "following"]
      : ["followers"];
    let pages = this.limits.xFollowPages;
    for (const [i, kind] of kinds.entries()) {
      const share = Math.ceil(pages / (kinds.length - i));
      const walk = (walks[kind] ??= {});
      // A walk that fails keeps its place and its error; the other still runs.
      let read = 0;
      const onRead = () => {
        read += 1;
        // Today's walks, once one has read a page.
        cursor.followsAt = context.now.toISOString();
        delete walk.error;
      };
      pages -= await this.walkX(
        context,
        budget,
        me,
        kind,
        walk,
        share,
        save,
        onRead,
      ).catch(async (error: unknown) => {
        // X's own words only; a contact write's error can quote a person.
        const message =
          error instanceof XFollowReadError
            ? error.message.replace(/\s+/g, " ").slice(0, 300)
            : JSON.stringify(messageSafeErrorFields(error));
        walk.error = { at: context.now.toISOString(), message };
        await save();
        context.stats.errors.push({
          integrationId: context.integration.id,
          provider: context.integration.provider.id,
          source: `x.${kind}`,
          failure: messageSafeErrorFields(error),
          message,
        });
        emitCaptureError(
          {
            workspace: { id: context.actor.workspaceId },
            contactCaptureSource: {
              integrationId: context.integration.id,
              provider: context.integration.provider.id,
              source: `x.${kind}`,
            },
            xFollowWalk: { kind, message },
          },
          {
            message: "Could not walk an X follow list",
            why: "Reading or writing a page of the walk failed",
            fix: "The walk keeps its place and reads it again on the next run; the message is on the walk in the capture cursor.",
          },
          error instanceof XFollowReadError ? error.cause : error,
        );
        // Pages it read before failing count against the day's pages.
        return read;
      });
    }
    await save();
  }

  /**
   * Reads DM events newest first back to `from`. A busy account takes more
   * pages than one run may call, so the walk saves its place and what it
   * learned after every page (`cursor.dmWalk`) and the next run goes on from
   * there; contacts are written once it reaches `from`. Returns the moment
   * everything after which has been read, or null while a walk is open.
   */
  private async readXDms(
    context: RunContext,
    budget: { calls: number },
    me: XUser,
    from: Date,
    cursor: SourceCursor,
    save: () => Promise<unknown>,
  ): Promise<string | null> {
    let dmCalls = this.limits.xDmCallsPerRun;
    const dmEvents = (args: Record<string, unknown>) => {
      dmCalls -= 1;
      return this.call(context, budget, SOKO_BOT_X_CAPTURE_TOOLS.dmEvents, {
        event_types: ["MessageCreate"],
        dm_event_fields: [
          "created_at",
          "sender_id",
          "dm_conversation_id",
          "participant_ids",
        ],
        ...args,
      });
    };
    let walk = cursor.dmWalk;
    // X's page tokens do not last: a walk left for a day starts over.
    if (
      walk &&
      context.now.getTime() - new Date(walk.startedAt).getTime() >
        X_WALK_MAX_AGE_MS
    ) {
      delete cursor.dmWalk;
      walk = undefined;
    }
    if (!walk) {
      // The newest message alone: when it is not new, nothing is. X filters
      // a page by event type after picking it, so a small page can hold no
      // message at all while older ones exist; then only a full read can
      // tell. X bills the messages a page returns, not the size asked for.
      const probe = parseXPage(
        await dmEvents({ max_results: this.limits.xDmProbeSize }),
      );
      const newest = probe.items
        .map(parseXDmEvent)
        .find((event) => event !== null);
      if (newest) {
        if (
          (newest.id && newest.id === cursor.newestDmId) ||
          new Date(newest.createdAt) < from
        ) {
          if (newest.id) cursor.newestDmId = newest.id;
          return context.now.toISOString();
        }
      } else if (!probe.nextToken) return context.now.toISOString();
      walk = newXDmWalk(context.now.toISOString());
    }
    // A personal bot's owner reads their new DMs through it (x-inbox), on a
    // version that reads them.
    const keepsDms =
      context.row.sokoBot.userId === context.teammateUserId &&
      sokoBotReadsXDms(getSokoBotVersion(context.row.sokoBot.versionId).skills);
    while (
      !walk.reached &&
      dmCalls > 0 &&
      budget.calls > 0 &&
      this.canRead(context)
    ) {
      const page = parseXPage(
        await dmEvents({
          ...(keepsDms
            ? {
                dm_event_fields: [
                  "created_at",
                  "sender_id",
                  "dm_conversation_id",
                  "participant_ids",
                  "text",
                ],
              }
            : {}),
          expansions: ["sender_id", "participant_ids"],
          user_fields: ["name", "username"],
          max_results: this.limits.xDmPageSize,
          ...(walk.token ? { pagination_token: walk.token } : {}),
        }).catch((error: unknown) => {
          // A token X no longer takes: the next run starts a fresh walk.
          if (walk?.token && isXPageTokenRefusal(error)) delete cursor.dmWalk;
          throw error;
        }),
      );
      const events: XDmEvent[] = [];
      let older = false;
      for (const raw of page.items) {
        const event = parseXDmEvent(raw);
        if (!event) continue;
        if (new Date(event.createdAt) < from) older = true;
        else events.push(event);
      }
      // Staged: the walk moves past this page only once all of it is
      // handled, so a failed inbox write reads the page again next run.
      const staged = addXDmPage(walk, { events, users: page.users });
      let next = staged.walk;
      const oldestDay = events.at(-1)?.createdAt.slice(0, 10);
      if (staged.overflow && oldestDay) {
        // More conversations than the walk keeps: write the contacts of all
        // of them, this page's included (writes are idempotent if it is read
        // again), then keep only what this page's oldest day can still add
        // to. That day's conversations stay however many there are.
        if (!(await this.writeXDmWalk(context, next, me.id))) return null;
        next = keepXDmDay(next, oldestDay);
      }
      next.newestId ??= events[0]?.id || null;
      next.token = page.nextToken;
      next.reached = older || !page.nextToken;
      if (keepsDms) {
        const people = new Map(page.users.map((user) => [user.id, user]));
        await keepXDms(
          context.integration.id,
          events.map((event) => ({
            id: event.id,
            conversationId: event.conversationId,
            from: xSender(people.get(event.senderId), event.senderId),
            createdAt: event.createdAt,
            text: event.text,
            fromOwner: event.senderId === me.id,
          })),
          context.now,
        );
      }
      walk = next;
      cursor.dmWalk = walk;
      await save();
    }
    cursor.dmWalk = walk;
    if (!walk.reached) return null;
    // A write the budget cut short is tried again next run, without reading.
    if (!(await this.writeXDmWalk(context, walk, me.id))) return null;
    delete cursor.dmWalk;
    if (walk.newestId) cursor.newestDmId = walk.newestId;
    return walk.startedAt;
  }

  /** Writes the contacts a DM walk found; false when the budget cut it short. */
  private async writeXDmWalk(
    context: RunContext,
    walk: XDmWalk,
    ownerId: string,
  ): Promise<boolean> {
    const candidates: CaptureCandidate[] = [];
    const skipped: CaptureSkipReason[] = [];
    for (const talk of extractXDms({ events: xDmWalkEvents(walk), ownerId })) {
      const known = walk.users[talk.userId];
      if (!known) {
        skipped.push("invalid_address");
        continue;
      }
      candidates.push(
        xCandidate({
          ...talk,
          user: { id: talk.userId, ...known },
          teammateUserId: context.teammateUserId,
        }),
      );
    }
    return (await this.write(context, { candidates, skipped })).complete;
  }

  /**
   * Walks the owner's followers, or the people they follow, from where the
   * last run stopped, at most `pages` pages, and returns how many it read. A
   * page is read again when the run's write budget ends inside it. After one
   * full walk, a new one starts with a probe page (`xFollowProbeSize`) and
   * stops at the first page whose people this walk had all recorded before
   * it began: X lists both newest first, so everyone after them was read
   * before. People a walk adds itself, or who became contacts another way (a
   * DM, the other walk, a teammate), keep it going.
   */
  private async walkX(
    context: RunContext,
    budget: { calls: number },
    me: XUser,
    kind: XWalkKind,
    walk: XWalk,
    pages: number,
    save: () => Promise<unknown>,
    read: () => void,
  ): Promise<number> {
    let index: Promise<Map<string, string[]>> | null = null;
    // Read on first need, then shared by every page of this run.
    const names = () => {
      index ??= personNameIndex(context.actor.workspaceId);
      return index;
    };
    if (!walk.token) walk.walkFrom = context.now.toISOString();
    const walkFrom = new Date(walk.walkFrom ?? context.now.toISOString());
    for (let page = 0; page < pages; page += 1) {
      if (budget.calls <= 0 || !this.canRead(context)) return page;
      const token = walk.token ?? null;
      const raw = await this.call(context, budget, X_WALKS[kind].tool, {
        id: me.id,
        max_results:
          walk.walked && !token
            ? this.limits.xFollowProbeSize
            : this.limits.xFollowPageSize,
        user_fields: X_FOLLOWER_FIELDS,
        ...(token ? { pagination_token: token } : {}),
      }).catch(async (error: unknown) => {
        if (!token || !isXPageTokenRefusal(error))
          throw new XFollowReadError(error);
        // A token X no longer takes: this walk starts over at the newest
        // tomorrow, and the other walk still runs today. A walk that read
        // everyone once stays so, and starts with its probe.
        walk.token = null;
        delete walk.walkFrom;
        await save();
        return null;
      });
      if (raw === null) return page + 1;
      read();
      const result = parseXPage(raw);
      const users = result.items.flatMap((raw) => parseXFollower(raw) ?? []);
      const { done, settled } = await this.addXUsers(
        context,
        kind,
        users,
        names,
        walkFrom,
      );
      await recordXFollowerCounts(context.actor.workspaceId, users);
      if (!done) {
        await save();
        return page + 1;
      }
      const caughtUp = walk.walked === true && settled;
      walk.token = caughtUp ? null : result.nextToken;
      if (!result.nextToken) walk.walked = true;
      await save();
      if (caughtUp || !result.nextToken) return page + 1;
    }
    return pages;
  }

  /**
   * Each user on the page who looks like a person joins the contact they
   * certainly are (`matchFollower`), or becomes a new contact in the walk's
   * list ("X followers", "X following"), and every contact among them is
   * recorded as following the owner, or followed by them. Their bio stands
   * in for the summary, so the model never enriches them. `done` is false
   * when the write budget ran out first; `settled` when the page has people
   * and every one was a contact before `walkFrom` already recorded on this
   * walk's side for this teammate.
   */
  private async addXUsers(
    context: RunContext,
    kind: XWalkKind,
    followers: readonly XFollower[],
    names: () => Promise<Map<string, string[]>>,
    walkFrom: Date,
  ): Promise<{ done: boolean; settled: boolean }> {
    const { actor } = context;
    const walk = X_WALKS[kind];
    const handleOf = (follower: XFollower) =>
      normalizeContactChannelValue("X", follower.username) ?? "";
    const channels = await prisma.contactChannel.findMany({
      where: {
        workspaceId: actor.workspaceId,
        type: "X",
        value: { in: followers.map(handleOf) },
      },
      select: { value: true, createdAt: true, contactId: true },
    });
    const reached = channels.map((channel) => channel.contactId);
    const finish = async (done: boolean) => {
      await recordXFollows(actor.userId, walk.side, reached);
      return { done, settled };
    };
    const linked = new Set(channels.map((channel) => channel.value));
    // Known to this walk: a contact before it began who was already recorded
    // on this side for this teammate. A contact from a DM, another walk or a
    // teammate is news to it, so it keeps the walk going.
    const recorded = new Set(
      (
        await prisma.contactXFollow.findMany({
          where: {
            userId: actor.userId,
            contactId: { in: reached },
            [walk.side]: true,
          },
          select: { contactId: true },
        })
      ).map((follow) => follow.contactId),
    );
    const before = new Set(
      channels
        .filter(
          (channel) =>
            channel.createdAt < walkFrom && recorded.has(channel.contactId),
        )
        .map((channel) => channel.value),
    );
    // Bots and brand accounts never become contacts.
    const skipOf = (follower: XFollower) =>
      isLikelyBot(follower)
        ? ("bot_user" as const)
        : isLikelyBrand(follower)
          ? ("brand_account" as const)
          : null;
    const people = followers.filter(
      (follower) => linked.has(handleOf(follower)) || !skipOf(follower),
    );
    const settled =
      people.length > 0 &&
      people.every((follower) => before.has(handleOf(follower)));
    const open = followers.filter((follower) => {
      if (linked.has(handleOf(follower))) return false;
      const skip = skipOf(follower);
      if (!skip) return true;
      context.stats.skipped[skip] = (context.stats.skipped[skip] ?? 0) + 1;
      return false;
    });
    if (open.length === 0) return finish(true);
    const index = await names();
    const bucketOf = (follower: XFollower) =>
      index.get(followerNameKey(follower.name ?? "") ?? "") ?? [];
    const ids = [...new Set(open.flatMap(bucketOf))];
    const byId = new Map<string, MatchContact>();
    for (let start = 0; start < ids.length; start += 2_000)
      for (const contact of await prisma.contact.findMany({
        where: {
          id: { in: ids.slice(start, start + 2_000) },
          channels: { none: { type: "X" } },
        },
        select: {
          id: true,
          name: true,
          organization: true,
          location: true,
          channels: { select: { type: true, value: true } },
        },
      }))
        byId.set(contact.id, contact);
    // Each follower against everyone sharing their name key, and no one else.
    const candidates = (follower: XFollower) =>
      bucketOf(follower).flatMap((id) => byId.get(id) ?? []);
    const list = await inContactTransaction((tx) =>
      ensureManualContactList(tx, actor, walk.list, walk.color),
    );
    for (const follower of open) {
      if (context.budget.captures <= 0 || !context.shouldContinue())
        return finish(false);
      context.budget.captures -= 1;
      const profile = `https://x.com/${follower.username}`;
      const fields = {
        location: follower.location.slice(0, 200) || undefined,
        summary: follower.description || undefined,
      };
      const match = matchFollower(follower, candidates(follower));
      try {
        if (match) {
          await inContactTransaction(async (tx) => {
            await addContactChannel(tx, actor, match.contactId, {
              type: "X",
              value: follower.username,
              source: "X",
              sourceUrl: profile,
            });
            await enrichContactFields(
              tx,
              actor,
              match.contactId,
              fields,
              { method: "x_profile", sources: [], sourceUrls: [profile] },
              { markEnriched: false },
            );
          });
          reached.push(match.contactId);
          context.stats.updated += 1;
          continue;
        }
        const website = ownHost(follower.website) ? follower.website : null;
        const create = (withWebsite: boolean) =>
          inContactTransaction(async (tx) => {
            const { contact } = await upsertContact(
              tx,
              actor,
              {
                name: follower.name ?? undefined,
                stage: "COMMUNITY",
                avatarUrl: follower.avatarUrl ?? undefined,
                ...fields,
                channels: [
                  { type: "X", value: follower.username, sourceUrl: profile },
                  ...(withWebsite && website
                    ? [{ type: "WEBSITE" as const, value: website }]
                    : []),
                ],
                upsert: false,
              },
              { defaultChannelSource: "X" },
            );
            await tx.contact.update({
              where: { id: contact.id },
              data: { enrichedAt: new Date(), classifiedAt: new Date() },
            });
            await tx.contactListMember.create({
              data: {
                listId: list.id,
                contactId: contact.id,
                addedByUserId: actor.userId,
                addedBySokoBotId: actor.sokoBotId,
                addedAutomatically: true,
              },
            });
            return contact.id;
          });
        // Someone else already has that website: add the person without it.
        reached.push(
          await create(true).catch((error: unknown) => {
            if (website && isConflict(error)) return create(false);
            throw error;
          }),
        );
        context.stats.created += 1;
      } catch (error) {
        if (!isConflict(error)) throw error;
      }
    }
    return finish(true);
  }
}

/** Sets one side of how these contacts and the teammate follow each other. */
async function recordXFollows(
  userId: string,
  side: "followsUser" | "followedByUser",
  contactIds: readonly string[],
): Promise<void> {
  const ids = [...new Set(contactIds)];
  if (ids.length === 0) return;
  await prisma.contactXFollow.createMany({
    data: ids.map((contactId) => ({ contactId, userId, [side]: true })),
    skipDuplicates: true,
  });
  await prisma.contactXFollow.updateMany({
    where: { userId, contactId: { in: ids }, [side]: false },
    data: { [side]: true },
  });
}

/** Each follower's own audience on their X channel, whoever they are on. */
export const X_DM_ACCESS_ERROR =
  "X does not let your assistant read your direct messages. Reconnect X and allow messages.";

/** X answered a DM read with a permission error, not a passing failure. */
/** How long a DM walk may go on from a saved page token. */
const X_WALK_MAX_AGE_MS = DAY_MS;

/** X refused a saved page token: an expired or invalid pagination token. */
function isXPageTokenRefusal(error: unknown): boolean {
  return (
    error instanceof SokoBotIntegrationError &&
    /pagination|next_token|\btoken\b/i.test(error.message) &&
    /invalid|expired|not valid|malformed|400/i.test(error.message)
  );
}

function isXDmRefusal(error: unknown): boolean {
  return (
    error instanceof SokoBotIntegrationError &&
    /\b403\b|forbidden|not permitted|unauthori[sz]ed|dm\.read|scope/i.test(
      error.message,
    )
  );
}

/**
 * Shows a refused DM read on the owner's Connections page, where the
 * connection then offers Reconnect, and clears it once a read works.
 */
async function recordXDmAccess(
  integrationId: string,
  allowed: boolean,
): Promise<void> {
  await prisma.sokoBotIntegration.updateMany({
    where: allowed
      ? { id: integrationId, lastError: X_DM_ACCESS_ERROR }
      : { id: integrationId },
    data: allowed
      ? { lastError: null, lastErrorAt: null }
      : { lastError: X_DM_ACCESS_ERROR, lastErrorAt: new Date() },
  });
}

function xSender(
  user: Pick<XUser, "name" | "username"> | undefined,
  id: string,
): string {
  if (!user) return `X user ${id}`;
  return user.name ? `${user.name} (@${user.username})` : `@${user.username}`;
}

async function recordXFollowerCounts(
  workspaceId: string,
  followers: readonly XFollower[],
): Promise<void> {
  const counted = followers.flatMap((follower) => {
    const handle = normalizeContactChannelValue("X", follower.username);
    return handle && follower.followers !== null
      ? [{ handle, count: follower.followers }]
      : [];
  });
  if (counted.length === 0) return;
  await prisma.$executeRaw`
    UPDATE ${sharedTable("contact_channel")} ch
    SET "followers" = v.count
    FROM unnest(${counted.map((c) => c.handle)}::text[], ${counted.map((c) => c.count)}::int[]) AS v(handle, count)
    WHERE ch."workspaceId" = ${workspaceId}::uuid
      AND ch."type" = 'X'
      AND ch."value" = v.handle
      AND ch."followers" IS DISTINCT FROM v.count
  `;
}

/**
 * The workspace's people by first and last name, built with the same
 * normalization `matchFollower` uses, so every candidate and tie is seen.
 */
async function personNameIndex(
  workspaceId: string,
): Promise<Map<string, string[]>> {
  const people = await prisma.contact.findMany({
    where: {
      workspaceId,
      kind: "PERSON",
      archivedAt: null,
      mergedIntoId: null,
    },
    select: { id: true, name: true },
  });
  const index = new Map<string, string[]>();
  for (const person of people)
    for (const key of contactNameKeys(person.name)) {
      const ids = index.get(key);
      if (ids) ids.push(person.id);
      else index.set(key, [person.id]);
    }
  return index;
}

function field(value: unknown, key: string): unknown {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

function textOf(value: unknown, key: string): string {
  const found = field(value, key);
  return typeof found === "string" ? found : "";
}

function listOf(value: unknown, key: string): unknown[] {
  const found = field(value, key);
  return Array.isArray(found) ? found : [];
}

function parseSlackToken(token: string | null): {
  list: string | null;
  index: number;
  history: string | null;
} {
  if (!token) return { list: null, index: 0, history: null };
  try {
    const parsed = JSON.parse(token) as Record<string, unknown>;
    return {
      list: typeof parsed.list === "string" ? parsed.list : null,
      index: typeof parsed.index === "number" ? parsed.index : 0,
      history: typeof parsed.history === "string" ? parsed.history : null,
    };
  } catch {
    return { list: null, index: 0, history: null };
  }
}

function mergeExtractions(extractions: Extraction[]): Extraction {
  return {
    candidates: extractions.flatMap((extraction) => extraction.candidates),
    skipped: extractions.flatMap((extraction) => extraction.skipped),
  };
}

/**
 * Called when an integration becomes active: a new account starts a fresh
 * 12-month backfill on the next capture run. A reconnect of the same account
 * keeps its progress.
 */
export async function scheduleContactCapture(input: {
  integrationId: string;
  provider: string;
  reset: boolean;
}): Promise<void> {
  const { integrationId } = input;
  if (!PROVIDER_SOURCES[input.provider]) return;
  if (input.reset)
    await prisma.contactCaptureState.deleteMany({ where: { integrationId } });
  const now = new Date();
  await prisma.contactCaptureState.upsert({
    where: { integrationId },
    create: {
      integrationId,
      backfillFloor: new Date(
        now.getTime() - DEFAULT_CAPTURE_LIMITS.backfillDays * DAY_MS,
      ),
    },
    update: {},
  });
}

export const contactCaptureService = new ContactCaptureService();
