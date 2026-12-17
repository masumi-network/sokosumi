"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { useCallback, useEffect, useState } from "react";
import { readStoredString, useStoredString } from "../use-stored-string";

/**
 * Start each member's badge at their first CMO visit in this browser.
 * Remember only a timestamp. Subtracting the initial count would hide new
 * replies when another client reads the room or old messages disappear.
 */
export function useChatUnread(overview: CmoOverview, viewerId?: string) {
  const key = `cmo-chat-seen:${viewerId}:${overview.roomId}`;
  const [stored, store] = useStoredString(key);
  const [memory, setMemory] = useState<{ key: string; at: number }>();
  const arrivals = overview.chatUnreadAt;
  const latest = arrivals?.[0] ?? 0;
  const seen =
    memory?.key === key
      ? Math.max(memory.at, Number(stored))
      : stored === null
        ? null
        : Number(stored);

  const remember = useCallback(
    (at: number) => {
      const saved = readStoredString(key);
      if (saved !== null && Number(saved) >= at) return;
      store(String(at));
      // Keep counting for this visit even when the browser blocks storage.
      setMemory((previous) => ({
        key,
        at: Math.max(previous?.key === key ? previous.at : 0, at),
      }));
    },
    [key, store],
  );

  useEffect(() => {
    // The hydration snapshot is null even when another tab saved a marker.
    if (viewerId && arrivals && seen === null && readStoredString(key) === null)
      remember(latest);
  }, [viewerId, arrivals, seen, key, latest, remember]);

  const read = useCallback(
    (loaded: CmoOverview) => {
      if (
        viewerId &&
        loaded.roomId === overview.roomId &&
        loaded.chatUnreadAt?.length
      )
        remember(loaded.chatUnreadAt[0]);
    },
    [viewerId, overview.roomId, remember],
  );

  // Design-system examples supply an explicit count without a member.
  const count = !viewerId
    ? (overview.chatUnreadCount ?? 0)
    : seen === null
      ? 0
      : (arrivals?.filter((at) => at > seen).length ?? 0);
  return { count, read };
}
