"use client";

import { useSyncExternalStore } from "react";

/**
 * A reader's newest-first log of things they opened, stored per browser, user,
 * and workspace. Derived and per-device on purpose: losing it on another
 * browser costs nothing, unlike a pin the reader placed by hand. It must not
 * leak across users or workspaces on a shared browser, so every key carries
 * both.
 */
export interface VisitLogScope {
  userId: string;
  organizationId: string | null;
}

interface VisitLogOptions<T> {
  prefix: string;
  cap: number;
  /** One stored item, or `null` to drop it (an older or foreign shape). */
  parseItem: (item: unknown) => T | null;
  /** The identity a new visit replaces instead of repeating. */
  keyOf: (item: T) => string;
}

export interface VisitLog<T> {
  storageKey: (scope: VisitLogScope) => string;
  /** Newest visit first, each item once. Pure — no storage. */
  append: (log: readonly T[], item: T, cap?: number) => T[];
  useLog: (scope: VisitLogScope | null) => readonly T[];
  record: (item: T, scope: VisitLogScope) => void;
}

export function createVisitLog<T>({
  prefix,
  cap,
  parseItem,
  keyOf,
}: VisitLogOptions<T>): VisitLog<T> {
  const empty: readonly T[] = [];
  const listeners = new Set<() => void>();
  let cachedKey: string | null = null;
  let cachedRaw: string | null = null;
  let cachedItems: readonly T[] = empty;

  const storageKey = (scope: VisitLogScope) =>
    `${prefix}:${scope.userId}:${scope.organizationId ?? ""}`;

  function readRaw(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function parse(raw: string | null): readonly T[] {
    if (!raw) return empty;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return empty;
      return parsed.map(parseItem).filter((item) => item !== null);
    } catch {
      return empty;
    }
  }

  /** Re-parses only when the stored string or scope key changes. */
  function readSnapshot(key: string): readonly T[] {
    const raw = readRaw(key);
    if (key !== cachedKey || raw !== cachedRaw) {
      cachedKey = key;
      cachedRaw = raw;
      cachedItems = parse(raw);
    }
    return cachedItems;
  }

  function notify(): void {
    for (const listener of listeners) listener();
  }

  function handleStorage(event: StorageEvent): void {
    if (
      event.key === null ||
      event.key === prefix ||
      event.key.startsWith(`${prefix}:`)
    ) {
      notify();
    }
  }

  function subscribe(listener: () => void): () => void {
    if (listeners.size === 0) {
      window.addEventListener("storage", handleStorage);
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        window.removeEventListener("storage", handleStorage);
      }
    };
  }

  function append(log: readonly T[], item: T, max: number = cap): T[] {
    const key = keyOf(item);
    return [item, ...log.filter((entry) => keyOf(entry) !== key)].slice(0, max);
  }

  function useLog(scope: VisitLogScope | null): readonly T[] {
    const key = scope ? storageKey(scope) : null;
    return useSyncExternalStore(
      subscribe,
      () => (key === null ? empty : readSnapshot(key)),
      () => empty,
    );
  }

  function record(item: T, scope: VisitLogScope): void {
    const key = storageKey(scope);
    const next = append(readSnapshot(key), item);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // Incognito / blocked storage — ignore.
    }
    notify();
  }

  return { storageKey, append, useLog, record };
}
