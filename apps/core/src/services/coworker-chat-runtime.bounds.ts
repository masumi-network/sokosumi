import { ROOM_COWORKER_TOTAL_MS } from "./chat-room-mention-state";

/**
 * Time bounds of a pull Coworker turn. Tests mock this module with shorter
 * values in the same ratios; `coworker-chat-runtime.bounds.test.ts` pins these.
 */
export const CHAT_RUNTIME_BOUNDS = {
  /** A runtime that polled for work this recently is online. */
  onlineWindowMs: 20_000,
  /** An admitted mention waits this long for a runtime to claim and start it. */
  queueMs: 60_000,
  /** A claim lives this long unless renewed. */
  leaseMs: 30_000,
  /** A started turn ends after this long, renewed or not. */
  turnMs: ROOM_COWORKER_TOTAL_MS,
  /** How often the dispatcher checks a waiting or running turn. */
  watchIntervalMs: 5_000,
  /** Throttle for recording that a runtime polled. */
  seenWriteIntervalMs: 5_000,
} as const;
