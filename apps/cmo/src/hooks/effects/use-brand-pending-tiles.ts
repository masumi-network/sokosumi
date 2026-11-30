"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import {
  BRAND_SECTIONS,
  type BrandProfile,
  type BrandSectionKey,
} from "../../lib/brand-sections";

export interface PendingTileFix {
  section: BrandSectionKey;
  /** Exact `fix.note` Core is expected to store for this submission. */
  note: string;
  /** Snapshot of the section's fix before this submission (null when none existed). */
  priorAt: string | null;
  priorNote: string | null;
  priorFixed: boolean | null;
  /** Exact Core `fix.at` once this submission's open fix has been observed. */
  boundAt: string | null;
}

const PENDING_TILES_STORAGE_PREFIX = "cmo:brand-pending-fixes:";
const pendingTileListeners = new Set<() => void>();

export function pendingTilesStorageKey(projectId: string): string {
  return `${PENDING_TILES_STORAGE_PREFIX}${projectId}`;
}

function subscribePendingTiles(listener: () => void): () => void {
  pendingTileListeners.add(listener);
  return () => {
    pendingTileListeners.delete(listener);
  };
}

function readPendingTilesRaw(projectId: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage.getItem(pendingTilesStorageKey(projectId));
  } catch {
    return null;
  }
}

function serializePendingTiles(
  entries: Record<string, PendingTileFix>,
): string | null {
  return Object.keys(entries).length === 0 ? null : JSON.stringify(entries);
}

function writePendingTilesRaw(projectId: string, serialized: string | null) {
  if (typeof window === "undefined") return;
  try {
    const key = pendingTilesStorageKey(projectId);
    if (serialized === null) {
      window.sessionStorage.removeItem(key);
    } else {
      window.sessionStorage.setItem(key, serialized);
    }
    for (const listener of pendingTileListeners) listener();
  } catch {
    // Private browsing or disabled storage: in-memory state still tracks this session.
  }
}

function isBrandSectionKey(value: string): value is BrandSectionKey {
  return value in BRAND_SECTIONS;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isNullableBoolean(value: unknown): value is boolean | null {
  return value === null || typeof value === "boolean";
}

function parseRawPendingTiles(
  raw: string | null,
): Record<string, PendingTileFix> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const entries: Record<string, PendingTileFix> = {};
    for (const [tileId, value] of Object.entries(parsed)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const record = value as Record<string, unknown>;
      if (
        typeof record.section !== "string" ||
        !isBrandSectionKey(record.section) ||
        typeof record.note !== "string" ||
        !record.note
      ) {
        continue;
      }
      const priorAt =
        record.priorAt === undefined
          ? null
          : isNullableString(record.priorAt)
            ? record.priorAt
            : null;
      const priorNote =
        record.priorNote === undefined
          ? null
          : isNullableString(record.priorNote)
            ? record.priorNote
            : null;
      const priorFixed =
        record.priorFixed === undefined
          ? null
          : isNullableBoolean(record.priorFixed)
            ? record.priorFixed
            : null;
      const boundAt =
        record.boundAt === undefined
          ? null
          : isNullableString(record.boundAt)
            ? record.boundAt
            : null;
      entries[tileId] = {
        section: record.section,
        note: record.note,
        priorAt,
        priorNote,
        priorFixed,
        boundAt,
      };
    }
    return entries;
  } catch {
    return {};
  }
}

function reconcilePendingTile(
  entry: PendingTileFix,
  profile: BrandProfile,
): PendingTileFix | null {
  const fix = profile[entry.section]?.fix;
  if (entry.boundAt !== null) {
    // Once bound to a concrete Core fix timestamp, only that exact open fix
    // keeps ownership; any completion or later fix retires the association.
    return fix && !fix.fixed && fix.at === entry.boundAt ? entry : null;
  }
  if (!fix) return entry.priorAt === null ? entry : null;
  if (
    fix.at === entry.priorAt &&
    fix.note === entry.priorNote &&
    fix.fixed === entry.priorFixed
  ) {
    return entry;
  }
  if (!fix.fixed && fix.at !== entry.priorAt && fix.note === entry.note) {
    return { ...entry, boundAt: fix.at };
  }
  return null;
}

function reconcilePendingMap(
  entries: Record<string, PendingTileFix>,
  profile: BrandProfile,
): { entries: Record<string, PendingTileFix>; changed: boolean } {
  const next: Record<string, PendingTileFix> = {};
  let changed = false;
  for (const [tileId, entry] of Object.entries(entries)) {
    const reconciled = reconcilePendingTile(entry, profile);
    if (!reconciled) {
      changed = true;
      continue;
    }
    if (reconciled !== entry) changed = true;
    next[tileId] = reconciled;
  }
  return { entries: next, changed };
}

/**
 * Tracks Brand Step pending-tile associations (such as Your look and Profiles,
 * which both queue fixes under `marketing`) across drawer toggles and page
 * refreshes. Binds each association to Core's exact `fix.at` once observed and
 * persists both bindings and retirements back to `sessionStorage` so a
 * completed correction can never reclaim a later correction on another tile.
 */
export function useBrandPendingTiles(projectId: string, profile: BrandProfile) {
  const [pendingState, setPendingState] = useState<{
    projectId: string;
    entries: Record<string, PendingTileFix>;
  }>(() => ({ projectId, entries: {} }));

  const persistedRaw = useSyncExternalStore(
    subscribePendingTiles,
    () => readPendingTilesRaw(projectId),
    () => null,
  );

  const rawPersisted = parseRawPendingTiles(persistedRaw);
  const reconciledPersisted = reconcilePendingMap(rawPersisted, profile);
  const serializedPersisted = serializePendingTiles(
    reconciledPersisted.entries,
  );
  const persistedNeedsSync =
    persistedRaw !== null && serializedPersisted !== persistedRaw;

  useEffect(() => {
    if (persistedNeedsSync) {
      writePendingTilesRaw(projectId, serializedPersisted);
    }
  }, [projectId, persistedNeedsSync, serializedPersisted]);

  const optimisticSource =
    pendingState.projectId === projectId ? pendingState.entries : {};
  const reconciledOptimistic = reconcilePendingMap(optimisticSource, profile);
  if (pendingState.projectId !== projectId || reconciledOptimistic.changed) {
    setPendingState({
      projectId,
      entries: reconciledOptimistic.entries,
    });
  }

  const activePendingTiles: Record<string, PendingTileFix> = {
    ...reconciledPersisted.entries,
    ...reconciledOptimistic.entries,
  };

  function recordPendingTile(
    tileId: string,
    targetSection: BrandSectionKey,
    note: string,
  ) {
    const existing = profile[targetSection]?.fix;
    const expectedNote =
      existing && !existing.fixed ? `${existing.note} ${note}` : note;
    const next: Record<string, PendingTileFix> = {};
    for (const [id, entry] of Object.entries(activePendingTiles)) {
      if (
        id !== tileId &&
        entry.section === targetSection &&
        existing &&
        !existing.fixed
      ) {
        next[id] = {
          ...entry,
          note: expectedNote,
          priorAt: existing.at,
          priorNote: existing.note,
          priorFixed: false,
          boundAt: null,
        };
      } else {
        next[id] = entry;
      }
    }
    next[tileId] = {
      section: targetSection,
      note: expectedNote,
      priorAt: existing?.at ?? null,
      priorNote: existing?.note ?? null,
      priorFixed: existing?.fixed ?? null,
      boundAt: null,
    };
    setPendingState({ projectId, entries: next });
    writePendingTilesRaw(projectId, serializePendingTiles(next));
  }

  return { activePendingTiles, recordPendingTile };
}
