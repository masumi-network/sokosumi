"use client";

import { createContext, useContext, useSyncExternalStore } from "react";
import {
  type Activity,
  activityList,
  expires,
  type Work,
  workId,
} from "./activity-model";

export const ActivityContext = createContext<(work: Work) => void>(() => {});
export function useTrackActivity() {
  return useContext(ActivityContext);
}

const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// Only IDs and start times survive a reload, scoped to this tab, network and workspace.
function read(key: string | null) {
  if (!key) return null;
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function parse(raw: string | null): Activity[] {
  if (!raw) return [];
  try {
    return activityList.parse(JSON.parse(raw));
  } catch {
    return [];
  }
}

function save(key: string, rows: Activity[]) {
  try {
    if (rows.length) sessionStorage.setItem(key, JSON.stringify(rows));
    else sessionStorage.removeItem(key);
  } catch {
    return false;
  }
  for (const listener of listeners) listener();
  return true;
}

export function track(key: string, work: Work) {
  const current = parse(read(key)).filter((row) => !expires(row));
  if (current.some((row) => workId(row) === workId(work))) return;
  const result = activityList.safeParse(
    [{ ...work, started: Date.now() }, ...current].slice(0, 12),
  );
  if (result.success) save(key, result.data);
}

export function forget(key: string, id: string) {
  const rows = parse(read(key));
  const next = rows.filter((row) => workId(row) !== id);
  if (next.length === rows.length) return false;
  return save(key, next);
}

export function useActivities(key: string | null) {
  const raw = useSyncExternalStore(
    subscribe,
    () => read(key),
    () => null,
  );
  return parse(raw);
}
