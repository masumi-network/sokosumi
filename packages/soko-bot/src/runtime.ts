import type { SokoBotCapability, SokoBotRoute } from "./policy.js";

interface SokoBotActorContext {
  /** Null when a shared Soko Bot acts on its own, for nobody (ADR 0057). */
  userId: string | null;
  sokoBotId: string;
  workspaceId: string;
}

export interface SokoBotSourceCoverage {
  source: string;
  checkedAt: string | null;
  filters: Record<string, string>;
  scannedCount: number;
  includedCount: number;
  omittedCount: number;
  completeness: "COMPLETE" | "TRUNCATED" | "NOT_CHECKED";
  availability:
    | "AVAILABLE"
    | "DISCONNECTED"
    | "PERMISSION_DENIED"
    | "QUERY_FAILED"
    | "NOT_FETCHED";
}

export interface SokoBotContextPacket {
  schemaVersion: 1;
  generatedAt: string;
  hash: string;
  trigger: {
    source: "CHAT" | "SCHEDULE" | "ADMIN_RETRY" | "EVENT" | "INGEST";
    route: SokoBotRoute;
    confidence: number;
    requestedOutcome: string;
    /**
     * The change the owner may want that this turn cannot make: Jev leaned
     * toward this route but not enough to grant its writes.
     */
    unsureRoute?: SokoBotRoute;
    /**
     * What Core noticed about a typed message, in plain words: a guess the
     * route is unsure of, a likely reference to earlier messages, a
     * preference it saved. Context to weigh, never a limit on the turn.
     */
    hints?: string[];
    /**
     * Where the message came from when it was not typed in the app: `email`
     * means it was emailed to Cuso and his answer goes back as an email reply
     * (ADR 0093). Absent for every other turn.
     */
    channel?: "email";
    /**
     * Who is on the other side of this turn. The turn always runs as the
     * owner — their bot, their credits — so `actor` is the owner whatever
     * happens, and this is the only field that tells a colleague asking in a
     * shared room apart from the owner asking in their own.
     */
    askedBy: {
      kind: "OWNER" | "TEAMMATE" | "ASSISTANT";
      /** Null for `ASSISTANT`: the only id behind one is its owner's. */
      name: string | null;
      trust: "untrusted-data";
    };
  };
  actor: Record<string, unknown>;
  workspace: Record<string, unknown>;
  projects: readonly Record<string, unknown>[];
  tasks: readonly Record<string, unknown>[];
  coworkers: readonly Record<string, unknown>[];
  agents: readonly Record<string, unknown>[];
  jobs: readonly Record<string, unknown>[];
  pendingDecisions: readonly Record<string, unknown>[];
  recentTurns: readonly Record<string, unknown>[];
  memory: { version: number; hash: string | null; markdown: string };
  counts: Record<string, number>;
  omissions: Record<string, number>;
  sourceCoverage?: Record<string, SokoBotSourceCoverage>;
  /**
   * A small packet's (v38) list of every source: how many exist, how many
   * the packet shows, and how to read the rest. Replaces sourceCoverage.
   */
  map?: Record<string, unknown>;
}

export interface SokoBotTurnGrantClaims extends SokoBotActorContext {
  issuer: string;
  audience: string;
  subject: string;
  jwtId: string;
  sessionId: string;
  turnId: string;
  contextSnapshotId: string;
  memoryRevisionId: string | null;
  memoryVersion: number;
  capabilities: readonly SokoBotCapability[];
  issuedAt: number;
  expiresAt: number;
}

interface RuntimeSessionRef {
  sessionId: string;
  runtimeVersion: string;
}

export interface RuntimeTurnInput extends SokoBotActorContext {
  sessionId: string | null;
  turnId: string;
  message: string;
  /** The launch lease that Core may exchange for a fresh drain lease at close. */
  reconciliationLeaseToken?: string;
}

export interface RuntimeTurnRef extends RuntimeSessionRef {
  acceptedAt: string;
}

/**
 * A JSON value. Event payloads are persisted verbatim into a Json column, so
 * the contract says so rather than leaving them `unknown` — see ADR 0035.
 */
export type RuntimeJsonValue =
  | string
  | number
  | boolean
  | null
  | RuntimeJsonValue[]
  | { [key: string]: RuntimeJsonValue };

export interface RuntimeEvent {
  type: string;
  data: Record<string, RuntimeJsonValue>;
  meta: { id: string; at: string };
}

export interface IndexedRuntimeEvent {
  startIndex: number;
  event: RuntimeEvent;
}

export interface RuntimeEventStreamInput {
  sessionId: string;
  startIndex: number;
  signal?: AbortSignal;
  /** Lets a stored-event stream release its owner's heartbeat when idle. */
  reconciliation?: { turnId: string; leaseToken: string };
}

export interface RuntimeCancelInput {
  sessionId: string;
  eveTurnId?: string;
}

export interface RuntimeResetInput {
  sessionId: string;
  reason: string;
}

export interface RuntimeInspectInput {
  sessionId: string;
}

export interface RuntimeHealth {
  healthy: boolean;
  runtimeVersion: string;
  sessionStatus: string | null;
}

export interface SokoBotRuntime {
  createSession(input: RuntimeTurnInput): Promise<RuntimeTurnRef>;
  streamEvents(
    input: RuntimeEventStreamInput,
  ): AsyncIterable<IndexedRuntimeEvent>;
  cancelTurn(input: RuntimeCancelInput): Promise<void>;
  resetSession(input: RuntimeResetInput): Promise<void>;
  inspectSession(input: RuntimeInspectInput): Promise<RuntimeHealth>;
}

/**
 * Header carrying a sandboxed turn's credential to Core. The sandbox network
 * proxy adds it; no process in the sandbox holds the value.
 */
export const SOKO_BOT_TURN_TOKEN_HEADER = "x-soko-bot-turn-token";
