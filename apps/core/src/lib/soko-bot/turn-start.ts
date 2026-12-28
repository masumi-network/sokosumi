import type { SokoBotCapability } from "@sokosumi/soko-bot";
import type { Network } from "@/lib/network";
import type { PresetRoute } from "@/lib/soko-bot/classifier";
import type { OwnerSchedulePolicy } from "@/lib/soko-bot/owner-schedule-taint";

export interface StartSokoBotTurnInput {
  network: Network;
  /** Detached work can reserve a Preprod turn only in the generation it read. */
  expectedPreprodGeneration?: number | null;
  /**
   * The person the turn acts for: the member who asked, or a personal bot's
   * owner. Null when a shared bot acts on its own (ADR 0057).
   */
  userId: string | null;
  /** The bot by id; omitted means `userId`'s personal bot. */
  sokoBotId?: string;
  workspaceId: string;
  clientTurnId: string;
  message: string;
  source?: "CHAT" | "SCHEDULE" | "ADMIN_RETRY" | "EVENT" | "INGEST";
  productionRecovery?: boolean;
  /** Trusted occurrence batch supplied by the internal sync workers. */
  eventBatch?: {
    eventId: string;
    entityId: string;
    purpose: string;
    designatedHandlerBotId: string | null;
    delegationIds?: string[];
    /**
     * Delegations whose follow-up plan this turn carries out. Claimed with
     * the turn, so a plan reaches exactly one turn; a lost claim aborts it.
     */
    followUpDelegationIds?: string[];
    /**
     * The failed turn these plans were handed to first: this turn may take
     * them over from it, once (`soko-bot-events-sync`).
     */
    followUpRetryOfTurnId?: string;
    status: string;
    taskCursorAt?: Date;
    delegationEventAt?: Date;
  }[];
  /** Version override for this turn (lab); otherwise the bot's version. */
  versionId?: string;
  /**
   * Route for a turn whose prompt Core wrote itself (sync workers, system
   * rhythms, admin replays). Never set from a request body: it skips Jev.
   */
  presetRoute?: PresetRoute;
  /**
   * A person pressed a button for this turn (a CMO step), so it gets the
   * time a person's request gets, though no chat message carries it.
   */
  personStarted?: boolean;
  /**
   * Core's turn that writes one recovery email to a Cuso's hirer
   * (docs/features/cmo-recovery-emails.md). Never set from a request body.
   * The packet marks it `trigger.channel: "email"`, it gets only
   * `presetRoute.capabilities` (`write_owner_email`, which no other turn
   * gets), and at checkout it runs past the pause as free hiring.
   */
  cmoRecoveryEmail?: boolean;
  /**
   * Verified personal owner-authored custom schedule policy pinned from the
   * occurrence's frozen prompt. Grants `OWNER_SCHEDULE_DEADLINE_MS` (30 min /
   * 80 steps / 3M input tokens) and pins the concrete destination channel IDs
   * allowed after web/shell taint.
   */
  ownerSchedule?: OwnerSchedulePolicy;
  /**
   * True when an `event:*` delegation wake carries at least one change
   * originated by an owner's own non-system request (never a teammate, another
   * assistant, an unowned shared-bot turn, or a system rhythm like `standup`).
   */
  ownerOriginatedFollowUp?: boolean;
  /**
   * True when an `event:*` delegation wake carries at least one
   * owner-originated change that either completed (`COMPLETED`) with a
   * non-empty pending `followUp` plan or settled as `DECLINED` / `FAILED`.
   * Checked when `selectiveOwnerWakes` is enabled.
   */
  delegationRequiresWakeModel?: boolean;
  /**
   * A background run another turn started: it runs beside the bot's chat on
   * its own computer, with the tools in `presetRoute.capabilities`, and its
   * answer lands in `destinationRoomId`.
   */
  background?: {
    parentTurnId: string;
    title: string;
    destinationRoomId: string | null;
  };
  /**
   * Set when a chat-room mention started the turn; the reply lands there. A
   * follow-up carries only who asked, so it keeps that person's grant.
   */
  chat?: {
    mentionId?: string;
    responseMessageId?: string;
    /** Teammate who asked; turns they trigger are read-only. */
    askedByUserId?: string | null;
    /**
     * Another bot asked. Read-only like a teammate — it answers into a room
     * neither of them owns — and counted against the allowance for unprompted
     * work, because no person decided this turn should happen.
     */
    askedByBot?: boolean;
    /**
     * The person's own words, without the "(a teammate, not your owner)"
     * attribution the model sees. The route is decided on these, so who asks
     * never tilts a plain "yes" towards a clarifying question.
     */
    classifyMessage?: string;
    /**
     * What the person typed in this message, without the room's earlier
     * messages. Cuso's context organizer reads only these, so a date in an
     * older message never picks a calendar week.
     */
    said?: string;
    /**
     * The chat message as the person wrote it, without the quote line and
     * file note `said` adds for the model. Kept on the turn for activity.
     */
    question?: string;
    /** Bot-to-bot hops behind this turn; see lib/soko-bot/chat-chain.ts. */
    chainDepth?: number;
    /**
     * The message was emailed to the bot (`metadata.source` `email`), so the
     * answer also goes back by email (ADR 0093). The packet says so.
     */
    viaEmail?: boolean;
  };
  /**
   * Runtime events persisted atomically in the turn-creation transaction
   * BEFORE runtime dispatch (e.g. `cmo.production.snapshot` for production
   * turns), so runtime tools can never run without them.
   */
  initialRuntimeEvents?: readonly {
    type: string;
    data: Record<string, unknown>;
  }[];
  /**
   * The bot's own schedule this run belongs to. The turn may update or delete
   * that schedule even when its route has no schedule tools.
   */
  ownScheduleId?: string;
  scheduleReservation?: {
    runId: string;
    attempt: number;
    leaseToken: string;
    /**
     * Exact stored `SokoBotScheduleRun.prompt` expected at reservation time.
     * Omitted means `message`; explicit `null` matches a legacy pre-snapshot
     * row whose stored prompt remained null during pending-run recovery.
     */
    expectedPrompt?: string | null;
  };
  adminScheduleReservation?:
    | {
        kind: "TERMINAL";
        runId: string;
        expectedStatus: "FAILED" | "DEAD_LETTER";
        expectedAttempt: number;
        previousTurnId: string | null;
        expectedPrompt: string | null;
      }
    | {
        kind: "BOUND_REPLAY";
        runId: string;
        boundTurnId: string;
        attempt: number;
      };
}

export interface SokoBotTurnStartResult {
  turnId: string;
  sokoBotId: string;
  sessionId: string;
  status: string;
  route: string;
  capabilities: readonly SokoBotCapability[];
  duplicate: boolean;
  errorKind?: string | null;
  /**
   * The lease this call owns after committing its acknowledgement. If the
   * acknowledgement response was lost, a CAS proves the commit and renews
   * the lease. A duplicate can receive it when this call claimed and
   * acknowledged the start itself. A read of an existing row carries no grant.
   */
  reconciliationLeaseToken?: string;
}
