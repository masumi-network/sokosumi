import { useSyncExternalStore } from "react";

/**
 * Whether realtime is delivering, as last reported by an Ably island.
 *
 * Chat refresh consumers outside the Ably provider (the sidebar collections,
 * the mobile unread dot) read this to pick the healthy 60-second recovery
 * cadence over the fallback poll (SOK-986). "Delivering" is the TCP
 * connection *and* a successful token callback. A failed authorize can leave
 * the socket `connected` with no channels attached; treating that as healthy
 * kept the fallback pollers off while nothing arrived.
 *
 * Kept free of the Ably SDK so reading it never pulls the SDK into a bundle.
 * Unknown (no island mounted yet) reads as unhealthy, so a page that never
 * loads Ably keeps the fallback cadence it has today.
 */
let connectionConnected = false;
let authOk = false;
const listeners = new Set<() => void>();

function isHealthy(): boolean {
  return connectionConnected && authOk;
}

function emitIfChanged(previous: boolean): void {
  if (previous === isHealthy()) {
    return;
  }
  for (const listener of listeners) {
    listener();
  }
}

/**
 * TCP / connection-state half of health. True only for `connected`.
 */
export function reportAblyConnectionConnected(connected: boolean): void {
  const previous = isHealthy();
  connectionConnected = connected;
  emitIfChanged(previous);
}

/**
 * Token-callback half of health. True after a successful mint; false after
 * any auth failure (401, 502, timeout).
 */
export function reportAblyAuthOk(ok: boolean): void {
  const previous = isHealthy();
  authOk = ok;
  emitIfChanged(previous);
}

/**
 * Force both halves to `next`. Tests use this to reset or to stub the
 * combined flag without driving connection + auth separately.
 */
export function setAblyConnectionHealthy(next: boolean): void {
  const previous = isHealthy();
  connectionConnected = next;
  authOk = next;
  emitIfChanged(previous);
}

export function getAblyConnectionHealthy(): boolean {
  return isHealthy();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): boolean {
  return isHealthy();
}

function getServerSnapshot(): boolean {
  return false;
}

const DROPPED_CONNECTION_STATES = new Set([
  "disconnected",
  "suspended",
  "failed",
  "closing",
  "closed",
]);

interface AblyClientRecoveryState {
  seenConnected: boolean;
  dropped: boolean;
  recoveryEpoch: number;
  lastChange?: object;
}

const clientRecoveryStates = new WeakMap<object, AblyClientRecoveryState>();

function getClientRecoveryState(client: object): AblyClientRecoveryState {
  let state = clientRecoveryStates.get(client);
  if (!state) {
    state = { seenConnected: false, dropped: false, recoveryEpoch: 0 };
    clientRecoveryStates.set(client, state);
  }
  return state;
}

/**
 * Advances a client's connection recovery state machine and returns its
 * monotonic recovery epoch (incremented once per real transition into
 * `connected` after a drop or prior connection loss). Passing the same
 * `change` object from multiple listeners classifies that event once.
 */
export function recordAblyConnectionState(
  client: object,
  current: string | undefined,
  change?: { previous?: string; current?: string },
): number {
  const state = getClientRecoveryState(client);
  if (change && state.lastChange === change) {
    return state.recoveryEpoch;
  }
  if (change) {
    state.lastChange = change;
  }

  const next = change?.current ?? current;
  const previous = change?.previous;
  if (!next || (previous !== undefined && previous === next)) {
    return state.recoveryEpoch;
  }

  if (previous && DROPPED_CONNECTION_STATES.has(previous)) {
    state.dropped = true;
  }

  if (next === "connected") {
    if (state.dropped) {
      state.dropped = false;
      state.recoveryEpoch += 1;
    }
    state.seenConnected = true;
    return state.recoveryEpoch;
  }

  if (DROPPED_CONNECTION_STATES.has(next) || state.seenConnected) {
    state.dropped = true;
  }
  return state.recoveryEpoch;
}

export function useAblyConnectionHealthy(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
